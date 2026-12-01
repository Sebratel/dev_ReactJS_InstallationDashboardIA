// O contrato da API de leitura, do lado do navegador.
//
// **O codec de filtro é importado, não reescrito.** `codificaFiltro` vem de
// `backend/packages/widget-engine/src/filtro-url.ts` — o mesmo módulo que a API usa para
// decodificar. Duas implementações do mesmo formato divergem no primeiro caso
// esquisito (o valor com aspas, o número que virou texto), e a divergência aparece
// como número errado, não como erro de compilação. Uma só, nas duas pontas.
//
// **Nenhuma função aqui escreve.** Todo pedido é `GET`; a API devolve 405 para
// qualquer outro método. É a quarta camada da regra de somente-leitura, e a única
// que o navegador enxerga.

import { codificaFiltro } from '../../../backend/packages/widget-engine/src/filtro-url.ts';
import type { TipoDeValor } from '../utils/formato.ts';
import type { RespostaSaude } from '../utils/avisoSaude.ts';
import { comConsulta, comParametroExtra } from '../utils/url.ts';
// Tipo só — `backend/tools/layout` é consumido aqui só pelo formato do contrato, sem custo de
// bundle (é `import type`, o esbuild apaga por completo). Ver docs/PLANO-LAYOUT-V1.md §6.
import type {
  ColunaDeFaixa,
  Faixa,
  KpiEntry,
  LayoutSpec,
} from '../../../backend/tools/layout/src/schema.ts';

export type { TipoDeValor, ColunaDeFaixa, Faixa, KpiEntry, LayoutSpec, RespostaSaude };

/** Um valor de célula já serializado — data vira ISO, BLANK vira `null`. */
export type Valor = string | number | boolean | null;

export interface DashboardDaLista {
  id: string;
  nome: string;
  visuais: number;
  /** Falso quando falta snapshot: a página não vai abrir, e a lista diz antes do clique. */
  pronta: boolean;
  /**
   * Página de DICA do relatório original (`type: Tooltip`), não página navegável.
   * São três — `l-inst`, `l-mapa`, `l-tec` — e a navegação as descarta.
   * Opcional porque uma API anterior a 18/09/2026 não manda o campo.
   */
  tooltip?: boolean;
  /**
   * As colunas que esta página sabe recortar — o que permite levar o filtro de uma aba
   * para a outra sem mandar filtro que o destino não mostra (`utils/filtrosEntreAbas.ts`).
   *
   * Opcional porque uma API anterior a 01/12/2026 não manda o campo; sem ele a tela não
   * herda nada, que é o comportamento de antes.
   */
  colunas?: { tabela: string; coluna: string }[];
}

export interface Segmentacao {
  tabela: string;
  coluna: string;
  rotulo: string;
  /** Nível da hierarquia de datas, quando a segmentação é de `[Data].[Ano]`. */
  nivel?: string;
  /** Presente quando esta segmentação não sabe filtrar. A tela desabilita e explica. */
  naoFiltra?: string;
  /** Hierarquia de data (Ano/Mês/Dia): só se filtra pela árvore de período. */
  niveis?: string[];
}

export interface OrigemDeCard {
  kind: 'measure' | 'aggregation';
  measure?: string;
  table?: string;
  column?: string;
  aggregation?: string;
}

export interface DadosDeCard {
  nome: string | null;
  valor: Valor;
  tipoDoValor: TipoDeValor;
  origem: OrigemDeCard;
  filtros: string[];
}

export interface DadosDeTabela {
  colunas: {
    nome: string | null;
    tipo: TipoDeValor;
    chave: boolean;
    /** A entidade e a propriedade de origem da coluna — o alvo de um clique na linha. */
    tabela: string | null;
    coluna: string | null;
    /** Nível da hierarquia de datas (`Ano`, `Mês`); ausente em resposta anterior a 14/10. */
    nivel?: string | null;
    /**
     * Razão a escrever como porcentagem, com as casas do `format` da medida. Desde
     * 16/11/2026 vale também nas tabelas do PBIP (QA D-12); antes, só nas nativas.
     */
    percentual?: true;
    casas?: number;
  }[];
  linhas: Valor[][];
  /** Quantas linhas a consulta tem — **já com a busca aplicada**, quando há uma. */
  linhasTotais: number;
  /**
   * Quantas linhas havia antes da busca. Só vem quando `?busca=` foi mandado.
   *
   * Existe para a tela poder dizer "3 de 95.157" em vez de só "3 linhas": sem o
   * denominador, uma busca que não casa com quase nada parece uma tabela que
   * encolheu, e não há como distinguir "achei pouco" de "o filtro da página cortou".
   */
  totalSemBusca?: number;
  de: number;
  filtros: string[];
}

