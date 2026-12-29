// Tabela pronta do Data Hub — a fonte do REFRESH para as queries pesadas.
//
// **Por que existe.** `protocolos-geral` e `protocolos-produtividade` eram montadas
// aqui, em memória: SQL de 20+ junções, passos de M e colunas DAX sobre ~100 mil
// linhas. O filho do refresh passava de 1 GB para gravar 5–9 MB, e era ele que o
// kernel matava (SIGKILL, 27/12/2026). O Data Hub (DuckDB, fora deste processo)
// passou a calcular a tabela inteira; o refresh só baixa, confere e grava.
//
// **Só o refresh muda.** A fonte ao vivo da API (`ao-vivo.yaml`) continua com o SQL
// e o M da spec, em recortes pequenos no Voalle — por isso o catálogo é um arquivo
// próprio (`datahub.yaml`) e não um `datasource` novo na spec.
//
// **As travas — é por elas que este caminho não repete agosto/2026**, quando o
// Data Hub parou em julho e a dash mostrou dado velho sem ninguém ver:
//   1. download completo: as páginas somam exatamente o `total` anunciado;
//   2. as colunas declaradas estão todas lá;
//   3. `_ATUALIZADO_EM` (hora da materialização no Data Hub) mais novo que o teto;
//   4. número de linhas dentro da variação aceita contra o snapshot anterior
//      (exceto na virada do ano: as queries recortam por ano corrente).
// Qualquer falha lança `DataHubError`: o arquivo anterior fica, e a falha aparece
// no refresh e na saúde das fontes da capa — nunca um arquivo pela metade.

import fs from 'node:fs';
import { parse as parseYaml } from 'yaml';
import type { Escalar } from './formato.ts';
import { erroDeBaseDataHub, normalizaBaseDataHub } from '../../query-engine/src/config.ts';

/** Tipo de cada coluna NO SNAPSHOT — o mesmo que a camada M produzia antes. */
export type TipoDataHub = 'texto' | 'numero' | 'data' | 'data_hora' | 'hora' | 'hora_texto';

const TIPOS: ReadonlySet<string> = new Set(['texto', 'numero', 'data', 'data_hora', 'hora', 'hora_texto']);

export interface ColunaDataHub {
  /** Nome como o conjunto do Data Hub entrega (o alias do SQL). */
  readonly nome: string;
  readonly tipo: TipoDataHub;
}

export interface ConsultaDataHub {
  readonly query: string;
  /** Slug do conjunto calculado no Data Hub. */
  readonly conjunto: string;
  /** Idade máxima de `_ATUALIZADO_EM`, em minutos. */
  readonly idadeMaximaMin: number;
  /** Variação máxima de linhas contra o snapshot anterior (0,10 = 10%). */
  readonly variacaoMaxima: number;
  readonly colunas: readonly ColunaDataHub[];
}

export interface CatalogoDataHub {
  readonly ligado: boolean;
  readonly consultas: ReadonlyMap<string, ConsultaDataHub>;
}

/** Falha da fonte Data Hub. O refresh mantém o arquivo anterior. */
export class DataHubError extends Error {}

/** Coluna de controle que todo conjunto entrega; não vai para o snapshot. */
export const COLUNA_ATUALIZADO_EM = '_ATUALIZADO_EM';

const normal = (nome: string): string => nome.trim().toLowerCase();

/**
 * Lê `backend/specs/_catalog/datahub.yaml`. Sem o arquivo, ou com `ligado: false`, ou
 * com `DATAHUB_REFRESH=desligado` no ambiente, nada muda: as queries voltam ao SQL e
 * ao M de sempre. É a chave de volta — não precisa de deploy de código.
 */
