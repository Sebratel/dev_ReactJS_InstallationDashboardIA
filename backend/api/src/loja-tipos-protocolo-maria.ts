// Os tipos de protocolo do Voalle (`incident_types.id`) habilitados no dashboard e para
// scripts externos, persistidos em `DB_InstallationDashboard.protocol_types`.
//
// Antes, os 14 IDs ficavam chumbados nos SQLs do dashboard e em scripts externos: cada
// novo tipo de protocolo criado no Voalle exigia alterar código/SQL e reimplantar.
// Agora o administrador pesquisa os tipos direto no Voalle pela aba "Tipos de protocolo"
// em Configurações e ativa/desativa/remove com auditoria em `audit_logs`.
//
// Dado de negócio do Voalle continua estritamente somente leitura: a busca consulta
// `erp.incident_types` usando o pool read-only, e a única escrita é nesta tabela do
// `DB_InstallationDashboard`.

import mysql from 'mysql2/promise';
import type { PgPoolLike } from '../../packages/query-engine/src/connectors-sql.ts';
import { mensagemDeInfra } from './erro-de-infra.ts';

export interface TipoProtocoloSalvo {
  readonly id: number;
  readonly title: string;
  readonly active: boolean;
  /** ISO da última gravação. */
  readonly em: string;
  readonly por: string;
}

export interface TipoProtocoloVoalle {
  readonly id: number;
  readonly title: string;
  readonly active: boolean;
}

export class ErroDeTipoProtocolo extends Error {
  readonly status: number;

  constructor(status: number, mensagem: string) {
    super(mensagem);
    this.status = status;
    this.name = 'ErroDeTipoProtocolo';
  }
}

/**
 * Os 14 tipos oficiais de instalação/troca vigentes em 08/12/2026 (extraídos de
 * `protocolos-geral.spec.yaml` e confirmados contra `incident_types` do Voalle).
 * Usados como semente idempotente na criação da tabela e fallback seguro no refresh.
 */
export const TIPOS_PROTOCOLO_PADRAO: readonly { readonly id: number; readonly title: string }[] = [
  { id: 12, title: 'TEC - Instalação de Fibra' },
  { id: 15, title: 'TEC - Troca de Endereço' },
  { id: 249, title: 'TEC - Instalação de Rádio' },
  { id: 268, title: 'TEC - Migração com troca de Equipamento' },
  { id: 279, title: 'TEC - Instalação de Roteador Adicional' },
  { id: 1014, title: 'TEC - Instalação de Fibra – CORPORATIVO' },
  { id: 1015, title: 'TEC - Instalação de Radio – CORPORATIVO' },
  { id: 1136, title: 'TEC - Instalação de Fibra - Cortesia' },
  { id: 1160, title: 'TEC - Suporte de Retorno Prioritário' },
  { id: 1254, title: '#HR - TEC - Instalação de Fibra' },
  { id: 1255, title: '#HR - TEC - Instalação de Fibra' },
  { id: 1256, title: '#HR - TEC - Troca de Endereço' },
  { id: 1297, title: 'TEC-CORP-ATIVACAO' },
  { id: 1298, title: 'TEC-CORP-TROCA-ENDERECO' },
];

export const IDS_PROTOCOLO_PADRAO: readonly number[] = TIPOS_PROTOCOLO_PADRAO.map((tipo) => tipo.id);

export const DDL_DOS_TIPOS_PROTOCOLO = `CREATE TABLE IF NOT EXISTS protocol_types (
  incident_type_id INT          NOT NULL PRIMARY KEY,
  title            VARCHAR(255) NOT NULL,
  active           TINYINT(1)   NOT NULL DEFAULT 1,
  updated_at       DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  updated_by       VARCHAR(254) NOT NULL,
  KEY by_active (active, title)
) ENGINE = InnoDB`;

const escapaSql = (texto: string): string => texto.replaceAll("'", "''");

/** Semente idempotente dos 14 tipos oficiais (não sobrescreve edições posteriores). */
export const SEMENTE_TIPOS_PROTOCOLO =
  'INSERT IGNORE INTO protocol_types (incident_type_id, title, active, updated_by) VALUES ' +
  TIPOS_PROTOCOLO_PADRAO.map(
    (item) => `(${item.id}, '${escapaSql(item.title)}', 1, 'migration-002')`,
  ).join(', ');

