// Os números de NEGÓCIO que um gestor edita pela tela, no `DB_InstallationDashboard`
// (tabela `business_goals_monthly`, mantendo `business_goals` intacta). Hoje há uma
// meta cadastrável: a META DO MÊS (`meta_mes`), segmentada por competência (`AAAA-MM`).
//
// Por que mudou para mensal (07/12/2026 — pedido do Fabrício Machado):
// antes, `business_goals` guardava uma única linha sem mês (`goal_id = 'meta_mes'`).
// Quando a meta de dezembro era salva, ela substituía a de novembro, e meses passados
// passavam a ser comparados contra a meta atual. Agora cada mês tem sua própria linha
// em `business_goals_monthly`, e meses sem meta cadastrada não herdam valor de outro mês.
//
// A escrita é a MESMA exceção de `/api/admin/acessos/*` (ACHADOS #208): só esta tabela,
// só por quem tem a aba `metas`, sempre auditada em `audit_logs` (action `meta_alterada`).
// Dado de negócio da Voalle segue intocado — nada aqui escreve no `dbVoalle`.

import mysql from 'mysql2/promise';
import { mensagemDeInfra } from './erro-de-infra.ts';

/** As metas que existem. Pedir qualquer outra chave é 400, não uma linha nova. */
export const METAS_CONHECIDAS = [
  {
    id: 'meta_mes',
    nome: 'Meta do mês',
    descricao:
      'Instalações que a operação se compromete a entregar na competência. Alimenta a ' +
      'medida # META (KPI "META DO MÊS" e barra realizado × meta do Relatório do Mês).',
    casas: 0,
    minimo: 0,
    maximo: 1_000_000,
  },
] as const;

export type IdDeMeta = (typeof METAS_CONHECIDAS)[number]['id'];

export interface MetaMensalSalva {
  /** Competência no formato `AAAA-MM`. */
  readonly mes: string;
  readonly valor: number;
  /** ISO da última gravação. */
  readonly em: string;
  readonly por: string;
}

export interface MetaDeNegocio {
  readonly id: string;
  readonly nome: string;
  readonly descricao: string;
  /** Casas decimais aceitas (0 = inteiro; até 4 = decimal, ex.: % no futuro). */
  readonly casas: number;
  readonly minimo: number;
  readonly maximo: number;
  /** Valor do mês de referência (ou `null` quando esse mês não tem meta cadastrada). */
  readonly valor: number | null;
  /** ISO da gravação do mês de referência, ou `null`. */
  readonly em: string | null;
  readonly por: string | null;
  /** Histórico de metas mensais salvas para este `goal_id`, do mês mais recente ao mais antigo. */
  readonly mensal: readonly MetaMensalSalva[];
}

export class ErroDeMeta extends Error {
  // Campo declarado e atribuído à mão: o projeto compila com `erasableSyntaxOnly`, que
  // recusa parâmetro-propriedade no construtor (não existe em JavaScript).
  readonly status: number;

  constructor(status: number, mensagem: string) {
    super(mensagem);
    this.status = status;
    this.name = 'ErroDeMeta';
  }
}

export interface LojaDeMetas {
  /** Todas as metas conhecidas, com histórico mensal e o valor do mês de referência (ou `null`). */
  le(mesReferencia?: string): Promise<MetaDeNegocio[]>;
  /** Valor da meta para um mês específico (`AAAA-MM`), ou `null` se não houver meta naquele mês. */
  leDoMes(id: IdDeMeta, mes: string): Promise<number | null>;
  /**
   * Grava a meta de uma competência (`AAAA-MM`) e devolve a lista atualizada.
   * `id`, `mes` e `valor` chegam como `unknown` de propósito: vêm do corpo de um POST,
   * e quem valida é `validaMetaMensal`, aqui dentro — não o chamador.
   * Lança `ErroDeMeta` com o status HTTP certo.
   */
  grava(
    id: unknown,
    mes: unknown,
    valor: unknown,
    porQuem: string,
    mesReferencia?: string,
  ): Promise<MetaDeNegocio[]>;
}

/** DDL original mantido para não apagar nem quebrar a tabela `business_goals`. */
export const DDL_DAS_METAS = `CREATE TABLE IF NOT EXISTS business_goals (
  goal_id    VARCHAR(64) NOT NULL PRIMARY KEY,
  goal_value INT NOT NULL,
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  updated_by VARCHAR(254) NOT NULL
) ENGINE = InnoDB`;