export function leCatalogoDataHub(
  arquivo: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
): CatalogoDataHub {
  if (!fs.existsSync(arquivo)) return { ligado: false, consultas: new Map() };
  const doc = (parseYaml(fs.readFileSync(arquivo, 'utf8')) ?? {}) as {
    formato?: number;
    ligado?: boolean;
    consultas?: Record<
      string,
      { conjunto?: string; idade_maxima_min?: number; variacao_maxima?: number; colunas?: { nome?: string; tipo?: string }[] }
    >;
  };
  if (doc.formato !== 1) throw new DataHubError(`${arquivo}: formato ${doc.formato} não suportado (esperado 1).`);

  const consultas = new Map<string, ConsultaDataHub>();
  for (const [query, c] of Object.entries(doc.consultas ?? {})) {
    const onde = `${arquivo}: ${query}`;
    if (!c.conjunto) throw new DataHubError(`${onde}: falta 'conjunto'.`);
    const idadeMaximaMin = c.idade_maxima_min ?? 120;
    const variacaoMaxima = c.variacao_maxima ?? 0.1;
    if (!(idadeMaximaMin > 0)) throw new DataHubError(`${onde}: 'idade_maxima_min' deve ser positivo.`);
    if (!(variacaoMaxima > 0)) throw new DataHubError(`${onde}: 'variacao_maxima' deve ser positiva.`);
    const colunas: ColunaDataHub[] = [];
    const vistas = new Set<string>();
    for (const col of c.colunas ?? []) {
      if (!col.nome || !col.tipo || !TIPOS.has(col.tipo)) {
        throw new DataHubError(`${onde}: coluna inválida ${JSON.stringify(col)} (tipos: ${[...TIPOS].join(', ')}).`);
      }
      // Duas colunas que só diferem em caixa viram a mesma chave no modelo.
      if (vistas.has(normal(col.nome))) throw new DataHubError(`${onde}: coluna repetida '${col.nome}'.`);
      vistas.add(normal(col.nome));
      colunas.push({ nome: col.nome, tipo: col.tipo as TipoDataHub });
    }
    if (colunas.length === 0) throw new DataHubError(`${onde}: nenhuma coluna declarada.`);
    consultas.set(query, { query, conjunto: c.conjunto, idadeMaximaMin, variacaoMaxima, colunas });
  }
  const desligadoNoAmbiente = (env.DATAHUB_REFRESH ?? '').trim().toLowerCase() === 'desligado';
  return { ligado: doc.ligado !== false && !desligadoNoAmbiente, consultas };
}

export interface BaixaOptions {
  /** Ex.: `https://data-hub.sebratel.net.br/api/public/v1`. */
  readonly baseUrl: string;
  /** Token de integração (cabeçalho `X-Api-Token`; na URL o Data Hub recusa). */
  readonly token: string;
  /** Linhas por página. O Data Hub aceita até 100 mil; menos página = menos pico. */
  readonly tamanhoPagina?: number;
  readonly timeoutMs?: number;
  readonly fetchImpl?: typeof fetch;
}

/**
 * Baixa o conjunto inteiro pela API pública (`/datasets/:slug/rows`), página a página.
 * Confere que o `total` não mudou no meio e que as páginas somam exatamente ele —
 * um conjunto rematerializado durante o download devolveria metade de cada versão.
 */
export async function baixaConjunto(conjunto: string, opts: BaixaOptions): Promise<Record<string, unknown>[]> {
  const linhas: Record<string, unknown>[] = [];
  await baixaPorPagina(conjunto, opts, (pagina) => {
    for (const r of pagina) linhas.push(r);
  });
  return linhas;
}

/**
 * Como `baixaConjunto`, mas entrega cada página a `aoReceber` e não guarda nada: quem
 * converte página a página nunca tem a tabela crua inteira viva — é o que faz a carga
 * de 100 mil linhas caber num heap pequeno. Devolve o total baixado.
 */