export interface DadosDeMatriz {
  chavesDeLinha: { nome: string | null; coluna: string }[];
  chavesDeColuna: { nome: string | null; coluna: string }[];
  medidas: (string | null)[];
  linhas: Valor[][];
  colunas: Valor[][];
  tiposDeLinha: TipoDeValor[];
  tiposDeColuna: TipoDeValor[];
  tiposDeMedida: TipoDeValor[];
  celulas: Valor[][][];
  linhasTotais: number;
  de: number;
  descartadas: { linhas: number; colunas: number };
  filtros: string[];
}

export interface DadosDeGrafico {
  tipo: string;
  chaves: unknown[];
  series: { nome: string | null; papel?: string }[];
  tiposDeSerie: TipoDeValor[];
  /**
   * As casas que o `format` da medida pede, série a série (`"0.0"` → 1), ou `null`
   * quando não há formato. Ausente em resposta anterior a 19/11/2026 — aí vale o
   * genérico de `formata`, de até duas casas.
   */
  casasDasSeries?: (number | null)[];
  tiposDeChave: TipoDeValor[];
  pontos: { categoria: Valor[]; valores: Valor[] }[];
  filtros: string[];
}

export interface VisualCalculado {
  id: string;
  tipo: string;
  posicao: { x: number; y: number; width: number; height: number };
  /** O título do relatório (`VISÃO PRODUTIVA`); sem ele, `rotulos.ts` deriva um. */
  titulo?: string;
  conteudo: 'card' | 'tabela' | 'grafico' | 'matriz' | null;
  semCalculo?: string;
  sobDemanda?: string[];
  segmentacao?: Segmentacao;
  erro?: string;
  /** Ressalva de leitura vinda da API — hoje, só o horizonte de previsão. */
  nota?: string;
  /**
   * Por que a API não calculou este visual neste pedido — o dado dele só chega por outro
   * caminho (hoje: os relatos da agenda, só pelo ao vivo). Não é erro: a tela mostra o
   * motivo em tom neutro.
   */
  indisponivel?: string;
  dados?: unknown;
  ms: number;
}

export interface PaginaCalculada {
  id: string;
  nome: string;
  tamanho: { width: number; height: number };
  dadoDe: string | null;
  visuais: VisualCalculado[];
  resumo: { calculados: number; falharam: number; semCalculo: number };
  ms: number;
  omitidas?: string[];
  filtrosDaTela?: { tabela: string; coluna: string; valores: Valor[] }[];
  tabelas: { nome: string; linhas: number }[];
}

export interface ValoresDeColuna {
  tabela: string;
  coluna: string;
  valores: { valor: Valor; tipo: TipoDeValor }[];
  total: number;
  /** A lista foi truncada. Dizer isso evita a conclusão de que o valor não existe. */
  cortado: boolean;
}

/** A escolha feita numa segmentação: a coluna, e os valores marcados. */
export interface FiltroDaTela {
  tabela: string;
  coluna: string;
  valores: Valor[];
  /** O nível, quando a segmentação é de hierarquia de datas. Vem da API intacto. */
  nivel?: string | null;
}

/**
 * O que se pode pedir de uma página além dos filtros.
 *
 * **Um tipo só, usado por `urlDaPagina` E por `pegaPagina`.** Eram dois objetos
 * literais escritos à mão, e campo novo num deles não erra no outro — só é descartado
 * em silêncio a caminho da URL. Foi exatamente o que aconteceu ao acrescentar `busca`:
 * a tela mandaria o termo, `pegaPagina` o recusaria por tipo, e se não recusasse, a
 * busca simplesmente não filtraria nada.
 */