export interface LojaDeTiposProtocolo {
  /** Todos os tipos cadastrados (ativos e inativos), ativos primeiro. */
  le(): Promise<TipoProtocoloSalvo[]>;
  /** Apenas os IDs ativos, ordenados crescentemente (para SQLs e scripts). */
  idsAtivos(): Promise<number[]>;
  /** Inclui ou reativa um tipo de protocolo pelo ID oficial do Voalle. */
  adiciona(id: unknown, title: unknown, porQuem: string): Promise<TipoProtocoloSalvo[]>;
  /** Ativa ou desativa um tipo já cadastrado (nunca permite deixar 0 ativos). */
  alternaAtivo(id: unknown, active: unknown, porQuem: string): Promise<TipoProtocoloSalvo[]>;
  /** Remove um tipo cadastrado (nunca permite remover o último tipo ativo). */
  remove(id: unknown, porQuem: string): Promise<TipoProtocoloSalvo[]>;
}

export interface CatalogoTiposVoalle {
  /** Lista os tipos de protocolo existentes no Voalle (cache curto em memória). */
  lista(forcar?: boolean): Promise<{ itens: TipoProtocoloVoalle[]; atualizadoEm: string }>;
}

function extraiInteiroPositivo(id: unknown): number {
  if (typeof id === 'number') return id;
  if (typeof id === 'string' && /^\d+$/.test(id.trim())) {
    return Number.parseInt(id.trim(), 10);
  }
  return Number.NaN;
}

/** Valida o ID numérico positivo do `incident_types` do Voalle. */
export function validaIdProtocolo(id: unknown): number {
  const numero = extraiInteiroPositivo(id);
  if (!Number.isInteger(numero) || numero <= 0 || numero > 2_147_483_647) {
    throw new ErroDeTipoProtocolo(400, 'Informe um ID numérico válido de tipo de protocolo do Voalle.');
  }
  return numero;
}

/** Valida o nome/título do tipo de protocolo (1..255 caracteres). */
export function validaTituloProtocolo(title: unknown): string {
  if (typeof title !== 'string') {
    throw new ErroDeTipoProtocolo(400, 'Informe o nome do tipo de protocolo.');
  }
  const limpo = title.trim().replace(/\s+/g, ' ');
  if (limpo.length === 0 || limpo.length > 255) {
    throw new ErroDeTipoProtocolo(400, 'O nome do tipo de protocolo deve ter entre 1 e 255 caracteres.');
  }
  return limpo;
}

export function validaTipoProtocolo(
  id: unknown,
  title: unknown,
): { id: number; title: string } {
  return {
    id: validaIdProtocolo(id),
    title: validaTituloProtocolo(title),
  };
}