export async function baixaPorPagina(
  conjunto: string,
  opts: BaixaOptions,
  aoReceber: (pagina: Record<string, unknown>[]) => void,
): Promise<number> {
  if (!opts.token) throw new DataHubError('Data Hub: DATAHUB_TOKEN ausente no ambiente do refresh.');
  const tamanho = Math.min(Math.max(1, opts.tamanhoPagina ?? 10_000), 100_000);
  const timeoutMs = opts.timeoutMs ?? 120_000;
  const buscar = opts.fetchImpl ?? fetch;
  // Normaliza aqui também (e não só em loadConfig): quem chama com o valor cru da stack recebe
  // o mesmo endereço. Valor que não vira URL é erro de configuração, dito com o nome da variável.
  const base = normalizaBaseDataHub(opts.baseUrl);
  const erroDeBase = erroDeBaseDataHub(base);
  if (erroDeBase) throw new DataHubError(`Data Hub: ${erroDeBase}`);

  let recebidas = 0;
  let total: number | null = null;
  for (let offset = 0; total === null || offset < total; ) {
    const url = `${base}/datasets/${encodeURIComponent(conjunto)}/rows?format=json&limit=${tamanho}&offset=${offset}`;
    let resp: Response;
    try {
      resp = await buscar(url, {
        method: 'GET',
        headers: { 'X-Api-Token': opts.token, accept: 'application/json' },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      const porTempo = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
      throw new DataHubError(
        `Data Hub: falha ao baixar '${conjunto}' (offset ${offset}) — ${porTempo ? `passou de ${timeoutMs} ms` : String(err)}.`,
        { cause: err },
      );
    }
    if (!resp.ok) {
      // A mensagem do Data Hub é útil ("token sem acesso", "ainda não sincronizado") e
      // não traz dado: entra, cortada.
      let detalhe = '';
      try {
        detalhe = String(((await resp.json()) as { error?: unknown }).error ?? '')
          .slice(0, 200)
          .replace(/[.\s]+$/, '');
      } catch {
        // corpo que não é JSON: fica só o status
      }
      throw new DataHubError(`Data Hub: '${conjunto}' respondeu ${resp.status}${detalhe ? ` — ${detalhe}` : ''}.`);
    }
    const corpo = (await resp.json()) as { total?: unknown; rows?: unknown };
    if (typeof corpo.total !== 'number' || !Array.isArray(corpo.rows)) {
      throw new DataHubError(`Data Hub: resposta de '${conjunto}' fora do formato { total, rows }.`);
    }
    if (total !== null && corpo.total !== total) {
      throw new DataHubError(
        `Data Hub: '${conjunto}' mudou durante o download (${total} → ${corpo.total} linhas). ` +
          'Provável rematerialização no meio; a próxima volta do refresh tenta de novo.',
      );
    }
    total = corpo.total;
    if (corpo.rows.length === 0) break;
    const n = corpo.rows.length;
    aoReceber(corpo.rows as Record<string, unknown>[]);
    recebidas += n;
    offset += n;
  }
  if (recebidas !== total) {
    throw new DataHubError(`Data Hub: download incompleto de '${conjunto}' (${recebidas} de ${total} linhas).`);
  }
  return recebidas;
}

const RE_DATA = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?)?(?:Z|[+-]00(?::?00)?)?$/;
const RE_HORA = /^(\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?$/;
const ms3 = (frac: string | undefined): number => (frac ? Number(frac.slice(0, 3).padEnd(3, '0')) : 0);

/**
 * Hora de São Paulo (texto sem fuso, como o DuckDB devolve) → instante. O Brasil não
 * tem horário de verão desde 2019, então o deslocamento é fixo.
 */
export function instanteDeSaoPaulo(v: unknown): Date | null {
  if (typeof v !== 'string') return null;
  const m = RE_DATA.exec(v.trim());
  if (!m) return null;
  return new Date(Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +(m[4] ?? 0) + 3, +(m[5] ?? 0), +(m[6] ?? 0), ms3(m[7])));
}

/** Um valor do Data Hub no tipo que o snapshot tinha. Valor que não cabe é erro, não nulo. */
export function converteValor(v: unknown, tipo: TipoDataHub, coluna: string): Escalar {
  if (v === null || v === undefined) return null;
  const falha = (): never => {
    throw new DataHubError(`Data Hub: coluna '${coluna}' (${tipo}) recebeu valor fora do formato.`);
  };
  switch (tipo) {
    case 'texto':
      return typeof v === 'string' ? v : String(v);
    case 'numero': {
      const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : Number.NaN;
      return Number.isFinite(n) ? n : falha();
    }
    case 'data':
    case 'data_hora': {
      // Sem fuso = UTC literal, a mesma leitura que o connector do Postgres faz
      // (`parseSemFuso`): a data 2026-01-06 é a meia-noite UTC desse dia.
      const m = typeof v === 'string' ? RE_DATA.exec(v.trim()) : null;
      if (!m) return falha();
      return tipo === 'data'
        ? new Date(Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!))
        : new Date(Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +(m[4] ?? 0), +(m[5] ?? 0), +(m[6] ?? 0), ms3(m[7])));
    }
    case 'hora': {
      // Convenção do Power BI (value.ts, `toDatasetRows`): hora é Date sobre 1899-12-30.
      const s = typeof v === 'string' ? v.trim() : '';
      const h = RE_HORA.exec(s) ?? RE_HORA.exec(s.slice(11));
      if (!h) return falha();
      return new Date(Date.UTC(1899, 11, 30, +h[1]!, +h[2]!, +h[3]!, ms3(h[4])));
    }
    case 'hora_texto': {
      // Hora que a camada M guardava como TEXTO (::time do Postgres): o formato do
      // Postgres, microssegundos sem zero à direita (11:20:45.63685), seja qual for o
      // número de casas que o DuckDB devolva.
      const s = typeof v === 'string' ? v.trim() : '';
      const h = RE_HORA.exec(s) ?? RE_HORA.exec(s.slice(11));
      if (!h) return falha();
      const micro = (h[4] ?? '').slice(0, 6).padEnd(6, '0').replace(/0+$/, '');
      return `${h[1]}:${h[2]}:${h[3]}${micro ? '.' + micro : ''}`;
    }
  }
}