export interface OpcoesDePagina {
  /** `visual` (um) é o pedido sob demanda de sempre. */
  visual?: string;
  /**
   * `visuais` (vários — Fase L5, R4) é a abertura pedindo só o que está acima da
   * dobra. Os dois viram o MESMO `?visual=` repetido na URL; a API não distingue de
   * onde veio.
   */
  visuais?: readonly string[];
  de?: number;
  linhas?: number;
  /** O campo "Filtrar…" da tabela. Ver `?busca=` em `backend/api/src/servidor.ts`. */
  busca?: string;
  /**
   * A ordenação da tabela — o clique no cabeçalho (QA D-17). `coluna` é o ÍNDICE na
   * lista de colunas do visual, e o servidor ordena o resultado INTEIRO antes de
   * recortar a janela. Ver `?ordem=` em `backend/api/src/servidor.ts`.
   */
  ordem?: { coluna: number; desc: boolean };
  // Sem `recalcula` desde 05/10/2026: a tela não força recálculo no servidor (ele
  // regravava o cache de todo mundo por um clique). A API só o aceita de ferramenta
  // interna — ver `servidor.ts`.
}

/**
 * A URL de uma página, com filtros e visual opcionais.
 *
 * Separada do `fetch` para ser testável: é aqui que mora a regra de que **filtro sem
 * valor marcado não vira parâmetro**. Mandá-lo vazio faria a API responder 400 —
 * correto do lado dela, e uma tela quebrada do lado de cá em toda desmarcação.
 */
export function urlDaPagina(
  id: string,
  filtros: readonly FiltroDaTela[] = [],
  opcoes: OpcoesDePagina = {},
  clicados: readonly { tabela: string; coluna: string }[] = [],
): string {
  const parametros = new URLSearchParams();
  for (const filtro of filtros) {
    if (filtro.valores.length === 0) continue;
    parametros.append(
      'filtro',
      codificaFiltro({
        tabela: filtro.tabela,
        coluna: filtro.coluna,
        valores: filtro.valores,
        nivel: filtro.nivel,
      }),
    );
  }
  // Quais colunas nasceram de clique. É o que permite ao servidor auto-excluir o
  // filtro do visual que desenha aquela coluna, sem fazer o mesmo com o seletor —
  // ver `CampoClicado` em `rota.ts`.
  for (const campoClicado of clicados) {
    parametros.append(
      'clicado',
      JSON.stringify({ tabela: campoClicado.tabela, coluna: campoClicado.coluna }),
    );
  }
  if (opcoes.visual) parametros.append('visual', opcoes.visual);
  for (const visualAtual of opcoes.visuais ?? []) parametros.append('visual', visualAtual);
  if (opcoes.linhas) parametros.set('linhas', String(opcoes.linhas));
  // `de=0` é o padrão da API e não precisa viajar; mandá-lo sujaria toda URL de
  // primeira janela. Só a partir da segunda o parâmetro diz alguma coisa.
  if (opcoes.de) parametros.set('de', String(opcoes.de));
  // Busca vazia também não viaja, e pela mesma razão mais uma: esta URL É a chave do
  // cache da tela (`paginasVistas`) e entra na chave do servidor. `?busca=` vazio
  // daria uma segunda chave para o mesmo pedido, e a abertura sem busca deixaria de
  // reaproveitar o que o aquecedor já calculou.
  if (opcoes.busca) parametros.set('busca', opcoes.busca);
  // Idem: sem ordem escolhida, nenhum parâmetro — a chave tem de ser a da abertura.
  if (opcoes.ordem)
    parametros.set('ordem', `${opcoes.ordem.coluna}:${opcoes.ordem.desc ? 'desc' : 'asc'}`);
  return comConsulta(`/api/dashboards/${encodeURIComponent(id)}`, parametros);
}

/**
 * O teto de valores que a tela pede.
 *
 * **Ela não pedia nenhum, e o padrão da API é 500.** Para a árvore de período
 * isso era fatal: ela monta Ano > Mês > Dia a partir das datas CRUAS (pedir
 * nível por nível ofereceria mês que aquele ano não tem), e 500 de 713 datas
 * faziam a árvore terminar em junho/2026 enquanto a página abre filtrada em
 * agosto. Medido em 08/09/2026.
 *
 * 5000 é o máximo que a rota aceita (`VALORES_MAXIMO`). Não resolve coluna de
 * cardinalidade alta — `CLIENTE` tem 72.521 valores distintos e `N°PROTOCOLO`
 * 93.601 —, e essas precisam de busca no seletor, não de teto maior.
 */
export const TETO_DE_VALORES = 5000;

export function urlDeValores(id: string, tabela: string, coluna: string, nivel?: string): string {
  const parametros = new URLSearchParams({ tabela, coluna });
  if (nivel) parametros.set('nivel', nivel);
  parametros.set('teto', String(TETO_DE_VALORES));
  return `/api/dashboards/${encodeURIComponent(id)}/valores?${parametros.toString()}`;
}