/** DDL da tabela mensal (migration 001): uma linha por `(goal_id, month)`. */
export const DDL_DAS_METAS_MENSAIS = `CREATE TABLE IF NOT EXISTS business_goals_monthly (
  goal_id     VARCHAR(64)   NOT NULL,
  month       CHAR(7)       NOT NULL,
  goal_value  DECIMAL(12,4) NOT NULL,
  updated_at  DATETIME(3)   NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  updated_by  VARCHAR(254)  NOT NULL,
  PRIMARY KEY (goal_id, month)
) ENGINE = InnoDB`;

/** Carga inicial idempotente: meta vigente de novembro/2026 (`2566`). */
export const SEMENTE_METAS_MENSAIS =
  "INSERT IGNORE INTO business_goals_monthly (goal_id, month, goal_value, updated_by) " +
  "VALUES ('meta_mes', '2026-11', 2566, 'migration-001')";

const PADRAO_MES = /^(\d{4})-(0[1-9]|1[0-2])$/;

/** Competência `AAAA-MM` de um instante no fuso operacional (America/Sao_Paulo). */
export function mesDe(agora: Date = new Date()): string {
  const partes = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
  }).formatToParts(agora);
  const ano = partes.find((parte) => parte.type === 'year')?.value ?? String(agora.getUTCFullYear());
  const mes =
    partes.find((parte) => parte.type === 'month')?.value ??
    String(agora.getUTCMonth() + 1).padStart(2, '0');
  return `${ano}-${mes}`;
}

/** Valida uma competência no formato estrito `AAAA-MM` (2000-01 a 2100-12). */
export function validaMes(mes: unknown): string {
  if (typeof mes !== 'string') {
    throw new ErroDeMeta(400, 'Informe o mês no formato AAAA-MM (ex.: 2026-12).');
  }
  const limpo = mes.trim();
  const match = PADRAO_MES.exec(limpo);
  if (!match) {
    throw new ErroDeMeta(400, 'Mês inválido. Use o formato AAAA-MM (ex.: 2026-12).');
  }
  const ano = Number(match[1]);
  if (ano < 2000 || ano > 2100) {
    throw new ErroDeMeta(400, 'O ano da competência deve estar entre 2000 e 2100.');
  }
  return limpo;
}

function extraiNumeroDaMeta(valor: unknown): number {
  if (typeof valor === 'number') return valor;
  if (typeof valor === 'string' && valor.trim() !== '') {
    return Number(valor.trim().replace(',', '.'));
  }
  return Number.NaN;
}

/**
 * Valida o valor de uma meta conhecida (sem tocar no banco).
 * Falha fechada: chave fora de `METAS_CONHECIDAS` é 400; `null`/`''`/NaN/fora de faixa é 400.
 */
export function validaMeta(id: unknown, valor: unknown): { id: IdDeMeta; valor: number } {
  const conhecida = METAS_CONHECIDAS.find((meta) => meta.id === id);
  if (!conhecida) {
    const nomes = METAS_CONHECIDAS.map((meta) => meta.id).join(', ');
    throw new ErroDeMeta(400, `Meta desconhecida. As que existem: ${nomes}.`);
  }
  // `Number(null)` e `Number('')` dão ZERO, e zero passa em `isInteger` e na faixa: um
  // corpo `{"valor": null}` gravaria meta 0 calado. Por isso só número, ou texto que
  // tenha algo dentro — qualquer outra coisa vira NaN de propósito e é recusada.
  const numero = extraiNumeroDaMeta(valor);
  if (!Number.isFinite(numero)) {
    throw new ErroDeMeta(400, 'Informe um valor numérico válido para a meta.');
  }
  if (conhecida.casas === 0) {
    if (!Number.isInteger(numero)) {
      throw new ErroDeMeta(400, 'A meta tem de ser um número inteiro.');
    }
  } else {
    const escala = 10 ** Math.min(conhecida.casas, 4);
    if (Math.abs(numero * escala - Math.round(numero * escala)) > 1e-6) {
      throw new ErroDeMeta(400, `A meta aceita no máximo ${conhecida.casas} casas decimais.`);
    }
  }
  if (numero < conhecida.minimo || numero > conhecida.maximo) {
    throw new ErroDeMeta(
      400,
      `A meta tem de estar entre ${conhecida.minimo} e ${conhecida.maximo}.`,
    );
  }
  return { id: conhecida.id, valor: numero };
}

/** Valida `(id, mes, valor)` ANTES de tocar o banco. */
export function validaMetaMensal(
  id: unknown,
  mes: unknown,
  valor: unknown,
): { id: IdDeMeta; mes: string; valor: number } {
  const base = validaMeta(id, valor);
  const mesValido = validaMes(mes);
  return { ...base, mes: mesValido };
}