export interface Convertidas {
  /** Linhas com chave normalizada (`trim().toLowerCase()`), como `toDatasetRows` deixa. */
  linhas: Record<string, Escalar>[];
  atualizadoEm: Date;
}

export interface ConversorDataHub {
  /** Confere (na primeira página) e converte uma página; a página crua pode ser descartada. */
  pagina(brutas: readonly Record<string, unknown>[]): void;
  /** As linhas convertidas. Lança se nada chegou. */
  fim(): Convertidas;
}

/**
 * Conversor página a página. Na PRIMEIRA página confere as colunas e a idade
 * (`_ATUALIZADO_EM`); se a fonte está errada, nem baixa o resto.
 */
export function criaConversor(
  consulta: ConsultaDataHub,
  agora: Date,
  /**
   * Chave de cada coluna declarada NA LINHA FINAL (mesma ordem de `consulta.colunas`);
   * `null` descarta a coluna. Padrão: o nome normalizado. Criar a linha já com as chaves
   * finais evita acrescentar propriedades depois em 100 mil objetos — o que custa memória.
   */
  chavesFinais?: readonly (string | null)[],
): ConversorDataHub {
  const chaves = chavesFinais ? [...chavesFinais] : consulta.colunas.map((c) => normal(c.nome));
  if (chaves.length !== consulta.colunas.length) {
    throw new DataHubError(`Data Hub: '${consulta.query}': chaves finais não batem com as colunas declaradas.`);
  }
  const vistos = consulta.colunas.map(() => new Map<string, Escalar>());
  const linhas: Record<string, Escalar>[] = [];
  let atualizadoEm: Date | null = null;
  return {
    pagina(brutas) {
      if (brutas.length === 0) return;
      if (atualizadoEm === null) {
        const primeira = brutas[0]!;
        const faltam = consulta.colunas.filter((c) => !(c.nome in primeira)).map((c) => c.nome);
        if (faltam.length) {
          throw new DataHubError(`Data Hub: '${consulta.conjunto}' sem as colunas ${faltam.join(', ')}.`);
        }
        const quando = instanteDeSaoPaulo(primeira[COLUNA_ATUALIZADO_EM]);
        if (!quando) throw new DataHubError(`Data Hub: '${consulta.conjunto}' sem ${COLUNA_ATUALIZADO_EM} legível.`);
        const idadeMin = (agora.getTime() - quando.getTime()) / 60_000;
        if (idadeMin > consulta.idadeMaximaMin) {
          throw new DataHubError(
            `Data Hub: '${consulta.conjunto}' está velho — materializado há ${Math.round(idadeMin)} min ` +
              `(teto ${consulta.idadeMaximaMin} min). Mantido o snapshot anterior.`,
          );
        }
        atualizadoEm = quando;
      }
      for (const b of brutas) {
        const out: Record<string, Escalar> = {};
        for (let k = 0; k < chaves.length; k++) {
          if (chaves[k] === null) continue;
          const c = consulta.colunas[k]!;
          const bruto = b[c.nome];
          // Um valor distinto vira UM objeto, reaproveitado em todas as linhas que o
          // têm ("Sem Informação", a mesma data em mil protocolos). O JSON entrega cada
          // célula como um objeto novo; sem isto a tabela pesa várias vezes o necessário.
          if (typeof bruto === 'string') {
            const cache = vistos[k]!;
            let v = cache.get(bruto);
            if (v === undefined) {
              v = converteValor(bruto, c.tipo, c.nome);
              cache.set(bruto, v);
            }
            out[chaves[k]!] = v;
          } else {
            out[chaves[k]!] = converteValor(bruto, c.tipo, c.nome);
          }
        }
        linhas.push(out);
      }
    },
    fim() {
      if (atualizadoEm === null || linhas.length === 0) {
        throw new DataHubError(`Data Hub: '${consulta.conjunto}' veio vazio.`);
      }
      return { linhas, atualizadoEm };
    },
  };
}