/**
 * Um pedido cancelado não é uma falha — é o pedido seguinte fazendo o trabalho certo.
 * Compartilhada entre `App.tsx` e `useVisualSobDemanda.ts` para as duas checagens
 * nunca divergirem (a mesma razão de `codificaFiltro` ser importado, não reescrito).
 */
export const ehAbortError = (err: unknown): boolean =>
  err instanceof DOMException && err.name === 'AbortError';

/**
 * Teto de um `GET`. Sem ele, uma API viva mas travada deixava a tela em "carregando"
 * para sempre — e é justo o caso que o `restart` do Docker não cobre.
 */
export const TETO_PEDIDO_MS = 90_000;

/**
 * Esperas entre tentativas quando a API está fora do ar POR INSTANTES: rede caída, ou
 * 502/503/504 do proxy enquanto ela reinicia. Somam ~10 s — o reinício medido em
 * 25/09/2026 levou ~8 s (ACHADOS #153). Sem isto, um clique durante o reinício virava
 * erro na tela e a pessoa tinha de clicar de novo.
 */
export const ESPERAS_DE_NOVA_TENTATIVA_MS: readonly number[] = [1_000, 3_000, 6_000];

/** O que o proxy responde quando a API não está lá — o único HTTP que vale repetir. Um
 *  500 é a API dizendo o que deu errado, e repetir só repetiria a mensagem. */
const FORA_DO_AR = new Set([502, 503, 504]);

/** Injetável no teste; em produção, o `fetch` e o relógio de verdade. */
export interface DependenciasDePedido {
  fetch?: typeof fetch;
  dorme?: (ms: number, signal?: AbortSignal) => Promise<void>;
  tetoMs?: number;
  esperasMs?: readonly number[];
}

function dormeAbortavel(milissegundos: number, signal?: AbortSignal): Promise<void> {
  return new Promise((valido, falha) => {
    if (signal?.aborted) return falha(signal.reason);
    const aoAbortar = (): void => {
      clearTimeout(tela);
      falha(signal!.reason);
    };
    const tela = setTimeout(() => {
      signal?.removeEventListener('abort', aoAbortar);
      valido();
    }, milissegundos);
    signal?.addEventListener('abort', aoAbortar, { once: true });
  });
}

/**
 * `GET` que erra alto — e que aguenta a API sumir por alguns segundos.
 *
 * A API põe a explicação inteira em `erro`, e as mensagens dela dizem o que fazer
 * (o comando do snapshot que falta, o formato do filtro que não decodificou). Trocar
 * isso por "HTTP 409" jogaria fora justamente a parte útil.
 *
 * **Cancelar não é errar.** Se quem chamou abortou, o `AbortError` sai intacto (é o que
 * `ehAbortError` reconhece e a tela ignora). O teto de tempo, ao contrário, vira erro
 * comum: sumir em silêncio seria pior que o "carregando" eterno que ele substitui.
 */
export async function pega<T>(
  url: string,
  signal?: AbortSignal,
  deps: DependenciasDePedido = {},
): Promise<T> {
  const resposta = await buscaComRetentativa(url, signal, deps);
  const corpo: unknown = await resposta.json().catch(() => null);
  if (!resposta.ok) throw erroDaResposta(resposta.status, corpo);
  return corpo as T;
}

/**
 * O `fetch` com as novas tentativas de `ESPERAS_DE_NOVA_TENTATIVA_MS`.
 *
 * Repete em dois casos: a conexão falhou (a API reiniciando) ou ela respondeu um status
 * de `FORA_DO_AR`. Cancelamento de quem chamou e estouro do teto de tempo saem na hora —
 * repetir não ajudaria nenhum dos dois.
 */
async function buscaComRetentativa(
  url: string,
  signal: AbortSignal | undefined,
  deps: DependenciasDePedido,
): Promise<Response> {
  const buscar = deps.fetch ?? fetch;
  const dorme = deps.dorme ?? dormeAbortavel;
  const esperas = deps.esperasMs ?? ESPERAS_DE_NOVA_TENTATIVA_MS;
  const tetoMs = deps.tetoMs ?? TETO_PEDIDO_MS;

  for (let tentativa = 0; ; tentativa++) {
    const espera = esperas[tentativa];
    const resposta = await umaTentativa(url, signal, tetoMs, espera !== undefined, buscar);
    if (resposta) return resposta;
    // `umaTentativa` só devolve `null` quando vale repetir — e aí há espera.
    await dorme(espera!, signal);
  }
}

