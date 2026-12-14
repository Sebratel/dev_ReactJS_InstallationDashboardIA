// Reescrita segura da lista de `incident_type_id` nas queries gerais do Voalle
// (`protocolos-geral`, `protocolos-tipo`, `protocolos-produtividade`) a partir da tabela
// `DB_InstallationDashboard.protocol_types`.
//
// Dois caminhos usam isto: o refresh (`materializa`, uma leitura por carga) e o ao vivo
// (`buscaAoVivo`, via `fonteDeTiposAtivos` montada em `contexto-ao-vivo.ts`). Sem o
// segundo, a Agendamento Field e as páginas do ano servidas do SRD seguiam com os 14
// chumbados enquanto o snapshot já trazia os tipos novos (11/12/2026).
//
// Regra de segurança para não corromper subconjuntos específicos (ex.: `troca-endereco`
// com apenas `'15', '1298', '1256'`, ou lista de equipes de manutenção em `reincidencia`):
//   - Só substitui cláusulas `IN (...)` cujo CONJUNTO de IDs é exatamente igual ao
//     conjunto padrão oficial dos 14 tipos gerais (`IDS_GERAIS_PADRAO`).
//   - Quando a lista ativa no MariaDB é idêntica aos 14 padrão, devolve o SQL original
//     byte a byte — preservando o `shaDoSql` do histórico congelado sem rebusca à toa.
//   - Quando um administrador adiciona ou desativa um tipo em Configurações, o SQL muda,
//     o `shaDoSql` muda automaticamente e o próximo refresh rebusca o histórico e o atual.

import mysql from 'mysql2/promise';

/** Os 14 IDs oficiais que aparecem chumbados nas queries gerais do catálogo. */
export const IDS_GERAIS_PADRAO: readonly number[] = [
  12, 15, 249, 268, 279, 1014, 1015, 1136, 1160, 1254, 1255, 1256, 1297, 1298,
];

const CHAVE_PADRAO = IDS_GERAIS_PADRAO.join(',');

/**
 * Os 11 tipos da ALOCAÇÃO DE PATRIMÔNIO (os 14 sem 268, 1160 e 1256): a lista de
 * `alocacao-patrimonio` e a da CTE `alocacao` da `protocolos-produtividade`. Delas sai a
 * data em que o equipamento saiu, que é a `DATA INSTALAÇÃO` da PROTOCOLOS GERAL e a
 * `DATA FINAL` da produtividade. Tipo novo fora delas nasce "Não Instalado" e some das
 * páginas de instalação (14/12/2026: 14 de 16 do PROJETO DEZEMBRO tinham alocação).
 *
 * Aqui a regra é só ACRESCENTAR os tipos novos (os ativos fora dos 14): desativar um dos
 * 14 tira ele da PROTOCOLOS GERAL, e a alocação dele deixa de casar com linha nenhuma.
 * Sem tipo novo, o SQL sai byte a byte igual. Medido em 14/12/2026: nenhuma solicitação
 * mistura tipo novo com tipo já listado, então acrescentar não muda linha que já existe.
 */
export const IDS_ALOCACAO_PADRAO: readonly number[] = [
  12, 15, 249, 279, 1014, 1015, 1136, 1254, 1255, 1297, 1298,
];

const CHAVE_ALOCACAO = IDS_ALOCACAO_PADRAO.join(',');

/** A lista da `alocacao-patrimonio` é uma cadeia de `or`, não `IN`: esta é a última volta dela. */
export const ANCORA_ALOCACAO_PATRIMONIO = "it.id = '1015')";

/** Queries do catálogo que recebem a lista dinâmica de tipos de protocolo. */
export const QUERIES_COM_TIPOS_DINAMICOS = new Set([
  'protocolos-geral',
  'protocolos-tipo',
  'protocolos-produtividade',
  'alocacao-patrimonio',
]);

/** Os ativos que não estão entre os 14 padrão — os cadastrados em Configurações. */
export function tiposNovos(idsAtivos: readonly number[]): number[] {
  return normalizaIdsProtocolo(idsAtivos).filter((id) => !IDS_GERAIS_PADRAO.includes(id));
}

const listaDeIds = (ids: readonly number[]): string => ids.map((id) => `'${id}'`).join(', ');

/**
 * O SQL de uma query de `QUERIES_COM_TIPOS_DINAMICOS` com a lista configurada; qualquer
 * outra volta intacta. É o que o refresh e o ao vivo chamam.
 */
export function aplicaTiposNaQuery(queryId: string, sql: string, idsAtivos: readonly number[]): string {
  if (!QUERIES_COM_TIPOS_DINAMICOS.has(queryId)) return sql;
  if (queryId === 'alocacao-patrimonio') return acrescentaTiposNovosNaAlocacao(sql, idsAtivos);
  return aplicaTiposProtocoloNoSql(sql, idsAtivos);
}

/**
 * Acrescenta os tipos novos ao fim da cadeia de `or` da `alocacao-patrimonio`. Âncora
 * ausente ou repetida devolve o SQL intacto — o teste da spec reprova nesse dia.
 */
export function acrescentaTiposNovosNaAlocacao(sql: string, idsAtivos: readonly number[]): string {
  const novos = tiposNovos(idsAtivos);
  if (novos.length === 0) return sql;
  if (sql.split(ANCORA_ALOCACAO_PATRIMONIO).length !== 2) return sql;
  return sql.replace(ANCORA_ALOCACAO_PATRIMONIO, () => `it.id = '1015' or it.id IN (${listaDeIds(novos)}))`);
}

/** Normaliza, deduplica e ordena IDs numéricos positivos. */
export function normalizaIdsProtocolo(ids: readonly number[]): number[] {
  const unicos = new Set<number>();
  for (const id of ids) {
    if (Number.isInteger(id) && id > 0) unicos.add(id);
  }
  return [...unicos].sort((primeiro, segundo) => primeiro - segundo);
}