export function lojaDeTiposProtocoloMaria(pool: mysql.Pool): LojaDeTiposProtocolo {
  const leTudo = async (conexao: mysql.PoolConnection | mysql.Pool): Promise<TipoProtocoloSalvo[]> => {
    const [resultado] = await conexao.query(
      'SELECT incident_type_id, title, active, updated_at, updated_by ' +
      'FROM protocol_types ORDER BY active DESC, title ASC, incident_type_id ASC',
    );
    return (resultado as Record<string, unknown>[]).map((linha) => ({
      id: Number(linha.incident_type_id),
      title: String(linha.title),
      active: Boolean(Number(linha.active)),
      em: new Date(linha.updated_at as string).toISOString(),
      por: String(linha.updated_by),
    }));
  };

  return {
    async le(): Promise<TipoProtocoloSalvo[]> {
      try {
        return await leTudo(pool);
      } catch (err) {
        throw new ErroDeTipoProtocolo(
          503,
          mensagemDeInfra('Não foi possível ler os tipos de protocolo agora.', err, 'tipos-protocolo'),
        );
      }
    },

    async idsAtivos(): Promise<number[]> {
      try {
        const [resultado] = await pool.query(
          'SELECT incident_type_id FROM protocol_types WHERE active = 1 ORDER BY incident_type_id ASC',
        );
        return (resultado as { incident_type_id: number | string }[]).map((linha) =>
          Number(linha.incident_type_id),
        );
      } catch (err) {
        throw new ErroDeTipoProtocolo(
          503,
          mensagemDeInfra('Não foi possível ler os tipos de protocolo ativos.', err, 'tipos-protocolo'),
        );
      }
    },

    async adiciona(id: unknown, title: unknown, porQuem: string): Promise<TipoProtocoloSalvo[]> {
      const alvo = validaTipoProtocolo(id, title);
      const conexao = await pool.getConnection().catch((err: Error) => {
        throw new ErroDeTipoProtocolo(503, mensagemDeInfra('Banco de tipos de protocolo indisponível.', err, 'tipos-protocolo'));
      });
      try {
        await conexao.beginTransaction();
        const [resultado] = await conexao.query(
          'SELECT incident_type_id, title, active FROM protocol_types WHERE incident_type_id = ? FOR UPDATE',
          [alvo.id],
        );
        const existente = (resultado as { incident_type_id: number; title: string; active: number }[])[0];
        if (existente && Boolean(Number(existente.active)) && existente.title === alvo.title) {
          await conexao.rollback();
          return await leTudo(conexao);
        }
        await conexao.query(
          'INSERT INTO protocol_types (incident_type_id, title, active, updated_by) VALUES (?, ?, 1, ?) ' +
          'ON DUPLICATE KEY UPDATE title = VALUES(title), active = 1, updated_by = VALUES(updated_by)',
          [alvo.id, alvo.title, porQuem],
        );
        await conexao.query(
          'INSERT INTO audit_logs (actor_email, action, target, before_value, after_value) VALUES (?, ?, ?, ?, ?)',
          [
            porQuem,
            'tipo_protocolo_alterado',
            `protocol_type:${alvo.id}`,
            existente
              ? JSON.stringify({ id: alvo.id, title: existente.title, active: Boolean(Number(existente.active)) })
              : null,
            JSON.stringify({ id: alvo.id, title: alvo.title, active: true }),
          ],
        );
        await conexao.commit();
        return await leTudo(conexao);
      } catch (err) {
        await conexao.rollback().catch(() => { });
        if (err instanceof ErroDeTipoProtocolo) throw err;
        throw new ErroDeTipoProtocolo(503, mensagemDeInfra('Não foi possível salvar o tipo de protocolo.', err, 'tipos-protocolo'));
      } finally {
        conexao.release();
      }
    },

    async alternaAtivo(id: unknown, active: unknown, porQuem: string): Promise<TipoProtocoloSalvo[]> {
      const alvoId = validaIdProtocolo(id);
      if (typeof active !== 'boolean') {
        throw new ErroDeTipoProtocolo(400, 'Informe "active" como booleano (true ou false).');
      }
      const conexao = await pool.getConnection().catch((err: Error) => {
        throw new ErroDeTipoProtocolo(503, mensagemDeInfra('Banco de tipos de protocolo indisponível.', err, 'tipos-protocolo'));
      });
      try {
        await conexao.beginTransaction();
        const [resultado] = await conexao.query(
          'SELECT incident_type_id, title, active FROM protocol_types WHERE incident_type_id = ? FOR UPDATE',
          [alvoId],
        );
        const existente = (resultado as { incident_type_id: number; title: string; active: number }[])[0];
        if (!existente) {
          throw new ErroDeTipoProtocolo(404, `Tipo de protocolo #${alvoId} não encontrado na lista.`);
        }
        const eraAtivo = Boolean(Number(existente.active));
        if (eraAtivo === active) {
          await conexao.rollback();
          return await leTudo(conexao);
        }
        if (!active) {
          const [cnt] = await conexao.query(
            'SELECT COUNT(*) AS ativos FROM protocol_types WHERE active = 1',
          );
          const totalAtivos = Number((cnt as { ativos: number }[])[0]?.ativos ?? 0);
          if (totalAtivos <= 1) {
            throw new ErroDeTipoProtocolo(
              400,
              'Mantenha pelo menos 1 tipo de protocolo ativo para o dashboard não ficar sem dados.',
            );
          }
        }
        await conexao.query(
          'UPDATE protocol_types SET active = ?, updated_by = ? WHERE incident_type_id = ?',
          [active ? 1 : 0, porQuem, alvoId],
        );
        await conexao.query(
          'INSERT INTO audit_logs (actor_email, action, target, before_value, after_value) VALUES (?, ?, ?, ?, ?)',
          [
            porQuem,
            'tipo_protocolo_alterado',
            `protocol_type:${alvoId}`,
            JSON.stringify({ id: alvoId, title: existente.title, active: eraAtivo }),
            JSON.stringify({ id: alvoId, title: existente.title, active }),
          ],
        );
        await conexao.commit();
        return await leTudo(conexao);
      } catch (err) {
        await conexao.rollback().catch(() => { });
        if (err instanceof ErroDeTipoProtocolo) throw err;
        throw new ErroDeTipoProtocolo(
          503,
          mensagemDeInfra('Não foi possível atualizar o tipo de protocolo.', err, 'tipos-protocolo'),
        );
      } finally {
        conexao.release();
      }
    },

    async remove(id: unknown, porQuem: string): Promise<TipoProtocoloSalvo[]> {
      const alvoId = validaIdProtocolo(id);
      const conexao = await pool.getConnection().catch((err: Error) => {
        throw new ErroDeTipoProtocolo(503, mensagemDeInfra('Banco de tipos de protocolo indisponível.', err, 'tipos-protocolo'));
      });
      try {
        await conexao.beginTransaction();
        const [resultado] = await conexao.query(
          'SELECT incident_type_id, title, active FROM protocol_types WHERE incident_type_id = ? FOR UPDATE',
          [alvoId],
        );
        const existente = (resultado as { incident_type_id: number; title: string; active: number }[])[0];
        if (!existente) {
          throw new ErroDeTipoProtocolo(404, `Tipo de protocolo #${alvoId} não encontrado na lista.`);
        }
        const eraAtivo = Boolean(Number(existente.active));
        if (eraAtivo) {
          const [cnt] = await conexao.query(
            'SELECT COUNT(*) AS ativos FROM protocol_types WHERE active = 1',
          );
          const totalAtivos = Number((cnt as { ativos: number }[])[0]?.ativos ?? 0);
          if (totalAtivos <= 1) {
            throw new ErroDeTipoProtocolo(
              400,
              'Não é possível remover o único tipo de protocolo ativo.',
            );
          }
        }
        await conexao.query('DELETE FROM protocol_types WHERE incident_type_id = ?', [alvoId]);
        await conexao.query(
          'INSERT INTO audit_logs (actor_email, action, target, before_value, after_value) VALUES (?, ?, ?, ?, ?)',
          [
            porQuem,
            'tipo_protocolo_alterado',
            `protocol_type:${alvoId}`,
            JSON.stringify({ id: alvoId, title: existente.title, active: eraAtivo }),
            null,
          ],
        );
        await conexao.commit();
        return await leTudo(conexao);
      } catch (err) {
        await conexao.rollback().catch(() => { });
        if (err instanceof ErroDeTipoProtocolo) throw err;
        throw new ErroDeTipoProtocolo(
          503,
          mensagemDeInfra('Não foi possível remover o tipo de protocolo.', err, 'tipos-protocolo'),
        );
      } finally {
        conexao.release();
      }
    },
  };
}