/**
 * Uma tentativa de pedido: a resposta, ou `null` quando vale repetir.
 *
 * Cancelamento de quem chamou e estouro do teto de tempo saem como erro na hora —
 * repetir não ajudaria nenhum dos dois. Falha de conexão e status de `FORA_DO_AR` só
 * viram erro quando as tentativas acabaram (`podeRepetir` falso).
 */
async function umaTentativa(
  url: string,
  signal: AbortSignal | undefined,
  tetoMs: number,
  podeRepetir: boolean,
  buscar: typeof fetch,
): Promise<Response | null> {
  const teto = AbortSignal.timeout(tetoMs);
  const sinal = signal ? AbortSignal.any([signal, teto]) : teto;
  try {
    const resposta = await buscar(url, { signal: sinal });
    if (FORA_DO_AR.has(resposta.status) && podeRepetir) return null;
    return resposta;
  } catch (problema) {
    if (signal?.aborted) throw problema;
    if (teto.aborted) throw erroDeTetoDeTempo(url, tetoMs, problema);
    if (!podeRepetir) throw erroDeConexao(url, problema);
    return null;
  }
}

const erroDeTetoDeTempo = (url: string, tetoMs: number, causa: unknown) =>
  new Error(`A API não respondeu em ${Math.round(tetoMs / 1000)} s (${url}).`, { cause: causa });

const erroDeConexao = (url: string, causa: unknown) =>
  new Error(
    `Sem conexão com a API (${url}) — ela pode estar reiniciando. Tente de novo em instantes.`,
    { cause: causa },
  );

/**
 * O erro de uma resposta que não veio `ok`.
 *
 * `status` vai junto — é como `App.tsx` distingue "sem sessão" (401, mostra a tela de
 * login) de qualquer outra falha (mostra o erro).
 */
function erroDaResposta(status: number, corpo: unknown): Error {
  const temExplicacao = corpo !== null && typeof corpo === 'object' && 'erro' in corpo;
  const mensagem = temExplicacao
    ? String((corpo as { erro: unknown }).erro)
    : // Sem o endereço do pedido: a mensagem aparece na tela e não deve guiar ninguém.
      'Não foi possível carregar este dado agora. Tente novamente em instantes.';
  return Object.assign(new Error(mensagem), { status });
}

/** `true` quando `err` veio de um pedido que a API recusou por falta de sessão
 *  válida — o único caso em que a tela certa é o login, não uma mensagem de
 *  erro. */
export const ehErroDeSessao = (err: unknown): boolean =>
  err instanceof Error && (err as { status?: number }).status === 401;

/** `true` quando a API recusou a aba para esta conta (`permissoes.yaml`). */
export const ehErroDeAcesso = (err: unknown): boolean =>
  err instanceof Error && (err as { status?: number }).status === 403;

/** Quem está logado, como a API vê. Opcional porque uma API anterior a 13/10/2026 não
 *  manda o campo. */
export interface Eu {
  usuario: string;
  /** Nome de exibição recebido no token assinado do Google, quando disponível. */
  nome?: string;
  /** Foto de perfil recebida no token assinado do Google, quando disponível. */
  foto?: string;
  papel: 'viewer' | 'dev' | 'admin';
  /** Admin ou dev: a tela mostra o botão de gestão de acessos. */
  podeGerir: boolean;
  /**
   * As abas que NÃO são tela do relatório e esta conta abre — hoje só "Metas"
   * (12/11/2026). Ausente numa API mais velha, e aí a faixa simplesmente não as mostra.
   * Esconder a aba é conforto: quem barra é o 403 da rota.
   */
  abasExtras?: { id: string; nome: string }[];
}

/** A lista já vem SÓ com as abas que a conta pode abrir — o filtro é do servidor. */
export const listaDashboards = (): Promise<{
  dashboards: DashboardDaLista[];
  eu?: Eu;
  iaConfigurada?: boolean;
  visuaisIa?: string[];
}> => pega('/api/dashboards');