/**
 * As colunas do arquivo, na MESMA regra do materializador de sempre:
 *   - físicas (o que a camada M entregava): nome normalizado, na ordem do catálogo;
 *   - calculadas que o materializador gravava (`exibicao`: as que dependem só da
 *     própria tabela): nome de exibição, na ordem do modelo, já preenchidas pelo Data Hub;
 *   - calculadas que citam outra tabela: descartadas, porque o caminho de sempre também
 *     não as gravava (a API as calcula ao carregar).
 */
export function planoDeColunas(
  consulta: ConsultaDataHub,
  calculadas: ReadonlySet<string>,
  exibicao: ReadonlyMap<string, string>,
): { chavesFinais: (string | null)[]; colunas: string[] } {
  const chavesFinais = consulta.colunas.map((c) => {
    const k = normal(c.nome);
    return exibicao.get(k) ?? (calculadas.has(k) ? null : k);
  });
  const naoEntregues = [...exibicao.values()].filter((nome) => !chavesFinais.includes(nome));
  if (naoEntregues.length) {
    throw new DataHubError(`Data Hub: '${consulta.conjunto}' não declara as calculadas ${naoEntregues.join(', ')}.`);
  }
  const fisicas = chavesFinais.filter((k, i): k is string => k !== null && !calculadas.has(normal(consulta.colunas[i]!.nome)));
  return { chavesFinais, colunas: [...fisicas, ...exibicao.values()] };
}

/** Confere colunas e idade, e converte uma tabela já baixada (o caminho dos testes). */
export function converteLinhas(brutas: Record<string, unknown>[], consulta: ConsultaDataHub, agora: Date): Convertidas {
  const conv = criaConversor(consulta, agora);
  conv.pagina(brutas);
  return conv.fim();
}

/**
 * Variação de linhas contra o snapshot anterior. Devolve a mensagem de recusa, ou
 * `null` se aceita. Na virada do ano a variação é livre: `protocolos-produtividade`
 * recorta pelo ano corrente e cai de ~100 mil para quase zero em 1º de janeiro.
 */
export function recusaPorVariacao(
  novas: number,
  anterior: { linhas: number; geradoEm: string } | null,
  agora: Date,
  variacaoMaxima: number,
): string | null {
  if (!anterior || anterior.linhas <= 0) return null;
  // Ano de São Paulo (UTC-3): é à meia-noite DAQUI que o recorte do SQL vira.
  const anoSP = (t: number): number => new Date(t - 3 * 3_600_000).getUTCFullYear();
  const anoAnterior = anoSP(new Date(anterior.geradoEm).getTime());
  if (Number.isFinite(anoAnterior) && anoAnterior !== anoSP(agora.getTime())) return null;
  const variacao = Math.abs(novas - anterior.linhas) / anterior.linhas;
  if (variacao <= variacaoMaxima) return null;
  return (
    `Data Hub: ${novas} linhas contra ${anterior.linhas} no snapshot anterior ` +
    `(${(variacao * 100).toFixed(1)}%, teto ${(variacaoMaxima * 100).toFixed(0)}%). Mantido o anterior.`
  );
}
