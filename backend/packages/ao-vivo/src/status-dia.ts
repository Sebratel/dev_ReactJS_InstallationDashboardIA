// `Status Protocolo Dia` ao vivo, sem trazer a agenda no grão relato para a API.
//
// A tabela é o agrupamento de `backend/packages/snapshot/src/nativas.ts`
// (`statusProtocoloDia`), conferido célula a célula contra o DAX (0 divergências em
// 13.045 linhas, `npm run probe:status-dia`). Ela tem duas metades:
//
//   1. o GRUPO por (protocolo, dia do slot), com o MAX de base, turno, rank e tipo — sai
//      da agenda no grão de slot, que já vem ao vivo;
//   2. três contagens por (protocolo, dia): instalado (de PROTOCOLOS GERAL), relato
//      improdutivo e relato de técnico. As duas últimas dependem do TEXTO e da skill
//      dos relatos — no grão relato são 220 mil linhas e ~3 min em 30 dias — e por isso
//      vêm do banco já contadas (`relatos-do-dia` em ao-vivo.yaml).
//
// A função de `nativas.ts` é usada COMO ESTÁ, e não reescrita (o arquivo tem um byte NUL
// e não pode ser editado por ferramenta; e duas cópias da regra divergem sem ninguém
// notar). Ela recebe uma entrada EQUIVALENTE à do grão relato: as linhas de slot, com os
// campos de relato vazios, mais uma linha "de relato" por (protocolo, dia) contado — cópia
// de uma linha de slot do MESMO protocolo, para não criar grupo nem mudar MAX. Para as
// contagens, só importa haver ou não linha naquele (protocolo, dia): o `SWITCH` testa
// `> 0`. `status-dia.test.ts` prova a equivalência contra o grão relato.

import type { ResolvedQuery } from '../../query-engine/src/types.ts';
import type { DashboardSpec } from '../../widget-engine/src/spec.ts';
import type { SemanticModel } from '../../semantic-model/src/model.ts';
import type { Escalar } from '../../snapshot/src/formato.ts';
import { statusProtocoloDia } from '../../snapshot/src/nativas.ts';
import { sqlDaAgregada, type AgregadaAoVivo } from './catalogo.ts';
import type { ContextoAoVivo } from './executor.ts';
import { celula, texto } from './recorte.ts';

export interface RelatoDoDia {
  readonly protocolo: string;
  /** `AAAA-MM-DD`, ou `null` quando o relato não tem data (vira o dia 0 do DAX). */
  readonly dia: string | null;
  readonly improdutivo: boolean;
  readonly tecnico: boolean;
}

export interface RegraDoRelato {
  /** O trecho procurado no texto do relato (`CONTAINSSTRING`, sem caixa). */
  readonly trecho: string;
  /** A `ClassificacaoRelato` que a regra devolve. */
  readonly classificacao: string;
  /** A `CategoriaProdutividade` que essa classificação dá, ou `null` (BLANK). */
  readonly categoria: string | null;
}