const REGEX_IN_LITERAL = /\bIN\s*\(([\d',\s]+)\)/gi;

/**
 * Substitui cláusulas `IN (...)` que contenham exatamente os 14 IDs gerais padrão pelos
 * IDs ativos vindos de `DB_InstallationDashboard.protocol_types`, e acrescenta os tipos
 * novos às que contenham exatamente os 11 da alocação (`IDS_ALOCACAO_PADRAO`).
 *
 * Se `idsAtivos` estiver vazio ou for idêntico aos 14 padrão, devolve `sql` intacto.
 */
export function aplicaTiposProtocoloNoSql(sql: string, idsAtivos: readonly number[]): string {
  const ordenados = normalizaIdsProtocolo(idsAtivos);
  if (ordenados.length === 0) return sql;
  if (ordenados.join(',') === CHAVE_PADRAO) return sql;

  const listaGeral = listaDeIds(ordenados);
  const novos = tiposNovos(ordenados);
  const listaAlocacao = novos.length ? listaDeIds(normalizaIdsProtocolo([...IDS_ALOCACAO_PADRAO, ...novos])) : null;
  return sql.replace(REGEX_IN_LITERAL, (trecho, interno: string) => {
    const chave = normalizaIdsProtocolo(
      interno.split(',').map((parte) => Number.parseInt(parte.trim().replaceAll("'", ''), 10)),
    ).join(',');
    if (chave === CHAVE_PADRAO) return `IN (${listaGeral})`;
    if (chave === CHAVE_ALOCACAO && listaAlocacao) return `IN (${listaAlocacao})`;
    return trecho;
  });
}

export interface ConfigMariaTipos {
  host: string;
  port: number;
  database: string;
  user: string;
  password: string;
  ssl?: { rejectUnauthorized: boolean };
}

/**
 * Lê `incident_type_id` ativos de `DB_InstallationDashboard.protocol_types`.
 * Falha de rede ou tabela ausente não derruba o snapshot: devolve `null` para o chamador
 * seguir com o SQL padrão das specs e registrar aviso.
 */
export async function buscaTiposProtocoloAtivosMaria(
  cfg: ConfigMariaTipos,
  log: (msg: string) => void = console.error,
): Promise<number[] | null> {
  let conexao: mysql.Connection | null = null;
  try {
    conexao = await mysql.createConnection({
      host: cfg.host,
      port: cfg.port,
      database: cfg.database,
      user: cfg.user,
      password: cfg.password,
      ...(cfg.ssl ? { ssl: cfg.ssl } : {}),
      connectTimeout: 5_000,
    });
    const [rows] = await conexao.query(
      'SELECT incident_type_id FROM protocol_types WHERE active = 1 ORDER BY incident_type_id ASC',
    );
    const ids = normalizaIdsProtocolo(
      (rows as { incident_type_id: number | string }[]).map((linha) =>
        Number(linha.incident_type_id),
      ),
    );
    return ids.length > 0 ? ids : null;
  } catch (err) {
    log(
      `[tipos-protocolo] não consegui ler DB_InstallationDashboard.protocol_types ` +
        `(${(err as Error).message}) — seguindo com os 14 tipos padrão da spec.`,
    );
    return null;
  } finally {
    await conexao?.end().catch(() => {});
  }
}

/**
 * Os IDs ativos para um processo que vive muito (API, filho ao vivo): a leitura de
 * `buscar` vale `ttlMs` e, quando falha, a última lista boa continua valendo — perder o
 * MariaDB por um instante não pode fazer o ao vivo voltar aos 14 padrão no meio do dia.
 * Sem lista boa nenhuma, devolve `null` e quem chama segue com o SQL da spec.
 *
 * O refresh não usa isto: cada filho dele materializa uma query e morre, então lê a
 * tabela uma vez por carga (`buscaTiposProtocoloAtivosMaria` em `materializa`).
 */
export function fonteDeTiposAtivos(
  buscar: () => Promise<readonly number[] | null>,
  opcoes: { ttlMs?: number; agora?: () => number } = {},
): () => Promise<number[] | null> {
  const ttlMs = opcoes.ttlMs ?? 60_000;
  const agora = opcoes.agora ?? Date.now;
  let ultima: number[] | null = null;
  let lidaEm = Number.NEGATIVE_INFINITY;
  let emVoo: Promise<number[] | null> | null = null;
  return () => {
    if (agora() - lidaEm < ttlMs) return Promise.resolve(ultima);
    emVoo ??= (async () => {
      try {
        const lidos = normalizaIdsProtocolo((await buscar()) ?? []);
        if (lidos.length > 0) ultima = lidos;
      } catch {
        // A última lista boa continua valendo; o aviso fica com quem busca.
      } finally {
        lidaEm = agora();
        emVoo = null;
      }
      return ultima;
    })();
    return emVoo;
  };
}

export function configMariaTiposDoEnv(
  env: Record<string, string | undefined>,
): ConfigMariaTipos | null {
  const host = env.MARIA_HOST;
  const user = env.MARIA_USER;
  const password = env.MARIA_PASSWORD;
  if (!host || !user || !password) return null;
  return {
    host,
    port: Number(env.MARIA_PORT || 3306),
    database: env.ACESSO_DB_DATABASE || 'DB_InstallationDashboard',
    user,
    password,
    ...(env.MARIA_SSL === '1' || env.MARIA_SSL?.toLowerCase() === 'true'
      ? { ssl: { rejectUnauthorized: env.MARIA_SSL_REJECT_UNAUTHORIZED !== '0' } }
      : {}),
  };
}