const TTL_CATALOGO_VOALLE_MS = 5 * 60_000;

/**
 * Catálogo dos tipos de protocolo existentes no Voalle (`incident_types`), somente
 * leitura, com cache curto em memória (5 min) e single-flight para evitar múltiplas
 * consultas simultâneas enquanto o administrador pesquisa na lista suspensa.
 */
export function criaCatalogoTiposVoalle(
  criaPool: () => Promise<PgPoolLike>,
  ttlMs: number = TTL_CATALOGO_VOALLE_MS,
): CatalogoTiposVoalle {
  let poolPromessa: Promise<PgPoolLike> | null = null;
  let cache: { itens: TipoProtocoloVoalle[]; atualizadoEm: string; expiraEm: number } | null = null;
  let emVoo: Promise<{ itens: TipoProtocoloVoalle[]; atualizadoEm: string }> | null = null;

  const busca = async (): Promise<{ itens: TipoProtocoloVoalle[]; atualizadoEm: string }> => {
    try {
      poolPromessa ??= criaPool();
      const pool = await poolPromessa;
      const res = await pool.query({
        text:
          'SELECT id::int AS id, TRIM(title) AS title, COALESCE(active, true) AS active ' +
          'FROM incident_types ' +
          "WHERE COALESCE(deleted, false) = false AND title IS NOT NULL AND TRIM(title) <> '' " +
          'ORDER BY TRIM(title) ASC, id ASC',
      });
      const itens: TipoProtocoloVoalle[] = (res.rows as Record<string, unknown>[]).map((row) => ({
        id: Number(row.id),
        title: String(row.title),
        active: Boolean(row.active),
      }));
      const atualizadoEm = new Date().toISOString();
      cache = { itens, atualizadoEm, expiraEm: Date.now() + ttlMs };
      return { itens, atualizadoEm };
    } catch (err) {
      poolPromessa = null;
      throw new ErroDeTipoProtocolo(
        503,
        mensagemDeInfra('Não foi possível consultar os tipos de protocolo no Voalle.', err, 'tipos-protocolo'),
      );
    }
  };

  return {
    async lista(forcar = false): Promise<{ itens: TipoProtocoloVoalle[]; atualizadoEm: string }> {
      if (!forcar && cache && Date.now() < cache.expiraEm) {
        return { itens: cache.itens, atualizadoEm: cache.atualizadoEm };
      }
      if (!emVoo) {
        emVoo = busca().finally(() => {
          emVoo = null;
        });
      }
      return await emVoo;
    },
  };
}