const REGRA = /CONTAINSSTRING\(\s*Texto\s*,\s*"([^"]+)"\s*\)\s*,\s*"([^"]+)"/g;

/**
 * Como o `Texto` da `ClassificacaoRelato` sai da coluna `Relato`:
 * - `cru`: `VAR Texto = 'FIELD AGENDA'[Relato]` (a forma do PBIP);
 * - `normalizado`: o mesmo texto com `&nbsp;` e o caractere U+00A0 trocados por espaço e
 *   os espaços repetidos colapsados (`SUBSTITUTE` aninhado — o DAX não tem regex). Sem
 *   isso, "INST.016 -  IMPROD …", digitado com dois espaços, nunca casava a regra
 *   (demanda da operação, 12/12/2026: 19 relatos desde julho).
 */
export type TextoDoRelato = 'cru' | 'normalizado';

/** A expressão DAX do `Texto` normalizado — a única forma, além da crua, que o gerador aceita. */
export const TEXTO_NORMALIZADO_DAX =
  `SUBSTITUTE(SUBSTITUTE(SUBSTITUTE(SUBSTITUTE(SUBSTITUTE(SUBSTITUTE('FIELD AGENDA'[Relato], "&nbsp;", " "), "\u00a0", " "), "  ", " "), "  ", " "), "  ", " "), "  ", " ")`;

/** Tira o espaço FORA dos literais ('…' e "…"): reindentar o DAX não muda a forma. */
function semEspacoForaDeAspas(dax: string): string {
  let out = '';
  let aspa: string | null = null;
  for (const c of dax) {
    if (aspa) {
      out += c;
      if (c === aspa) aspa = null;
    } else if (c === '"' || c === "'") {
      aspa = c;
      out += c;
    } else if (!/\s/.test(c)) {
      out += c;
    }
  }
  return out;
}

/** Qual forma de `Texto` a `ClassificacaoRelato` usa; `null` se nenhuma conhecida. */
export function textoDoRelato(daxClassificacao: string): TextoDoRelato | null {
  const m = /VAR\s+Texto\s*=\s*([\s\S]*?)\s+RETURN\b/.exec(daxClassificacao);
  if (!m) return null;
  const expr = semEspacoForaDeAspas(m[1]!);
  if (expr === "'FIELD AGENDA'[Relato]") return 'cru';
  if (expr === semEspacoForaDeAspas(TEXTO_NORMALIZADO_DAX)) return 'normalizado';
  return null;
}

/**
 * O `Texto` normalizado em SQL. O DAX colapsa em 4 passadas (sequências de até 16
 * espaços viram 1); aqui o `regexp_replace` colapsa qualquer sequência — só diverge com
 * 17 ou mais espaços seguidos dentro de um código de relato.
 */
function textoNormalizadoSql(coluna: string): string {
  return `regexp_replace(replace(replace(${coluna}, '&nbsp;', ' '), chr(160), ' '), ' {2,}', ' ', 'g')`;
}

/**
 * As regras do relato, lidas das duas colunas DAX — na ordem do `SWITCH(TRUE())`, que é
 * a regra: a primeira que casa decide. Recusa se o DAX mudar de forma, em vez de gerar
 * SQL que já não corresponde ao modelo.
 */
export function regrasDoRelato(daxClassificacao: string, daxCategoria: string): RegraDoRelato[] {
  if (textoDoRelato(daxClassificacao) === null || !/SWITCH\s*\(\s*TRUE\s*\(\s*\)/.test(daxClassificacao)) {
    throw new Error("ClassificacaoRelato mudou de forma (esperado VAR Texto = 'FIELD AGENDA'[Relato] e SWITCH(TRUE(), …)) — revise status-dia.ts");
  }
  const classificacoes = [...daxClassificacao.matchAll(REGRA)].map((m) => ({ trecho: m[1]!, classificacao: m[2]! }));
  const chamadas = daxClassificacao.match(/CONTAINSSTRING\s*\(/g)?.length ?? 0;
  if (classificacoes.length === 0 || classificacoes.length !== chamadas) {
    throw new Error(`ClassificacaoRelato: li ${classificacoes.length} regra(s) de ${chamadas} CONTAINSSTRING — o DAX tem forma que este gerador não conhece`);
  }
  if (!/VAR\s+Texto\s*=\s*'FIELD AGENDA'\[ClassificacaoRelato\]/.test(daxCategoria)) {
    throw new Error('CategoriaProdutividade mudou de forma (esperado VAR Texto = [ClassificacaoRelato]) — revise status-dia.ts');
  }
  const categorias = [...daxCategoria.matchAll(REGRA)].map((m) => ({ trecho: m[1]!, valor: m[2]! }));
  if (categorias.length !== (daxCategoria.match(/CONTAINSSTRING\s*\(/g)?.length ?? 0) || categorias.length === 0) {
    throw new Error('CategoriaProdutividade: forma que este gerador não conhece — revise status-dia.ts');
  }
  return classificacoes.map((c) => ({
    ...c,
    categoria: categorias.find((k) => c.classificacao.toLowerCase().includes(k.trecho.toLowerCase()))?.valor ?? null,
  }));
}

/** Literal de `ILIKE '%…%'`: aspas dobradas e `\ % _` escapados (o escape padrão do LIKE). */
function contem(coluna: string, trecho: string): string {
  const escapado = trecho.replace(/[\\%_]/g, (c) => `\\${c}`).replace(/'/g, "''");
  return `${coluna} ILIKE '%${escapado}%'`;
}

/**
 * `CategoriaProdutividade` como expressão SQL sobre o texto do relato.
 *
 * Com um pré-filtro quando todo trecho contém "PROD": sem ele, as 38 comparações de
 * texto em todo relato custaram 50 s em 30 dias; com ele, 4,9 s (22/10/2026). O
 * pré-filtro só tira relato que de todo jeito cairia em BLANK.
 */
export function categoriaDoRelatoSql(model: SemanticModel, coluna = 'r.description'): string {
  return casoDoRelato(model, coluna, (r) => r.categoria);
}

/**
 * `ClassificacaoRelato` como expressão SQL sobre o texto do relato: a classificação da
 * primeira regra que casa, ou NULL (o `BLANK()` do `SWITCH`). O mesmo pré-filtro da
 * categoria — texto sem "PROD" não casa regra nenhuma.
 */
export function classificacaoDoRelatoSql(model: SemanticModel, coluna = 'r.description'): string {
  return casoDoRelato(model, coluna, (r) => r.classificacao);
}

/** O `SWITCH(TRUE(), …)` das regras do relato em `CASE`, devolvendo `valorDa(regra)`. */
function casoDoRelato(model: SemanticModel, coluna: string, valorDa: (r: RegraDoRelato) => string | null): string {
  const t = model.table('FIELD AGENDA');
  const dax = (nome: string) => t?.columns.find((c) => c.name === nome)?.dax ?? '';
  const regras = regrasDoRelato(dax('ClassificacaoRelato'), dax('CategoriaProdutividade'));
  const valor = (v: string | null) => (v === null ? 'NULL' : `'${v.replace(/'/g, "''")}'`);
  // Com o texto normalizado, as regras comparam `n.t` — a normalização roda UMA vez por
  // relato, numa subconsulta escalar, e não uma vez por regra. O pré-filtro continua no
  // texto cru: "PROD" não tem espaço, então normalizar não muda quem passa nele.
  const normalizado = textoDoRelato(dax('ClassificacaoRelato')) === 'normalizado';
  const alvo = normalizado ? 'n.t' : coluna;
  const casos = regras.map((r) => `WHEN ${contem(alvo, r.trecho)} THEN ${valor(valorDa(r))}`).join('\n            ');
  const interno = normalizado
    ? `(SELECT CASE\n            ${casos}\n            ELSE NULL END FROM (SELECT ${textoNormalizadoSql(coluna)} AS t) n)`
    : `CASE\n            ${casos}\n            ELSE NULL END`;
  const preFiltro = regras.every((r) => r.trecho.toUpperCase().includes('PROD'));
  return preFiltro ? `CASE WHEN ${contem(coluna, 'PROD')} THEN (${interno}) END` : interno;
}

/**
 * O SQL de uma agregada do relato (`relatos-do-dia`, `valores-do-relato`), com os
 * marcadores gerados do modelo — a agregada usa os que declara.
 */
export function sqlRelatosDoDia(ctx: Pick<ContextoAoVivo, 'registry' | 'model'>, agregada: AgregadaAoVivo): string {
  return sqlDaAgregada(ctx.registry.get(agregada.base).sql ?? '', agregada, {
    categoria_do_relato: categoriaDoRelatoSql(ctx.model),
    classificacao_do_relato: classificacaoDoRelatoSql(ctx.model),
  });
}

/**
 * O SQL de `relatos-do-dia` sobre a JANELA INTEIRA da agenda — o que a spec
 * `relatos-do-dia.spec.yaml` guarda para o refresh (26/10/2026). Sem a agenda completa no
 * snapshot, o refresh congela o `Status Protocolo Dia` com estas contagens
 * (`statusProtocoloDiaAoVivo`). O período vira as fronteiras da própria janela: o começo
 * dela (o mesmo `CURRENT_DATE - 3 meses` da spec da agenda) e nenhum fim.
 *
 * A spec é uma CÓPIA deste texto, porque o refresh lê SQL de spec; `relatos-do-dia.test.ts`
 * trava as duas juntas — mudou a agenda, o DAX das regras ou a costura, o teste manda
 * regravar com `npm run gera:relatos-do-dia`. Vale igual para `valores-do-relato` (os
 * valores dos seletores de relato, passo 3).
 */
export function sqlRelatosDaJanela(ctx: Pick<ContextoAoVivo, 'registry' | 'model'>, agregada: AgregadaAoVivo): string {
  const sql = sqlRelatosDoDia(ctx, agregada);
  const vezes = (t: string) => sql.split(t).length - 1;
  if (vezes(':desde::date') !== 1 || vezes(':ate::date') !== 1) {
    throw new Error(`${agregada.nome}: esperava um :desde::date e um :ate::date na costura — revise sqlRelatosDaJanela`);
  }
  return sql.replace(':desde::date', "(CURRENT_DATE - INTERVAL '3 months')").replace(':ate::date', "'infinity'::date");
}

/**
 * `Status Protocolo Dia` para o CONGELADO do refresh sem a agenda completa (passo 2 do ao
 * vivo): as linhas de slot e de PROTOCOLOS GERAL como o carregador as entrega (chaves do
 * dataset) e as linhas do arquivo `relatos-do-dia`.
 */
export function statusProtocoloDiaDasContagens(
  agendaSlot: readonly Readonly<Record<string, Escalar>>[],
  linhasDosRelatos: readonly Readonly<Record<string, Escalar>>[],
  protocolosGeral: readonly Readonly<Record<string, Escalar>>[],
): Record<string, Escalar>[] {
  return statusProtocoloDiaAoVivo(agendaSlot, relatosDoDiaDasLinhas(linhasDosRelatos), protocolosGeral);
}

/**
 * Uma página que só carrega as fontes de `Status Protocolo Dia` (FIELD AGENDA e PROTOCOLOS
 * GERAL), para quem quer as linhas delas sem a calculada no plano. Sem a agenda completa,
 * carregar a Agendamento Field com `lerCalculadas: false` materializaria o corpo da
 * calculada pelo DAX, e ele lê `'FIELD AGENDA'[Relato]` — que a agenda de slot não tem.
 */
export function paginaDasFontesDoStatusDia(base: DashboardSpec): DashboardSpec {
  const campo = (entity: string, property: string) => ({ role: 'Values', kind: 'column', entity, property, name: null });
  return {
    ...base,
    id: 'fontes-do-status-protocolo-dia',
    name: 'fontes do Status Protocolo Dia',
    filters: [],
    filters_vazios: 0,
    visual_count: 1,
    visuals: [
      {
        id: 'fontes',
        type: 'tableEx',
        position: { x: 0, y: 0, width: 0, height: 0 },
        entities_used: ['FIELD AGENDA', 'PROTOCOLOS GERAL'],
        fields: [campo('FIELD AGENDA', 'Protocolo'), campo('PROTOCOLOS GERAL', 'N°PROTOCOLO')],
        filters: [],
        filters_vazios: 0,
      },
    ],
  };
}

/** As contagens como `buscaRelatosDoDia` as entrega, a partir das linhas da consulta (do banco ou do arquivo). */
export function relatosDoDiaDasLinhas(linhas: readonly Readonly<Record<string, Escalar>>[]): RelatoDoDia[] {
  return linhas.map((l) => {
    const dia = celula(l, 'Dia Relato');
    return {
      protocolo: String(celula(l, 'Protocolo')),
      dia: dia === null ? null : String(dia),
      improdutivo: celula(l, 'Improdutivo') === true,
      tecnico: celula(l, 'Tecnico') === true,
    };
  });
}

export async function buscaRelatosDoDia(
  ctx: ContextoAoVivo,
  agregada: AgregadaAoVivo,
  periodo: { readonly desde: string; readonly ate: string },
): Promise<RelatoDoDia[]> {
  const base = ctx.registry.get(agregada.base);
  const conector = ctx.connectors.get(base.datasource ?? '');
  if (!conector) throw new Error(`relatos-do-dia: sem conector para '${base.datasource}'`);
  const q: ResolvedQuery = { ...base, id: `${agregada.base}:${agregada.nome}`, sql: sqlRelatosDoDia(ctx, agregada) };
  const linhas = await conector.execute(q, { desde: periodo.desde, ate: periodo.ate });
  return relatosDoDiaDasLinhas(linhas as Record<string, Escalar>[]);
}

/**
 * `Status Protocolo Dia` a partir da agenda no grão de slot, das contagens dos relatos e
 * de PROTOCOLOS GERAL — pela função de `nativas.ts`, com entrada equivalente à do grão
 * relato (ver o topo deste arquivo).
 */
export function statusProtocoloDiaAoVivo(
  agendaSlot: readonly Readonly<Record<string, Escalar>>[],
  relatos: readonly RelatoDoDia[],
  protocolosGeral: readonly Readonly<Record<string, Escalar>>[],
): Record<string, Escalar>[] {
  const slots: Record<string, Escalar>[] = agendaSlot.map((l) => ({
    protocolo: celula(l, 'Protocolo'),
    'slot agenda': celula(l, 'Slot Agenda'),
    base: celula(l, 'Base'),
    turno: celula(l, 'Turno'),
    rankdataprotocolo: celula(l, 'RankDataProtocolo'),
    'tipo de protocolo': celula(l, 'Tipo de Protocolo'),
    'data relato': null,
    categoriaprodutividade: null,
    skill: null,
  }));
  const modelo = new Map<string, Record<string, Escalar>>();
  for (const s of slots) {
    const p = texto(s['protocolo'] ?? null);
    if (!modelo.has(p)) modelo.set(p, s);
  }
  const deRelato: Record<string, Escalar>[] = [];
  for (const r of relatos) {
    if (!r.improdutivo && !r.tecnico) continue;
    const m = modelo.get(r.protocolo);
    // Relato de protocolo sem slot carregado não tem grupo onde contar — no grão relato
    // ele também não teria, porque a linha dele É uma linha de slot.
    if (!m) continue;
    deRelato.push({
      ...m,
      'data relato': r.dia === null ? null : new Date(`${r.dia}T00:00:00Z`),
      categoriaprodutividade: r.improdutivo ? 'Improdutiva' : null,
      skill: r.tecnico ? 'skill' : null,
    });
  }
  const pg = protocolosGeral.map((l) => ({
    'n°protocolo': celula(l, 'N°PROTOCOLO'),
    'data instalação': celula(l, 'DATA INSTALAÇÃO'),
  }));
  return statusProtocoloDia([...slots, ...deRelato], pg);
}