export function lojaDeMetasMaria(pool: mysql.Pool): LojaDeMetas {
  const leTudo = async (
    conexao: mysql.PoolConnection | mysql.Pool,
    mesRef: string,
  ): Promise<MetaDeNegocio[]> => {
    const [resultado] = await conexao.query(
      'SELECT goal_id, month, goal_value, updated_at, updated_by ' +
      'FROM business_goals_monthly ORDER BY month DESC',
    );
    const porId = new Map<string, MetaMensalSalva[]>();
    for (const linha of resultado as Record<string, unknown>[]) {
      const id = String(linha.goal_id);
      const lista = porId.get(id) ?? [];
      lista.push({
        mes: String(linha.month),
        valor: Number(linha.goal_value),
        em: new Date(linha.updated_at as string).toISOString(),
        por: String(linha.updated_by),
      });
      porId.set(id, lista);
    }
    // A lista é a das metas CONHECIDAS, não a do banco: uma linha órfã no banco não
    // aparece na tela, e um mês sem linha fica `null` — nunca herda a meta de outro mês.
    return METAS_CONHECIDAS.map((meta) => {
      const mensal = porId.get(meta.id) ?? [];
      const doMesRef = mensal.find((item) => item.mes === mesRef);
      return {
        id: meta.id,
        nome: meta.nome,
        descricao: meta.descricao,
        casas: meta.casas,
        minimo: meta.minimo,
        maximo: meta.maximo,
        valor: doMesRef?.valor ?? null,
        em: doMesRef?.em ?? null,
        por: doMesRef?.por ?? null,
        mensal,
      };
    });
  };

  return {
    async le(mesReferencia: string = mesDe()): Promise<MetaDeNegocio[]> {
      try {
        return await leTudo(pool, mesReferencia);
      } catch (err) {
        throw new ErroDeMeta(503, mensagemDeInfra('Não foi possível ler as metas agora.', err, 'metas'));
      }
    },

    async leDoMes(id: IdDeMeta, mes: string): Promise<number | null> {
      const mesValido = validaMes(mes);
      try {
        const [resultado] = await pool.query(
          'SELECT goal_value FROM business_goals_monthly WHERE goal_id = ? AND month = ? LIMIT 1',
          [id, mesValido],
        );
        const linhas = resultado as { goal_value: number | string }[];
        return linhas.length > 0 ? Number(linhas[0]!.goal_value) : null;
      } catch (err) {
        throw new ErroDeMeta(503, mensagemDeInfra('Não foi possível ler a meta do mês.', err, 'metas'));
      }
    },

    async grava(
      id: unknown,
      mes: unknown,
      valor: unknown,
      porQuem: string,
      mesReferencia: string = mesDe(),
    ): Promise<MetaDeNegocio[]> {
      const alvo = validaMetaMensal(id, mes, valor);
      const conexao = await pool.getConnection().catch((err: Error) => {
        throw new ErroDeMeta(503, mensagemDeInfra('Banco de metas indisponível.', err, 'metas'));
      });
      try {
        await conexao.beginTransaction();
        const [resultado] = await conexao.query(
          'SELECT goal_value FROM business_goals_monthly WHERE goal_id = ? AND month = ? FOR UPDATE',
          [alvo.id, alvo.mes],
        );
        const linhas = resultado as { goal_value: number | string }[];
        const antes = linhas.length > 0 ? Number(linhas[0]!.goal_value) : null;
        if (antes === alvo.valor) {
          // Gravar o mesmo valor no mesmo mês não gera ruído na auditoria.
          await conexao.rollback();
          return await leTudo(conexao, mesReferencia);
        }
        await conexao.query(
          'INSERT INTO business_goals_monthly (goal_id, month, goal_value, updated_by) ' +
          'VALUES (?, ?, ?, ?) ' +
          'ON DUPLICATE KEY UPDATE goal_value = VALUES(goal_value), updated_by = VALUES(updated_by)',
          [alvo.id, alvo.mes, alvo.valor, porQuem],
        );
        // Mesma transação da gravação: ou a meta e a auditoria gravam juntas, ou nenhuma.
        await conexao.query(
          'INSERT INTO audit_logs (actor_email, action, target, before_value, after_value) VALUES (?, ?, ?, ?, ?)',
          [
            porQuem,
            'meta_alterada',
            `${alvo.id}:${alvo.mes}`,
            antes === null ? null : JSON.stringify({ mes: alvo.mes, valor: antes }),
            JSON.stringify({ mes: alvo.mes, valor: alvo.valor }),
          ],
        );
        await conexao.commit();
        return await leTudo(conexao, mesReferencia);
      } catch (err) {
        await conexao.rollback().catch(() => { });
        if (err instanceof ErroDeMeta) throw err;
        throw new ErroDeMeta(503, mensagemDeInfra('Não foi possível gravar a meta.', err, 'metas'));
      } finally {
        conexao.release();
      }
    },
  };
}