/**
 * O `signal` existe para o pedido ANTERIOR morrer quando chega um novo.
 *
 * Filtragem cruzada é clique em rajada: a pessoa clica em quatro categorias seguidas
 * e, sem cancelamento, as quatro requisições vão até o fim. A penúltima resposta pode
 * chegar DEPOIS da última — e aí a tela pinta o recorte anterior enquanto a barra de
 * filtros mostra o novo. É o pior tipo de erro de dashboard: número plausível, causa
 * invisível, e some ao recarregar.
 *
 * A flag `cancelado` do chamador impedia o `setState` tardio, mas não impedia o
 * trabalho: a API seguia calculando a página inteira para uma resposta que ninguém
 * ia usar.
 */
/**
 * `origem: 'prefetch'` vai só no PEDIDO, nunca na URL que é chave (`urlDaPagina`): o
 * servidor o usa para pôr o cálculo atrás dos cliques na fila (`prioridadeDe`) e fora
 * da worker reservada, e a resposta cai na mesma chave do clique. Só a vizinhança usa
 * (`useVizinhanca`); o mouse sobre um valor continua interativo, porque o clique que
 * vem logo depois se junta a ele.
 */
export type OrigemDePagina = 'prefetch' | 'export';

export const pegaPagina = (
  id: string,
  filtros: readonly FiltroDaTela[],
  opcoes?: OpcoesDePagina,
  signal?: AbortSignal,
  clicados?: readonly { tabela: string; coluna: string }[],
  origem?: OrigemDePagina,
): Promise<PaginaCalculada> => {
  const url = urlDaPagina(id, filtros, opcoes, clicados);
  return pega(origem ? comParametroExtra(url, 'origem', origem) : url, signal);
};

/** O layout como a API o entrega: o YAML mais as segmentações da página, que são da spec
 *  e chegam antes do cálculo (a barra de filtros nasce completa). Opcional: API antiga. */
export type LayoutDaTela = LayoutSpec & {
  segmentacoes?: { id: string; segmentacao: Segmentacao }[];
};

/** A forma declarada da página (`backend/specs/layout/<id>.layout.yaml`) — não depende de
 *  filtro nem de clique, só de qual página está aberta. Ver Fase L4. */
export const pegaLayout = (id: string, signal?: AbortSignal): Promise<LayoutDaTela> =>
  pega(`/api/dashboards/${encodeURIComponent(id)}/layout`, signal);

export const pegaValores = (
  id: string,
  tabela: string,
  coluna: string,
  nivel?: string,
  signal?: AbortSignal,
): Promise<ValoresDeColuna> => pega(urlDeValores(id, tabela, coluna, nivel), signal);

export const pegaSaude = (signal?: AbortSignal): Promise<RespostaSaude> =>
  pega('/api/saude', signal);

/** Telemetria leve de abertura: não bloqueia a navegação nem devolve dado para a tela. */
export const registraAberturaDeAba = (tela: string): void => {
  void fetch('/api/uso/abertura', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ tela }),
  }).catch(() => undefined);
};

/** Pede ao servidor para tentar atualizar grupos parados e poller na hora (fire-and-forget). */
export const pedeAtualizacaoAgora = (): void => {
  void fetch('/api/refresh', { method: 'POST' }).catch(() => undefined);
};

/**
 * As chaves do cache da tela (React Query), num lugar só — fase 2 de
 * `docs/PLANO-PADROES-FRONTEND.md`.
 *
 * **A página vem antes da URL** (`['pagina', id, url]`, e não `['pagina', url]` como
 * o plano dizia): o aviso do servidor chega POR PÁGINA (`/api/eventos`), e é o prefixo
 * `['pagina', id]` que deixa `invalidateQueries` alcançar toda combinação de filtro,
 * clique e visual daquela página de uma vez — inclusive os visuais abaixo da dobra.
 * A URL continua sendo `urlDaPagina`, a mesma que vai para a rede.
 */
export const chavesDeConsulta = {
  dashboards: ['dashboards'] as const,
  layout: (id: string) => ['layout', id] as const,
  /** Sem `url`: o prefixo de todas as combinações da página. */
  pagina: (id: string, url?: string) =>
    url === undefined ? (['pagina', id] as const) : (['pagina', id, url] as const),
  /** Sem coluna: o prefixo de todas as segmentações da página. */
  valores: (id: string, tabela?: string, coluna?: string, nivel?: string | null) =>
    tabela === undefined
      ? (['valores', id] as const)
      : (['valores', id, tabela, coluna ?? '', nivel ?? ''] as const),
  saude: ['saude'] as const,
};
