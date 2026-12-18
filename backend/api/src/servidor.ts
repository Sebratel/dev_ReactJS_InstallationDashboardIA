// A API de leitura. `node:http`, sem framework.
//
// **Por que sem Fastify, que é o que `docs/ARCHITECTURE.md` declara.** Divergência
// deliberada e registrada, não esquecimento. São cinco rotas `GET` sobre um
// snapshot em disco: não há corpo para validar, não há escrita, não há
// autenticação ainda. O repositório inteiro roda sem passo de build e com quatro
// dependências, e `node:http` mantém isso. Quando existir Permission Engine, corpo
// de requisição e WebSocket de realtime — as Fases 4 e 5 —, a conta muda e a
// decisão deve ser revista.
//
// **Somente leitura, no protocolo.** Só `GET` e `HEAD` passam; qualquer outro
// método leva 405 antes de qualquer roteamento. É a quarta camada da regra de
// somente-leitura do projeto, e a única que um cliente enxerga — as outras três
// (usuário do banco, `default_transaction_read_only`, `assertReadOnly`) ficam do
// lado do Query Engine, que esta API nem chama: ela lê snapshot.
//
// **Uma página por vez, carregada sob demanda.** Carregar `diario-instalacao`
// custa ~1,8 s (98 mil linhas de disco mais a materialização de uma tabela
// calculada). O cache é por página e não expira: o snapshot em disco não muda
// sozinho — quem o refaz é `npm run snapshot`, e aí o processo é reiniciado.
//
// **O que saiu daqui (27/09/2026, ACHADOS #158)**, sem mudar comportamento — o arquivo
// tinha 2.694 linhas: as opções em `opcoes-servidor.ts`, os utilitários de HTTP em
// `http-util.ts`, a lista de valores de segmentação em `valores-segmentacao.ts` e os
// arquivos da tela em `estatico.ts`. O que fica é o roteamento e o ciclo de vida de uma
// página (carregar, calcular, invalidar). Próximos candidatos: as rotas de `/auth/*` e
// o corpo de `/api/saude`.

import crypto from 'node:crypto';
import { ErroDeMeta, mesDe } from './loja-metas-maria.ts';
import { ErroDeTipoProtocolo } from './loja-tipos-protocolo-maria.ts';
import { criaLojaDeIaArquivo, ErroDeIa, type LojaDeIa } from './ia/loja-ia.ts';
import { VISUAIS_IA, ehVisualComIa, infoDoVisualIa } from './ia/visuais-ia.ts';
import { CacheInsightsIa, gerarInsightsDoVisual } from './ia/insights.ts';
import { TELAS_SEM_DASHBOARD } from './telas-extras.ts';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { normalizeName, SemanticModel } from '../../packages/semantic-model/src/model.ts';
import { rotuloDeColuna } from '../../packages/semantic-model/src/projecao.ts';
import { loadDashboards, type DashboardSpec, type FiltroSpec } from '../../packages/widget-engine/src/spec.ts';
import { decodificaFiltros } from '../../packages/widget-engine/src/filtro-url.ts';
import { dataDaPagina } from '../../packages/widget-engine/src/filtros-padrao.ts';
import { carrega, type Carregado } from '../../packages/snapshot/src/carrega.ts';
import { arquivoDaQuery, leManifesto, maisAntigo, type Manifesto } from '../../packages/snapshot/src/manifesto.ts';
import { le, leCabecalho } from '../../packages/snapshot/src/formato.ts';
import { carimboDasCalculadas } from '../../packages/snapshot/src/tabelas-calculadas.ts';
import { planeja } from '../../packages/snapshot/src/plano.ts';
import { calculadasAlimentadasAoVivo, recalculosAoVivo } from '../../packages/snapshot/src/nativas.ts';
import { type DaxValue } from '../../packages/measure-engine/src/value.ts';
import { QueryRegistry } from '../../packages/query-engine/src/registry.ts';
import type { Cache } from '../../packages/query-engine/src/types.ts';
import {
  CacheDeResposta,
  carimboDoSnapshot,
  chaveDaResposta,
  chaveDoCompleto,
  diaDoCalculo,
  identidadeDoCalculo,
  retencaoDaPagina,
  type EstadoDoCache,
} from './cache-resposta.ts';
import { CarimboVigiado } from './carimbo-vigiado.ts';
import { escopoDoCache } from './escopo-cache.ts';
import { CacheDeVisual, TETO_PADRAO_MB } from './cache-visual.ts';
import { MapaLru, memoriaDaResposta, TETO_RESPOSTA_PADRAO_MB, TETO_VALORES_PADRAO } from './memoria-limitada.ts';
import {
  apagaSessaoDoPedido,
  cookieDeSessao,
  criaSessao,
  derrubaSessoesDe,
  identificaPorSessao,
  listaSessoes,
  tokenDoCabecalho,
  type Identidade,
  type PoliticaDeSessao,
  type Sessoes,
} from './identidade.ts';
import { ErroHub, HUB_DESLIGADO, QUADROS_DO_HUB, confereTokenHub, criaRegistroDeUso } from './hub-sso.ts';
import { ErroDeAcesso, type Mudanca } from './permissoes.ts';
import { SEM_GRAVACAO, type TipoDeEvento } from './eventos-seguranca.ts';
import { verificaIdToken, type VerificadorDeToken } from './auth-google.ts';
import { verificaIdTokenFirebase, type BuscaCertificados } from './auth-firebase.ts';
import { calculaPagina, colunasQueRecortam, segmentacaoDe, visualIndisponivel, LINHAS_MAXIMO, LINHAS_MAXIMO_EXPORT, LINHAS_PADRAO, TERMO_MAXIMO, type Janela, type PaginaCalculada, type VisualCalculado } from './calcula.ts';
import { idDaPaginaAoVivo, idDosForaDoAoVivo, idDosSeletores, type PeriodoAoVivo } from '../../packages/ao-vivo/src/periodo.ts';
import { calculaNoDiretorio, juntaPaginas } from './pagina-ao-vivo.ts';
import { carregaLayout } from '../../tools/layout/src/valida.ts';
import type { LayoutSpec } from '../../tools/layout/src/schema.ts';
import { leStatus, montaStatusDeRefresh, resumeDegradacao, type QuerySaude } from '../../tools/refresh/src/status.ts';
import { PiscinaWorkers } from './piscina-workers.ts';
import { linhasDoOverlay, mescladoresDe, overlaySobreBuscaAoVivo, type OverlayDeTabela } from './overlay-realtime.ts';
import { Metricas, ORIGENS, origemDoPedido, prioridadeDe, type OrigemDoPedido } from './metricas.ts';
import { VooUnico, type Voo } from './voo-unico.ts';
import { redisAusente } from './saude-do-redis.ts';
import { versaoDaInstancia } from './versao.ts';
import { entradasDoCache, medeProcesso, tetoDoCache } from './memoria-da-saude.ts';
import { aplicaHeadersDeSeguranca } from './headers-seguranca.ts';
import { LimitadorDeTaxa, ipDoPedido } from './limitador-taxa.ts';
import { leSpecDeSeguranca, type SpecDeSeguranca } from './spec-seguranca.ts';
import { chaveDeColuna, colunasFiltraveis } from './filtros-da-pagina.ts';
import { comStatus, inteiro, leCorpo, parseJsonSeguro, responde, tokensIguais } from './http-util.ts';
import { VALORES_MAXIMO, VALORES_PADRAO, chaveDeValores, distintosOrdenados, serializaValor, valoresDistintos } from './valores-segmentacao.ts';
import { serveEstatico } from './estatico.ts';
import type { ServidorOptions } from './opcoes-servidor.ts';

// Quem importava daqui continua importando daqui (testes, `index.ts`, sondas).
export type { ServidorOptions } from './opcoes-servidor.ts';
export { VALORES_MAXIMO, VALORES_PADRAO, chaveDeValores, comparaValorDeSegmentacao } from './valores-segmentacao.ts';


/**
 * Quantos datasets a thread principal guarda antes de podar o mais antigo.
 *
 * **2, o mesmo de `TETO_CACHE_POR_WORKER`**, e pelo mesmo argumento: uma thread
 * atende TODAS as páginas do menu, não uma. O número mantém as páginas recentes
 * sem reter uma cópia do snapshot por toda a navegação.
 * medido em 21/09/2026, depois de servir as 14 páginas uma vez, a thread
 * principal tinha **2** datasets vivos (`paginasCarregadas` em `/api/saude`),
 * porque no caminho de produção quem calcula é a piscina. Até 05/10/2026 quem
 * de fato enchia este mapa era `/api/dashboards/:id/valores`, calculada nesta
 * thread; desde então a lista também sai da piscina (`calculaValores`), e o mapa
 * só se enche quando a worker falha ou a piscina está desligada.
 *
 * Ver `guardaCarregada` para por que um teto passou a ser necessário.
 */
export const TETO_CARREGADAS = 2;

/**
 * O que `npm run api` passa em `avisoDasPaginas` (ACHADOS #175): a VISÃO PRODUTIVA
 * (`agendamento-field`) na hora; as análises detalhadas, juntas, a cada 2 min.
 * `API_REALTIME_DEMAIS_MS=0` volta tudo para "na hora".
 */
export const PADRAO_AVISO_DAS_PAGINAS = { imediatas: ['agendamento-field'], demaisACadaMs: 120_000 } as const;

/**
 * O teto de tentativas em `/auth/*` (as quatro rotas de POST), por IP, na
 * janela abaixo. É a rota que importa de verdade: `/auth/interno` compara
 * `TOKEN_INTERNO` em tempo constante (`tokensIguais`), mas nada limitava a
 * FREQUÊNCIA de tentativa antes desta peça.
 *
 * 5 por minuto desde 15/10/2026 (ACHADOS #221, pedido do Erick): o 10/5min de antes
 * trancava por até 5 min quem saía e entrava algumas vezes — o logout também conta.
 * O bloqueio dura no máximo 1 min; o teto por hora sobe para 300 (era 120), o que não
 * pesa: a senha é do Google/Firebase e o `TOKEN_INTERNO` tem 43 caracteres aleatórios.
 */
const LIMITE_AUTH_TENTATIVAS = 5;
/** A janela do limite acima, em ms. */
const JANELA_AUTH_MS = 60_000;
/** O teto frouxo de `/api/*`, só contra abuso grosseiro — não deve incomodar
 *  uso normal nem paginação rápida numa tabela grande. */
const LIMITE_API_POR_MINUTO = 300;
/** O balde PRÓPRIO de `origem=prefetch`, por IP, na mesma janela (ACHADOS #182). O
 *  prefetch da vizinhança (#179) manda ~40 pedidos por abertura de página: no balde de
 *  cima, cinco aberturas num minuto negavam layout, valores e SSE — o "uso normal" que
 *  o teto prometia não incomodar. Separado, o especulativo negado não custa nada a quem
 *  clica, e o teto contra abuso continua finito (300 + 600). Declarar `prefetch` só
 *  REBAIXA o pedido na fila (`origemDoPedido`), então não há o que ganhar mentindo. */
const LIMITE_PREFETCH_POR_MINUTO = 600;
/** Quanto a "última pronta" de uma pergunta vive sem ser recalculada (ACHADOS #164). */
const TTL_ULTIMA_PRONTA_S = 7 * 24 * 3600;
const JANELA_API_MS = 60_000;
/** SSE abertas ao mesmo tempo por conta (SEC-003). Um navegador em HTTP/1.1 não passa
 *  de 6 conexões por host, então 20 cobre três navegadores da mesma pessoa. */
const MAX_SSE_POR_USUARIO = 20;
/** Tabela só-do-poller → calculadas que ela alimenta (ver `nativas.ts`). */
const ALIMENTADAS_AO_VIVO = calculadasAlimentadasAoVivo();
/** Calculada → fontes do recálculo pelo tempo real (ver `nativas.ts`). */
const RECALCULOS_AO_VIVO = recalculosAoVivo();
/** O começo de toda recusa de `carrega.ts` por disco que não bate com o DAX ou com a origem. */
const SNAPSHOT_DESATUALIZADO = 'Snapshot desatualizado:';
/**
 * A recusa PASSAGEIRA: a origem foi regravada e a calculada ainda não foi recongelada.
 * As outras (DAX ou definição mudou) só saem com `snapshot:calculadas`; esperar não ajuda.
 */
const CALCULADA_SENDO_RECONGELADA = /^Snapshot desatualizado: '[^']+' foi congelada em /;
/** Quanto um pedido espera o refresh recongelar. A janela medida em 16/10/2026: 13–16 s. */
const ESPERA_DO_RECONGELAMENTO_MS = 20_000;
const PAUSA_DO_RECONGELAMENTO_MS = 1_000;

/**
 * Carrega `backend/specs/layout/*.layout.yaml` uma vez, na subida. Diretório ausente vira mapa
 * vazio — mesmo espírito de `leManifesto`: falta de arquivo é estado, não exceção. Uma
 * página sem `.layout.yaml` simplesmente não aparece no mapa, e a rota devolve 404 com
 * o comando que resolve (`npm run layout:extrai`).
 */
function carregaLayouts(dirLayout: string): Map<string, LayoutSpec> {
  const mapa = new Map<string, LayoutSpec>();
  if (!fs.existsSync(dirLayout)) return mapa;
  for (const arquivo of fs.readdirSync(dirLayout)) {
    if (!arquivo.endsWith('.layout.yaml')) continue;
    const id = arquivo.slice(0, -'.layout.yaml'.length);
    mapa.set(id, carregaLayout(path.join(dirLayout, arquivo)));
  }
  return mapa;
}


/**
 * O padrão de `ServidorOptions.reaquece`: não reaquece nada.
 *
 * Constante nomeada, e não um `async () => {}` escrito no lugar, porque
 * `aoTabelaMudar` compara por IDENTIDADE para decidir se emite o SSE na hora ou
 * espera o reaquecimento. Um literal novo a cada construção faria a comparação
 * ser sempre falsa, e todo teste passaria a esperar por um reaquecimento que
 * não existe.
 */
const naoReaquece = (): Promise<void> => Promise.resolve();

/**
 * Quem recebe o corpo inteiro de `GET /api/saude`: sessão válida (ou o Aquecedor), ou um
 * pedido da própria máquina — o healthcheck do contêiner e o `npm start` batem em
 * `127.0.0.1`. O endereço é o do SOCKET, nunca `X-Forwarded-For`, que quem pede escreve.
 */
export function saudeCompletaPara(e: { autenticado: boolean; enderecoRemoto: string | undefined }): boolean {
  if (e.autenticado) return true;
  const a = e.enderecoRemoto ?? '';
  const normalizado = a.startsWith('::ffff:') ? a.slice(7) : a;
  return normalizado === '127.0.0.1' || normalizado === '::1';
}

/** As chaves da saúde que carregam texto de erro cru (driver do banco, Redis, `fs.watch`). */
const CHAVES_DE_ERRO_CRU = new Set(['erro', 'ultimoErro', 'motivo']);

/**
 * A saúde completa de quem NÃO é operador: a mesma estrutura, sem os textos de erro cru.
 *
 * **O defeito (22/10/2026).** O corpo completo ia para qualquer sessão válida — um viewer
 * sem aba nenhuma, ou alguém barrado que ainda tinha cookie — e levava
 * `realtime.poller.ultimoErro`, a mensagem crua do driver do Voalle (pode citar host,
 * porta e usuário). É o vazamento de 13/10, que foi fechado só para o anônimo.
 *
 * **Por que não cortar o corpo inteiro.** A tela de todo mundo lê `/api/saude` para o
 * aviso de dado atrasado e a "próxima carga" (`frontend/src/utils/avisoSaude.ts`:
 * `refresh.queries`, `agendador.grupos`, `realtime.poller.porQuery`). Nenhum desses usa
 * as chaves tiradas aqui, então o viewer perde só o que não devia ver.
 */
export function semErroCru(valor: unknown): unknown {
  if (Array.isArray(valor)) return valor.map(semErroCru);
  if (!valor || typeof valor !== 'object') return valor;
  return Object.fromEntries(
    Object.entries(valor as Record<string, unknown>)
      .filter(([chave]) => !CHAVES_DE_ERRO_CRU.has(chave))
      .map(([chave, item]) => [chave, semErroCru(item)]),
  );
}

/**
 * O arquivo de status guarda o erro técnico do refresh para investigação nos logs e no
 * próprio snapshot. A resposta da tela só precisa saber se o dado está em dia: entregar
 * comando, stack trace ou nome de fonte ao navegador transformava uma falha operacional
 * em um alerta ilegível e expunha detalhes internos a qualquer pessoa autenticada.
 */
function ocultaErrosDoStatus(valor: unknown): unknown {
  if (Array.isArray(valor)) return valor.map(ocultaErrosDoStatus);
  if (!valor || typeof valor !== 'object') return valor;
  return Object.fromEntries(
    Object.entries(valor as Record<string, unknown>)
      .filter(([chave]) => chave !== 'erro')
      .map(([chave, item]) => [chave, ocultaErrosDoStatus(item)]),
  );
}

export class Servidor {
  private readonly piscina: PiscinaWorkers;

  // `piscinaWorkers` entra no Omit porque o construtor a desestrutura FORA de
  // `resto` (vira `this.piscina`) — sem ela aqui, o tipo exige um padrão que
  // nunca é escrito e o compilador acusa a linha errada.
  // Os `estadoDo*` ficam opcionais de verdade: sem eles o `/api/saude` só omite a seção.
  private readonly opts: Required<
    Omit<
      ServidorOptions,
      | 'cache'
      | 'aoFalharCache'
      | 'verificadorGoogle'
      | 'certificadosFirebase'
      | 'piscinaWorkers'
      | 'estadoDoPoller'
      | 'estadoDoAgendador'
      | 'estadoDaGuarda'
      | 'estadoDoDisjuntor'
      | 'modoDosFiltros'
      | 'avisoDasPaginas'
      | 'usoDasTelas'
      | 'metas'
      | 'tiposProtocolo'
      | 'catalogoTiposVoalle'
      | 'tokenTiposProtocolo'
      | 'insights'
      | 'ia'
      | 'sombraAoVivo'
      | 'aoVivo'
      | 'pedeRefresh'
    >
  > &
    Pick<
      ServidorOptions,
      | 'estadoDoPoller'
      | 'estadoDoAgendador'
      | 'estadoDaGuarda'
      | 'estadoDoDisjuntor'
      | 'avisoDasPaginas'
      | 'modoDosFiltros'
      | 'usoDasTelas'
      | 'metas'
      | 'tiposProtocolo'
      | 'catalogoTiposVoalle'
      | 'tokenTiposProtocolo'
      | 'insights'
      | 'ia'
      | 'sombraAoVivo'
      | 'aoVivo'
      | 'pedeRefresh'
    >;
  private readonly lojaIa: LojaDeIa;
  private readonly cacheInsightsIa: CacheInsightsIa;
  /** Substitui o `OAuth2Client` real em teste. `undefined` em produção — ver
   *  `auth-google.ts`. Fica fora de `this.opts` porque não tem um valor
   *  "padrão" que faça sentido preencher, diferente dos outros campos. */
  private readonly verificadorGoogle: VerificadorDeToken | undefined;

  private readonly certificadosFirebase: BuscaCertificados | undefined;
  /** Sessões de login ativas, em memória — mesmo desenho de `carregadas`/
   *  `completos`: não sobrevive a um restart, e está certo (perder sessão pede
   *  login de novo, nunca serve dado de ninguém). */
  private readonly sessoes: Sessoes = new Map();
  /** Tokens do HUBBI já trocados por sessão — cada um vale UMA vez (`hub-sso.ts`). */
  private readonly tokensDoHubUsados = criaRegistroDeUso();
  /**
   * Bilhetes do `/api/eventos` para a sessão do HUBBI. O `EventSource` do navegador não
   * manda cabeçalho, e a sessão do HUBBI só anda no `Authorization` — então a tela pede
   * um bilhete (`GET /api/eventos/bilhete`, com o cabeçalho) e abre o SSE com ele na URL.
   * Uso único e 60 s de vida: o que fica no log de acesso do nginx não serve para nada.
   */
  private readonly bilhetesDoSse = new Map<string, { token: string; expiraEm: number }>();
  /**
   * Segredo gerado uma vez por processo — NUNCA configurável, NUNCA escrito
   * em disco, nunca sai deste processo a não ser no cabeçalho que o próprio
   * `Aquecedor` manda de volta pra si mesmo (`index.ts`). Existe porque o
   * `Aquecedor` bate em `/api/dashboards/*` por HTTP de propósito (comentário
   * no topo de `aquecedor.ts` explica: é o único jeito de acertar a MESMA
   * chave de cache que o navegador usaria) — e essas rotas agora exigem
   * sessão. Trocar a cada boot é a defesa: nada fora deste processo em
   * execução pode ter adivinhado o valor de antemão.
   */
  private readonly segredoAquecedor = crypto.randomUUID();
  private readonly model: SemanticModel;
  private readonly dashboards: DashboardSpec[];
  /** `backend/specs/layout/*.layout.yaml`, carregado uma vez — não muda em runtime, e ler o
   *  disco por pedido não caberia nos ~10ms de resposta a quente. Página sem arquivo
   *  simplesmente não entra no mapa; ver Fase L4 de docs/PLANO-LAYOUT-V1.md §6. */
  private readonly layouts: Map<string, LayoutSpec>;
  /** De onde saem os TTLs — `backend/specs/_catalog/cache-policies.yaml`, já decididos. */
  private readonly registry: QueryRegistry;
  private readonly cache: CacheDeResposta;
  /** Qual adapter está ligado. Sai em `GET /api/saude` — sem isso não há como
   * saber, olhando um servidor de fora, se o Redis entrou ou se caiu no padrão. */
  private readonly tipoDeCache: string;
  /** Entradas do cache de respostas NESTE processo (`entradasDoCache`), para o bloco
   *  `memoria` da saúde. Uma função sobre o adapter, e não o adapter guardado num campo,
   *  para que nada além da saúde ganhe um caminho que contorne `CacheDeResposta`. */
  private readonly entradasDoCacheDeResposta: () => number | null;
  private readonly tetoDoCacheDeResposta: () => { mb: number; despejadas: number } | null;
  /** Página → avaliador carregado. A promessa entra no mapa **antes** de resolver,
   * para que dois pedidos simultâneos da mesma página não carreguem duas vezes. */
  private readonly carregadas = new Map<string, Promise<Carregado>>();
  /**
   * Cache dos valores distintos de segmentações (categorias) para eliminar buscas
   * repetidas de disco/dataset.
   *
   * **Com teto desde 16/10/2026.** A chave carrega carimbo e dia, então cada refresh
   * deixava a geração anterior de listas inalcançável e presa — ninguém mais a
   * pedia, e `esqueceAPagina` só limpa a página que ele invalida. `MapaLru` é um
   * `Map` com a mesma interface: a leitura, a gravação depois de `valoresEmCurso` e
   * a limpeza por página continuam iguais. Ver `memoria-limitada.ts`.
   */
  private readonly cacheValoresDistintos = new MapaLru<string, DaxValue[]>(TETO_VALORES_PADRAO);
  /**
   * A lista em cálculo, por `chaveDeValores`. A tela abre uma página pedindo as
   * segmentações todas de uma vez (10 na `agendamento-field`), e o reaquecimento pede
   * as mesmas: sem isto, cada pedido igual viraria uma tarefa a mais na piscina.
   */
  private readonly valoresEmCurso = new Map<string, Promise<DaxValue[] | { erroDoPedido: string }>>();
  /**
   * A ÚLTIMA lista pronta de cada segmentação, por `chaveDeValores` SEM frescor.
   *
   * **O defeito que criou isto (20/10/2026, staging).** Cada refresh troca o carimbo e
   * cada aviso do tempo real apaga as listas da página, então a próxima abertura
   * recalculava as 7 segmentações da `protocolos-detalhados` em fila na worker única,
   * junto com a página. Os chips de TIPO DE PROTOCOLO (o único filtro com a lista à
   * vista) sumiam em "carregando…" por segundos depois de todo refresh.
   *
   * A lista de uma segmentação quase nunca muda entre duas cargas. Então, sem a lista
   * fresca, a rota responde esta na hora e recalcula em segundo plano, com a
   * prioridade do prefetch — o clique de alguém passa na frente. O frescor não se
   * perde: o recálculo grava a lista nova aqui e no cache com carimbo, e o pedido
   * seguinte já a recebe. Uma cidade nova aparece no seletor um pedido depois, não
   * nunca (o defeito descrito em `valores`). Não entra em `esqueceAPagina`: ser
   * mantida através da invalidação é a razão de existir. Uma entrada por segmentação,
   * então o tamanho é o do catálogo, e o teto é o mesmo do cache com carimbo.
   */
  private readonly ultimaListaDeValores = new MapaLru<string, DaxValue[]>(TETO_VALORES_PADRAO);
  /** Páginas que receberam a "última pronta" e esperam o aviso da nova. Ver `pagina()`. */
  private readonly paginasComAnterior = new Set<string>();
  /** Quantas vezes `esqueceAPagina` passou por cada página. Ver o uso em `valores`. */
  private readonly geracoes = new Map<string, number>();
  /** As páginas não imediatas que mudaram desde a última rodada. Ver `aoTabelaMudar`. */
  private readonly paginasJuntadas = new Set<string>();
  /** E as tabelas que as fizeram mudar — só para a linha de log da rodada. */
  private readonly tabelasJuntadas = new Set<string>();
  private timerDasJuntadas: ReturnType<typeof setTimeout> | null = null;
  /**
   * A identidade que o dataset de CADA página reflete. Avançou? Só o daquela
   * página é lixo — ver `identidadeDaPagina` para o número que mediu por que
   * isto deixou de ser uma string só.
   */
  private readonly identidadeDasCarregadas = new Map<string, string>();
  /** Memo de `#liberacaoDaPagina` — constante por página durante a vida do processo. */
  private readonly liberacaoPorPagina = new Map<string, { libera: string[]; formaCompleta: string[] }>();
  /** Memo de `#seletoresDoSnapshot` — idem. */
  private readonly seletoresPorPagina = new Map<string, DashboardSpec>();
  /** Memo de `#semCompletaNoSnapshot` — vem do modelo, constante na vida do processo. */
  private semCompletaMemo: ReadonlySet<string> | null = null;
  /**
   * A identidade de cada página que as WORKERS já foram avisadas de ter — ver
   * `soltaGeracoesVelhas`. Separada de `identidadeDasCarregadas` de propósito: aquela diz
   * o que ESTA thread carregou (e só anda quando ela carrega); esta diz até onde o aviso
   * às workers chegou, e anda a cada troca de snapshot, carregue alguém ou não.
   */
  private readonly identidadeAvisadaAsWorkers = new Map<string, string>();
  /**
   * O resultado inteiro de cada tabela e matriz já calculada, para que a janela
   * seguinte seja um `slice`. Ver `cache-visual.ts` — e note que ele **não** é o
   * adapter de `cache`: estas entradas têm dezenas de MB e nunca vão para o Redis.
   */
  private readonly completos: CacheDeVisual;
  /**
   * Dashboard → ids das queries de que ele depende (`planeja([dash], model).queries`),
   * calculado uma vez na subida — não muda em runtime, e recalculá-lo por evento do
   * poller pagaria o fechamento de dependências de novo a cada mudança no Voalle.
   * É o mapa que `aoTabelaMudar` usa para saber quem precisa perder cache.
   */
  private readonly queriesPorDashboard = new Map<string, string[]>();
  /**
   * Dashboard → nomes normalizados das tabelas que ele carrega. Calculado uma
   * vez na subida, do MESMO `planeja([dash], model)` que produz
   * `queriesPorDashboard` — duas travessias do plano para duas perguntas sobre
   * o mesmo plano divergiriam na primeira que uma delas deixasse de refazer.
   *
   * Serve para recortar o overlay antes de ele atravessar a fronteira da
   * worker: mandar as 7 tabelas vigiadas para uma página que usa uma só é
   * serializar delta que o outro lado vai ignorar, a cada cálculo.
   */
  private readonly tabelasPorDashboard = new Map<string, Set<string>>();
  /** Dashboard → calculadas que ele carrega (normalizadas), do mesmo `planeja`. */
  private readonly calculadasPorDashboard = new Map<string, Set<string>>();
  /** Conexões `GET /api/eventos` abertas — o SSE do poller de quase-realtime. */
  /** Cada conexão SSE aberta e de QUEM ela é — para fechar a de quem é derrubado. */
  private readonly assinantesSSE = new Map<http.ServerResponse, string>();
  /** Desliga o aviso de mudança de acesso (`AcessoDasTelas.aoMudar`). */
  private desligaAvisoDeAcesso: (() => void) | undefined;
  private readonly sseAbertasPorUsuario = new Map<string, number>();

  /**
   * Os contadores do F0 (ver `metricas.ts`). Somados no caminho quente, lidos em
   * `GET /api/saude`. Público para o teste poder afirmar sobre eles sem passar
   * por HTTP — um contador que ninguém confere é um número que se acredita.
   */
  readonly metricas = new Metricas();

  /**
   * Quantos pedidos com a MESMA chave de cache estão calculando agora.
   *
   * **Isto ainda não funde nada** — é a medição que justifica (ou não) o
   * single-flight da fase seguinte. Hoje N pedidos iguais em MISS viram N
   * cálculos, e o SSE torna essa rajada sincronizada por construção: um evento
   * acorda todos os navegadores com aquela página aberta, e como o escopo do
   * cache é o mesmo para todos (`escopo-cache.ts`), eles disputam a mesma
   * chave. `concorrentes_mesma_chave` é a marca d'água disso.
   */
  private readonly emCalculo = new Map<string, number>();

  /**
   * O single-flight (F2). Por chave de resposta, no máximo um cálculo no ar.
   *
   * Fica no `Servidor` e não em cada pedido porque o ponto dele é justamente
   * atravessar pedidos: dois `GET` diferentes, do mesmo recorte, têm de encontrar
   * o mesmo voo. Ver `voo-unico.ts`.
   */
  private readonly vooUnico = new VooUnico();

  /** Rate limiting de `/auth/*` e de `/api/*` — ver `limitador-taxa.ts`. Usam
   *  `this.opts.agora` (e não `Date.now()` direto) pelo mesmo motivo de todo
   *  outro relógio deste arquivo: um teste precisa poder avançar o tempo sem
   *  esperar de verdade. */
  private readonly limitadorAuth: LimitadorDeTaxa;
  /** Rotas que só respondem a quem fala direto com a api, nunca pelo proxy (S3, `seguranca.yaml`). */
  private readonly rotasSoLocais: ReadonlySet<string>;
  /** `seguranca.yaml` § `sessao` (S2). */
  private readonly politicaDeSessao: SpecDeSeguranca['sessao'];
  /** O TTL que vale: o pedido pela opção, mas nunca acima da spec (S2). */
  private readonly ttlSessaoHoras: number;
  /** `seguranca.yaml` § `filtros.modo` (S5). */
  private readonly modoDosFiltros: 'observar' | 'bloquear';
  /** As colunas que cada página aceita em `?filtro=`, calculadas na primeira vez (S5). */
  private readonly filtraveisPorPagina = new Map<string, Set<string>>();
  /** `usuario|pagina|coluna` já registrados no modo observar — um evento por trio, não por pedido. */
  private readonly filtrosForaJaVistos = new Set<string>();
  private readonly limitadorApi: LimitadorDeTaxa;
  private readonly limitadorPrefetch: LimitadorDeTaxa;

  /**
   * Intervalo do batimento do SSE, em ms. 25 s por um motivo concreto: o valor
   * tem de ficar ABAIXO do menor timeout de ociosidade no caminho, e 30 s ou
   * 60 s é o que a maioria dos intermediários usa por padrão.
   *
   * POR QUE EXISTE. `GET /api/eventos` mandava `: conectado` e depois ficava
   * MUDO até o poller achar mudança de verdade — o que pode levar horas numa
   * madrugada. Uma conexão silenciosa é indistinguível de uma conexão morta
   * para qualquer proxy no meio: o `nginx.conf` deste repositório dá
   * `proxy_read_timeout 1h`, mas o que estiver na frente dele (terminador de
   * TLS, balanceador da infraestrutura) não foi configurado por nós.
   *
   * O sintoma que isso evita é dos piores de diagnosticar: o `EventSource` do
   * navegador reconecta sozinho, então nada aparece quebrado — o realtime só
   * "às vezes não chega", e o log não registra nada.
   *
   * Comentário SSE (`:`), não `event:`: linha que o `EventSource` descarta sem
   * disparar handler nenhum. Custa 15 bytes por assinante a cada 25 s.
   */
  private static readonly BATIMENTO_SSE_MS = 25_000;


  /**
   * O reaquecimento em curso (F4), ou `null`. Um de cada vez, pelo mesmo motivo
   * que o `Aquecedor` tem o seu `#ocupado`: duas passadas simultâneas dobram o
   * pico de memória de uma máquina que já roda no limite, e a segunda só
   * recalcularia o que a primeira está calculando.
   */
  private reaquecendo: Promise<void> | null = null;
  /**
   * Páginas que um evento pediu para reaquecer ENQUANTO outro reaquecimento
   * corria. Sem isto, um evento que chega no meio seria perdido: o dado dele
   * ficaria invalidado e frio, e o próximo visitante pagaria o cálculo — que é
   * o defeito que a F4 existe para tirar.
   */
  private readonly reaquecerDepois = new Set<string>();

  /**
   * Página → instante do evento que a invalidou, enquanto ninguém pediu a
   * página ainda. É como `primeiro_get_pos_evento_*` sabe qual GET é "o
   * primeiro depois do evento" — a entrada é apagada no primeiro pedido de
   * gente, e o reaquecimento (que é `warmup`) não a consome.
   *
   * Cresce no máximo até o número de páginas declaradas, então não tem teto
   * artificial: um `Map` de 20 entradas de número não é vazamento.
   */
  private readonly eventoSemPedido = new Map<string, number>();

  /** `setInterval` do batimento. Só existe enquanto houver assinante. */
  private batimentoSSE: NodeJS.Timeout | null = null;
  /**
   * O carimbo do snapshot, com a procedência dele — ver `carimbo-vigiado.ts`.
   *
   * Substituiu um `string | null` memoizado atrás de um `fs.watch` com
   * `catch {}` vazio (B8). Construído no construtor porque `leDoDisco`
   * fecha sobre `this.opts`, que só existe depois dele.
   */
  private carimbo!: CarimboVigiado;
  /**
   * O manifesto e as tabelas calculadas por trás do carimbo GLOBAL — a mesma
   * leitura que `leDoDisco()` já faz, guardada para não reler o disco quando
   * `carimboDaPagina` precisa recalcular um hash ESCOPADO. Atualizados juntos,
   * exatamente quando `#memo` de `CarimboVigiado` é atualizado (a leitura de
   * disco só acontece ali, nunca no caminho quente do HTTP) — os dois nunca
   * divergem porque nascem da mesma chamada.
   */
  private manifestoMemo: Manifesto | null = null;
  private calculadasMemo = '';
  /** Motivos JÁ anunciados de queda para cálculo em linha — um log por motivo. */
  private readonly motivosDeFallback = new Set<string>();

  constructor(opts: ServidorOptions) {
    const { cache, aoFalharCache, verificadorGoogle, certificadosFirebase, piscinaWorkers, ...resto } = opts;
    this.piscina = piscinaWorkers ?? new PiscinaWorkers({ desativado: process.env.NODE_ENV === 'test' });
    // **A conta que a F3 precisa separar.** `worker_ms` mede a soma (espera +
    // cálculo) e não distingue "o cálculo é caro" de "o clique ficou atrás de
    // três aquecimentos" — que são problemas diferentes, com consertos
    // diferentes. Só a piscina sabe quando a tarefa saiu da fila, então a
    // separação nasce lá e é rotulada aqui: a piscina devolve um número de
    // prioridade, e quem sabe que 0 se chama `interactive` é este arquivo.
    this.piscina.medeCom(({ prioridade, esperaMs, execucaoMs }) => {
      const origem = ORIGENS[prioridade] ?? 'interactive';
      this.metricas.observa(`fila_ms_${origem}`, esperaMs);
      this.metricas.observa(`calculo_ms_${origem}`, execucaoMs);
    });
    this.verificadorGoogle = verificadorGoogle;
    this.certificadosFirebase = certificadosFirebase;

    this.opts = {
      agora: () => new Date(),
      identifica: (req) => identificaPorSessao(this.sessoes, req, this.politicaDoPedido(req)),
      aquecimento: () => ({ ativo: false, pronto: false }),
      tetoDeVisuaisMB: TETO_PADRAO_MB,
      tetoDoCacheDeRespostaMB: TETO_RESPOSTA_PADRAO_MB,
      googleClientId: '',
      firebaseProjectId: '',
      dominioCorporativo: 'sebratel.com.br',
      sessaoTtlHoras: Number.POSITIVE_INFINITY, // vale o da spec (S2), ver ttlSessaoHoras
      tokenInterno: '',
      authInternaAtiva: !opts.producao,
      cookieSecure: false,
      hub: HUB_DESLIGADO,
      producao: false,
      confiaNoProxy: false,
      batimentoSseMs: Servidor.BATIMENTO_SSE_MS,
      overlayRealtime: () => new Map(),
      estadoDoRedis: redisAusente,
      // Sem reaquecimento ligado, `aoTabelaMudar` emite o SSE na mesma volta —
      // o comportamento de antes da F4, e o de todo teste que não pede outra
      // coisa. `naoReaquece` é uma constante e não `async () => {}` para que a
      // comparação por identidade em `aoTabelaMudar` funcione.
      reaquece: naoReaquece,
      eventosDeSeguranca: SEM_GRAVACAO,
      ...resto,
    };
    this.lojaIa = this.opts.ia ?? criaLojaDeIaArquivo({ dir: this.opts.snapshotDir });
    const specSeg = leSpecDeSeguranca(this.opts.root);
    this.rotasSoLocais = new Set(specSeg.rotas_de_maquina.porta_publica_bloqueia);
    this.politicaDeSessao = specSeg.sessao;
    this.modoDosFiltros = this.opts.modoDosFiltros ?? specSeg.filtros.modo;
    // SESSAO_TTL_HORAS só encurta; ilegível (NaN, zero, negativo) vale o da spec.
    const ttlPedido = this.opts.sessaoTtlHoras;
    this.ttlSessaoHoras =
      Number.isFinite(ttlPedido) && ttlPedido > 0
        ? Math.min(ttlPedido, specSeg.sessao.ttl_horas)
        : specSeg.sessao.ttl_horas;
    this.limitadorAuth = new LimitadorDeTaxa(LIMITE_AUTH_TENTATIVAS, JANELA_AUTH_MS, () => this.opts.agora());
    this.limitadorApi = new LimitadorDeTaxa(LIMITE_API_POR_MINUTO, JANELA_API_MS, () => this.opts.agora());
    this.limitadorPrefetch = new LimitadorDeTaxa(LIMITE_PREFETCH_POR_MINUTO, JANELA_API_MS, () => this.opts.agora());
    this.completos = new CacheDeVisual({
      tetoBytes: this.opts.tetoDeVisuaisMB * 1024 * 1024,
      aoRecusar: (chave, bytes, teto) => {
        // Recusa não é falha, é orçamento — mas cala-la faria a lentidão daquele
        // visual parecer inexplicável. O `console.error` é o mesmo canal por onde
        // as outras notas do servidor saem.
        console.error(
          `[cache-visual] ${chave} não coube: ${(bytes / 1048576).toFixed(1)} MB ` +
            `contra um teto de ${(teto / 1048576).toFixed(0)} MB. ` +
            `A janela deste visual vai recalcular a cada clique.`,
        );
      },
    });
    this.model = SemanticModel.fromSpecsDir(path.join(opts.root, 'backend', 'specs'));
    this.dashboards = loadDashboards(path.join(opts.root, 'backend', 'specs'));
    this.layouts = carregaLayouts(path.join(opts.root, 'backend', 'specs', 'layout'));
    this.registry = QueryRegistry.fromSpecsDir(path.join(opts.root, 'backend', 'specs'));
    // Sem `cache` de fora (sem Redis), a memória é a ÚNICA camada — e precisa de
    // teto pelo mesmo motivo da camada rápida em `index.ts`: sem ele, cada carimbo
    // velho fica preso por 7 dias. Aqui despejar custa recálculo, não uma ida ao
    // Redis; ver `TETO_RESPOSTA_PADRAO_MB`.
    const adapter = cache ?? memoriaDaResposta(this.opts.tetoDoCacheDeRespostaMB);
    // `nome` quando o adapter tem um (`CacheEmCamadas` diz "MemoryCache+RedisCache"):
    // saber que o Redis entrou não basta, é preciso saber que ele entrou **atrás** da
    // memória e não no lugar dela.
    this.tipoDeCache = (adapter as { nome?: string }).nome ?? adapter.constructor.name;
    this.entradasDoCacheDeResposta = () => entradasDoCache(adapter);
    this.tetoDoCacheDeResposta = () => tetoDoCache(adapter);
    this.cache = new CacheDeResposta({
      cache: adapter,
      ...(aoFalharCache ? { aoFalhar: aoFalharCache } : {}),
    });
    this.cacheInsightsIa = new CacheInsightsIa({ armazenamento: this.cache });
    for (const dash of this.dashboards) {
      const plano = planeja([dash], this.model);
      this.queriesPorDashboard.set(dash.id, plano.queries);
      this.tabelasPorDashboard.set(dash.id, new Set(plano.tabelas.map((t) => normalizeName(t.nome))));
      this.calculadasPorDashboard.set(dash.id, new Set(plano.calculadas.map(normalizeName)));
    }

    // O carimbo e a procedência dele (F5). Construído por último porque
    // `leDoDisco` fecha sobre `this.opts`.
    this.carimbo = new CarimboVigiado({
      leDoDisco: () => {
        // Guardado aqui, e não recalculado em `carimboDaPagina`: esta é a
        // ÚNICA leitura de disco do carimbo (memoizada por `CarimboVigiado`
        // até o próximo `esquece()`), e um hash escopado por página reusa
        // exatamente este manifesto — nunca reabre o arquivo.
        this.manifestoMemo = leManifesto(this.opts.snapshotDir);
        this.calculadasMemo = carimboDasCalculadas(this.opts.snapshotDir);
        return carimboDoSnapshot(this.manifestoMemo, this.calculadasMemo);
      },
      // `null` (e não uma exceção) quando o diretório não existe: uma API sem
      // snapshot ainda não é uma API com o observador quebrado, e tratar as
      // duas do mesmo jeito faria a saúde acusar defeito onde só falta dado.
      vigia: (aoMudar, aoMorrer) => {
        if (!fs.existsSync(this.opts.snapshotDir)) return null;
        const w = fs.watch(this.opts.snapshotDir, () => aoMudar());
        // **Sem este ouvinte o processo MORRE** quando o watch quebra em tempo
        // de execução: `fs.watch` devolve um `EventEmitter` com zero ouvintes
        // de `error`, e um `error` sem ouvinte vira exceção não tratada. Mesmo
        // defeito que o `ioredis` tinha antes da F2.1, em outro módulo.
        w.on('error', (err: unknown) => {
          w.close();
          aoMorrer(err);
        });
        return w;
      },
      agora: () => this.opts.agora(),
    });
    // A configuração de acesso mudou (tela de Permissões ou banco): as telas abertas
    // refazem o menu sem F5. Ver `avisaAcessos`.
    this.desligaAvisoDeAcesso = this.opts.acesso.aoMudar?.(() => this.avisaAcessos());
  }

  /** O segredo desta subida, para `index.ts` repassar ao `Aquecedor` — ver o
   *  campo `segredoAquecedor` acima para o porquê de existir. */
  segredoInterno(): string {
    return this.segredoAquecedor;
  }

  /**
   * O cálculo está indo para a piscina de workers?
   *
   * Existe para o TESTE poder AFIRMAR em qual dos dois caminhos ele está. O
   * defeito que a F1 consertou vivia exatamente na diferença entre eles, e um
   * teste de overlay que rodasse sem querer no ramo de fallback passaria verde
   * sem provar nada — foi assim que o buraco sobreviveu (ver
   * `backend/api/test/overlay-worker.test.ts`).
   */
  get piscinaAtiva(): boolean {
    return this.piscina.ativa;
  }

  /** O `http.Server`, sem escutar porta nenhuma — quem escuta é o `index.ts`.
   *
   *  `maxHeaderSize` explícito (e não o padrão implícito do Node) para que um
   *  teste possa afirmar o número, em vez de confiar num padrão que muda
   *  entre versões do runtime. */
  criaHttp(): http.Server {
    return http.createServer({ maxHeaderSize: 16_384 }, (req, res) => {
      // A duração é medida AQUI, e não dentro de `pagina()`, porque aqui ela
      // cobre toda saída: 200, 404 de página inexistente, 400 de filtro
      // ilegível, 409 de snapshot faltando e a exceção que vira 500. Medir por
      // dentro exigiria uma linha em cada `return`, e a primeira esquecida
      // faria a média mentir para baixo — justamente nos casos que interessam.
      const t0 = Date.now();
      const rota = (req.url ?? '/').split('?')[0] ?? '/';
      if (rota.startsWith('/api/dashboards/')) {
        res.on('finish', () => this.metricas.observa('get_pagina_ms', Date.now() - t0));
      }
      this.atende(req, res).catch((err: unknown) => {
        this.metricas.conta('erros_500');
        // O detalhe completo (mensagem + stack) vai SEMPRE para o log, com um
        // id — é o que permite investigar de verdade. O que sai na resposta
        // HTTP é que muda: fora de produção, `err.message` ajuda a depurar
        // local (é o que todo teste hoje espera); em produção, uma exceção
        // interna pode citar caminho de arquivo, nome de coluna, ou detalhe de
        // driver — nada disso é para quem só pediu um dashboard.
        const id = crypto.randomUUID();
        const detalhe = err instanceof Error ? (err.stack ?? err.message) : String(err);
        console.error(`[erro-500] ${id}: ${detalhe}`);
        responde(
          res,
          500,
          this.opts.producao
            ? { erro: 'Erro interno.', id }
            : { erro: err instanceof Error ? err.message : String(err), id },
        );
      });
    });
  }

  destroi(): void {
    if (this.timerDasJuntadas !== null) clearTimeout(this.timerDasJuntadas);
    this.timerDasJuntadas = null;
    this.carimbo.para();
    this.desligaBatimento();
    this.desligaAvisoDeAcesso?.();
    this.piscina.destroi();
  }


  /**
   * Uma linha de log por negativa de segurança — 401, 403, 429. Até
   * 17/09/2026 (teste de intrusão ASVS V7.2) nenhuma delas registrava nada:
   * brute force de `TOKEN_INTERNO`, enumeração de sessão, varredura de CSRF e
   * saturação do rate limit passavam invisíveis, sem trilha para detecção nem
   * forense — o gap A09 do OWASP. O próprio `limitador-taxa.ts` existe para
   * conter brute force, mas o bloqueio não gerava evento.
   *
   * Imprime SÓ metadado — `status`, `ip` (a mesma chave que o limitador conta,
   * via `ipDoPedido`), `rota` e um `motivo` curto. **Nunca** corpo, token, valor
   * de header ou dado de cliente (regra do `snapshot/` em CLAUDE.md). Vai por
   * `console.warn`, canal separado do `[erro-500]` (que é `console.error`), no
   * mesmo estilo de prefixo entre colchetes do resto do arquivo.
   */
  private registraEventoSeg(req: http.IncomingMessage, status: number, motivo: string, email?: string): void {
    const ip = ipDoPedido(req, this.opts.confiaNoProxy ?? false);
    const rota = (req.url ?? '/').split('?')[0] ?? '/';
    console.warn(`[seg] status=${status} ip=${ip} metodo=${req.method ?? '?'} rota=${rota} motivo=${motivo}`);
    // E no banco (`eventos-seguranca.ts`, ACHADOS #208), onde sobrevive ao container.
    const tipo: TipoDeEvento = motivo.includes('csrf')
      ? 'csrf'
      : motivo === 'token-interno-invalido' || motivo === 'login-recusado'
        ? 'login_failed'
        : status === 429
          ? 'rate_limited'
          : status === 401
            ? 'unauthorized'
            : 'forbidden';
    this.opts.eventosDeSeguranca.registra({ tipo, status, email: email ?? null, ip, metodo: req.method ?? '?', rota, motivo });
  }

  /** O que a sessão nova guarda de quem a criou (S2): o relógio do servidor e o IP. */
  private dadosDaSessaoNova(
    req: http.IncomingMessage,
    perfil: { foto?: string; nome?: string } = {},
  ): { agora: number; ip: string; foto?: string; nome?: string } {
    return {
      agora: this.opts.agora().getTime(),
      ip: ipDoPedido(req, this.opts.confiaNoProxy ?? false),
      ...(perfil.foto ? { foto: perfil.foto } : {}),
      ...(perfil.nome ? { nome: perfil.nome } : {}),
    };
  }

  /** Evento de sessão (S2) — não é negativa, então não passa por `registraEventoSeg`. */
  private registraEventoDeSessao(
    req: http.IncomingMessage,
    tipo: 'sessao_ip_mudou' | 'sessao_derrubada',
    email: string,
    motivo: string,
  ): void {
    const ip = ipDoPedido(req, this.opts.confiaNoProxy ?? false);
    const rota = (req.url ?? '/').split('?')[0] ?? '/';
    console.warn(`[seg] ${tipo} ip=${ip} rota=${rota} motivo=${motivo}`);
    this.opts.eventosDeSeguranca.registra({ tipo, status: 200, email, ip, metodo: req.method ?? '?', rota, motivo: motivo.slice(0, 64) });
  }

  /** Login bem-sucedido — só no banco; no log do container ele nunca apareceu. */
  private registraLogin(req: http.IncomingMessage, email: string): void {
    this.opts.eventosDeSeguranca.registra({
      tipo: 'login_ok',
      status: 200,
      email,
      ip: ipDoPedido(req, this.opts.confiaNoProxy ?? false),
      metodo: 'POST',
      rota: (req.url ?? '/').split('?')[0] ?? '/',
    });
  }

  private async atende(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    // Chamado antes de qualquer roteamento — cobre 200, 401, 404, 405 e 500
    // por igual, mesmo espírito da medição de duração em `criaHttp()`.
    aplicaHeadersDeSeguranca(res, {
      cookieSecure: this.opts.cookieSecure,
      firebaseProjectId: this.opts.firebaseProjectId,
      // Com HUB_ONLY o HUBBI enquadra a tela (quando é a API que a serve, no `npm start`;
      // na stack, quem serve o HTML é o `web`, e a mesma regra está no `nginx.web.conf`).
      ...(this.opts.hub.only ? { quadros: QUADROS_DO_HUB } : {}),
    });

    const url = new URL(req.url ?? '/', 'http://localhost');
    let rotaBruta = url.pathname;
    while (rotaBruta.endsWith('/')) rotaBruta = rotaBruta.slice(0, -1);
    const rota = rotaBruta || '/';

    // Autenticação: as ÚNICAS rotas que aceitam POST, e as únicas que criam ou
    // apagam estado (sessão) em vez de servir dado calculado. Ficam ANTES de
    // qualquer outra guarda — pedir login não pode exigir já estar logado, e
    // a guarda de método abaixo é justamente o que barraria um POST.
    // S3: rota de máquina não responde a pedido que passou por proxy. O nginx escreve
    // `X-Real-IP` em todo pedido, e o cliente não consegue apagá-lo; as ferramentas que
    // usam estas rotas falam direto com 127.0.0.1:3100, sem o cabeçalho. É a segunda
    // camada: a primeira é o próprio nginx devolver 404.
    if (this.rotasSoLocais.has(rota) && req.headers['x-real-ip'] !== undefined) {
      this.registraEventoSeg(req, 404, 'rota-de-maquina-pelo-proxy');
      responde(res, 404, { erro: `Rota '${rota}' não existe.` });
      return;
    }

    if (rota.startsWith('/auth/') && req.method === 'POST') {
      // CSRF: defesa em profundidade sobre o que `SameSite=Lax`
      // (`identidade.ts`) já impede na prática. Só recusa quando `Origin` (ou,
      // na ausência dele, `Referer`) vier presente E discordar do `Host` do
      // pedido — sem nenhum dos dois (chamada servidor-a-servidor, ex.
      // `backend/tools/tela` batendo direto na API), passa: não há navegador aqui para
      // o SameSite proteger, e o segredo (senha do Google/Firebase, ou
      // TOKEN_INTERNO) é quem faz a guarda real.
      if (!this.origemPermitida(req)) {
        this.registraEventoSeg(req, 403, 'csrf-origem-divergente');
        responde(res, 403, { erro: 'Origem do pedido não corresponde ao host — recusado (proteção CSRF).' });
        return;
      }
      const decisaoDeTaxa = this.limitadorAuth.registra(ipDoPedido(req, this.opts.confiaNoProxy ?? false));
      if (!decisaoDeTaxa.permite) {
        this.registraEventoSeg(req, 429, 'rate-limit-auth');
        res.setHeader('Retry-After', String(decisaoDeTaxa.retryAposSegundos));
        responde(res, 429, { erro: 'Muitas tentativas de login. Tente novamente mais tarde.' });
        return;
      }
    }
    // O que a tela de entrada precisa saber antes de desenhar: botão do Google, ou
    // "Acesse pelo HUBBI". Público e sem segredo nenhum.
    if (rota === '/auth/config' && req.method === 'GET') {
      res.setHeader('Cache-Control', 'no-store');
      responde(res, 200, { hub: this.opts.hub.sso, hubOnly: this.opts.hub.only, hubUrl: this.opts.hub.url });
      return;
    }
    if (rota === '/auth/hub' && req.method === 'POST') return this.autenticaHub(req, res);
    // HUB_ONLY: todo outro login é recusado AQUI, no servidor — não só escondido na tela.
    // Sem exceção de admin; a porta de emergência é HUB_ONLY=false + redeploy.
    if (
      this.opts.hub.only &&
      req.method === 'POST' &&
      (rota === '/auth/google' || rota === '/auth/firebase' || rota === '/auth/interno')
    ) {
      this.registraEventoSeg(req, 403, 'hub-only-outro-login');
      responde(res, 403, { erro: 'Acesse pelo HUBBI.', codigo: 'HUB_ONLY', publico: true });
      return;
    }
    if (rota === '/auth/google' && req.method === 'POST') return this.autenticaGoogle(req, res);
    if (rota === '/auth/firebase' && req.method === 'POST') return this.autenticaFirebase(req, res);
    if (rota === '/auth/interno' && req.method === 'POST') return this.autenticaInterno(req, res);
    if (rota === '/auth/logout' && req.method === 'POST') return this.logout(req, res);

    // As escritas fora de `/auth/*` são a gestão de acessos e o contador leve de abertura.
    // O CSRF aqui é mais estrito que o de `/auth/*`: sem `Origin`/`Referer` também recusa —
    // estas rotas só têm um cliente legítimo, a tela, e a tela é um navegador.
    const ehGestaoDeAcesso = rota === '/api/admin/acessos' || rota.startsWith('/api/admin/acessos/');
    const ehGestaoDeSessao = rota === '/api/admin/sessoes' || rota.startsWith('/api/admin/sessoes/');
    const ehConsultaDeUso = rota === '/api/admin/uso';
    // As metas de negocio (aba "Metas", 12/11/2026): GET le, POST grava. Mesma protecao
    // CSRF estrita da gestao de acesso — a unica cliente legitima e a tela.
    const ehGestaoDeMetas = rota === '/api/admin/metas' || rota.startsWith('/api/admin/metas/');
    const ehGestaoDeIa = rota === '/api/admin/ia' || rota.startsWith('/api/admin/ia/');
    const ehGestaoDeTiposProtocolo =
      rota === '/api/admin/tipos-protocolo' || rota.startsWith('/api/admin/tipos-protocolo/');
    const ehTiposProtocoloAtivos = rota === '/api/tipos-protocolo/ativos';
    const ehInsightsVisual = /^\/api\/dashboards\/[^/]+\/insights\/[^/]+$/.test(rota);
    const ehRegistroDeUso = rota === '/api/uso/abertura';
    const ehPedidoDeRefresh = rota === '/api/refresh';
    if ((ehRegistroDeUso || ehPedidoDeRefresh) && req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      responde(res, 405, { erro: 'Esta rota aceita somente POST.' });
      return;
    }
    if ((ehGestaoDeAcesso || ehGestaoDeSessao || ehGestaoDeMetas || ehGestaoDeIa || ehGestaoDeTiposProtocolo || ehInsightsVisual || ehRegistroDeUso || ehPedidoDeRefresh) && req.method === 'POST') {
      const temOrigem = typeof req.headers.origin === 'string' || typeof req.headers.referer === 'string';
      if (!temOrigem || !this.origemPermitida(req)) {
        this.registraEventoSeg(req, 403, 'csrf-gestao-de-acesso');
        responde(res, 403, { erro: 'Origem do pedido ausente ou diferente do host — recusado (proteção CSRF).' });
        return;
      }
    } else if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.setHeader('Allow', 'GET, HEAD, POST');
      responde(res, 405, {
        erro: `Método ${req.method} não existe nesta rota. A API é somente leitura ` +
          `— as únicas exceções são POST /auth/google, /auth/firebase, /auth/interno, /auth/logout` +
          `, /api/admin/acessos/* (gestão de acessos, só admin/dev), /api/admin/sessoes/* (só admin)` +
          `, /api/admin/metas (a meta de negócio, só quem tem a aba "Metas")` +
          `, /api/admin/tipos-protocolo/* (só admin)` +
          ` e /api/uso/abertura (a própria pessoa registra a aba aberta).`,
      });
      return;
    }

    // O Aquecedor bate nestas mesmas rotas por HTTP, de propósito (ver o
    // comentário de `segredoAquecedor` acima) — reconhecê-lo aqui, antes do
    // cookie de sessão, é o que evita ele levar 401 de si mesmo.
    const cabecalhoAquecedor = req.headers['x-aquecedor-interno'];
    const ehAquecedor =
      typeof cabecalhoAquecedor === 'string' && cabecalhoAquecedor === this.segredoAquecedor;

    // /api/saude fica de fora da guarda de sessão: quem bate nela é o
    // healthcheck do container (docker-compose.prod.yml), que não tem como
    // logar. Mas o corpo inteiro só vai para quem está logado ou para a própria
    // máquina: ele repassa mensagens de erro cruas das fontes, e em 13/10/2026
    // publicava o IP e a porta do banco do Voalle para a rede inteira, sem login.
    if (rota === '/api/saude') {
      const semLogin = this.semProvedorDeLogin();
      let autenticado = ehAquecedor;
      // Quem lê o erro cru: a própria máquina, o Aquecedor, a ferramenta interna, dev e
      // admin. Pessoa comum logada recebe a mesma saúde sem ele — ver `semErroCru`.
      let operador = ehAquecedor || semLogin;
      try {
        const quem = this.opts.identifica(req);
        autenticado ||= quem !== null || semLogin;
        if (quem) {
          operador ||= quem.papeis.includes('interno') || this.opts.acesso.papelDe(quem) !== 'viewer';
        }
      } catch {
        // Identificação quebrada não pode derrubar o healthcheck: vale como anônimo.
      }
      const enderecoRemoto = req.socket.remoteAddress;
      operador ||= saudeCompletaPara({ autenticado: false, enderecoRemoto });
      return this.saude(res, saudeCompletaPara({ autenticado, enderecoRemoto }), operador);
    }

    // Quem está pedindo. `null` sem sessão válida — e é aqui, antes de
    // qualquer roteamento de `/api/*`, que isso vira 401 (docs/DEPLOY.md
    // §2.1: "um pedido sem sessão válida recebe 401 antes do roteamento").
    // A chave do cache carrega o usuário desde antes do login existir, para
    // que nenhum recorte futuro possa ser servido para a pessoa errada.
    // O SSE da sessão do HUBBI chega com bilhete na URL (ver `bilhetesDoSse`). Bilhete
    // presente e inválido é 401 — nunca cai no `dev-local` nem no cookie.
    const bilhete = rota === '/api/eventos' ? url.searchParams.get('bilhete') : null;
    const quem = ehAquecedor
      ? { usuario: 'aquecedor-interno', papeis: ['interno'] }
      : bilhete !== null
        ? this.identificaPorBilhete(req, bilhete)
        : this.opts.identifica(req) ??
          // O bypass `dev-local` só vale quando NENHUM provedor está configurado.
          // Tem de citar os dois: com o Firebase ligado e o GIS desligado (que é o
          // arranjo normal depois de 16/09/2026), olhar só o `googleClientId`
          // voltaria a servir `/api/*` sem sessão — o defeito de 04/09 de novo,
          // por outra porta. Ver `portao-login.ts`. A entrada pelo HUBBI conta como
          // provedor: com ela ligada, não há `dev-local`.
          (this.semProvedorDeLogin() ? { usuario: 'dev-local', papeis: ['sem-login'] } : null);

    // **"Tenho sessão?" — sempre 200, só um booleano (20/10/2026).** A tela abria otimista,
    // pedia `/api/dashboards` e `/api/eventos`, levava 401 e só então mostrava o login: o
    // Chrome registrava os dois 401 em vermelho no console de quem nem tinha entrado. Com
    // esta pergunta antes, a tela de login não faz pedido nenhum que falhe. Barrado
    // (suspenso, Senior) conta como sem sessão — o login mostra o motivo ao tentar.
    if (rota === '/auth/sessao' && req.method === 'GET') {
      const logado = quem !== null && !ehAquecedor && this.opts.acesso.bloqueio(quem) === null;
      res.setHeader('Cache-Control', 'no-store');
      responde(res, 200, { logado });
      return;
    }

    if (rota.startsWith('/api/')) {
      // O Aquecedor fica isento — ele bate nestas rotas em rajada de
      // propósito (reaquecimento pós-evento, F4), e é reconhecimento pelo
      // mesmo segredo por processo que já o isenta do 401 logo abaixo.
      if (!ehAquecedor) {
        const limitador =
          url.searchParams.get('origem') === 'prefetch' ? this.limitadorPrefetch : this.limitadorApi;
        const decisaoDeTaxa = limitador.registra(ipDoPedido(req, this.opts.confiaNoProxy ?? false));
        if (!decisaoDeTaxa.permite) {
          this.registraEventoSeg(req, 429, 'rate-limit-api');
          res.setHeader('Retry-After', String(decisaoDeTaxa.retryAposSegundos));
          responde(res, 429, { erro: 'Muitas requisições. Tente novamente mais tarde.' });
          return;
        }
      }
      if (ehTiposProtocoloAtivos && this.tokenTiposProtocoloValido(req)) {
        return await this.tiposProtocoloAtivos(res);
      }
      if (!quem) {
        this.registraEventoSeg(req, 401, 'sessao-ausente-ou-invalida');
        responde(res, 401, { erro: 'Sessão inválida ou ausente. Faça login em /auth/firebase ou /auth/google.' });
        return;
      }
      // Barrada DEPOIS de logar (suspensa agora, entrou de férias na Senior, acesso
      // venceu): as sessões dela caem e a tela volta para o login, que mostra o motivo.
      const bloqueio = this.opts.acesso.bloqueio(quem);
      if (bloqueio) {
        if (this.derrubaSessoes(quem.usuario) > 0) {
          this.registraEventoDeSessao(req, 'sessao_derrubada', quem.usuario, `bloqueio-${bloqueio.origem}`);
        }
        responde(res, 401, { erro: bloqueio.motivo, publico: true });
        return;
      }
      if (ehRegistroDeUso) return this.registraAbertura(req, res, url, quem, ehAquecedor);
      if (ehPedidoDeRefresh) return await this.pedeAtualizacaoImediata(res);
      if (ehConsultaDeUso) return this.usoDasTelas(res, url, quem, req);
      if (ehGestaoDeAcesso) return this.gestaoDeAcesso(req, res, rota, quem);
      if (ehGestaoDeSessao) return this.gestaoDeSessao(req, res, rota, quem);
      if (ehGestaoDeMetas) return this.gestaoDeMetas(req, res, rota, quem);
      if (ehGestaoDeIa) return this.gestaoDeIa(req, res, rota, quem);
      if (ehGestaoDeTiposProtocolo) return await this.gestaoDeTiposProtocolo(req, res, rota, url, quem);
      if (ehTiposProtocoloAtivos) return await this.tiposProtocoloAtivos(res);
      if (rota === '/api/insights' || rota.startsWith('/api/insights/')) return await this.insightsDaInstalacao(req, res, rota, quem);
      if (rota === '/api/dashboards') return this.lista(res, quem);
      if (rota === '/api/eventos/bilhete') return this.emiteBilheteDoSse(req, res);
      if (rota === '/api/eventos') return this.eventos(req, res, quem);
      if (rota.startsWith('/api/dashboards/')) {
        // `<id>` ou `<id>/valores`. O `id` é decodificado depois do corte: há página
        // com acento, e decodificar antes faria um `%2F` no nome virar separador.
        const resto = rota.slice('/api/dashboards/'.length);
        const barra = resto.indexOf('/');
        // `decodeURIComponent` LANÇA (`URIError`) em `%` sem dois hexadecimais
        // atrás (`%ZZ`, `%`, `%c0%ae`). Sem esta guarda a exceção subia até o
        // catch de topo de `criaHttp()` e virava 500 — sujando o contador
        // `erros_500` que `/api/saude` vigia, por uma entrada que é só malformada.
        // Entrada malformada é 400 do cliente, não erro do servidor. Medido em
        // 17/09/2026 (teste de intrusão ASVS V5.1.4). É o único `decodeURIComponent`
        // no caminho do pedido — a querystring usa `URLSearchParams`, que degrada.
        let id: string;
        try {
          id = decodeURIComponent(barra === -1 ? resto : resto.slice(0, barra));
        } catch {
          responde(res, 400, { erro: 'Identificador de página com percent-encoding inválido.' });
          return;
        }
        const sub = barra === -1 ? '' : resto.slice(barra + 1);

        // O portão de aba (`permissoes.ts`), ANTES de qualquer leitura de cache: o
        // cache é compartilhado entre quem pode abrir a aba, então a pergunta "pode?"
        // tem de vir antes de "já tenho pronto?". Página inexistente segue para o 404
        // de sempre — os ids não são segredo (estão no bundle da tela).
        if (this.dashboards.some((d) => d.id === id) && !this.opts.acesso.podeVer(quem, id)) {
          this.registraEventoSeg(req, 403, 'aba-sem-acesso', quem.usuario);
          responde(res, 403, { erro: 'Você não tem acesso a esta aba. Peça a um administrador do dashboard.' });
          return;
        }

        if (sub === '') return this.pagina(res, id, url, quem, req);
        if (sub === 'valores') return this.valores(res, id, url, quem);
        if (sub === 'layout') return this.layoutDe(res, id);
        if (sub.startsWith('insights/')) {
          let visualId: string;
          try {
            visualId = decodeURIComponent(sub.slice('insights/'.length));
          } catch {
            responde(res, 400, { erro: 'Identificador de visual com percent-encoding inválido.' });
            return;
          }
          return this.insightsDoVisual(req, res, id, visualId, url, quem);
        }
        responde(res, 404, {
          erro: `'${sub}' não existe em /api/dashboards/${id}. As sub-rotas: valores, layout, insights/<visualId>.`,
        });
        return;
      }
      responde(res, 404, { erro: `Rota '${rota}' não existe. Veja GET /api/saude.` });
      return;
    }

    // A tela (estático) é servida SEM sessão de propósito — é ela que mostra
    // o botão de login. A própria aplicação React decide o que desenhar
    // conforme as chamadas a /api/* voltarem 200 ou 401.
    serveEstatico(res, this.opts.webDir, rota);
  }

  // -------------------------------------------------------------- login

  /** Nenhum provedor de login configurado — o único caso do bypass `dev-local`. */
  private semProvedorDeLogin(): boolean {
    return !this.opts.googleClientId && !this.opts.firebaseProjectId && !this.opts.hub.sso;
  }

  /** A política de sessão (S2) aplicada a cada identificação, e o HUB_ONLY. */
  private politicaDoPedido(req: http.IncomingMessage): PoliticaDeSessao {
    return {
      ociosidadeMs: this.politicaDeSessao.ociosidade_minutos * 60_000,
      agora: this.opts.agora().getTime(),
      ip: ipDoPedido(req, this.opts.confiaNoProxy ?? false),
      aoTrocarIp: (usuario, de) => this.registraEventoDeSessao(req, 'sessao_ip_mudou', usuario, `ip-anterior=${de}`),
      exigeHub: this.opts.hub.only,
    };
  }

  private identificaPorBilhete(req: http.IncomingMessage, bilhete: string): Identidade | null {
    const agora = this.opts.agora().getTime();
    for (const [b, v] of this.bilhetesDoSse) if (v.expiraEm <= agora) this.bilhetesDoSse.delete(b);
    const achado = this.bilhetesDoSse.get(bilhete);
    if (!achado) return null;
    this.bilhetesDoSse.delete(bilhete);
    return identificaPorSessao(this.sessoes, req, { ...this.politicaDoPedido(req), token: achado.token });
  }

  /**
   * `GET /api/eventos/bilhete` — só para a sessão que anda no cabeçalho (a do HUBBI). O
   * cookie já chega sozinho ao `EventSource`, então sessão de cookie não precisa disto.
   */
  private emiteBilheteDoSse(req: http.IncomingMessage, res: http.ServerResponse): void {
    const token = tokenDoCabecalho(req);
    if (!token) {
      responde(res, 400, { erro: 'O bilhete do tempo real é só para a sessão do HUBBI (cabeçalho Authorization).' });
      return;
    }
    const agora = this.opts.agora().getTime();
    for (const [b, v] of this.bilhetesDoSse) if (v.expiraEm <= agora) this.bilhetesDoSse.delete(b);
    const bilhete = crypto.randomUUID();
    this.bilhetesDoSse.set(bilhete, { token, expiraEm: agora + 60_000 });
    res.setHeader('Cache-Control', 'no-store');
    responde(res, 200, { bilhete });
  }

  /**
   * `POST /auth/hub { token }` — troca o token do HUBBI (`?sso_token=`) por uma sessão
   * nossa, `via: 'hub'`, que a tela guarda no `sessionStorage` da aba e manda no
   * `Authorization`. NÃO há `Set-Cookie`: uma sessão em cookie iria para todas as abas.
   *
   * **Sessão única (decisão do Erick, 20/10/2026), adaptada.** Cada clique no cartão do
   * HUBBI abre uma aba com sessão própria; derrubar as outras abas do HUBBI tiraria do ar
   * quem abriu dois cartões. Então a entrada pelo HUBBI derruba só as sessões de
   * Google/Firebase da pessoa, e as abas do HUBBI convivem até vencer (8 h, ou 2 h
   * paradas). O teto de conexões de tempo real por pessoa continua valendo.
   */
  private async autenticaHub(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (!this.opts.hub.sso) {
      responde(res, 404, { erro: 'A entrada pelo HUBBI não está ligada neste ambiente.' });
      return;
    }
    let corpo: unknown;
    try {
      corpo = parseJsonSeguro(await leCorpo(req));
    } catch {
      responde(res, 400, { erro: 'Corpo inválido — esperado JSON com { token }.' });
      return;
    }
    let identidade: { email: string; nome: string };
    try {
      identidade = confereTokenHub((corpo as { token?: unknown } | null)?.token, {
        segredo: this.opts.hub.segredo,
        appIds: this.opts.hub.appIds,
        usados: this.tokensDoHubUsados,
        dominio: this.opts.dominioCorporativo,
        agora: Math.floor(this.opts.agora().getTime() / 1000),
      });
    } catch (e) {
      const motivo = e instanceof ErroHub ? e.motivo : 'erro';
      this.registraEventoSeg(req, 401, `hub-${motivo.replaceAll(' ', '-')}`);
      responde(res, 401, {
        erro: 'Não foi possível entrar pelo HUBBI. Feche esta tela e abra o painel de novo pelo HUBBI.',
        publico: true,
      });
      return;
    }
    if (this.recusaLoginBarrado(req, res, identidade.email)) return;
    this.registraLogin(req, identidade.email);
    if (this.derrubaSessoes(identidade.email, (s) => s.via !== 'hub') > 0) {
      this.registraEventoDeSessao(req, 'sessao_derrubada', identidade.email, 'novo-login-hubbi');
    }
    const agora = this.opts.agora().getTime();
    const token = criaSessao(this.sessoes, identidade.email, this.ttlSessaoHoras, {
      ...this.dadosDaSessaoNova(req, { nome: identidade.nome }),
      via: 'hub',
    });
    res.setHeader('Cache-Control', 'no-store');
    responde(res, 200, {
      token,
      expiraEm: new Date(agora + this.ttlSessaoHoras * 3_600_000).toISOString(),
      usuario: identidade.email,
    });
  }

  /**
   * A guarda de CSRF das rotas `/auth/*` (ver `atende()`). `true` quando não
   * há `Origin` nem `Referer` (chamada sem navegador) OU quando o que veio
   * bate com o `Host` do próprio pedido — comparando só host:porta, nunca o
   * esquema: comparar `https://` também travaria o dia em que um
   * terminador de TLS na frente falar `https` com o navegador e `http` com
   * este processo (`X-Forwarded-Proto`, já citado em `nginx.conf`).
   */
  private origemPermitida(req: http.IncomingMessage): boolean {
    const origem = req.headers.origin;
    const referer = req.headers.referer;
    const bruta = typeof origem === 'string' ? origem : typeof referer === 'string' ? referer : null;
    if (bruta === null) return true;
    try {
      return new URL(bruta).host === req.headers.host;
    } catch {
      // Origin/Referer ilegível não é um host que bate — fecha, não abre.
      return false;
    }
  }

  private async autenticaGoogle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    let corpo: unknown;
    try {
      corpo = parseJsonSeguro(await leCorpo(req));
    } catch {
      responde(res, 400, { erro: 'Corpo inválido — esperado JSON com { idToken }.' });
      return;
    }
    const idToken = (corpo as { idToken?: unknown } | null)?.idToken;
    if (typeof idToken !== 'string' || idToken === '') {
      responde(res, 400, { erro: 'Faltou "idToken" no corpo do pedido.' });
      return;
    }
    if (!this.opts.googleClientId) {
      // Falha FECHADA: sem client id configurado, nenhum token — nem um de
      // verdade do Google — consegue logar. Ver ServidorOptions.googleClientId.
      responde(res, 401, { erro: 'Login não configurado neste ambiente (GOOGLE_CLIENT_ID ausente).' });
      return;
    }
    const identidade = await verificaIdToken(idToken, {
      clientId: this.opts.googleClientId,
      dominioCorporativo: this.opts.dominioCorporativo,
      ...(this.verificadorGoogle ? { cliente: this.verificadorGoogle } : {}),
    });
    if (!identidade) {
      this.registraEventoSeg(req, 401, 'login-recusado');
      responde(res, 401, {
        erro: `Não foi possível entrar com esta conta. Use a sua conta @${this.opts.dominioCorporativo}.`,
        publico: true,
      });
      return;
    }
    if (this.recusaLoginBarrado(req, res, identidade.email)) return;
    this.registraLogin(req, identidade.email);
    const token = this.abreSessaoUnica(req, identidade);
    res.setHeader('Set-Cookie', cookieDeSessao(token, this.ttlSessaoHoras, this.opts.cookieSecure));
    responde(res, 200, { usuario: identidade.email });
  }

  /**
   * O mesmo login, pelo Firebase Authentication — a tela usa ESTE desde
   * 16/09/2026 (decisão do Erick). O contrato de resposta é idêntico ao de
   * `/auth/google`: mesmo cookie, mesma sessão, mesmo `{ usuario }`. É o que
   * torna a troca invisível para `App.tsx` e para o cache de resposta.
   *
   * O que NÃO é idêntico é a checagem de domínio — o token do Firebase não tem
   * o claim `hd`. Leia o cabeçalho de `auth-firebase.ts` antes de supor que as
   * duas rotas oferecem a mesma garantia.
   */
  private async autenticaFirebase(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    let corpo: unknown;
    try {
      corpo = parseJsonSeguro(await leCorpo(req));
    } catch {
      responde(res, 400, { erro: 'Corpo inválido — esperado JSON com { idToken }.' });
      return;
    }
    const idToken = (corpo as { idToken?: unknown } | null)?.idToken;
    if (typeof idToken !== 'string' || idToken === '') {
      responde(res, 400, { erro: 'Faltou "idToken" no corpo do pedido.' });
      return;
    }
    if (!this.opts.firebaseProjectId) {
      // Falha FECHADA, igual a `/auth/google`: sem projeto configurado, nenhum
      // token — nem um emitido de verdade pelo Firebase — cria sessão.
      responde(res, 401, { erro: 'Login não configurado neste ambiente (FIREBASE_PROJECT_ID ausente).' });
      return;
    }
    const identidade = await verificaIdTokenFirebase(idToken, {
      projectId: this.opts.firebaseProjectId,
      dominioCorporativo: this.opts.dominioCorporativo,
      ...(this.certificadosFirebase ? { certificados: this.certificadosFirebase } : {}),
    });
    if (!identidade) {
      this.registraEventoSeg(req, 401, 'login-recusado');
      responde(res, 401, {
        erro: `Não foi possível entrar com esta conta. Use a sua conta @${this.opts.dominioCorporativo}.`,
        publico: true,
      });
      return;
    }
    if (this.recusaLoginBarrado(req, res, identidade.email)) return;
    this.registraLogin(req, identidade.email);
    const token = this.abreSessaoUnica(req, identidade);
    res.setHeader('Set-Cookie', cookieDeSessao(token, this.ttlSessaoHoras, this.opts.cookieSecure));
    responde(res, 200, { usuario: identidade.email });
  }

  /**
   * **Uma sessão por pessoa (decisão do Erick, 20/10/2026).** O login novo derruba as
   * sessões anteriores do mesmo e-mail: o outro navegador leva 401 no próximo pedido
   * (ou no próximo aviso do tempo real) e volta para a tela de login. Derrubar o antigo,
   * e não recusar o novo, é de propósito: recusar travaria fora quem fechou o navegador
   * sem sair, até a sessão vencer. Vale para `/auth/google` e `/auth/firebase`; a de
   * máquina (`/auth/interno`, que nem existe em produção) segue podendo ter várias.
   */
  /**
   * O token do Google é válido, mas a pessoa está barrada (suspensa, acesso vencido,
   * afastada ou desligada na Senior): 403 com o motivo, que a tela de login mostra, e
   * nenhuma sessão nasce. Devolve `true` quando já respondeu.
   */
  private recusaLoginBarrado(req: http.IncomingMessage, res: http.ServerResponse, email: string): boolean {
    const bloqueio = this.opts.acesso.bloqueio({ usuario: email, papeis: ['autenticado'] });
    if (!bloqueio) return false;
    this.registraEventoSeg(req, 403, `login-bloqueado-${bloqueio.origem}`, email);
    responde(res, 403, { erro: bloqueio.motivo, publico: true });
    return true;
  }

  private abreSessaoUnica(
    req: http.IncomingMessage,
    identidade: { email: string; foto?: string; nome?: string },
  ): string {
    if (this.derrubaSessoes(identidade.email) > 0) {
      this.registraEventoDeSessao(req, 'sessao_derrubada', identidade.email, 'novo-login');
    }
    return criaSessao(this.sessoes, identidade.email, this.ttlSessaoHoras, this.dadosDaSessaoNova(req, identidade));
  }

  /**
   * O login de uma ferramenta de linha de comando (`backend/tools/tela`, que dirige
   * um navegador de verdade — o React roda dentro dele e pede `/api/*` como
   * qualquer visitante, então precisa de sessão de verdade, não de um atalho
   * de teste). Exige `TOKEN_INTERNO` configurado E batendo — os dois vazios
   * (ambiente sem a variável) já recusa, nunca "combina porque os dois são
   * nada".
   */
  private async autenticaInterno(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (!this.opts.authInternaAtiva) {
      this.registraEventoSeg(req, 404, 'rota-de-maquina-desligada');
      responde(res, 404, { erro: "Rota '/auth/interno' não existe." });
      return;
    }
    let corpo: unknown;
    try {
      corpo = parseJsonSeguro(await leCorpo(req));
    } catch {
      responde(res, 400, { erro: 'Corpo inválido — esperado JSON com { token }.' });
      return;
    }
    const token = (corpo as { token?: unknown } | null)?.token;
    if (!this.opts.tokenInterno || typeof token !== 'string' || !tokensIguais(token, this.opts.tokenInterno)) {
      // A tentativa de brute force do TOKEN_INTERNO — logar o evento (nunca o
      // valor tentado). O rate limit de `/auth/*` já contém a frequência; o log
      // é o que a torna visível.
      this.registraEventoSeg(req, 401, 'token-interno-invalido');
      responde(res, 401, { erro: 'Token interno inválido, ou TOKEN_INTERNO não configurado neste ambiente.' });
      return;
    }
    const sessao = criaSessao(this.sessoes, 'ferramenta-interna', this.ttlSessaoHoras, this.dadosDaSessaoNova(req));
    res.setHeader('Set-Cookie', cookieDeSessao(sessao, this.ttlSessaoHoras, this.opts.cookieSecure));
    responde(res, 200, { usuario: 'ferramenta-interna' });
  }

  private logout(req: http.IncomingMessage, res: http.ServerResponse): void {
    apagaSessaoDoPedido(this.sessoes, req);
    res.setHeader('Set-Cookie', cookieDeSessao('', 0, this.opts.cookieSecure));
    responde(res, 200, { ok: true });
  }

  // ------------------------------------------------------------------- rotas

  private async saude(res: http.ServerResponse, completa: boolean, operador: boolean): Promise<void> {
    // **A saúde CONFERE o carimbo, não só relata.** Esta rota é polida a cada
    // 30 s pelo healthcheck do container (`docker-compose.prod.yml`), então ela
    // já é um relógio existente — usá-la como segundo ponto de reconciliação
    // não acrescenta detector nenhum, e cobre o caso de o aquecimento estar
    // desligado (`--sem-aquecer`), em que a conferida do `Aquecedor` não roda.
    //
    // Custa uma leitura de manifesto numa rota de operador. O comentário do
    // `statusDeRefresh` abaixo já diz por que isso é aceitável aqui e não no
    // caminho quente.
    this.confereCarimbo();
    const manifesto = leManifesto(this.opts.snapshotDir);
    const refresh = this.statusDeRefresh() as { queries?: QuerySaude[] };
    const degradacao = resumeDegradacao(refresh.queries ?? []);
    if (!completa) {
      // O que um monitor externo precisa (está de pé? há o que avisar?) e nada que
      // descreva a infraestrutura: sem motivo, sem erro de fonte, sem nome de tabela.
      responde(res, 200, { ok: manifesto !== null, degradado: degradacao.degradado });
      return;
    }
    // Só na versão completa: o anônimo não paga nem a pergunta às workers. Nunca
    // rejeita e espera no máximo `PRAZO_MEMORIA_WORKER_MS` — ver `PiscinaWorkers.memoria`.
    const workers = await this.piscina.memoria();
    const processo = medeProcesso();
    const corpo = {
      // O resumo que um monitor externo lê sem entender o resto (ACHADOS #160). Continua
      // 200 de propósito: dado parado não se conserta reiniciando a API, e um 503 aqui
      // faria o healthcheck do contêiner derrubá-la à toa.
      degradacao: { degradado: degradacao.degradado },
      ok: manifesto !== null,
      // QA D-15: qual código está no ar. Só no corpo completo — quem chega sem sessão
      // recebe "está de pé?" e nada que descreva o que roda aqui. Ver `versao.ts`.
      versao: versaoDaInstancia(this.opts.root),
      snapshot: manifesto === null
        ? { presente: false, dica: 'Rode: npm run snapshot -- --pagina=<id>' }
        : {
            presente: true,
            queries: manifesto.tabelas.length,
            linhas: manifesto.tabelas.reduce((a, t) => a + t.linhas, 0),
            bytes: manifesto.tabelas.reduce((a, t) => a + t.bytes, 0),
            dadoDe: maisAntigo(manifesto),
          },
      paginasCarregadas: [...this.carregadas.keys()].sort((a, b) => a.localeCompare(b)),
      dashboards: this.dashboards.length,
      cache: {
        adapter: this.tipoDeCache,
        // **`adapter` diz o que foi MONTADO; `redis` diz o que está de pé.** Os
        // dois são necessários e nenhum substitui o outro: com o Redis fora do
        // ar, `adapter` continua dizendo "MemoryCache+RedisCache" para sempre,
        // porque é o nome do arranjo escolhido na subida. Era assim que uma API
        // degradada parecia saudável — e a única pista era o tempo de resposta
        // piorar depois de um restart. Ver `saude-do-redis.ts`.
        //
        // Isto NÃO muda o status HTTP: o healthcheck do container testa `r.ok`,
        // e um 503 aqui faria o Docker reiniciar a API em laço por causa de um
        // cache opcional — degradação prevista virando indisponibilidade real.
        redis: this.opts.estadoDoRedis(),
        ...(this.opts.estadoDoDisjuntor ? { disjuntor: this.opts.estadoDoDisjuntor() } : {}),
        // Quanto do orçamento de resultado inteiro está em uso. É o número que diz,
        // olhando de fora, se a paginação vai ser um `slice` ou um recálculo — e o
        // primeiro a olhar quando alguém disser que "a próxima página demora".
        visuais: {
          itens: this.completos.itens,
          mb: Math.round((this.completos.bytes / 1048576) * 10) / 10,
          tetoMB: Math.round(this.completos.tetoBytes / 1048576),
        },
      },
      // O sinal que denuncia vazamento ANTES do OOM, num processo com heap de
      // 10 GB (docs/DEPLOY.md §3.4) — sem isto, ninguém vê o RSS subindo entre
      // refreshes até o processo já ter morrido.
      //
      // **E desde 16/10/2026, separado por dono.** Naquele dia a API bateu no teto de
      // 3 GB e `rssMB` + `heapUsedMB` não diziam QUEM encheu: as colunas dos datasets são
      // TypedArray e moram fora do heap (`externalMB`/`arrayBuffersMB`), e cada worker é
      // uma isolate própria que `process.memoryUsage()` da principal não enxerga. Ver
      // `memoria-da-saude.ts`.
      //
      // `rssMB`/`heapUsedMB` continuam no topo, com o mesmo sentido de sempre: as sondas
      // (`probe/src/memoria-api.ts`, `probe/src/staging.ts`) leem esses dois nomes.
      memoria: {
        rssMB: processo.rssMB,
        heapUsedMB: processo.heapUsedMB,
        processo,
        // Uma por worker viva, medida DENTRO dela e sem RSS (lá ele é o do processo).
        workers,
        // Mortes e reposições de worker (`piscina-workers.ts`): uma worker que estoura e
        // volta aparece aqui, e não só como um buraco no gráfico de memória.
        recriacaoDeWorkers: this.piscina.recriacao,
        // Para onde as tarefas foram: na worker dona da página, ou desviadas (cada desvio
        // pode ser uma cópia a mais do dataset numa segunda worker). `esperaramADona` é o
        // que a afinidade cobra em latência. Ver `EstadoDaAfinidade` em `piscina-workers.ts`.
        afinidadeDeWorkers: this.piscina.afinidade,
        // As estruturas que crescem com o uso, em contagem: é o número que liga um pico
        // de `heapUsedMB`/`arrayBuffersMB` a "N páginas carregadas" em vez de a um palpite.
        caches: {
          // Entradas na camada que mora NESTE processo; `null` se o adapter não sabe contar.
          respostas: this.entradasDoCacheDeResposta(),
          // MB estimados e despejos pelo teto de `CACHE_RESPOSTA_MB` (`memoria-limitada.ts`).
          respostasTeto: this.tetoDoCacheDeResposta(),
          valoresDistintos: this.cacheValoresDistintos.size,
          // Datasets na thread principal — os das workers estão em `workers[].medida.datasets`.
          paginasCarregadas: this.carregadas.size,
          visuais: {
            itens: this.completos.itens,
            mb: Math.round((this.completos.bytes / 1048576) * 10) / 10,
          },
        },
      },
      // Sem isto, `npm start` teria de **adivinhar** se a API está se aquecendo
      // sozinha — e adivinharia errado nas duas direções: esperando dez minutos por
      // um aquecedor desligado, ou disparando o seu por cima de um que está no meio.
      aquecimento: this.opts.aquecimento(),
      // O F0 do plano de near-realtime (docs/ANALISE-NEAR-REALTIME.md §7).
      // Contadores acumulados desde a subida; ver `metricas.ts` para o que cada
      // nome quer dizer e por que os picos são marca d'água, não valor
      // instantâneo. `piscina` é lido na hora — é o único que faz sentido
      // instantâneo, porque diz o que está acontecendo AGORA.
      // **Por que a API acredita que está usando ESTE snapshot** (F5, B8).
      // `snapshot` acima diz o que está em disco; isto diz em que a API
      // acredita e de onde veio essa crença. Os dois são necessários: era
      // justamente quando eles discordavam que não havia nada para olhar.
      //
      // `watch.status` diferente de `ativo` NÃO é indisponibilidade — a
      // conferida periódica continua correta, só mais lenta para notar. Por
      // isso isto não mexe no status HTTP, pela mesma razão do `redis` acima.
      carimbo: this.carimbo.estado(),
      realtime: {
        ...this.metricas.instantaneo(),
        sseAbertas: this.assinantesSSE.size,
        piscina: this.piscina.estado,
        overlayTabelas: this.opts.overlayRealtime().size,
        ...(this.opts.estadoDoPoller ? { poller: this.opts.estadoDoPoller() } : {}),
        // As páginas servidas ao vivo e os períodos guardados de cada uma: de quando é o
        // dado e quanto a busca no SRD levou (docs/DECISAO-AO-VIVO.md).
        ...(this.opts.aoVivo
          ? { aoVivo: Object.fromEntries([...this.opts.aoVivo.paginas].map(([id, p]) => [id, p.estado?.() ?? null])) }
          : {}),
      },
      // `leStatus` nunca lança (arquivo ausente ou corrompido viram `{}`) — mas
      // `/api/saude` não pode cair por causa de um operador de refresh que nunca
      // rodou nesta máquina, então o try/catch fica aqui também, defesa em
      // profundidade. Rota de operador, não caminho quente: um `readFileSync` a
      // mais aqui não paga o mesmo preço que pagaria em `carimboAtual()`.
      refresh: ocultaErrosDoStatus(refresh),
      // Separado de `refresh` de propósito: aquele descreve o dado (idade, último
      // sucesso), este descreve o RELÓGIO. Um pode estar verde com o outro morto, e
      // foi essa combinação que passou despercebida por 3h43 em 16/09/2026.
      ...(this.opts.estadoDoAgendador ? { agendador: this.opts.estadoDoAgendador() } : {}),
      ...(this.opts.estadoDaGuarda ? { guarda: this.opts.estadoDaGuarda() } : {}),
      ...(this.opts.usoDasTelas ? { usoDasTelas: this.opts.usoDasTelas.estado() } : {}),
      // `ok: false` = `permissoes.yaml` inválido e só ADMIN_EMAILS entra. Sem o
      // motivo: esta rota é pública, e o erro pode citar e-mail. O motivo está no log.
      permissoes: this.opts.acesso.estado(),
    };
    responde(res, 200, operador ? corpo : semErroCru(corpo));
  }

  private async registraAbertura(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    url: URL,
    quem: Identidade,
    ehAquecedor: boolean,
  ): Promise<void> {
    if (ehAquecedor || quem.papeis.includes('interno') || url.searchParams.get('origem') === 'prefetch') {
      res.writeHead(204).end();
      return;
    }
    let tela: unknown;
    try {
      tela = (parseJsonSeguro(await leCorpo(req)) as { tela?: unknown } | null)?.tela;
    } catch {
      tela = undefined;
    }
    if (typeof tela !== 'string' || tela.length > 64 || !this.dashboards.some((d) => d.id === tela && d.type !== 'Tooltip')) {
      responde(res, 400, { erro: 'Corpo inválido — esperado JSON com { tela } de uma aba conhecida.' });
      return;
    }
    if (!this.opts.acesso.podeVer(quem, tela)) {
      this.registraEventoSeg(req, 403, 'aba-sem-acesso', quem.usuario);
      responde(res, 403, { erro: 'Você não tem acesso a esta aba.' });
      return;
    }
    this.opts.usoDasTelas?.registra(quem.usuario.trim().toLowerCase(), tela, this.opts.agora());
    res.writeHead(204).end();
  }

  private async usoDasTelas(
    res: http.ServerResponse,
    url: URL,
    quem: Identidade,
    req: http.IncomingMessage,
  ): Promise<void> {
    if (!this.opts.acesso.podeGerir(quem)) {
      this.registraEventoSeg(req, 403, 'uso-das-abas-sem-papel', quem.usuario);
      responde(res, 403, { erro: 'Só administrador ou dev consulta o uso das abas.' });
      return;
    }
    if (!this.opts.usoDasTelas) {
      responde(res, 503, { erro: 'Medição de uso das abas não configurada neste ambiente.' });
      return;
    }
    const bruto = Number(url.searchParams.get('dias') ?? 30);
    if (bruto !== 7 && bruto !== 30 && bruto !== 90) {
      responde(res, 400, { erro: 'Período inválido — use dias=7, 30 ou 90.' });
      return;
    }
    try {
      const telas = this.dashboards
        .filter((d) => d.type !== 'Tooltip')
        .map((d) => ({ id: d.id, nome: d.name }));
      responde(res, 200, await this.opts.usoDasTelas.le(bruto, telas, this.opts.agora()));
    } catch {
      responde(res, 503, { erro: 'Não foi possível ler o uso das abas agora.' });
    }
  }

  private statusDeRefresh(): unknown {
    try {
      const specsDir = path.join(this.opts.root, 'backend', 'specs');
      const agora = this.opts.agora ? this.opts.agora() : new Date();
      return montaStatusDeRefresh(this.opts.snapshotDir, specsDir, agora);
    } catch {
      return {};
    }
  }

  /**
   * `/api/insights/operacao` e `/api/insights/previsoes` — as abas "Operação ao vivo" e
   * "Previsões" (`insights/fonte.ts`). Só GET (o portão de método acima já recusa o resto).
   *
   * O portão é a ABA, como em "Metas": `insights-operacao` e `insights-previsoes` são
   * liberadas na tela "Acessos" e o 403 é daqui. Sem credencial do Voalle é 503; Voalle
   * fora do ar também é 503, com a mensagem genérica — o detalhe fica só no log.
   */
  private async insightsDaInstalacao(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    rota: string,
    quem: Identidade,
  ): Promise<void> {
    const qual = rota === '/api/insights/operacao' ? 'operacao' : rota === '/api/insights/previsoes' ? 'previsoes' : null;
    if (!qual) {
      responde(res, 404, { erro: `'${rota}' não existe. Use /api/insights/operacao ou /api/insights/previsoes.` });
      return;
    }
    const aba = qual === 'operacao' ? 'insights-operacao' : 'insights-previsoes';
    if (!this.opts.acesso.podeVer(quem, aba)) {
      this.registraEventoSeg(req, 403, 'aba-sem-acesso', quem.usuario);
      responde(res, 403, { erro: `Sem acesso à aba "${qual === 'operacao' ? 'Operação ao vivo' : 'Previsões'}".` });
      return;
    }
    const fonte = this.opts.insights;
    if (!fonte) {
      responde(res, 503, { erro: 'Leitura do Voalle não configurada neste ambiente.', publico: true });
      return;
    }
    try {
      const corpo = qual === 'operacao' ? await fonte.operacao() : await fonte.previsoes();
      res.setHeader('cache-control', 'no-store');
      responde(res, 200, corpo);
    } catch (err) {
      console.error(`[insights] ${rota} falhou: ${err instanceof Error ? err.message : String(err)}`);
      responde(res, 503, { erro: 'Não foi possível ler o Voalle agora. Tente de novo em instantes.', publico: true });
    }
  }

  /**
   * `/api/admin/metas` — os números de NEGÓCIO que um gestor edita (`loja-metas-maria.ts`):
   *
   *   GET                        → as metas conhecidas, com valor, autor e data
   *   POST  { id, valor }        → grava uma; responde com a lista nova
   *
   * O portão é a ABA, não o papel (decisão do Erick, 12/11/2026): quem tem `metas`
   * liberada na tela "Acessos" edita, sem precisar virar admin. Admin tem por ser admin
   * (`podeVer` devolve true para ele em qualquer aba). O 403 é daqui, do servidor — a
   * tela esconder o botão não é barreira.
   *
   * Sem banco de metas (desenvolvimento, ou MariaDB fora) é 503, nunca um "salvo" falso:
   * a meta que a tela mostra tem de ser a que o painel vai ler.
   */
  private async gestaoDeMetas(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    rota: string,
    quem: Identidade,
  ): Promise<void> {
    if (!this.opts.acesso.podeVer(quem, 'metas')) {
      this.registraEventoSeg(req, 403, 'aba-sem-acesso', quem.usuario);
      responde(res, 403, { erro: 'Sem acesso à aba "Metas".' });
      return;
    }
    const sub = rota.slice('/api/admin/metas'.length);
    if (sub !== '') {
      responde(res, 404, { erro: `'${sub}' não existe em /api/admin/metas.` });
      return;
    }
    const loja = this.opts.metas;
    if (!loja) {
      responde(res, 503, { erro: 'Banco de metas não configurado neste ambiente.', publico: true });
      return;
    }

    const mesAtual = mesDe(this.opts.agora());

    if (req.method !== 'POST') {
      try {
        responde(res, 200, {
          eu: { usuario: quem.usuario },
          mesAtual,
          metas: await loja.le(mesAtual),
        });
      } catch (err) {
        if (!(err instanceof ErroDeMeta)) throw err;
        responde(res, err.status, { erro: err.message, publico: true });
      }
      return;
    }

    let corpo: Record<string, unknown>;
    try {
      const c = parseJsonSeguro(await leCorpo(req));
      if (!c || typeof c !== 'object' || Array.isArray(c)) throw new Error('corpo não é objeto');
      corpo = c as Record<string, unknown>;
    } catch {
      responde(res, 400, { erro: 'Corpo inválido: esperado um objeto JSON.' });
      return;
    }
    try {
      const metas = await loja.grava(corpo.id, corpo.mes, corpo.valor, quem.usuario, mesAtual);
      // A meta entra no painel pelo refresh (grupo `quente`, 15 min): a tela diz isso em
      // vez de deixar o gestor achar que o KPI mudou no mesmo segundo.
      responde(res, 200, { eu: { usuario: quem.usuario }, mesAtual, metas });
    } catch (err) {
      if (!(err instanceof ErroDeMeta)) throw err;
      responde(res, err.status, { erro: err.message, publico: true });
    }
  }

  /**
   * `/api/admin/ia` — gestão do provedor de IA (Anthropic, OpenAI/compatíveis, Gemini).
   * Restrita a administradores (`papelDe(quem) === 'admin'`). A chave é gravada cifrada em
   * AES-256-GCM e nunca sai na resposta.
   *
   *   GET                  → estado público (`configurado`, `tipo`, `modelo`, `dica`, `ultimoTeste`, `tipos`)
   *   POST                 → salva configuração (`{ tipo, modelo, chave?, baseUrl?, maxTokens? }`)
   *   POST /remover        → apaga a chave salva na tela (volta para `.env` ou desconfigurado)
   *   POST /modelos        → lista modelos disponíveis na API do provedor
   *   POST /testar         → testa conectividade com o modelo configurado
   */
  private async gestaoDeIa(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    rota: string,
    quem: Identidade,
  ): Promise<void> {
    if (this.opts.acesso.papelDe(quem) !== 'admin') {
      this.registraEventoSeg(req, 403, 'ia-sem-admin', quem.usuario);
      responde(res, 403, { erro: 'Só administrador gerencia o provedor de IA.' });
      return;
    }
    const sub = rota.slice('/api/admin/ia'.length);

    if (req.method !== 'POST') {
      if (sub !== '') {
        responde(res, 404, { erro: `'${sub}' não aceita GET em /api/admin/ia.` });
        return;
      }
      responde(res, 200, await this.lojaIa.estado());
      return;
    }

    let corpo: Record<string, unknown> = {};
    try {
      const texto = await leCorpo(req);
      if (texto.trim() !== '') {
        const c = parseJsonSeguro(texto);
        if (!c || typeof c !== 'object' || Array.isArray(c)) throw new Error('corpo não é objeto');
        corpo = c as Record<string, unknown>;
      }
    } catch {
      responde(res, 400, { erro: 'Corpo inválido: esperado um objeto JSON.' });
      return;
    }

    try {
      if (sub === '') {
        const estado = await this.lojaIa.salvar(corpo, quem.usuario);
        responde(res, 200, estado);
        return;
      }
      if (sub === '/remover') {
        const estado = await this.lojaIa.remover(quem.usuario);
        responde(res, 200, estado);
        return;
      }
      if (sub === '/modelos') {
        const modelos = await this.lojaIa.listarModelos(corpo);
        responde(res, 200, { modelos });
        return;
      }
      if (sub === '/testar') {
        const resultado = await this.lojaIa.testar();
        responde(res, 200, resultado);
        return;
      }
      responde(res, 404, {
        erro: `'${sub}' não existe em /api/admin/ia. Sub-rotas: /remover, /modelos, /testar.`,
      });
    } catch (err) {
      if (err instanceof ErroDeIa) {
        responde(res, err.status, { erro: err.message, publico: true });
        return;
      }
      throw err;
    }
  }

  /** Verifica se o header `Authorization: Bearer ...` ou `X-Protocol-Types-Token` casa com o segredo configurado. */
  private tokenTiposProtocoloValido(req: http.IncomingMessage): boolean {
    const esperado = this.opts.tokenTiposProtocolo?.trim();
    if (!esperado) return false;
    const auth = req.headers.authorization;
    const bearer =
      typeof auth === 'string' && auth.toLowerCase().startsWith('bearer ')
        ? auth.slice(7).trim()
        : '';
    const cabecalho = typeof req.headers['x-protocol-types-token'] === 'string'
      ? req.headers['x-protocol-types-token'].trim()
      : '';
    const recebido = bearer || cabecalho;
    return recebido.length > 0 && tokensIguais(recebido, esperado);
  }

  private respondeErroDeTipoProtocolo(res: http.ServerResponse, err: unknown): void {
    if (err instanceof ErroDeTipoProtocolo) {
      responde(res, err.status, { erro: err.message, publico: true });
      return;
    }
    throw err;
  }

  private respondeListaTiposProtocolo(
    res: http.ServerResponse,
    usuario: string,
    itens: readonly { id: number; title: string; active: boolean; em: string; por: string }[],
  ): void {
    const idsAtivos = itens
      .filter((item) => item.active)
      .map((item) => item.id)
      .sort((primeiro, segundo) => primeiro - segundo);
    res.setHeader('Cache-Control', 'no-store');
    responde(res, 200, {
      eu: { usuario },
      tabela: 'DB_InstallationDashboard.protocol_types',
      itens,
      idsAtivos,
    });
  }

  /**
   * `GET /api/tipos-protocolo/ativos` — endpoint de integração para scripts externos
   * (e leitores autenticados) consultarem os IDs ativos configurados em
   * `DB_InstallationDashboard.protocol_types`.
   */
  private async tiposProtocoloAtivos(res: http.ServerResponse): Promise<void> {
    const loja = this.opts.tiposProtocolo;
    if (!loja) {
      responde(res, 503, { erro: 'Banco de tipos de protocolo não configurado neste ambiente.', publico: true });
      return;
    }
    try {
      const todos = await loja.le();
      const ativos = todos
        .filter((item) => item.active)
        .sort((primeiro, segundo) => primeiro.id - segundo.id);
      res.setHeader('Cache-Control', 'no-store');
      responde(res, 200, {
        tabela: 'DB_InstallationDashboard.protocol_types',
        ids: ativos.map((item) => item.id),
        itens: ativos.map((item) => ({ id: item.id, title: item.title })),
      });
    } catch (err) {
      this.respondeErroDeTipoProtocolo(res, err);
    }
  }

  private async catalogoVoalleTipos(res: http.ServerResponse, url: URL): Promise<void> {
    const catalogo = this.opts.catalogoTiposVoalle;
    if (!catalogo) {
      responde(res, 503, {
        erro: 'Catálogo do Voalle indisponível neste ambiente (credenciais VOALLE_* ausentes).',
        publico: true,
      });
      return;
    }
    try {
      const resultado = await catalogo.lista(url.searchParams.get('atualizar') === '1');
      res.setHeader('Cache-Control', 'no-store');
      responde(res, 200, resultado);
    } catch (err) {
      this.respondeErroDeTipoProtocolo(res, err);
    }
  }

  private async gestaoDeTiposProtocoloGet(
    res: http.ServerResponse,
    sub: string,
    url: URL,
    quem: Identidade,
  ): Promise<void> {
    if (sub === '/voalle') {
      await this.catalogoVoalleTipos(res, url);
      return;
    }
    if (sub !== '') {
      responde(res, 404, { erro: `'${sub}' não aceita GET em /api/admin/tipos-protocolo.` });
      return;
    }
    const loja = this.opts.tiposProtocolo;
    if (!loja) {
      responde(res, 503, { erro: 'Banco de tipos de protocolo não configurado neste ambiente.', publico: true });
      return;
    }
    try {
      this.respondeListaTiposProtocolo(res, quem.usuario, await loja.le());
    } catch (err) {
      this.respondeErroDeTipoProtocolo(res, err);
    }
  }

  private async gestaoDeTiposProtocoloPost(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    sub: string,
    quem: Identidade,
  ): Promise<void> {
    const loja = this.opts.tiposProtocolo;
    if (!loja) {
      responde(res, 503, { erro: 'Banco de tipos de protocolo não configurado neste ambiente.', publico: true });
      return;
    }
    let corpo: Record<string, unknown>;
    try {
      const objeto = parseJsonSeguro(await leCorpo(req));
      if (!objeto || typeof objeto !== 'object' || Array.isArray(objeto)) {
        throw new Error('corpo não é objeto');
      }
      corpo = objeto as Record<string, unknown>;
    } catch {
      responde(res, 400, { erro: 'Corpo inválido: esperado um objeto JSON.' });
      return;
    }

    try {
      let itens;
      if (sub === '') {
        itens = await loja.adiciona(corpo.id, corpo.title, quem.usuario);
      } else if (sub === '/ativo') {
        itens = await loja.alternaAtivo(corpo.id, corpo.active, quem.usuario);
      } else if (sub === '/remover') {
        itens = await loja.remove(corpo.id, quem.usuario);
      } else {
        responde(res, 404, {
          erro: `'${sub}' não existe em /api/admin/tipos-protocolo. Sub-rotas: /ativo, /remover.`,
        });
        return;
      }
      this.respondeListaTiposProtocolo(res, quem.usuario, itens);
    } catch (err) {
      this.respondeErroDeTipoProtocolo(res, err);
    }
  }

  /**
   * `/api/admin/tipos-protocolo` — gestão dos tipos de protocolo do Voalle habilitados no
   * dashboard e para scripts externos (`loja-tipos-protocolo-maria.ts`).
   * Restrita a administradores (`papelDe(quem) === 'admin'`).
   *
   *   GET          → lista todos os tipos configurados em `DB_InstallationDashboard.protocol_types`
   *   GET  /voalle → catálogo completo de `incident_types` no Voalle (`?atualizar=1` ignora cache)
   *   POST         → adiciona/reativa `{ id, title }`
   *   POST /ativo  → ativa/desativa `{ id, active }`
   *   POST /remover→ remove `{ id }`
   */
  private async gestaoDeTiposProtocolo(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    rota: string,
    url: URL,
    quem: Identidade,
  ): Promise<void> {
    if (this.opts.acesso.papelDe(quem) !== 'admin') {
      this.registraEventoSeg(req, 403, 'tipos-protocolo-sem-admin', quem.usuario);
      responde(res, 403, { erro: 'Só administrador gerencia os tipos de protocolo.' });
      return;
    }
    const sub = rota.slice('/api/admin/tipos-protocolo'.length);
    if (req.method !== 'POST') {
      await this.gestaoDeTiposProtocoloGet(res, sub, url, quem);
      return;
    }
    await this.gestaoDeTiposProtocoloPost(req, res, sub, quem);
  }

  /**
   * `POST /api/dashboards/:id/insights/:visualId` — leitura interpretativa de IA para um
   * visual agregado do catálogo `VISUAIS_IA`.
   *
   * O navegador envia apenas os filtros da tela (`?filtro=...&clicado=...`) na URL;
   * quem obtém os números é o servidor (do cache de resposta ou calculando o visual),
   * garantindo que nenhum número seja inventado ou adulterado pelo cliente e que nenhuma
   * tabela de detalhe com dados pessoais saia para provedor externo.
   */
  private async insightsDoVisual(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    id: string,
    visualId: string,
    url: URL,
    quem: Identidade,
  ): Promise<void> {
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      responde(res, 405, { erro: 'Esta rota aceita somente POST.' });
      return;
    }
    const dash = this.dashboards.find((d) => d.id === id);
    if (!dash) {
      responde(res, 404, { erro: `Página '${id}' não existe.` });
      return;
    }
    const info = infoDoVisualIa(id, visualId);
    if (!info || !ehVisualComIa(id, visualId)) {
      responde(res, 404, {
        erro: `Visual '${visualId}' não existe ou não possui leitura de IA habilitada.`,
      });
      return;
    }
    const specVisual = (dash.visuals ?? []).find((v) => v.id === visualId);
    if (!specVisual) {
      responde(res, 404, { erro: `Visual '${visualId}' não encontrado na spec de '${id}'.` });
      return;
    }

    let daTela: FiltroSpec[];
    try {
      daTela = decodificaFiltros(url.searchParams.getAll('filtro'));
    } catch (err) {
      responde(res, 400, { erro: err instanceof Error ? err.message : String(err) });
      return;
    }
    if (!this.filtrosDaPaginaAceitos(req, res, dash, daTela, quem)) return;

    const clicados: { tabela: string; coluna: string }[] = [];
    for (const bruto of url.searchParams.getAll('clicado')) {
      try {
        const o = JSON.parse(bruto) as { tabela?: unknown; coluna?: unknown };
        if (typeof o.tabela === 'string' && typeof o.coluna === 'string' && o.tabela && o.coluna) {
          clicados.push({ tabela: o.tabela, coluna: o.coluna });
        } else {
          responde(res, 400, { erro: `clicado '${bruto}' inválido.` });
          return;
        }
      } catch {
        responde(res, 400, { erro: `clicado '${bruto}' não é JSON válido.` });
        return;
      }
    }

    const ativo = await this.lojaIa.provedorAtivo();
    if (!ativo) {
      responde(res, 503, {
        erro: 'Nenhum provedor de IA configurado. Um administrador pode cadastrar a chave em Acessos → Provedor de IA.',
        publico: true,
      });
      return;
    }

    let visualCalculado: VisualCalculado | undefined;
    const carimbo = this.carimboDaPagina(dash);
    const dia = diaDoCalculo(this.opts.agora());
    const marcaAoVivo = this.#marcaAoVivo(dash, daTela);
    const carimboEfetivo = marcaAoVivo ? `${carimbo}+${marcaAoVivo}` : carimbo;

    // 1. Tenta aproveitar a resposta já pronta no cache (página inteira ou visual isolado)
    for (const visuaisChave of [null, [visualId]] as const) {
      const chaveCache = chaveDaResposta({
        escopo: escopoDoCache(quem),
        pagina: dash.id,
        filtros: daTela,
        clicados,
        visuais: visuaisChave,
        de: 0,
        linhas: LINHAS_PADRAO,
        termo: undefined,
        ordem: undefined,
        carimbo: carimboEfetivo,
        dia,
      });
      const guardado = await this.cache.le<{ visuais?: VisualCalculado[] }>(chaveCache);
      const achado = guardado?.visuais?.find((v) => v.id === visualId && v.dados !== undefined);
      if (achado) {
        visualCalculado = achado;
        break;
      }
    }

    // 2. Se ainda não estava no cache de resposta, calcula apenas este visual pelo motor semântico
    if (!visualCalculado) {
      const alvo: DashboardSpec = {
        ...dash,
        visuals: [specVisual],
        filters: [...(dash.filters ?? []), ...daTela],
      };
      const overlays = this.#overlayDe(dash);
      const linhasParaIa = visualId === 'ae5871aa76bb028341c9' ? LINHAS_MAXIMO_EXPORT : LINHAS_PADRAO;
      const vivo = await this.#paginaAoVivo(
        dash,
        alvo,
        daTela,
        { de: 0, linhas: linhasParaIa, termo: undefined },
        clicados,
        quem,
        prioridadeDe('interactive'),
        overlays,
      );
      if (vivo && !vivo.fora.has(visualId)) {
        visualCalculado = vivo.pagina.visuais.find((v) => v.id === visualId);
      } else {
        try {
          const carregado = await this.#esperaOSnapshotInteiro(() => this.carrega(dash));
          const pag = calculaPagina(
            alvo,
            carregado.ev,
            { de: 0, linhas: linhasParaIa, termo: undefined },
            undefined,
            undefined,
            clicados,
          );
          visualCalculado = pag.visuais.find((v) => v.id === visualId);
        } catch (err) {
          responde(res, 409, {
            erro: err instanceof Error ? err.message : 'Não foi possível carregar o snapshot para este visual.',
          });
          return;
        }
      }
    }

    if (!visualCalculado) {
      responde(res, 404, { erro: `Não foi possível apurar os dados do visual '${visualId}'.` });
      return;
    }

    try {
      const insights = await gerarInsightsDoVisual({
        loja: this.lojaIa,
        pagina: id,
        visualId,
        visualCalculado,
        filtros: daTela,
        clicados,
        agora: this.opts.agora(),
        cache: this.cacheInsightsIa,
      });
      console.error(
        `[ia] leitura de ${id}:${visualId} para ${quem.usuario} (${insights.modelo}${insights.emCache ? ', cache' : ''})`,
      );
      responde(res, 200, insights);
    } catch (err) {
      if (err instanceof ErroDeIa) {
        responde(res, err.status, { erro: err.message, publico: true });
        return;
      }
      responde(res, 502, {
        erro: err instanceof Error ? err.message : 'Falha ao consultar o provedor de IA.',
      });
    }
  }

  /**
   * `/api/admin/acessos` — a gestão de quem abre cada aba (`permissoes.ts`):
   *
   *   GET                                → a matriz: abas (nome, modo) × pessoas (papel, abas)
   *   POST /pessoa  { email, telas }     → as abas de uma pessoa (substitui a lista dela)
   *   POST /papel   { email, papel }     → viewer | dev | admin — só admin
   *   POST /tela    { tela, modo }       → lista | todos
   *   POST /remove  { email }            → tira a pessoa de tudo
   *
   * Quem não é admin/dev leva 403 também no GET: a matriz lista e-mails de colegas.
   * Os POST respondem com a matriz nova, já relida do banco.
   */
  private async gestaoDeAcesso(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    rota: string,
    quem: Identidade,
  ): Promise<void> {
    const acesso = this.opts.acesso;
    if (!acesso.podeGerir(quem)) {
      this.registraEventoSeg(req, 403, 'gestao-de-acesso-sem-papel', quem.usuario);
      responde(res, 403, { erro: 'Só administrador ou dev gerencia acessos.' });
      return;
    }
    const sub = rota.slice('/api/admin/acessos'.length);
    const navegaveis = this.dashboards.filter((d) => d.type !== 'Tooltip');
    // As abas do relatorio MAIS as que nao sao dashboard (hoje "Metas"): a matriz filtra
    // por este mapa, entao uma aba fora dele sumiria da tela de Acessos e nao teria como
    // ser liberada a ninguem — ficaria so para admin, calada.
    const nomes = new Map<string, string>([
      ...navegaveis.map((d) => [d.id, d.name] as const),
      ...TELAS_SEM_DASHBOARD.map((t) => [t.id, t.nome] as const),
    ]);
    const respondeMatriz = async (): Promise<void> => {
      const m = acesso.matriz();
      // O último acesso: o mais novo entre o uso das abas (banco) e a última atividade de
      // uma sessão viva (memória). Sem a tabela de uso, vale só a sessão.
      const ultimos = await this.opts.usoDasTelas?.ultimosAcessos?.().catch(() => undefined);
      const daSessao = new Map<string, string>();
      for (const s of this.sessoes.values()) {
        const e = s.usuario.trim().toLowerCase();
        const iso = new Date(s.ultimoUso).toISOString();
        if ((daSessao.get(e) ?? '') < iso) daSessao.set(e, iso);
      }
      const ultimoAcesso = (e: string): string | null => {
        const a = ultimos?.get(e) ?? '';
        const b = daSessao.get(e) ?? '';
        return (a > b ? a : b) || null;
      };
      responde(res, 200, {
        eu: { usuario: quem.usuario, papel: acesso.papelDe(quem) },
        telas: m.telas.filter((t) => nomes.has(t.id)).map((t) => ({ ...t, nome: nomes.get(t.id) })),
        pessoas: m.pessoas.map((p) => ({
          ...p,
          telas: p.telas.filter((t) => nomes.has(t)),
          ultimoAcesso: ultimoAcesso(p.email),
        })),
        pedidos: m.pedidos,
        perfis: m.perfis.map((p) => ({ ...p, telas: p.telas.filter((t) => nomes.has(t)) })),
        ...(m.senior ? { senior: m.senior } : {}),
        banco: acesso.estado(),
      });
    };

    if (req.method !== 'POST') {
      if (sub === '/historico') {
        try {
          const email = new URL(req.url ?? '/', 'https://localhost').searchParams.get('email');
          responde(res, 200, { registros: await acesso.historico(quem, email) });
        } catch (err) {
          if (!(err instanceof ErroDeAcesso)) throw err;
          responde(res, err.status, { erro: err.message, publico: true });
        }
        return;
      }
      if (sub !== '') {
        responde(res, 404, { erro: `'${sub}' não existe em /api/admin/acessos.` });
        return;
      }
      await respondeMatriz();
      return;
    }

    let corpo: Record<string, unknown>;
    try {
      const c = parseJsonSeguro(await leCorpo(req));
      if (!c || typeof c !== 'object' || Array.isArray(c)) throw new Error('corpo não é objeto');
      corpo = c as Record<string, unknown>;
    } catch {
      responde(res, 400, { erro: 'Corpo inválido — esperado um objeto JSON.' });
      return;
    }
    const texto = (v: unknown): string => (typeof v === 'string' ? v : '');
    let mudanca: Mudanca;
    if (sub === '/pessoa') {
      const telas = Array.isArray(corpo.telas) ? corpo.telas.filter((t): t is string => typeof t === 'string') : [];
      mudanca = { acao: 'telas-da-pessoa', email: texto(corpo.email), telas };
    } else if (sub === '/papel') {
      mudanca = { acao: 'papel', email: texto(corpo.email), papel: texto(corpo.papel) as 'viewer' };
    } else if (sub === '/tela') {
      mudanca = { acao: 'modo-da-tela', tela: texto(corpo.tela), modo: texto(corpo.modo) as 'lista' };
    } else if (sub === '/remove') {
      mudanca = { acao: 'remove-pessoa', email: texto(corpo.email) };
    } else if (sub === '/dispensa') {
      mudanca = { acao: 'dispensa-pedido', email: texto(corpo.email) };
    } else if (sub === '/suspende') {
      mudanca = {
        acao: 'suspende',
        email: texto(corpo.email),
        motivo: texto(corpo.motivo).trim(),
        ate: corpo.ate == null ? null : texto(corpo.ate),
      };
    } else if (sub === '/reativa') {
      mudanca = { acao: 'reativa', email: texto(corpo.email) };
    } else if (sub === '/validade') {
      mudanca = { acao: 'validade', email: texto(corpo.email), expiraEm: corpo.expiraEm == null ? null : texto(corpo.expiraEm) };
    } else if (sub === '/excecao-senior') {
      mudanca = { acao: 'excecao-senior', email: texto(corpo.email), ligada: corpo.ligada as boolean };
    } else if (sub === '/perfil') {
      const telas = Array.isArray(corpo.telas) ? corpo.telas.filter((t): t is string => typeof t === 'string') : [];
      mudanca = { acao: 'perfil-salva', id: texto(corpo.id), nome: texto(corpo.nome), telas };
    } else if (sub === '/perfil-remove') {
      mudanca = { acao: 'perfil-remove', id: texto(corpo.id) };
    } else if (sub === '/perfil-da-pessoa') {
      mudanca = { acao: 'perfil-da-pessoa', email: texto(corpo.email), perfil: corpo.perfil == null ? null : texto(corpo.perfil) };
    } else {
      responde(res, 404, {
        erro:
          `'${sub}' não existe. As ações: /pessoa, /papel, /tela, /remove, /dispensa, ` +
          '/suspende, /reativa, /validade, /excecao-senior, /perfil, /perfil-remove, /perfil-da-pessoa.',
      });
      return;
    }
    try {
      await acesso.muda(quem, mudanca);
    } catch (err) {
      if (err instanceof ErroDeAcesso) {
        if (err.status === 403) this.registraEventoSeg(req, 403, 'gestao-de-acesso-recusada', quem.usuario);
        responde(res, err.status, { erro: err.message, publico: true });
        return;
      }
      throw err;
    }
    // S2 (`sessao.ao_remover_pessoa: derruba_sessoes`): sem isso a pessoa removida seguia
    // logada até o vencimento. `muda` já normalizou o e-mail.
    if (mudanca.acao === 'remove-pessoa' && this.derrubaSessoes(mudanca.email) > 0) {
      this.registraEventoDeSessao(req, 'sessao_derrubada', mudanca.email, `remove-pessoa por=${quem.usuario}`);
    }
    // Suspensa, validade vencida ou Senior voltando a valer: cai já, não no próximo clique.
    if ('email' in mudanca && this.opts.acesso.bloqueio({ usuario: mudanca.email, papeis: ['autenticado'] })) {
      if (this.derrubaSessoes(mudanca.email) > 0) {
        this.registraEventoDeSessao(req, 'sessao_derrubada', mudanca.email, `${mudanca.acao} por=${quem.usuario}`);
      }
    }
    await respondeMatriz();
  }

  /**
   * S5 (`seguranca.yaml` § `filtros`): `?filtro=` só em coluna que a página oferece. No
   * modo `observar`, o de fora passa e vira um evento `filtro_fora_da_pagina` (uma vez
   * por pessoa, aba e coluna — o prefetch repete o mesmo pedido dezenas de vezes); no
   * `bloquear`, 400. `false` quando já respondeu.
   */
  private filtrosDaPaginaAceitos(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    dash: { id: string },
    filtros: readonly FiltroSpec[],
    quem: Identidade,
  ): boolean {
    if (filtros.length === 0) return true;
    let filtraveis = this.filtraveisPorPagina.get(dash.id);
    if (!filtraveis) this.filtraveisPorPagina.set(dash.id, (filtraveis = colunasFiltraveis(dash)));
    const fora = filtros.filter((f) => !filtraveis.has(chaveDeColuna(f.entity ?? '', f.property ?? '')));
    if (fora.length === 0) return true;
    const colunas = fora.map((f) => `${f.entity}[${f.property}]`);
    if (this.modoDosFiltros === 'bloquear') {
      this.registraEventoSeg(req, 400, 'filtro-fora-da-pagina', quem.usuario);
      responde(res, 400, { erro: `A página '${dash.id}' não filtra por ${colunas.join(', ')}.` });
      return false;
    }
    if (quem.papeis.includes('interno')) return true;
    for (const coluna of colunas) {
      const chave = `${quem.usuario}|${dash.id}|${coluna}`;
      if (this.filtrosForaJaVistos.has(chave)) continue;
      if (this.filtrosForaJaVistos.size >= 10_000) this.filtrosForaJaVistos.clear();
      this.filtrosForaJaVistos.add(chave);
      const ip = ipDoPedido(req, this.opts.confiaNoProxy ?? false);
      console.warn(`[seg] filtro_fora_da_pagina ip=${ip} pagina=${dash.id} coluna=${coluna}`);
      this.opts.eventosDeSeguranca.registra({
        tipo: 'filtro_fora_da_pagina',
        status: 200,
        email: quem.usuario,
        ip,
        metodo: req.method ?? '?',
        rota: `/api/dashboards/${dash.id}`.slice(0, 255),
        motivo: coluna.slice(0, 64),
      });
    }
    return true;
  }

  /**
   * `/api/admin/sessoes` (S2, `seguranca.yaml` § `sessao.admin_ve_e_derruba`):
   *
   *   GET                          → as sessões vivas, sem o token
   *   POST /derruba  { email }     → derruba todas as sessões daquele e-mail
   *
   * Só admin — dev gerencia abas, não sessões de colegas.
   */
  private async gestaoDeSessao(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    rota: string,
    quem: Identidade,
  ): Promise<void> {
    if (this.opts.acesso.papelDe(quem) !== 'admin') {
      this.registraEventoSeg(req, 403, 'gestao-de-sessao-sem-papel', quem.usuario);
      responde(res, 403, { erro: 'Só administrador vê e derruba sessões.' });
      return;
    }
    const sub = rota.slice('/api/admin/sessoes'.length);
    const lista = () =>
      listaSessoes(
        this.sessoes,
        this.opts.agora().getTime(),
        this.politicaDeSessao.ociosidade_minutos * 60_000,
      );
    if (req.method !== 'POST') {
      if (sub !== '') {
        responde(res, 404, { erro: `'${sub}' não existe em /api/admin/sessoes.` });
        return;
      }
      responde(res, 200, { sessoes: lista() });
      return;
    }
    if (sub !== '/derruba') {
      responde(res, 404, { erro: `'${sub}' não existe. A ação: /derruba.` });
      return;
    }
    let email: unknown;
    try {
      email = (parseJsonSeguro(await leCorpo(req)) as { email?: unknown } | null)?.email;
    } catch {
      email = undefined;
    }
    if (typeof email !== 'string' || email.trim() === '' || email.length > 254) {
      responde(res, 400, { erro: 'Corpo inválido — esperado JSON com { email }.' });
      return;
    }
    const derrubadas = this.derrubaSessoes(email);
    this.registraEventoDeSessao(req, 'sessao_derrubada', email.trim().toLowerCase(), `por=${quem.usuario}`);
    responde(res, 200, { derrubadas, sessoes: lista() });
  }

  private ultimoPedidoRefreshMs = 0;

  private async pedeAtualizacaoImediata(res: http.ServerResponse): Promise<void> {
    const agora = Date.now();
    if (agora - this.ultimoPedidoRefreshMs < 10_000) {
      responde(res, 200, { ok: true, disparados: [], emEspera: true });
      return;
    }
    this.ultimoPedidoRefreshMs = agora;
    try {
      const r = this.opts.pedeRefresh ? await this.opts.pedeRefresh() : { disparados: [] };
      responde(res, 200, { ok: true, disparados: r.disparados });
    } catch {
      responde(res, 200, { ok: false, disparados: [] });
    }
  }

  private async lista(res: http.ServerResponse, quem: Identidade): Promise<void> {
    const manifesto = leManifesto(this.opts.snapshotDir);
    const emDisco = new Set(manifesto?.tabelas.map((t) => t.query) ?? []);
    const liberadas = this.dashboards.filter((d) => this.opts.acesso.podeVer(quem, d.id));
    // Entrou e não abre nenhuma aba: vira pedido na tela "Acessos" (sem esperar o banco).
    // Quem abre SO a aba "Metas" nao e um pedido de acesso pendente: ja foi liberado.
    const extras = TELAS_SEM_DASHBOARD.filter((t) => this.opts.acesso.podeVer(quem, t.id));
    if (!liberadas.some((d) => d.type !== 'Tooltip') && extras.length === 0) {
      this.opts.acesso.registraPedido(quem);
    }
    const estadoIa = await this.lojaIa.estado();
    responde(res, 200, {
      iaConfigurada: estadoIa.configurado,
      visuaisIa: Object.keys(VISUAIS_IA),
      // A tela monta a navegação SÓ com o que vem aqui. Esconder a aba é conforto; quem
      // barra é o 403 de `atende()` — pedir a aba pela URL dá no mesmo lugar.
      eu: {
        usuario: quem.usuario,
        ...(quem.foto ? { foto: quem.foto } : {}),
        ...(quem.nome ? { nome: quem.nome } : {}),
        papel: this.opts.acesso.papelDe(quem),
        podeGerir: this.opts.acesso.podeGerir(quem),
        // As abas que NAO sao dashboard e esta conta abre (hoje so "metas"). A tela monta
        // a faixa com isto; quem barra de verdade continua sendo o 403 da rota.
        abasExtras: TELAS_SEM_DASHBOARD.filter((t) => this.opts.acesso.podeVer(quem, t.id)).map(
          (t) => ({ id: t.id, nome: t.nome }),
        ),
      },
      dashboards: liberadas.map((d) => ({
        id: d.id,
        nome: d.name,
        visuais: (d.visuals ?? []).length,
        // As colunas que esta página sabe recortar — o que a tela precisa para LEVAR o
        // filtro de uma aba para a outra (pedido da operação, 01/12/2026, item 15) sem
        // mandar filtro que a página de destino não oferece.
        //
        // Sai da spec, que já está em memória: nenhuma leitura de disco, nenhum cálculo.
        // Hierarquia de data e segmentação que não filtra ficam de fora, porque filtro
        // levado tem de ser filtro que a pessoa consegue ver e desfazer no destino.
        colunas: colunasQueRecortam(d),
        // Uma página que não tem snapshot não vai carregar; dizer isso na lista
        // poupa um erro por clique.
        pronta: this.queriesDe(d).every((q) => emDisco.has(q)),
        // Página de DICA do relatório original (`type: Tooltip`), não página
        // navegável: 550x400, um visual, e no Power BI ela só aparece ao pairar
        // sobre outro visual. São três — `l-inst`, `l-mapa`, `l-tec` — e até
        // 18/09/2026 elas vinham na navegação como se fossem tela, e o aquecedor
        // gastava três entradas do ciclo com elas.
        //
        // **O discriminador é `type`, e NÃO `visibility`.** Medido em 18/09/2026:
        // 10 das 11 páginas REAIS também são `HiddenInViewMode` — só a `capa` é
        // `AlwaysVisible`, porque o relatório original navega por botão a partir
        // da capa. Filtrar por `visibility` teria escondido a aplicação inteira
        // menos a capa.
        tooltip: d.type === 'Tooltip',
      })),
    });
  }

  /**
   * `GET /api/eventos` — o SSE do poller de quase-realtime
   * (`backend/api/src/poller-realtime.ts`). A conexão fica aberta; quem fecha é o
   * navegador (recarregou, saiu da página) — `req.on('close')` é o único jeito
   * confiável de saber disso num `node:http` cru.
   *
   * Sem corpo, sem filtro, sem paginação: um evento aqui só diz "esta página
   * pode ter dado novo", nunca traz dado — o navegador continua buscando pela
   * mesma rota de sempre (`GET /api/dashboards/:id`), só que sem esperar o
   * usuário apertar F5.
   */
  private eventos(req: http.IncomingMessage, res: http.ServerResponse, quem: Identidade): void {
    // Teto de conexões ABERTAS por pessoa (SEC-003): o rate limit conta aberturas, e uma
    // SSE vive horas. Máquina (`interno`, só com TOKEN_INTERNO) fica de fora.
    const contaNoTeto = !quem.papeis.includes('interno');
    const abertas = this.sseAbertasPorUsuario.get(quem.usuario) ?? 0;
    if (contaNoTeto && abertas >= MAX_SSE_POR_USUARIO) {
      this.registraEventoSeg(req, 429, 'sse-teto-por-usuario', quem.usuario);
      responde(res, 429, { erro: 'Conexões de atualização demais abertas para esta conta. Feche outras abas.' });
      return;
    }
    if (contaNoTeto) this.sseAbertasPorUsuario.set(quem.usuario, abertas + 1);
    res.writeHead(200, {
      'content-type': 'text/event-stream',
      'cache-control': 'no-cache',
      connection: 'keep-alive',
      // QA D-09. O `nginx.conf` deste repositório já desliga o buffer em
      // `location /api/eventos`, mas em produção o pedido passa ANTES por um
      // openresty da TI, que não conhece esta rota e segura o stream: nenhum evento
      // chega, sem erro e sem log. `X-Accel-Buffering: no` é a instrução que o
      // próprio upstream dá, e vale em qualquer nginx/openresty do caminho — é o
      // único lado da conversa que está sob o nosso controle.
      'x-accel-buffering': 'no',
    });
    // Comentário SSE (linha começando com `:`), não dado — só para o navegador
    // considerar a conexão estabelecida na hora, em vez de esperar o 1º evento
    // de verdade para sair do estado "conectando".
    res.write(': conectado\n\n');
    this.assinantesSSE.set(res, quem.usuario);
    // A marca d'água responde "quantos usuários ficam conectados ao mesmo
    // tempo?" — a pergunta do requisito 19 que o valor instantâneo nunca
    // responde, porque quem lê `/api/saude` lê num instante qualquer.
    this.metricas.conta('sse_conexoes');
    this.metricas.maximo('sse_conexoes_simultaneas_max', this.assinantesSSE.size);
    this.ligaBatimento();
    req.on('close', () => {
      this.assinantesSSE.delete(res);
      if (contaNoTeto) {
        const restam = (this.sseAbertasPorUsuario.get(quem.usuario) ?? 1) - 1;
        if (restam > 0) this.sseAbertasPorUsuario.set(quem.usuario, restam);
        else this.sseAbertasPorUsuario.delete(quem.usuario);
      }
      this.metricas.conta('sse_desconexoes');
      // Sem assinante o temporizador não tem o que fazer. Deixá-lo rodando
      // acordaria o processo a cada 25 s para escrever em ninguém.
      if (this.assinantesSSE.size === 0) this.desligaBatimento();
    });
  }

  /**
   * Liga o batimento se ainda não estiver ligado. Idempotente de propósito:
   * `eventos()` chama a cada conexão nova, e são N assinantes num temporizador,
   * não um temporizador por assinante.
   */
  private ligaBatimento(): void {
    if (this.batimentoSSE) return;
    this.batimentoSSE = setInterval(() => {
      for (const res of this.assinantesSSE.keys()) {
        // `write` num socket já morto não lança — devolve `false` e emite
        // 'error' no stream. Quem limpa o Set é o `req.on('close')`; aqui só
        // não vale deixar a exceção subir e derrubar o temporizador dos outros.
        try {
          res.write(': batimento\n\n');
        } catch {
          /* conexão indo embora; o 'close' remove do Set */
        }
      }
    }, this.opts.batimentoSseMs);
    // Um temporizador de 25 s manteria o event loop vivo para sempre — e a
    // suíte de testes penduraria em vez de terminar.
    this.batimentoSSE.unref?.();
  }

  private desligaBatimento(): void {
    if (!this.batimentoSSE) return;
    clearInterval(this.batimentoSSE);
    this.batimentoSSE = null;
  }

  /**
   * O batimento está ligado? Existe para o teste poder afirmar que ele PARA
   * quando o último assinante sai — um `setInterval` vazado não muda resposta
   * nenhuma, então nada além disto o pegaria.
   */
  get batimentoLigado(): boolean {
    return this.batimentoSSE !== null;
  }

  /**
   * Derruba as sessões de `usuario` E fecha as conexões SSE dele.
   *
   * Sem a segunda metade, quem era removido, suspenso ou barrado pela Senior seguia
   * conectado no canal de tempo real (achado da auditoria de 22/10/2026): sem dado de
   * cliente, mas recebendo os avisos e ocupando o teto de conexões.
   */
  private derrubaSessoes(usuario: string, soAs?: (sessao: { via?: 'hub' }) => boolean): number {
    const n = derrubaSessoesDe(this.sessoes, usuario, soAs);
    // Derrubada parcial (a entrada pelo HUBBI) que não derrubou nada não mexe no tempo
    // real: as abas do HUBBI da pessoa seguem conectadas.
    if (soAs && n === 0) return 0;
    const alvo = usuario.trim().toLowerCase();
    for (const [res, dono] of this.assinantesSSE) {
      if (dono.trim().toLowerCase() !== alvo) continue;
      // `end` dispara o 'close' do pedido, que tira a conexão do mapa e do teto.
      try {
        res.end();
      } catch {
        /* conexão já indo embora */
      }
    }
    return n;
  }

  /**
   * Avisa toda tela aberta que os acessos mudaram, para ela refazer o menu e largar o
   * que deixou de poder ver — sem F5. O evento não leva nada (nem quem mudou): cada tela
   * pergunta de novo a lista dela, e quem decide o que ela vê continua sendo o servidor.
   * Vai para todos porque uma mudança de perfil alcança várias pessoas; são no máximo
   * algumas dezenas de conexões, e cada uma faz uma consulta leve.
   */
  private avisaAcessos(): void {
    this.metricas.conta('sse_avisos_de_acesso');
    for (const res of this.assinantesSSE.keys()) {
      try {
        res.write('event: acessos\ndata: {}\n\n');
      } catch {
        /* conexão indo embora */
      }
    }
  }

  /** Manda `dashboards` para toda conexão SSE aberta. Sem assinante, não faz nada. */
  private emiteEvento(dashboards: readonly string[]): void {
    this.metricas.conta('poller_invalidacoes');
    if (dashboards.length === 0 || this.assinantesSSE.size === 0) return;
    this.metricas.conta('sse_eventos_emitidos', this.assinantesSSE.size);
    const linha = `data: ${JSON.stringify({ dashboards })}\n\n`;
    for (const res of this.assinantesSSE.keys()) res.write(linha);
  }

  /**
   * O poller de quase-realtime (`backend/api/src/poller-realtime.ts`) chama isto
   * quando uma query muda de verdade. Invalida só quem depende dela, nas TRÊS
   * camadas de cache — não o carimbo global, que derrubaria o site inteiro a
   * cada poucos segundos (ver `CacheDeResposta.apagaPagina` e ACHADOS #89):
   *
   *   1. `carregadas` — o avaliador em memória; sem isto, `carrega()` devolveria
   *      o mesmo `Carregado` de antes mesmo com o overlay atualizado.
   *   2. `completos` — resultado inteiro de visual paginável.
   *   3. `cache` (resposta pronta, memória/Redis).
   *
   * Depois avisa por SSE — nessa ordem: o navegador só deve pedir de novo
   * DEPOIS que o cache já não tem a resposta velha para devolver.
   *
   * **F4: entre invalidar e avisar, entra o reaquecimento — POR BAIXO.** Até
   * aqui a cadeia era `invalida → SSE → GET → MISS → 10–20 s de cálculo`: a API
   * avisava que existe dado novo ANTES de preparar o dado novo, e a conta caía
   * em quem clicasse primeiro.
   *
   * A F4 nasceu para inverter isso (`invalida → reaquece → SSE`), e a medição
   * REPROVOU a inversão: segurar o aviso piorou o usuário já conectado em ~5×.
   * O que ficou é `invalida → SSE → reaquece em segundo plano`, e quem colhe o
   * HIT é quem chega DEPOIS (3,3 s → 0,0 s). O porquê, com os números, está em
   * `reaquecePorBaixo` — que é a única descrição correta desta ordem.
   *
   * Três coisas que ele NÃO faz, de propósito:
   *
   *  - **não reaquece o site inteiro.** Só `afetados` — as páginas que dependem
   *    da query que mudou, que são exatamente as que acabaram de perder cache.
   *    Reaquecer as outras seria recalcular o que continua válido.
   *  - **não fura fila.** O reaquecimento entra como `warmup` (quem o executa é
   *    o `Aquecedor`, com o cabeçalho interno), então qualquer clique passa na
   *    frente dele — F3. E não tenta cancelar o que já está numa worker: a F3
   *    mostrou que isso é outro problema.
   *  - **não duplica cálculo.** Se um usuário chegar no meio do reaquecimento,
   *    o single-flight funde os dois no mesmo voo — F2. `warmup` e `GET` da
   *    mesma chave viram um cálculo só.
   */
  aoTabelaMudar(tabela: string, queryId: string): void {
    this.carimbo.esquece();
    // Tabela só-do-poller: invalida quem carrega a calculada que ela alimenta, e só.
    // Pelo fechamento de queries ela não alcança página nenhuma (`alocacao-patrimonio`
    // entra na PG pelo M, e `planeja` lista só a query que vira tabela).
    const viva = normalizeName(tabela);
    const afetados = ALIMENTADAS_AO_VIVO.has(viva)
      ? [...this.calculadasPorDashboard.keys()].filter((id) => this.#alimentaDaPagina(viva, id))
      : [...this.queriesPorDashboard]
          .filter(([, queries]) => queries.includes(queryId))
          .map(([id]) => id);
    if (afetados.length === 0) return;

    // **Quem é avisado agora e quem espera a próxima rodada** (ACHADOS #175). A
    // `field-agenda` muda a cada ~35 s em horário de operação, e cada mudança
    // derrubava junto `relatorio-do-mes` (~1,5–2,5 s de cálculo) e `visao-geral`
    // (~3,5–4,5 s): o reaquecimento nunca alcançava e a API passava o dia ocupada,
    // com quem abria a VISÃO PRODUTIVA esperando na fila atrás delas. As imediatas
    // continuam como sempre; as demais juntam as mudanças e caem de uma vez, no
    // máximo a cada `demaisACadaMs` — o frescor delas troca ~35 s por ≤ 2 min, que
    // é o que o Erick definiu para as análises detalhadas (complemento da VISÃO
    // PRODUTIVA, rápidas, mas não ao segundo).
    const junta = this.opts.avisoDasPaginas;
    if (junta && junta.demaisACadaMs > 0) {
      const depois = afetados.filter((id) => !junta.imediatas.includes(id));
      for (const id of depois) this.paginasJuntadas.add(id);
      if (depois.length > 0) this.tabelasJuntadas.add(tabela);
      if (depois.length > 0 && this.timerDasJuntadas === null) {
        this.timerDasJuntadas = setTimeout(() => this.soltaJuntadas(), junta.demaisACadaMs);
        this.timerDasJuntadas.unref?.();
      }
      const agora = afetados.filter((id) => junta.imediatas.includes(id));
      if (agora.length > 0) this.invalidaEAvisa(agora, tabela);
      return;
    }
    this.invalidaEAvisa(afetados, tabela);
  }

  /** A rodada das páginas que esperaram: tudo o que mudou desde a última, de uma vez. */
  private soltaJuntadas(): void {
    this.timerDasJuntadas = null;
    const paginas = [...this.paginasJuntadas];
    const tabelas = [...this.tabelasJuntadas];
    this.paginasJuntadas.clear();
    this.tabelasJuntadas.clear();
    if (paginas.length > 0) this.invalidaEAvisa(paginas, tabelas.join(', '));
  }

  private invalidaEAvisa(afetados: readonly string[], tabela: string): void {
    const emEvento = Date.now();

    for (const dashId of afetados) {
      // O dataset, os valores das segmentações e os resultados inteiros — ver
      // `esqueceAPagina`, que é a MESMA limpeza que o avanço de identidade em
      // `carrega()` faz. Eram dois trechos, e já divergiam num item:
      // `cacheValoresDistintos` não caía aqui.
      this.esqueceAPagina(dashId);
      // E a identidade guardada junto: o dataset que ela descrevia acabou de
      // sair. Deixá-la para trás faria a próxima carga desta página gravar uma
      // entrada nova sob uma identidade que já estava no mapa — e o descarte
      // seguinte, por refresh, não aconteceria.
      this.identidadeDasCarregadas.delete(dashId);
      // A MESMA invalidação, do lado de cada worker: `cacheDeCarga`
      // (`worker-calculador.ts`) guarda o dataset por thread própria, e sem
      // isto uma worker que já tivesse esta página carregada continuaria
      // servindo o overlay velho para sempre — o F1 de novo, um nível abaixo.
      this.piscina.invalidaPagina(dashId);
      // Efeito colateral, não parte de resposta nenhuma — não há pedido para
      // atrasar esperando o Redis, e `apagaPagina` já nunca lança.
      // A "última pronta" fica: é ela que sai na hora para quem chegar antes do
      // reaquecimento terminar (ver o ramo `servido_anterior` em `pagina()`).
      void this.cache.apagaPagina(dashId, { poupaUltimaPronta: true });
      // Só o PRIMEIRO evento ainda não atendido conta: se três eventos chegarem
      // antes de alguém abrir a página, o atraso que interessa é o do mais
      // antigo, não o do último.
      if (!this.eventoSemPedido.has(dashId)) this.eventoSemPedido.set(dashId, emEvento);
    }
    console.error(`[poller] ${tabela} mudou — invalidando ${afetados.join(', ')}`);

    // **O aviso sai AGORA, e o reaquecimento corre por baixo.** Ver
    // `reaquecePorBaixo` para a medida que derrubou a ordem contrária.
    this.emiteEvento(afetados);
    if (this.opts.reaquece !== naoReaquece) void this.reaquecePorBaixo(afetados);
  }

  /**
   * Reaquece as páginas que o evento invalidou, em segundo plano.
   *
   * **Por que NÃO segura o SSE — medido, não suposto.** A F4 nasceu com a
   * ordem `invalida → reaquece → avisa`, para que o evento significasse "há
   * dado novo pronto" em vez de "descobri que algo mudou". Contra o snapshot
   * de verdade (`npm run probe:reaquecimento`, 08/09/2026), um evento de
   * `protocolos-telefonia` derruba 3 páginas e o resultado foi o inverso do
   * esperado:
   *
   *     sem reaquecimento   evento -> SSE 0,0 s + resposta 2,0 s (miss) = 2,0 s
   *     segurando o SSE     evento -> SSE 9,7 s + resposta 0,0 s (hit)  = 9,7 s
   *
   * O acerto de cache é real e não paga a espera: quem está com a página
   * aberta acaba esperando as OUTRAS páginas do lote esquentarem antes de
   * saber da dele. Avisar por página foi tentado e não resolve — alguém é
   * sempre o último do lote.
   *
   * **E não precisa segurar, porque a F2 e a F3 já cobrem o caso.** Avisado na
   * hora, o GET do usuário entra como `interactive` e o reaquecimento é
   * sequencial (uma página por vez, por causa do pico de memória): sempre
   * sobra uma das duas workers para ele. Ele paga o custo da SUA página, não
   * o do lote. E quando o reaquecimento chegar naquela página, vai encontrar
   * o cache que o próprio usuário encheu — os dois mecanismos não duplicam
   * cálculo, se completam.
   *
   * O que o reaquecimento entrega, então, é o visitante SEGUINTE: quem abrir a
   * página depois do evento a encontra pronta em vez de pagar 10–20 s.
   * `primeiro_get_pos_evento_hit` contra `_miss` é o número que diz se está
   * entregando.
   *
   * Um de cada vez, pelo mesmo motivo que o `Aquecedor` tem o seu `#ocupado`:
   * duas passadas simultâneas dobram o pico de memória de uma máquina que já
   * roda no limite, e a segunda só recalcularia o que a primeira calcula.
   */
  private reaquecePorBaixo(paginas: readonly string[]): void {
    this.metricas.conta('rewarm_pedidos');

    // Já tem um no ar: estas páginas entram na próxima rodada. Descartá-las
    // deixaria o dado delas invalidado e frio, e o próximo visitante pagando
    // o cálculo — que é justamente o que esta fase existe para tirar.
    if (this.reaquecendo !== null) {
      for (const p of paginas) this.reaquecerDepois.add(p);
      this.metricas.conta('rewarm_adiado');
      return;
    }

    const t0 = Date.now();
    const trabalho = (async () => {
      try {
        await this.opts.reaquece(paginas);
        this.metricas.conta('rewarm_sucesso');
      } catch (err) {
        // Falha aqui é degradação prevista, não incidente: sem reaquecimento,
        // o pior caso é o comportamento de antes da F4. Uma linha, não um
        // `throw` — e ninguém fica sem ser avisado, porque o aviso já saiu.
        this.metricas.conta('rewarm_falha');
        console.error(`[reaquecedor] falhou: ${err instanceof Error ? err.message : String(err)}`);
      } finally {
        this.metricas.observa('rewarm_ms', Date.now() - t0);
        this.metricas.conta('rewarm_paginas', paginas.length);
      }
    })();
    this.reaquecendo = trabalho;

    void trabalho.finally(() => {
      this.reaquecendo = null;
      if (this.reaquecerDepois.size === 0) return;
      const proximas = [...this.reaquecerDepois];
      this.reaquecerDepois.clear();
      this.reaquecePorBaixo(proximas);
    });
  }

  /**
   * O primeiro GET de GENTE depois de um evento acertou o cache?
   *
   * É a pergunta que julga a F4 — não "o reaquecimento rodou", mas "a página
   * estava pronta quando alguém precisou dela". E `atraso_ms` diz se o
   * reaquecimento sequer teve chance: se os usuários chegam 200 ms depois do
   * evento, nenhum reaquecimento ganha essa corrida; se chegam 30 s depois,
   * ganha sempre.
   *
   * **Só `interactive` consome a marca.** O pedido do aquecedor é, por
   * construção, o MISS que a F4 existe para pagar no lugar do usuário: contá-lo
   * faria a métrica medir o próprio remédio e responder "miss" para sempre. O
   * `prefetch` fica de fora pelo motivo vizinho — quando a F7 puser o navegador
   * a buscar por antecipação, seria ele, e não a pessoa, respondendo a esta
   * pergunta.
   */
  private marcaPrimeiroGet(dashId: string, origem: OrigemDoPedido, acertou: boolean, desde: number): void {
    if (origem !== 'interactive') return;
    const emEvento = this.eventoSemPedido.get(dashId);
    if (emEvento === undefined) return;
    this.eventoSemPedido.delete(dashId);
    this.metricas.conta(acertou ? 'primeiro_get_pos_evento_hit' : 'primeiro_get_pos_evento_miss');
    this.metricas.observa('primeiro_get_pos_evento_ms', Date.now() - desde);
    this.metricas.observa('primeiro_get_pos_evento_atraso_ms', desde - emEvento);
  }

  /**
   * A forma declarada da página — `backend/specs/layout/<id>.layout.yaml`, cru. Sem filtro, sem
   * cálculo: é por isso que esta rota não precisa do snapshot carregado nem de `quem`.
   */
  private layoutDe(res: http.ServerResponse, id: string): void {
    const dash = this.dashboards.find((d) => d.id === id);
    if (!dash) {
      responde(res, 404, {
        erro: `Página '${id}' não existe. As ${this.dashboards.length}: ` +
          this.dashboards.map((d) => d.id).join(', '),
      });
      return;
    }
    const layout = this.layouts.get(id);
    if (!layout) {
      responde(res, 404, {
        erro: `'${id}' não tem backend/specs/layout/${id}.layout.yaml — rode 'npm run layout:extrai'.`,
      });
      return;
    }
    // As segmentações vêm junto: são da spec, não do dado, e a barra de filtros que esperava
    // o cálculo da página nascia só com "Período" e crescia uma linha quando ele chegava,
    // empurrando os cards (15/10/2026). Mesma ordem de `calculaPagina` (a de `dash.visuals`).
    const segmentacoes = (dash.visuals ?? []).flatMap((v) => {
      const segmentacao = segmentacaoDe(v);
      return segmentacao ? [{ id: v.id, segmentacao }] : [];
    });
    responde(res, 200, { ...layout, segmentacoes });
  }

  private async pagina(
    res: http.ServerResponse,
    id: string,
    url: URL,
    quem: Identidade,
    req: http.IncomingMessage,
  ): Promise<void> {
    // O relógio do pedido inteiro — do começo à resposta, e não só do cálculo.
    // É o que `primeiro_get_pos_evento_ms` precisa medir: a pergunta da F4 é o
    // que a pessoa esperou, não o que a worker levou.
    const tPedido = Date.now();
    const dash = this.dashboards.find((d) => d.id === id);
    if (!dash) {
      responde(res, 404, {
        erro: `Página '${id}' não existe. As ${this.dashboards.length}: ` +
          this.dashboards.map((d) => d.id).join(', '),
      });
      return;
    }

    const de = inteiro(url.searchParams.get('de'), 0, 0, Number.MAX_SAFE_INTEGER);
    // O export (`origem=export`) tem um teto de linhas mais alto que a tela: ele quer a
    // tabela inteira e o navegador já junta tudo para montar o CSV. Ver `LINHAS_MAXIMO_EXPORT`.
    const tetoLinhas = url.searchParams.get('origem') === 'export' ? LINHAS_MAXIMO_EXPORT : LINHAS_MAXIMO;
    const linhas = inteiro(url.searchParams.get('linhas'), LINHAS_PADRAO, 1, tetoLinhas);

    // `?busca=` — o campo "Filtrar…" da tabela. Normalizado AQUI, uma vez, e não a
    // cada linha comparada: `janelaDe` roda `casaComTermo` por linha do resultado
    // inteiro, e baixar a caixa do termo lá dentro seria a mesma alocação por célula
    // que `normalizeName` custou 42,9% do CPU antes de ser memoizada (ACHADOS #110).
    //
    // A normalização tem de casar com a de `casaComTermo`, que compara em minúsculas.
    // Termo só de espaços vira `undefined` — é o mesmo que não buscar, e precisa cair
    // na MESMA chave de cache da abertura sem busca.
    const buscaBruta = (url.searchParams.get('busca') ?? '').trim().toLowerCase();
    if (buscaBruta.length > TERMO_MAXIMO) {
      responde(res, 400, {
        erro: `?busca= aceita no máximo ${TERMO_MAXIMO} caracteres (veio ${buscaBruta.length}).`,
      });
      return;
    }
    const termo = buscaBruta === '' ? undefined : buscaBruta;

    // `?ordem=<coluna>:<asc|desc>` — o clique no cabeçalho da tabela (QA D-17). A tela
    // ordenava as 200 linhas da janela baixada, o que numa tabela de 95 mil linhas
    // reordena a PÁGINA e deixa o maior valor de verdade numa janela que ninguém abriu.
    //
    // Erra alto, como `?filtro=`: índice que não existe derruba o pedido. Ordenar por uma
    // coluna que a tela não tem seria devolver uma ordem que ninguém pediu, calada.
    let ordem: { coluna: number; desc: boolean } | undefined;
    const ordemBruta = url.searchParams.get('ordem');
    if (ordemBruta !== null && ordemBruta !== '') {
      const casa = /^(\d{1,3}):(asc|desc)$/.exec(ordemBruta);
      if (!casa) {
        responde(res, 400, {
          erro: `?ordem= espera '<coluna>:asc' ou '<coluna>:desc' (veio '${ordemBruta}').`,
        });
        return;
      }
      ordem = { coluna: Number.parseInt(casa[1]!, 10), desc: casa[2] === 'desc' };
    }

    // `?filtro=` — a escolha das segmentações da tela, uma por coluna. Filtro que não
    // dá para entender **derruba o pedido** com 400: aplicar os que deram certo e
    // calar os outros mostraria um número filtrado pela metade dizendo-se filtrado.
    let daTela: FiltroSpec[];
    try {
      daTela = decodificaFiltros(url.searchParams.getAll('filtro'));
    } catch (err) {
      responde(res, 400, { erro: err instanceof Error ? err.message : String(err) });
      return;
    }
    if (!this.filtrosDaPaginaAceitos(req, res, dash, daTela, quem)) return;

    // `?clicado=` — quais colunas do recorte nasceram de CLIQUE num visual, e não de
    // seletor. É o que permite auto-excluir o filtro do visual que desenha aquela
    // coluna (o clicado DESTACA em vez de colapsar) sem fazer o mesmo com o seletor,
    // que tem de recortar tudo. Ver `filtrosDoVisual` em `calcula.ts`.
    //
    // Erra alto, pela mesma razão que `?filtro=`: um `clicado` descartado em silêncio
    // muda a leitura do gráfico sem nada dizer por quê.
    const clicados: { tabela: string; coluna: string }[] = [];
    for (const bruto of url.searchParams.getAll('clicado')) {
      let ok = false;
      try {
        const o: unknown = JSON.parse(bruto);
        const t = (o as { tabela?: unknown }).tabela;
        const c = (o as { coluna?: unknown }).coluna;
        if (typeof t === 'string' && typeof c === 'string' && t !== '' && c !== '') {
          clicados.push({ tabela: t, coluna: c });
          ok = true;
        }
      } catch {
        ok = false;
      }
      if (!ok) {
        responde(res, 400, {
          erro: `clicado '${bruto}' não é um objeto {tabela, coluna} válido.`,
        });
        return;
      }
    }

    // `?visual=<id>` (um ou mais) — o pedido de um subconjunto de visuais, não a
    // página inteira. Dois usos: o sob-demanda de sempre (uma coluna cara demais
    // para a abertura, ver `backend/specs/_catalog/projecao.yaml`) e, desde a Fase L5 (R4),
    // a abertura pedindo só o que está "acima da dobra" — o resto chega por
    // interseção conforme a pessoa rola. `getAll` é o mesmo padrão já usado por
    // `?filtro=`/`?clicado=` acima; ausente devolve `[]`, que aqui quer dizer
    // "página inteira", não "lista vazia de verdade".
    const visuaisArr = url.searchParams.getAll('visual');
    const visuaisPedidos: readonly string[] | null = visuaisArr.length > 0 ? visuaisArr : null;
    if (visuaisPedidos) {
      const idsConhecidos = new Set((dash.visuals ?? []).map((v) => v.id));
      for (const vid of visuaisPedidos) {
        if (!idsConhecidos.has(vid)) {
          responde(res, 404, { erro: `Visual '${vid}' não existe na página '${id}'.` });
          return;
        }
      }
    }

    // --------------------------------------------------------------- cache
    // Antes de `carrega`, de propósito: num acerto o pedido não abre o snapshot,
    // não materializa tabela calculada e não roda o avaliador. É esse pulo que
    // cabe nos 300 ms da regra 9 — recalcular e só economizar a serialização não
    // caberia.
    const ttl = retencaoDaPagina(this.queriesDe(dash), this.registry);
    // Por página, não pelas 25 tabelas juntas — ver `carimboDaPagina`. Um
    // refresh de uma tabela que esta página não lê deixa de invalidar o cache
    // dela.
    const carimbo = this.carimboDaPagina(dash);
    const dia = diaDoCalculo(this.opts.agora());
    // **`?recalcula=1` é de ferramenta, não de pessoa** (Erick, 05/10/2026). Ele refaz
    // a conta e regrava a resposta que TODO MUNDO lê: um clique de um usuário custaria
    // CPU de todos. A tela parou de mandá-lo; de quem não é ferramenta interna (login
    // por `/auth/interno`) ou o próprio aquecedor, ele é ignorado — e o pedido segue
    // como qualquer outro, servido do que já está pronto.
    const pediuRecalculo = url.searchParams.get('recalcula') === '1';
    const recalcula = pediuRecalculo && (quem.usuario === 'ferramenta-interna' || quem.papeis.includes('interno'));
    if (pediuRecalculo && !recalcula) this.metricas.conta('recalcula_ignorado');
    // **Página servida ao vivo: a geração do SRD entra no carimbo** (`PeriodosAoVivo.marca`).
    // A resposta guardada vale 7 dias e só caía com o snapshot de hoje, então a que saiu
    // pelo snapshot enquanto o conjunto do ano não estava pronto continuava sendo servida
    // depois de ele ficar — medido em 24/10/2026 pelo teste de ponta a ponta. Com a marca,
    // geração nova é chave nova: quem chega recebe a anterior na hora e a nova sai por
    // baixo, com aviso (#164), como num refresh.
    const marcaAoVivo = this.#marcaAoVivo(dash, daTela);
    const chave = chaveDaResposta({
      escopo: escopoDoCache(quem),
      pagina: dash.id,
      filtros: daTela,
      clicados,
      visuais: visuaisPedidos,
      de,
      linhas,
      termo,
      ordem,
      carimbo: marcaAoVivo ? `${carimbo}+${marcaAoVivo}` : carimbo,
      dia,
    });
    // **A última resposta pronta desta MESMA pergunta, de qualquer snapshot (ACHADOS #164).**
    // Mesma chave sem `carimbo` e sem `dia`: quando um refresh troca a identidade da
    // página, `chave` some da vista na hora — e até o reaquecimento terminar não havia o
    // que servir. Com esta, o pedido sai na hora com a versão anterior (e o `dadoDe` dela,
    // que a tela mostra) enquanto a nova é calculada em segundo plano.
    const chaveAnterior = chaveDaResposta({
      escopo: escopoDoCache(quem),
      pagina: dash.id,
      filtros: daTela,
      clicados,
      visuais: visuaisPedidos,
      de,
      linhas,
      termo,
      ordem,
      carimbo: '*',
      dia: '*',
    });

    // De onde veio este pedido. Desde a F3 isto DECIDE a ordem da fila da
    // piscina, e não só mede — ver `prioridadeDe` em `metricas.ts`.
    const origem: OrigemDoPedido = origemDoPedido(
      quem.usuario === 'aquecedor-interno',
      url.searchParams.get('origem'),
    );
    const prioridade = prioridadeDe(origem);
    this.metricas.conta(`pedidos_${origem}`);
    const usaCacheCompartilhado = origem !== 'export';

    if (usaCacheCompartilhado && ttl > 0 && !recalcula) {
      const guardado = await this.cache.le<object>(chave);
      if (guardado !== undefined) {
        this.metricas.conta('cache_hits');
        // O acerto que a F4 persegue: um evento do poller invalidou esta página
        // e, quando alguém finalmente a pediu, ela já estava pronta.
        this.marcaPrimeiroGet(dash.id, origem, true, tPedido);
        responde(res, 200, { ...guardado, cache: 'hit' satisfies EstadoDoCache });
        return;
      }
      this.metricas.conta('cache_misses');
    }

    // Com `?visual=`, calcula só os pedidos: o pedido isolado existe para mostrar
    // uma tabela cara ou completar o que a rolagem revelou, não para recalcular os
    // outros 38 visuais que a página já mostrou. `.filter` preserva a ordem de
    // `dash.visuals` (a ordem do relatório), não a ordem em que os ids chegaram.

    const idsPedidos = visuaisPedidos ? new Set(visuaisPedidos) : null;
    const visuais = idsPedidos === null
      ? (dash.visuals ?? [])
      : (dash.visuals ?? []).filter((v) => idsPedidos.has(v.id));

    // O filtro da tela entra como filtro **de página**, que é o escopo de uma
    // segmentação no Power BI: ela recorta todos os visuais da página, não só um.
    // Entrando aqui, ele atravessa `traduzFiltros` no mesmo `with()` dos filtros que
    // já vinham da spec — nenhuma engine sabe que ele veio de uma URL.
    const alvo: DashboardSpec = {
      ...dash,
      visuals: visuais,
      filters: [...(dash.filters ?? []), ...daTela],
    };

    // A liberação da PÁGINA INTEIRA, não a dos visuais pedidos — ver
    // `#liberacaoDaPagina`: é o que faz abertura, rolagem e `/valores` caírem na mesma
    // entrada de `cacheDeCarga` em cada worker.
    const { libera, formaCompleta } = this.#liberacaoDaPagina(dash);

    // A rajada, medida: quantos pedidos com esta MESMA chave estão em curso
    // agora. Continua sendo medido DEPOIS do single-flight, e de propósito — ele
    // não faz a rajada deixar de existir, faz ela deixar de custar. O número que
    // diz se ela parou de custar é `singleflight_coalescidos`; este diz o
    // tamanho dela.
    //
    // A baixa vai em `res.on('finish')` porque ela cobre TODA saída (200, o 409
    // de snapshot faltando, e a exceção que vira 500); um decremento escrito só
    // no caminho feliz vazaria na primeira falta de snapshot, e o instrumento
    // passaria a medir o próprio defeito.
    const concorrentes = (this.emCalculo.get(chave) ?? 0) + 1;
    this.emCalculo.set(chave, concorrentes);
    this.metricas.maximo('concorrentes_mesma_chave_max', concorrentes);
    res.on('finish', () => {
      const restam = (this.emCalculo.get(chave) ?? 1) - 1;
      if (restam <= 0) this.emCalculo.delete(chave);
      else this.emCalculo.set(chave, restam);
    });

    // ---------------------------------------------------- single-flight (F2)
    //
    // **Daqui para baixo, por chave, roda no máximo uma vez.** Quem chega com a
    // mesma chave enquanto o cálculo está no ar espera pelo MESMO resultado, em
    // vez de refazer a mesma conta numa piscina de duas workers. Medido antes
    // desta peça, 6 GET idênticos em MISS contra `diario-instalacao`: 6
    // cálculos, e os dois últimos esperaram 25,7 s por uma página de ~10 s. Ver
    // `voo-unico.ts` para o número inteiro e para por que o SSE fabrica
    // exatamente essa rajada.
    //
    // **A gravação no cache entra AQUI DENTRO**, e não depois: ela é parte do
    // cálculo, não da resposta. Fora do voo, os N que pegaram carona gravariam a
    // mesma entrada N vezes no Redis — o oposto do que esta peça existe para
    // fazer.
    // **O buraco que a F2 e a F3 abrem juntas, medido em vez de suposto.** A
    // prioridade da fila é a de quem INICIOU o voo. Se um aquecimento começou o
    // cálculo desta chave e um clique chega em seguida, o clique pega carona — e
    // herda a posição de fila do aquecimento, em vez de passar na frente. Não
    // custa um cálculo a mais (o single-flight continua fazendo o seu trabalho),
    // custa espera. A janela é estreita: só vale enquanto a tarefa ainda está
    // ENFILEIRADA, porque depois de despachada não há fila para furar.
    //
    // Promover a tarefa em voo seria possível, e é justamente o tipo de
    // mecanismo que a decisão desta fase manda NÃO escrever antes de haver
    // número. Este contador é o número.
    const emVoo = this.vooUnico.rotuloDe(chave);
    if (typeof emVoo === 'number' && emVoo > prioridade) {
      this.metricas.conta(`voo_herdou_prioridade_pior_${origem}`);
    }

    /** O cálculo da página, com a prioridade de quem o dispara. Ver `vooUnico.faz` abaixo. */
    const calcula = async (prio: number): Promise<CorpoDaPagina> => {
    let paginaCalculada: PaginaCalculada;
    let dadoDe: string | null = null;
    let omitidas: string[] = [];
    let tabelasResumo: { nome: string; linhas: number }[] = [];

    // **O overlay do poller, recortado para esta página.** Buscado UMA vez
    // por cálculo e usado nos dois ramos abaixo: buscá-lo duas vezes faria o
    // ramo da worker calcular sobre um overlay e o de fallback sobre outro,
    // colhido milissegundos depois — dois números diferentes para o mesmo
    // pedido, conforme a worker tivesse falhado ou não. E antes da parte ao vivo,
    // que também o aplica (o mês da agenda, ver `#paginaAoVivo`).
    const overlays = this.#overlayDe(dash);
    this.metricas.maximo('overlay_linhas_max', linhasDoOverlay(overlays));
    if (overlays.size > 0) this.metricas.conta('calculos_com_overlay');

    // **A parte ao vivo do pedido** (docs/DECISAO-AO-VIVO.md, `#paginaAoVivo`): os
    // visuais que o SRD responde saem do snapshot pequeno do período; só os de fora
    // (o horizonte de previsão) seguem pelo snapshot de hoje, em `alvoDoSnapshot`.
    // `null` = este pedido não vai ao vivo, ou a busca falhou — e tudo segue como antes.
    const vivo = await this.#paginaAoVivo(dash, alvo, daTela, { de, linhas, termo }, clicados, quem, prio, overlays);
    const peloSnapshot: DashboardSpec = vivo
      ? { ...alvo, visuals: (alvo.visuals ?? []).filter((v) => vivo.fora.has(v.id)) }
      : alvo;
    // **O que o snapshot não pode responder** (passo 3b): sem a agenda completa nele, o
    // visual de relato e o filtro de tela em coluna de relato voltam indisponíveis, com o
    // motivo, em vez de calculados pela metade. Vazio enquanto a agenda completa estiver no
    // refresh. E o overlay do snapshot perde as fontes do recálculo que ele não sabe fazer.
    const indisponiveis = this.#indisponiveisNoSnapshot(dash, peloSnapshot, daTela);
    const alvoDoSnapshot: DashboardSpec = indisponiveis.size === 0
      ? peloSnapshot
      : { ...peloSnapshot, visuals: (peloSnapshot.visuals ?? []).filter((v) => !indisponiveis.has(v.id)) };
    const overlaysDoSnapshot = this.#overlayDoSnapshot(dash, overlays);

    if (vivo && (alvoDoSnapshot.visuals ?? []).length === 0) {
      paginaCalculada = vivo.pagina;
      dadoDe = vivo.dadoDe;
      tabelasResumo = vivo.tabelas;
    } else if ((alvoDoSnapshot.visuals ?? []).length === 0 && indisponiveis.size > 0) {
      // Só indisponíveis: nada a carregar.
      paginaCalculada = {
        id: alvo.id,
        nome: alvo.name,
        tamanho: alvo.size,
        dadoDe: null,
        visuais: [],
        resumo: { calculados: 0, falharam: 0, semCalculo: 0 },
        ms: 0,
      };
      dadoDe = null;
      tabelasResumo = [];
    } else if (this.piscina.ativa) {
      this.metricas.maximo('worker_fila_max', this.piscina.estado.fila);
      // Quantas tarefas de cada classe REALMENTE chegaram à piscina. Comparado
      // com `pedidos_<origem>`, é o que responde "quanto da fila que existia
      // antes era só trabalho duplicado?": 6 pedidos iguais que viram 1
      // entrada aqui são 5 cálculos que a F2 apagou, e que a F3 não teria de
      // reordenar.
      this.metricas.conta(`fila_entradas_${origem}`);
      const tWorker = Date.now();
      // **Página ao vivo: só os visuais de fora chegam aqui** (a previsão de chuva da
      // Agendamento Field). Com a carga da página inteira — a do tempo real, que pede a
      // agenda completa —, a worker voltaria a guardar as 633 mil linhas que o ao vivo
      // existe para não carregar (medido em 25/10/2026). Vão com id próprio, a carga só
      // deles e sem overlay: o que eles mostram é o do refresh.
      const dosFora = vivo ? this.#liberacaoDoRecorte(dash, alvoDoSnapshot) : null;
      try {
        const pedeAWorker = () => this.piscina.executa({
          snapshotDir: this.opts.snapshotDir,
          specsDir: path.join(this.opts.root, 'backend', 'specs'),
          dashboardSpec: dosFora ? { ...alvoDoSnapshot, id: idDosForaDoAoVivo(dash.id) } : alvoDoSnapshot,
          janela: { de, linhas, termo, ordem },
          clicados,
          liberaSobDemanda: dosFora?.libera ?? libera,
          precisaFormaCompleta: dosFora?.formaCompleta ?? formaCompleta,
          agoraIso: this.opts.agora().toISOString(),
          // **A linha que destrava o near-realtime inteiro** (F1,
          // 08/09/2026). Sem ela a worker chamava `carrega()` sem overlay e
          // devolvia o número do disco: o poller detectava a mudança, o
          // cache invalidava, o SSE avisava, o navegador refazia o GET — e
          // recebia o mesmo de antes, depois de 10–20 s de recálculo. Nada
          // falhava; o realtime só não entregava dado novo. Ver
          // `worker-calculador.ts` e `overlay-realtime.ts`.
          ...(!dosFora && overlaysDoSnapshot.size > 0 ? { overlays: overlaysDoSnapshot } : {}),
          // O que faz `cacheDeCarga` (worker-calculador.ts) saber que o disco
          // mudou por baixo, do mesmo jeito que `identidadeDaPagina()` já faz
          // para `this.carregadas` aqui na thread principal — DISCO, não o
          // memo (`carimboAtual()`), pela mesma razão de F5: um `fs.watch`
          // mudo não pode deixar a worker presa ao `Carregado` de ontem.
          //
          // **Por página, e não `identidadeAtual()` (21/09/2026).** A global
          // fazia a worker descartar o dataset de TODAS as páginas a cada
          // rematerialização de QUALQUER tabela — uma a cada 1,5 min,
          // medido, e ~2 s de releitura de disco por página alcançada. Aqui
          // vai `dash` (a página inteira) e não `alvo` (recortado para os
          // `?visual=` do pedido) de propósito: quem decide a identidade é
          // de que tabelas a PÁGINA depende, que é a mesma conta que
          // `carimboDaPagina` faz para a chave da resposta. Duas contas
          // diferentes para a "mesma" identidade divergiriam.
          identidade: this.identidadeDaPagina(dash),
          // O ESCOPO de quem pediu, pelo mesmo motivo que ele entra em
          // `chaveDoCompleto` aqui na thread principal: a worker agora
          // guarda o resultado inteiro de visual paginável (ver
          // `MemoDeCompletos` em `worker-calculador.ts`), e um memo sem
          // escopo devolveria o recorte de um no lugar do do outro no dia
          // em que existir Permission Engine. Hoje `escopoDoCache` é
          // constante para todo mundo — e é exatamente por isso que o campo
          // precisa viajar: quando deixar de ser, ninguém vai lembrar de
          // vir até aqui procurar.
          escopo: escopoDoCache(quem),
        }, prio);
        const workerRes = await this.#esperaOSnapshotInteiro(pedeAWorker);
        // `worker_ms` continua sendo a SOMA (espera + cálculo). Ele não foi
        // substituído por `fila_ms_*`/`calculo_ms_*`: é o número que os
        // testes e as medições das fases F1 e F2 usam, e trocar o significado
        // dele tornaria aquelas comparações incomparáveis.
        this.metricas.observa('worker_ms', Date.now() - tWorker);
        this.registraCarga(dash.id, 'página', workerRes.carga);
        paginaCalculada = workerRes.pagina as PaginaCalculada;
        dadoDe = workerRes.dadoDe ?? null;
        omitidas = workerRes.omitidas ?? [];
        tabelasResumo = (workerRes.linhasPorTabela ?? []).map(([nome, n]) => ({ nome, linhas: n }));
      } catch (errWorker) {
        // **O motivo, e não só a contagem.** Este catch era cego: nem
        // capturava o erro. Medido em 08/09/2026 numa subida por
        // `npm start`, 32 de 45 voos caíram aqui — 71% dos cálculos
        // pagando o
        // dobro — e não havia uma linha em lugar nenhum dizendo por quê.
        // É o mesmo defeito que a F2.1 consertou no Redis: degradar certo
        // e não contar a ninguém.
        //
        // Uma linha por MOTIVO distinto, não por ocorrência: 32 cópias da
        // mesma mensagem soterram a primeira, que era a que importava.
        const motivo = errWorker instanceof Error ? errWorker.message : String(errWorker);
        // **Snapshot desatualizado não cai para a thread principal.** A conferência
        // é sobre o disco, e a thread principal lê o mesmo disco: carregaria a
        // página inteira (a `visao-geral` pede ~1 GB) para recusar igual. Medido
        // em 16/10/2026: 9 vezes em 6 h, todas terminando em 409. A espera pela
        // gravação do refresh já passou em `#esperaOSnapshotInteiro`.
        if (motivo.startsWith(SNAPSHOT_DESATUALIZADO)) {
          this.metricas.conta('worker_snapshot_desatualizado');
          if (!this.motivosDeFallback.has(motivo)) {
            this.motivosDeFallback.add(motivo);
            console.error(`[worker] recusou, sem cálculo em linha (a thread principal recusaria igual): ${motivo}`);
          }
          throw comStatus(errWorker, 409);
        }
        if (!this.motivosDeFallback.has(motivo)) {
          this.motivosDeFallback.add(motivo);
          console.error(
            `[worker] caiu para cálculo em linha: ${motivo}. ` +
              `A resposta sai certa e custa o dobro. Heap por worker: ` +
              `${process.env.API_WORKER_HEAP_MB ?? '768'} MB.`,
          );
        }
        // A worker falhou: cai para o cálculo em linha. Contado porque um
        // fallback frequente é um defeito escondido — ele responde certo e
        // paga o dobro, então nada na tela denuncia que está acontecendo.
        // Desde 08/09 uma worker que MORRE também chega aqui: antes ela
        // deixava a promessa pendente para sempre, e sob single-flight isso
        // travaria a CHAVE inteira, não só um pedido (ver o handler de
        // `exit` em `piscina-workers.ts`).
        this.metricas.conta('worker_fallback');
        const carregado = await this.carrega(dash).catch((err: unknown) => {
          throw comStatus(err, 409);
        });
        paginaCalculada = calculaPagina(alvoDoSnapshot, carregado.ev, { de, linhas, termo }, undefined, undefined, clicados);
        dadoDe = carregado.dadoDe;
        omitidas = carregado.omitidas;
        tabelasResumo = [...carregado.linhasPorTabela].map(([nome, n]) => ({ nome, linhas: n }));
      }
    } else {
      const carregado = await this.carrega(dash).catch((err: unknown) => {
        throw comStatus(err, 409);
      });

      const memo = {
        le: (visual: string): unknown | undefined =>
          this.completos.le(
            chaveDoCompleto({
              escopo: escopoDoCache(quem),
              pagina: dash.id,
              filtros: daTela,
              clicados,
              visual,
              carimbo,
              dia,
            }),
          ),
        guarda: (visual: string, completo: unknown): void => {
          this.completos.guarda(
            chaveDoCompleto({
              escopo: escopoDoCache(quem),
              pagina: dash.id,
              filtros: daTela,
              clicados,
              visual,
              carimbo,
              dia,
            }),
            completo,
          );
        },
      };

      paginaCalculada = calculaPagina(alvoDoSnapshot, carregado.ev, { de, linhas, termo }, undefined, memo, clicados);
      dadoDe = carregado.dadoDe;
      omitidas = carregado.omitidas;
      tabelasResumo = [...carregado.linhasPorTabela].map(([nome, n]) => ({ nome, linhas: n }));
    }

    // Os visuais de fora vieram do snapshot de hoje: a página volta inteira, na ordem do
    // relatório, e o `dadoDe` é o mais ANTIGO dos dois (a promessa dele, ver `carrega`).
    if (vivo && (alvoDoSnapshot.visuals ?? []).length > 0) {
      paginaCalculada = juntaPaginas(alvo, vivo.pagina, paginaCalculada);
      if (dadoDe === null || vivo.dadoDe < dadoDe) dadoDe = vivo.dadoDe;
    }

    // **Modo sombra da fonte ao vivo** (docs/DECISAO-AO-VIVO.md): a mesma pergunta
    // refeita ao vivo em segundo plano e comparada com esta. `observa` é síncrona e não
    // lança; o resultado só vai para o log e para as métricas `sombra_*`. Pedido que já
    // saiu ao vivo não passa: seria comparar o ao vivo com ele mesmo.
    if (!vivo) {
      this.opts.sombraAoVivo?.observa({
        dash,
        alvo,
        daTela,
        janela: { de, linhas, termo, ordem },
        clicados,
        agora: this.opts.agora(),
        pagina: paginaCalculada,
      });
    }

    // Os indisponíveis entram no lugar deles, na ordem do relatório.
    if (indisponiveis.size > 0) {
      paginaCalculada = juntaPaginas(
        alvo,
        {
          ...paginaCalculada,
          visuais: [...indisponiveis.values()],
          resumo: { calculados: 0, falharam: 0, semCalculo: indisponiveis.size },
          ms: 0,
        },
        paginaCalculada,
      );
    }

    const corpo: CorpoDaPagina = {
      ...paginaCalculada,
      dadoDe,
      omitidas,
      // O que a tela mandou, de volta: sem isto não há como conferir, olhando
      // a resposta, se o número está filtrado pelo que a tela acha que mandou.
      filtrosDaTela: daTela.map((f) => ({
        tabela: f.entity,
        coluna: f.property,
        // O nível vai junto: sem ele não dá para distinguir, olhando a
        // resposta, um filtro pelo **ano** de uma data de um filtro pela data
        // crua — e os dois produzem números diferentes sobre a mesma coluna.
        ...(f.nivel ? { nivel: f.nivel } : {}),
        valores: f.conditions[0]?.op === 'in' ? f.conditions[0].values : [],
      })),
      tabelas: tabelasResumo,
      // De onde saiu a resposta, para conferir olhando a rede: o período buscado no SRD,
      // de quando é, e quantos visuais vieram dele.
      ...(vivo ? { aoVivo: vivo.info } : {}),
    };

    // O corpo vai para o cache **sem** o campo `cache`: ele descreve o
    // pedido, não a resposta, e congelá-lo como `miss` faria todo acerto se
    // anunciar como falha.
    if (usaCacheCompartilhado) {
      await this.cache.guarda(chave, corpo, ttl);
      // A "última pronta" aponta para o mesmo objeto (o cache em memória guarda
      // referência): a segunda chave não dobra a memória.
      await this.cache.guarda(chaveAnterior, corpo, TTL_ULTIMA_PRONTA_S);
    }
    return corpo;
    };

    // **Nunca esperar cálculo numa pergunta já respondida antes (ACHADOS #164).** Faltou
    // a versão deste snapshot, mas existe uma anterior: ela sai AGORA, e a atual é
    // calculada em segundo plano com prioridade de fundo (a piscina deixa uma
    // worker livre para quem usa). O aquecedor não entra aqui — é ele quem prepara a
    // versão nova, e servir-lhe a velha o faria aquecer nada.
    if (usaCacheCompartilhado && ttl > 0 && !recalcula && origem !== 'warmup') {
      const anterior = await this.cache.le<object>(chaveAnterior);
      if (anterior !== undefined) {
        this.metricas.conta('servido_anterior');
        this.marcaPrimeiroGet(dash.id, origem, true, tPedido);
        responde(res, 200, { ...anterior, cache: 'anterior' satisfies EstadoDoCache });
        // `prefetch`, não `warmup`: alguém acabou de VER esta versão velha, e ela passa na
        // frente do pré-cálculo de filtros que ninguém pediu. Continua fundo (> 0), então a
        // worker reservada a quem usa segue livre.
        const fundo = prioridadeDe('prefetch');
        // **E quem viu a velha fica sabendo quando a nova sai.** Sem este aviso a tela
        // ficaria com o número de antes do evento até o PRÓXIMO evento — o tempo real
        // atrasado um ciclo inteiro. Um aviso por página, não por chave: a tela refaz
        // a página toda quando é avisada.
        this.paginasComAnterior.add(dash.id);
        void this.vooUnico.faz<CorpoDaPagina>(chave, () => calcula(fundo), fundo).then(() => {
          if (this.paginasComAnterior.delete(dash.id)) this.emiteEvento([dash.id]);
        }, () => {
          // Falhou o recálculo de fundo: o próximo pedido tenta de novo, e quem pediu
          // já foi servido.
        });
        return;
      }
    }

    let voo: Voo<CorpoDaPagina>;
    try {
      voo = await this.vooUnico.faz<CorpoDaPagina>(chave, () => calcula(prioridade), prioridade);
    } catch (err) {
      // O erro do voo chega IGUAL a todos os que esperavam por ele, inclusive a
      // quem não o disparou. É o que o requisito 9 pede ("erro libera o
      // estado"): `VooUnico` já apagou a chave quando a promessa foi rejeitada,
      // então o pedido SEGUINTE volta a poder calcular, em vez de herdar para
      // sempre a falha do anterior.
      const status = (err as { status?: number }).status ?? 500;
      responde(res, status, { erro: err instanceof Error ? err.message : String(err) });
      return;
    }

    this.metricas.conta(voo.iniciou ? 'singleflight_iniciados' : 'singleflight_coalescidos');
    // Chegou aqui, não acertou o cache — o usuário pagou o cálculo (ou esperou
    // por um em curso). É o caso que a F4 existe para tirar, e contá-lo é o que
    // impede o reaquecimento de se declarar vitorioso sozinho.
    this.marcaPrimeiroGet(dash.id, origem, false, tPedido);
    responde(res, 200, {
      ...voo.valor,
      // `coalescido` é um estado NOVO, e existe para o ganho ser visível de fora.
      // Um servidor que funde 20 pedidos em 1 e um que calcula os 20 respondem a
      // mesma coisa; sem esta palavra, só o relógio separa os dois. A tela não lê
      // este campo (conferido em `frontend/src`), então nada nela muda.
      cache: (ttl <= 0 ? 'desligado' : voo.iniciou ? 'miss' : 'coalescido') satisfies EstadoDoCache,
    });
  }


  /**
   * Os valores distintos de uma coluna — o que a segmentação da tela oferece.
   *
   * **Sai do dataset já carregado, não de uma query nova.** A coluna que a segmentação
   * recorta é, por construção, uma coluna que a página usa: ela está em memória. Ir ao
   * Postgres para relistá-la traria o universo inteiro, e não o que a página tem —
   * duas listas diferentes, e a segunda ofereceria valor que o dataset não contém.
   */
  private async valores(
    res: http.ServerResponse,
    id: string,
    url: URL,
    // Ainda não recorta nada (hoje decide só a prioridade na piscina, aquecedor
    // ou pessoa) — está aqui porque a lista de valores de uma segmentação é
    // justamente o que um RLS teria de recortar primeiro: ela mostra *quais
    // equipes existem* antes de mostrar qualquer número.
    quem: Identidade,
  ): Promise<void> {
    const dash = this.dashboards.find((d) => d.id === id);
    if (!dash) {
      responde(res, 404, { erro: `Página '${id}' não existe.` });
      return;
    }

    const tabela = url.searchParams.get('tabela');
    const coluna = url.searchParams.get('coluna');
    // `nivel` vem da própria segmentação, não da mão do usuário: a tela devolve o que
    // a API declarou. Ele entra na checagem de permissão, e não só na projeção — sem
    // isso, pedir `nivel=Dia` numa segmentação de Ano listaria 365 valores que o
    // controle nunca ofereceria.
    const nivel = url.searchParams.get('nivel');
    if (!tabela || !coluna) {
      responde(res, 400, {
        erro: `Faltou 'tabela' ou 'coluna'. Ex.: ` +
          `/api/dashboards/${id}/valores?tabela=PROTOCOLOS GERAL&coluna=EQUIPE`,
      });
      return;
    }

    // Só coluna de segmentação **desta página**. Sem esta trava a rota viraria um
    // dump de qualquer coluna do modelo — inclusive as que carregam dado de cliente.
    const permitida = (dash.visuals ?? []).some((v) => {
      const s = segmentacaoDe(v);
      if (s === undefined) return false;
      if (normalizeName(s.tabela) !== normalizeName(tabela)) return false;
      if (normalizeName(s.coluna) !== normalizeName(coluna)) return false;

      // Segmentação de HIERARQUIA (`niveis`) é o único `naoFiltra` que a rota
      // atende, e só **sem `nivel`**: são as datas cruas que a árvore Ano > Mês >
      // Dia da tela precisa para saber quais meses cada ano tem.
      //
      // Antes daqui a condição era `s.naoFiltra === undefined`, e o efeito não era
      // proteger nada: a árvore recebia 404 e abria vazia, então a única tela em que
      // a coluna de data aparece como controle desenhava "0 anos". A trava que
      // importa — a coluna tem de ser segmentação DESTA página — continua inteira, e
      // é ela que impede a rota virar dump de coluna qualquer.
      //
      // Levantado em 27/08/2026: as **seis** segmentações `naoFiltra` do modelo
      // inteiro são hierarquia de data. Não existe caso em que isto alcance coluna
      // com dado de cliente.
      if (s.niveis !== undefined) return !nivel;
      if (s.naoFiltra !== undefined) return false;

      // **QA D-22.** `niveis` só existe quando a hierarquia NÃO reduz a um nível só.
      // Quando reduz — poço de data com apenas o `Ano` ativo, que é o caso da
      // `manutencao-inicial` — a segmentação chega aqui como coluna comum com
      // `nivel: 'Ano'`, e o pedido SEM `nivel` da árvore "Período" levava 404: ela
      // abria vazia. A necessidade é a mesma do caso de cima (datas cruas para saber
      // quais meses cada ano tem), só que num poço de um nível só.
      //
      // **Por que amarrado à data DA PÁGINA, e não a toda hierarquia.** Quem pede sem
      // `nivel` é a árvore, e a árvore só existe para a coluna de `dataDaPagina`
      // (`BarraDeFiltros.tsx` desenha uma só, com rótulo "Período"). Uma hierarquia
      // reduzida que NÃO é a data da página continua sendo um dropdown de um nível, e
      // o pedido sem `nivel` dela continua 404 — é o caso de
      // `CALENDARIO CRIADO[DATA CRIADO]` na visao-geral, que `servidor.test.ts` cobra
      // desde 27/08/2026 e que não faz sentido afrouxar.
      //
      // A trava que importa — a coluna tem de ser segmentação DESTA página — continua
      // inteira. Conferido em 13/11/2026: as 69 segmentações `hierarchy_level` das 14
      // páginas são, todas, `Hierarquia de datas`. Pedido COM `nivel` segue tendo de
      // casar o nível declarado.
      if (s.hierarquia === true && !nivel) {
        const daPagina = dataDaPagina(id);
        if (
          daPagina !== null &&
          normalizeName(daPagina.tabela) === normalizeName(s.tabela) &&
          normalizeName(daPagina.coluna) === normalizeName(s.coluna)
        ) {
          return true;
        }
      }

      return normalizeName(s.nivel ?? '') === normalizeName(nivel ?? '');
    });
    if (!permitida) {
      responde(res, 404, {
        erro: `'${tabela}'[${coluna}] não é a coluna de nenhuma segmentação de '${id}'. ` +
          `Esta rota lista valor de segmentação, não de coluna qualquer.`,
      });
      return;
    }

    const teto = inteiro(url.searchParams.get('teto'), VALORES_PADRAO, 1, VALORES_MAXIMO);
    // **A identidade da página entra na CHAVE, e não numa limpeza.** Esta rota
    // lê o mapa ANTES de chamar `carrega()` — e `carrega()` é o único lugar que
    // percebe a identidade avançar. Um acerto aqui portanto NUNCA passava pela
    // verificação de frescor: a lista de valores de uma segmentação ficava
    // servindo o recorte de antes do refresh, e o sintoma seria uma cidade nova
    // que entra no dado e nunca aparece no seletor.
    //
    // Isso não aparecia enquanto o descarte de `carrega()` era GLOBAL: qualquer
    // outra página que perdesse a sua entrada varria este mapa inteiro junto, e
    // o erro de ordem ficava mascarado por uma vassoura que passava a cada 1,5
    // min. Escopar o descarte por página (21/09/2026) tirava a vassoura, e sem
    // esta linha o mascaramento cairia junto.
    //
    // É o mesmo princípio de `chaveDaResposta`: o que faz o papel do frescor é
    // a chave, não um prazo nem uma varredura. Entrada velha fica INALCANÇÁVEL
    // no mesmo instante, e quem a poda é o `esqueceAPagina` que o miss seguinte
    // dispara dentro de `carrega()`.
    //
    // `carimboDaPagina` (o memo) e não `identidadeDaPagina` (o disco): é a
    // MESMA conta que a chave do cache de resposta faz, e esta rota responde em
    // 1–7 ms quente — 0,57 ms de leitura de disco por seletor aberto seria
    // pagar frescor que o memo já entrega.
    //
    // A lista de coluna de relato sai da agregada do SRD (`#valoresDaAgregada`), que não é
    // query da página: o carimbo dela entra no frescor, ou um refresh dela não chegaria ao
    // seletor.
    const agregada = this.#agregadaDosValores(tabela, coluna);
    const daAgregada = agregada ? `+${carimboDoSnapshot(this.manifestoMemo, this.calculadasMemo, [agregada])}` : '';
    const frescorDaPagina = `${this.carimboDaPagina(dash)}${daAgregada}@${diaDoCalculo(this.opts.agora())}`;
    const chaveValores = chaveDeValores(id, frescorDaPagina, tabela, coluna, nivel);
    let distintos = this.cacheValoresDistintos.get(chaveValores);
    const chaveDaUltima = chaveDeValores(id, '', tabela, coluna, nivel);
    const anterior = distintos ? undefined : this.ultimaListaDeValores.get(chaveDaUltima);
    if (!distintos) {
      let emCurso = this.valoresEmCurso.get(chaveValores);
      if (!emCurso) {
        // Com a lista anterior em mãos ninguém espera este cálculo: ele vai para o
        // fundo da fila. Ver `ultimaListaDeValores`.
        const origem = anterior
          ? 'prefetch'
          : origemDoPedido(quem.usuario === 'aquecedor-interno', url.searchParams.get('origem'));
        // **A geração, porque a chave não basta.** A chave carrega o carimbo do DISCO,
        // e uma mudança do tempo real não o troca: ela apaga as listas da página em
        // `esqueceAPagina`. Uma lista que estava sendo calculada sobre o overlay de
        // antes do evento voltaria depois dele e seria gravada sob a mesma chave —
        // velha, até o próximo evento. Com a geração, ela só responde a quem pediu.
        const geracao = this.geracaoDaPagina(dash.id);
        const meu = this.calculaValores(dash, tabela, coluna, nivel, prioridadeDe(origem), quem);
        emCurso = meu;
        this.valoresEmCurso.set(chaveValores, meu);
        void meu
          .then(
            (r) => {
              if (Array.isArray(r) && this.geracaoDaPagina(dash.id) === geracao) {
                this.cacheValoresDistintos.set(chaveValores, r);
                this.ultimaListaDeValores.set(chaveDaUltima, r);
              }
            },
            () => undefined,
          )
          .finally(() => {
            if (this.valoresEmCurso.get(chaveValores) === meu) this.valoresEmCurso.delete(chaveValores);
          });
      }
      let r: DaxValue[] | { erroDoPedido: string };
      try {
        r = anterior ?? (await emCurso);
      } catch (err) {
        responde(res, 409, { erro: err instanceof Error ? err.message : String(err) });
        return;
      }
      if (!Array.isArray(r)) {
        // Nível que a projeção não conhece. 400: o pedido está errado, não o estado.
        responde(res, 400, { erro: r.erroDoPedido });
        return;
      }
      distintos = r;
    }
    responde(res, 200, {
          tabela,
          coluna,
          nivel,
          valores: distintos.slice(0, teto).map(serializaValor),
          // O corte é dito. Uma lista truncada em silêncio faria a pessoa concluir que o
          // valor que ela procura não existe na base.
          total: distintos.length,
          cortado: distintos.length > teto,
        });
      }

  // ------------------------------------------------------------------ apoio

  /**
   * O avaliador de uma página, cacheado.
   *
   * **A chave do cache inclui o que foi liberado**, e isso é o que impede a versão
   * cara de virar a versão de todo mundo: pedir `?visual=` da tabela de relatos carrega
   * um segundo dataset, com o texto livre dentro, sob outra chave. Quem abrir a página
   * depois continua recebendo a leve. Um cache por página só devolveria a última
   * carregada, e a primeira pessoa a pedir os relatos deixaria os 350 MB residentes
   * para todos os pedidos seguintes — exatamente o que a decisão evita.
   */
  /**
   * O overlay do poller RECORTADO para as tabelas desta página.
   *
   * O poller vigia 7 tabelas (`backend/specs/_catalog/realtime-poll.yaml`); uma página
   * usa de uma a três. Sem o recorte, todo cálculo serializaria os 7 deltas para
   * dentro da worker e o outro lado ignoraria a maioria — custo de
   * `postMessage` proporcional ao que o poller viu, não ao que a página lê.
   *
   * O recorte é por NOME NORMALIZADO de tabela, a mesma chave que
   * `PollerRealtime.overlays()` usa e que `carrega()` procura
   * (`normaliza(t.nome)`). Três normalizações da mesma coisa é o tipo de
   * coincidência que deixa de valer em silêncio no dia em que uma tabela ganhar
   * acento — por isso `tabelasPorDashboard` sai do MESMO plano que `carrega()`
   * vai percorrer, e não de uma lista à parte.
   */
  /**
   * Esquece o que ESTA thread guarda de UMA página: o dataset, os valores
   * distintos das segmentações dela e os resultados inteiros dos visuais.
   *
   * **Um lugar só, e é por isso que ele nasceu.** Os dois caminhos que
   * invalidam uma página tinham de derrubar exatamente a mesma coisa, e não
   * derrubavam: `aoTabelaMudar` (o poller viu a tabela mudar) limpava
   * `carregadas` e `completos` mas **não** `cacheValoresDistintos` — o que não
   * aparecia enquanto o descarte global de `carrega()` varria o mapa inteiro a
   * cada 1,5 min por tabela alheia. Escopar aquele descarte por página tirava
   * essa vassoura de baixo, e a lista de valores de uma segmentação passaria a
   * envelhecer sem prazo: cidade nova entra no dado, o seletor nunca a mostra.
   * O par `esqueceAPagina` aqui e `esqueceAPagina` na worker existe para que a
   * próxima estrutura a ser limpa tenha um lugar óbvio, e um só.
   *
   * Não mexe na piscina nem no cache de resposta de propósito: quem invalida
   * ALÉM desta thread é `aoTabelaMudar`, que sabe que o evento veio de fora.
   */
  private esqueceAPagina(dashId: string): void {
    for (const chave of [...this.carregadas.keys()]) {
      if (chave === dashId || chave.startsWith(`${dashId}\u0000`)) this.carregadas.delete(chave);
    }
    // A chave é `${id}\u0000<tabela>\u0000<coluna>\u0000<nivel>` (ver `valores`).
    for (const chave of [...this.cacheValoresDistintos.keys()]) {
      if (chave.startsWith(`${dashId}\u0000`)) this.cacheValoresDistintos.delete(chave);
    }
    // E as listas em cálculo: quem pedir depois daqui não pode pegar carona numa
    // conta feita sobre o dado de antes. Ver o comentário da geração em `valores`.
    for (const chave of [...this.valoresEmCurso.keys()]) {
      if (chave.startsWith(`${dashId}\u0000`)) this.valoresEmCurso.delete(chave);
    }
    this.geracoes.set(dashId, this.geracaoDaPagina(dashId) + 1);
    // Os resultados inteiros também. A chave deles já carrega carimbo e dia, então
    // eles nunca seriam *servidos* errados — mas ficariam ocupando o orçamento até
    // o LRU chegar neles, e o orçamento é justamente o que decide o que fica.
    this.completos.limpaPagina(dashId);
  }

  /**
   * Grava um dataset em `carregadas`, podando o mais antigo quando estoura.
   *
   * **O teto nasceu junto com o descarte por página, e é a contrapartida
   * dele.** Enquanto `carrega()` esvaziava o mapa INTEIRO a cada avanço do
   * carimbo global — uma vez a cada 1,5 min, medido —, esse descarte era
   * também o único limite de memória deste mapa: nada mais o podava. Escopar
   * por página tira a latência de cima da próxima pessoa, mas tiraria junto o
   * limite, e um mapa de `Carregado` que só cresce troca um problema de tempo
   * por um de RAM — pior, porque aparece horas depois e longe daqui.
   *
   * Poda por ordem de inserção, a mesma de `guardaNoCache`
   * (`worker-calculador.ts`) e de `TETO_PAGINAS_VISTAS`
   * (`frontend/src/utils/cachePagina.ts`): regravar reinsere no fim, então a entrada
   * mais recentemente usada nunca é a próxima a cair.
   */
  private guardaCarregada(chave: string, promessa: Promise<Carregado>): void {
    this.carregadas.delete(chave);
    this.carregadas.set(chave, promessa);
    if (this.carregadas.size > TETO_CARREGADAS) {
      const maisAntiga = this.carregadas.keys().next().value;
      if (maisAntiga !== undefined) this.carregadas.delete(maisAntiga);
    }
  }

  /**
   * Uma carga do disco dentro de uma worker — o `cacheDeCarga` errou. Contada e
   * logada com a combinação que a causou: cada combinação diferente de liberação e
   * forma completa é uma carga a mais da mesma página, e foi isso que fez o
   * reaquecimento de UMA página levar 20–30 s (ACHADOS #175).
   */
  private registraCarga(
    dashId: string,
    tipo: 'página' | 'valores',
    carga: { ms: number; libera: string[]; formaCompleta: string[]; worker: number } | undefined,
  ): void {
    if (!carga) return;
    this.metricas.conta('worker_cargas');
    this.metricas.observa('worker_carga_ms', carga.ms);
    console.error(
      `[worker ${carga.worker}] ${dashId} carregou do disco em ${carga.ms} ms (${tipo}; liberadas: ` +
        `${carga.libera.join(', ') || '—'}; forma completa: ${carga.formaCompleta.join(', ') || '—'})`,
    );
  }

  private geracaoDaPagina(dashId: string): number {
    return this.geracoes.get(dashId) ?? 0;
  }

  /**
   * Os valores de uma segmentação, calculados **numa worker** — e só na falta dela,
   * aqui.
   *
   * Até 05/10/2026 eram sempre aqui: `carrega(dash)` na thread que atende, a cada
   * mudança do tempo real (que derruba o dataset da página). Eram as 57 cargas em
   * ~23 min do ACHADOS #175, cada uma segurando o laço por centenas de ms — tempo em
   * que nem o HTML da tela saía. Na worker, a lista usa o MESMO dataset que o cálculo
   * da página (mesma `chaveDeCarga`), então reaquecer a página já deixa a lista a um
   * passo.
   *
   * **A forma completa é a que os visuais DA PÁGINA pedem, não só os filtros dela.**
   * O caminho antigo carregava sem nenhum visual amarrado e, na `agendamento-field`,
   * caía no grão reduzido da `FIELD AGENDA` (`projecao.yaml`) — onde as
   * colunas-gatilho (`ClassificacaoRelato`, `Descrição`…) não estão inteiras. Medido
   * em 05/10/2026 no snapshot real: a lista de `ClassificacaoRelato` saía com 14 de 36
   * valores e a de `Descrição` com 6 de 28, enquanto os visuais da mesma página
   * calculavam sobre a forma completa. Com overlay do tempo real, a carga reduzida
   * nem fechava (a tradução nativa de `Status Protocolo Dia` pede colunas que ela
   * omite). A união dos visuais é também o que faz a chave coincidir com a da
   * abertura da página.
   *
   * O overlay e a identidade são colhidos aqui, uma vez, pelo mesmo motivo de
   * `pagina()`: dois ramos não podem calcular sobre dois overlays diferentes.
   */
  private async calculaValores(
    dash: DashboardSpec,
    tabela: string,
    coluna: string,
    nivel: string | null,
    prioridade: number,
    quem: Identidade,
  ): Promise<DaxValue[] | { erroDoPedido: string }> {
    // Passo 3 (docs/DECISAO-AO-VIVO.md): coluna de relato lista da agregada do SRD, e os
    // outros seletores de uma página ao vivo, de uma carga só deles — nenhum dos dois
    // carrega a página do snapshot (ACHADOS #248).
    const daAgregada = await this.#valoresDaAgregada(tabela, coluna, nivel);
    if (daAgregada !== null) return daAgregada;
    const dosSeletores = await this.#valoresDosSeletores(dash, tabela, coluna, nivel, prioridade, quem);
    if (dosSeletores !== null) return dosSeletores;
    // Sem a agregada e sem a forma completa no snapshot, a página inteira listaria a coluna
    // de relato pela agenda de slot — com parte dos valores, calada. Melhor dizer (409).
    const completa = this.amarraGraoReduzido().tabelasCompletas.get(normalizeName(rotuloDeColuna(tabela, coluna)));
    if (completa !== undefined && this.#semCompletaNoSnapshot().has(normalizeName(completa))) {
      throw new Error(
        `A lista de '${tabela}'[${coluna}] sai da agregada dos relatos, que o refresh ainda não gravou neste snapshot ` +
          `(${completa} completa não está mais nele). Ela aparece depois da próxima carga do grupo frio.`,
      );
    }
    const overlays = this.#overlayDoSnapshot(dash, this.#overlayDe(dash));
    const { libera, formaCompleta } = this.#liberacaoDaPagina(dash);
    if (this.piscina.ativa) {
      try {
        const r = await this.#esperaOSnapshotInteiro(() =>
          this.piscina.executa(
            {
              snapshotDir: this.opts.snapshotDir,
              specsDir: path.join(this.opts.root, 'backend', 'specs'),
              dashboardSpec: dash,
              janela: { de: 0, linhas: 0 },
              clicados: [],
              liberaSobDemanda: libera,
              precisaFormaCompleta: formaCompleta,
              agoraIso: this.opts.agora().toISOString(),
              ...(overlays.size > 0 ? { overlays } : {}),
              identidade: this.identidadeDaPagina(dash),
              escopo: escopoDoCache(quem),
              valores: { tabela, coluna, nivel },
            },
            prioridade,
          ),
        );
        this.registraCarga(dash.id, 'valores', r.carga);
        if (r.erroDoPedido !== undefined) return { erroDoPedido: r.erroDoPedido };
        if (r.valores) return r.valores;
        throw new Error('a worker respondeu sem a lista de valores');
      } catch (err) {
        const motivo = err instanceof Error ? err.message : String(err);
        if (motivo.startsWith(SNAPSHOT_DESATUALIZADO)) {
          this.metricas.conta('worker_snapshot_desatualizado');
          if (!this.motivosDeFallback.has(motivo)) {
            this.motivosDeFallback.add(motivo);
            console.error(`[worker] recusou, sem cálculo em linha (a thread principal recusaria igual): ${motivo}`);
          }
          throw err;
        }
        // O mesmo contrato do cálculo da página: cair para cá responde certo e custa
        // a thread que atende. Contado à parte, porque o número que a etapa 4 persegue
        // (`worker_fallback` = 0) é o das páginas.
        this.metricas.conta('valores_fallback');
        if (!this.motivosDeFallback.has(motivo)) {
          this.motivosDeFallback.add(motivo);
          console.error(`[worker] valores de segmentação caíram para a thread principal: ${motivo}`);
        }
      }
    }
    // `carrega` usa a MESMA `#liberacaoDaPagina` mandada à worker: os dois ramos não podem
    // listar valores diferentes.
    const carregado = await this.#esperaOSnapshotInteiro(() => this.carrega(dash));
    try {
      return valoresDistintos(carregado.ev, tabela, coluna, nivel);
    } catch (err) {
      return { erroDoPedido: err instanceof Error ? err.message : String(err) };
    }
  }

  /**
   * Pede à worker e, se o refresh estiver no meio de recongelar as calculadas, espera.
   *
   * O refresh grava a query e só depois recongela as calculadas que nascem dela. Um
   * pedido nessa janela é recusado pela worker, e a tela não repete pedido que falhou
   * (`retry: false` no `queryClient`): sem esta espera, quem abre a página nesses
   * segundos vê erro. Com ela, espera alguns segundos e recebe a página.
   */
  async #esperaOSnapshotInteiro<T>(pede: () => Promise<T>): Promise<T> {
    const ate = Date.now() + ESPERA_DO_RECONGELAMENTO_MS;
    for (;;) {
      try {
        return await pede();
      } catch (err) {
        const motivo = err instanceof Error ? err.message : String(err);
        if (!CALCULADA_SENDO_RECONGELADA.test(motivo) || Date.now() >= ate) throw err;
        this.metricas.conta('worker_espera_recongelamento');
        await new Promise((ok) => setTimeout(ok, PAUSA_DO_RECONGELAMENTO_MS));
      }
    }
  }

  #overlayDe(dash: DashboardSpec): Map<string, OverlayDeTabela> {
    const todos = this.opts.overlayRealtime();
    const recorte = new Map<string, OverlayDeTabela>();
    if (todos.size === 0) return recorte;
    const daPagina = this.tabelasPorDashboard.get(dash.id);
    for (const [tabela, ov] of todos) {
      if (daPagina === undefined || daPagina.has(tabela) || this.#alimentaDaPagina(tabela, dash.id)) {
        recorte.set(tabela, ov);
      }
    }
    return recorte;
  }

  /**
   * As fontes que precisam vir inteiras porque o tempo real vai recalcular uma calculada
   * desta página. Sem isto, `?visual=` da VISÃO PRODUTIVA (que não lê a FIELD AGENDA
   * direto) carregava o grão reduzido dela, a tradução nativa recusava por falta de
   * colunas, e o visual voltava como ERRO em 3–8 s — medido em 09/10/2026 (ACHADOS #194).
   *
   * **Não depende de haver overlay agora.** A forma completa entra na chave do cache: se
   * ela variasse com o overlay, a mesma página teria duas chaves conforme o poller
   * tivesse ou não algo naquele instante, e a "última pronta" de uma não serviria a outra.
   */
  #formaCompletaDoTempoReal(dash: DashboardSpec): string[] {
    const fora = new Set<string>();
    for (const c of this.calculadasPorDashboard.get(dash.id) ?? []) {
      for (const f of RECALCULOS_AO_VIVO.get(c)?.fontes ?? []) fora.add(f);
    }
    return [...fora];
  }

  /**
   * A parte AO VIVO de um pedido de página (docs/DECISAO-AO-VIVO.md), ou `null` quando
   * ele segue inteiro pelo snapshot: página fora de `AO_VIVO_PAGINAS`, pedido sem período
   * reconhecível (`decideAoVivo`), só visuais de fora pedidos, ou a busca falhou.
   *
   * O SRD não é consultado aqui: quem busca é `periodos-ao-vivo.ts`, uma vez por período
   * enquanto ele vale. Aqui a página é calculada sobre o snapshot pequeno já gravado —
   * na piscina, com um id próprio por período (`idDaPaginaAoVivo`), para não disputar o
   * conjunto carregado com o snapshot de hoje da mesma página.
   *
   * Nunca lança: falha ou demora acima de `tetoMs` vira uma linha de log por motivo, a
   * métrica `ao_vivo_queda`, e o pedido segue pelo snapshot. A busca que passou do teto
   * continua por baixo e serve o pedido seguinte.
   */
  /** A marca da geração ao vivo que este pedido encontraria, ou `null` se ele não vai ao vivo. */
  #marcaAoVivo(dash: DashboardSpec, daTela: readonly FiltroSpec[]): string | null {
    const periodos = this.opts.aoVivo?.paginas.get(dash.id);
    if (!periodos?.marca) return null;
    const d = periodos.decide(dash, daTela, this.opts.agora());
    return 'porque' in d ? null : periodos.marca(d.periodo);
  }

  async #paginaAoVivo(
    dash: DashboardSpec,
    alvo: DashboardSpec,
    daTela: readonly FiltroSpec[],
    janela: Janela,
    clicados: readonly { tabela: string; coluna: string }[],
    quem: Identidade,
    prio: number,
    overlays: ReadonlyMap<string, OverlayDeTabela>,
  ): Promise<PaginaAoVivoDoPedido | null> {
    const periodos = this.opts.aoVivo?.paginas.get(dash.id);
    if (!periodos) return null;
    const d = periodos.decide(dash, daTela, this.opts.agora());
    if ('porque' in d) {
      this.metricas.conta('ao_vivo_fora_do_periodo');
      return null;
    }
    const visuais = (alvo.visuals ?? []).filter((v) => !d.fora.has(v.id));
    if (visuais.length === 0) return null;

    const t0 = Date.now();
    try {
      const g = await comTeto(
        periodos.obtem(d.periodo),
        this.opts.aoVivo?.tetoMs ?? TETO_AO_VIVO_MS,
        `a busca de ${d.periodo.desde}..${d.periodo.ate} no SRD`,
      );
      const alvoVivo: DashboardSpec = { ...alvo, id: idDaPaginaAoVivo(dash.id, d.periodo), visuals: visuais };
      // **O tempo real sobre a página ao vivo** (25–26/10/2026). Sem isto, a página ao vivo
      // ficava com o frescor da geração (5 min a agenda, 10 min os conjuntos), e a do
      // snapshot, com o do poller (30–60 s) nas tabelas que ele vigia — a agenda e a
      // telefonia, entre elas. O mesmo overlay que o caminho do snapshot recebe, inclusive
      // o delta da agenda no grão relato sobre a agenda de slot: é o que a Visão Geral já
      // recebe pelo snapshot, e os visuais fora do grão relato dão o mesmo nos dois grãos
      // (a premissa do grão reduzido, `projecao.yaml`). O corte vai para o instante da busca
      // (`overlaySobreBuscaAoVivo`), e a geração da página entra na identidade: a worker
      // troca o conjunto quando o poller muda.
      const ovVivo = overlays.size > 0 ? overlaySobreBuscaAoVivo(overlays, g.geradoEm) : null;
      const identidade = ovVivo ? `${g.identidade}#tr${this.geracaoDaPagina(dash.id)}` : g.identidade;
      let pagina: PaginaCalculada;
      let linhasPorTabela: [string, number][];
      if (this.piscina.ativa) {
        const r = await this.piscina.executa(
          {
            snapshotDir: g.dir,
            specsDir: path.join(this.opts.root, 'backend', 'specs'),
            dashboardSpec: alvoVivo,
            janela,
            clicados: [...clicados],
            liberaSobDemanda: [],
            // A forma que o período trouxe: o mês da agenda vem com a FIELD AGENDA completa.
            precisaFormaCompleta: [...(d.formaCompleta ?? [])],
            agoraIso: this.opts.agora().toISOString(),
            ...(ovVivo ? { overlays: ovVivo } : {}),
            identidade,
            escopo: escopoDoCache(quem),
          },
          prio,
        );
        pagina = r.pagina as PaginaCalculada;
        linhasPorTabela = r.linhasPorTabela ?? [];
      } else {
        const r = await calculaNoDiretorio({
          dir: g.dir,
          model: this.model,
          dash,
          // O id da página, não o do período: há regra por página e visual no cálculo.
          alvo: { ...alvoVivo, id: dash.id },
          fora: d.fora,
          ...(d.formaCompleta ? { formaCompleta: d.formaCompleta } : {}),
          ...(ovVivo ? { overlay: ovVivo } : {}),
          janela,
          clicados,
          agora: this.opts.agora(),
        });
        pagina = r.pagina;
        linhasPorTabela = [...r.linhasPorTabela];
      }
      this.metricas.conta('ao_vivo_pedidos');
      this.metricas.observa('ao_vivo_ms', Date.now() - t0);
      return {
        pagina: { ...pagina, id: dash.id },
        fora: d.fora,
        dadoDe: g.geradoEm,
        tabelas: linhasPorTabela.map(([nome, n]) => ({ nome, linhas: n })),
        info: {
          periodo: d.periodo,
          dadoDe: g.geradoEm,
          visuais: visuais.length,
          foraDoAoVivo: (alvo.visuals ?? []).length - visuais.length,
        },
      };
    } catch (err) {
      this.metricas.conta('ao_vivo_queda');
      const motivo = err instanceof Error ? err.message.split('\n')[0]!.slice(0, 200) : String(err).slice(0, 200);
      if (!this.motivosDeFallback.has(`ao-vivo: ${motivo}`)) {
        this.motivosDeFallback.add(`ao-vivo: ${motivo}`);
        console.error(`[ao-vivo] ${dash.id} saiu pelo snapshot neste pedido: ${motivo}`);
      }
      return null;
    }
  }

  /**
   * A lista de um seletor de coluna de relato (Classificação do Relato, Categoria de
   * Produtividade, Descrição), lida da agregada do SRD que a projeção declara
   * (`valores_dos_seletores`, `projecao.yaml`) — ou `null` para seguir pelo caminho de
   * sempre: coluna que não é gatilho de um grão com agregada, nível de data, ou o refresh
   * ainda não a gravou (o primeiro deploy).
   *
   * Antes a lista saía da página carregada com a agenda completa (ACHADOS #248): 633 mil
   * linhas para oferecer algumas dezenas de valores, e uma fonte que o passo 5 tira do
   * snapshot. A agregada é a mesma janela, as mesmas junções e as mesmas regras do DAX
   * (`npm run probe:valores-ao-vivo` compara as duas). Vale para toda página, ao vivo ou
   * não: é a lista que o seletor sempre ofereceu, sem depender do mês da tela.
   */
  async #valoresDaAgregada(tabela: string, coluna: string, nivel: string | null): Promise<DaxValue[] | null> {
    const agregada = this.#agregadaDosValores(tabela, coluna);
    if (agregada === null || nivel) return null;
    const arquivo = arquivoDaQuery(this.opts.snapshotDir, agregada);
    if (!fs.existsSync(arquivo)) return null;
    const k = normalizeName(coluna);
    if (!leCabecalho(arquivo).colunas.some((c) => normalizeName(c.nome) === k)) return null;
    const { linhas } = await le(arquivo);
    return distintosOrdenados(linhas.map((l) => (l[k] ?? null) as DaxValue));
  }

  /** A agregada de onde sai a lista desta coluna, se ela é gatilho de um grão reduzido que declara uma. */
  #agregadaDosValores(tabela: string, coluna: string): string | null {
    const g = this.model.graoReduzido.find((x) => normalizeName(x.tabela) === normalizeName(tabela));
    if (!g?.valoresDosSeletores || !g.colunasGatilho.some((c) => normalizeName(c) === normalizeName(coluna))) return null;
    return g.valoresDosSeletores;
  }

  /**
   * A lista de um seletor de página servida AO VIVO, de uma carga do snapshot só com os
   * seletores dela (`idDosSeletores`, passo 3), ou `null` para seguir pela página inteira:
   * página que não está ao vivo, sem piscina, coluna de relato (essa sai da agregada, ou da
   * página inteira quando a agregada falta), ou a worker falhou.
   *
   * Pela página inteira, a lista carregava o que a página ao vivo existe para não carregar
   * — na Agendamento Field, a agenda completa (ACHADOS #248). Uma carga para todos os
   * seletores da página, e sem overlay: a lista anda com o refresh (15–60 min), e a tela já
   * a busca uma vez por abertura. Com o overlay, o recálculo do tempo real pediria as fontes
   * completas (`#formaCompletaDoTempoReal`) — de novo a agenda completa.
   */
  async #valoresDosSeletores(
    dash: DashboardSpec,
    tabela: string,
    coluna: string,
    nivel: string | null,
    prioridade: number,
    quem: Identidade,
  ): Promise<DaxValue[] | { erroDoPedido: string } | null> {
    if (!this.opts.aoVivo?.paginas.has(dash.id) || !this.piscina.ativa || this.#ehGatilho(tabela, coluna)) return null;
    const seletores = this.#seletoresDoSnapshot(dash);
    const { libera, formaCompleta } = this.#liberacaoDoRecorte(dash, seletores);
    try {
      // Com a espera do recongelamento, como a página: a recusa é passageira, e cair para a
      // página inteira por ela seria trocar segundos de espera pela carga pesada.
      const r = await this.#esperaOSnapshotInteiro(() => this.piscina.executa(
        {
          snapshotDir: this.opts.snapshotDir,
          specsDir: path.join(this.opts.root, 'backend', 'specs'),
          dashboardSpec: { ...seletores, id: idDosSeletores(dash.id) },
          janela: { de: 0, linhas: 0 },
          clicados: [],
          liberaSobDemanda: libera,
          precisaFormaCompleta: formaCompleta,
          agoraIso: this.opts.agora().toISOString(),
          identidade: this.identidadeDaPagina(dash),
          escopo: escopoDoCache(quem),
          valores: { tabela, coluna, nivel },
        },
        prioridade,
      ));
      this.registraCarga(dash.id, 'valores', r.carga);
      if (r.erroDoPedido !== undefined) return { erroDoPedido: r.erroDoPedido };
      if (r.valores) return r.valores;
      throw new Error('a worker respondeu sem a lista de valores');
    } catch (err) {
      this.metricas.conta('valores_seletores_queda');
      const motivo = err instanceof Error ? err.message.split('\n')[0]!.slice(0, 200) : String(err).slice(0, 200);
      if (!this.motivosDeFallback.has(`seletores: ${motivo}`)) {
        this.motivosDeFallback.add(`seletores: ${motivo}`);
        console.error(`[ao-vivo] a lista de '${tabela}'[${coluna}] em ${dash.id} saiu pela página inteira: ${motivo}`);
      }
      return null;
    }
  }

  /** A coluna é gatilho de um grão reduzido (só existe inteira na forma completa)? */
  #ehGatilho(tabela: string, coluna: string): boolean {
    return this.amarraGraoReduzido().tabelasCompletas.has(normalizeName(rotuloDeColuna(tabela, coluna)));
  }

  /**
   * Os seletores de uma página que listam do snapshot quando ela está ao vivo: todos, menos
   * os de coluna gatilho. Uma página só com eles, para uma carga só servir a todos.
   */
  #seletoresDoSnapshot(dash: DashboardSpec): DashboardSpec {
    let memo = this.seletoresPorPagina.get(dash.id);
    if (memo === undefined) {
      memo = {
        ...dash,
        visuals: (dash.visuals ?? []).filter((v) => {
          const s = segmentacaoDe(v);
          return s !== undefined && !this.#ehGatilho(s.tabela, s.coluna);
        }),
      };
      this.seletoresPorPagina.set(dash.id, memo);
    }
    return memo;
  }

  /** A tabela só-do-poller alimenta uma calculada que esta página carrega? */
  #alimentaDaPagina(tabela: string, dashId: string): boolean {
    const calculadas = this.calculadasPorDashboard.get(dashId);
    return (ALIMENTADAS_AO_VIVO.get(tabela) ?? []).some((c) => calculadas?.has(normalizeName(c)) ?? false);
  }

  private carrega(dash: DashboardSpec): Promise<Carregado> {
    // A liberação da PÁGINA INTEIRA, a mesma que vai para a worker — ver
    // `#liberacaoDaPagina`. Era a dos visuais pedidos, e cada recorte da mesma página
    // podia virar um dataset a mais aqui também (`carregadas` tem teto de páginas, não
    // de recortes).
    const { libera, formaCompleta } = this.#liberacaoDaPagina(dash);
    const chave = libera.length === 0 && formaCompleta.length === 0
      ? dash.id
      : `${dash.id}\u0000${libera.sort((a, b) => a.localeCompare(b)).join(',')}\u0000${formaCompleta.sort((a, b) => a.localeCompare(b)).join(',')}`;

    // **O snapshot mudou embaixo? Então o avaliador guardado é lixo.** Este mapa só
    // era limpo em erro, e a promessa do comentário do topo ("quem refaz é `npm run
    // snapshot`, e aí o processo é reiniciado") deixa de valer no dia em que o
    // aquecimento roda junto do refresh: a API serviria o dado antigo até alguém
    // lembrar de reiniciar. O carimbo é o mesmo do cache de resposta, então as duas
    // camadas enxergam a troca no mesmo instante.
    //
    // **E o dia entra junto, pelo mesmo motivo que entrou na chave da resposta.** O
    // avaliador congela o `now` que recebeu aqui embaixo (`carrega({ now })`), e
    // `TODAY()` sai dele. Um servidor que atravessa a meia-noite sem esta parte
    // continuaria servindo o `TODAY()` de ontem por tempo indeterminado — e o
    // estrago seria pior **depois** do dia entrar na chave da resposta, não antes:
    // a chave nova daria miss, o recálculo pegaria este avaliador velho, e a
    // resposta de hoje seria gravada com o ontem dentro. As duas camadas medem a
    // mesma identidade ou nenhuma das duas mede.
    // **Por página, não pelas 25 tabelas juntas** (21/09/2026). Era
    // `identidadeAtual()` — global — e o `clear()` abaixo era de tudo: um
    // refresh de tabela alheia esvaziava o dataset de toda página, e quem
    // pagava a releitura do disco era a próxima pessoa a abrir qualquer uma
    // delas. É o mesmo argumento (e a mesma conta) de `carimboDaPagina`, que a
    // chave do cache de resposta já usava desde 09/09; o dado carregado é que
    // não tinha acompanhado. Ver `identidadeDaPagina` para os números.
    const identidade = this.identidadeDaPagina(dash);
    if (this.identidadeDasCarregadas.get(dash.id) !== identidade) {
      this.esqueceAPagina(dash.id);
      this.identidadeDasCarregadas.set(dash.id, identidade);
    }

    const pronto = this.carregadas.get(chave);
    if (pronto) return pronto;
    const promessa = carrega({
      dir: this.opts.snapshotDir,
      model: this.model,
      dashboards: [dash],
      now: this.opts.agora(),
      liberaSobDemanda: libera,
      precisaFormaCompleta: formaCompleta,
      // **Armazenamento colunar.** Medido em 13/09/2026 nesta API, com `--sem-aquecer`,
      // depois de servir as 14 páginas uma vez: **RSS 5.360 MB → 3.097 MB**. Por página,
      // em processo isolado, `agendamento-field` sai de 567 para 246 MB e
      // `relatorio-do-mes` de 594 para 314. **O tempo empata** — as 14 páginas custam
      // 46,1 s em objeto e 46,4 s em colunar.
      //
      // Ferramenta em lote continua em objeto, de propósito: ela roda com
      // `--max-old-space-size`, não tem orçamento de RAM, e é ela que materializa e
      // GRAVA — escrever coluna física numa vista erra alto, e deve errar.
      //
      // A troca é provada, não estimada: `npm run bench:colunar-paridade` carrega e
      // calcula as 14 páginas nos dois caminhos e compara os 306 visuais. Zero
      // divergências. Voltar atrás é trocar este `true` por `false`.
      colunar: true,
      // `mescladoresDe` porque a opção passou a entregar DADO (ver
      // `overlay-realtime.ts`). Este é o caminho que calcula na própria thread —
      // fallback de falha da worker, e a piscina desligada em teste —, e é o
      // único lado da fronteira onde a função pode ser montada de véspera.
      overlay: mescladoresDe(this.#overlayDoSnapshot(dash, this.#overlayDe(dash))),
    })
      .then((c) => {
        // Recalcular uma tabela que estava congelada custa tempo e muda o número. Um
        // servidor que atravessa a meia-noite passa a fazer isso a cada carga, e sem
        // esta linha a única pista seria "a página ficou mais lenta, não sei por quê".
        for (const r of c.recalculadas) console.error(`[snapshot] ${r}`);
        return c;
      })
      .catch((err: unknown) => {
        // Falhou: sai do cache, senão o erro fica grudado até reiniciar o processo.
        this.carregadas.delete(chave);
        throw err;
      });
    this.guardaCarregada(chave, promessa);
    return promessa;
  }

  // -------------------------------------------------------------- o carimbo
  //
  // A identidade do que está em disco AGORA: manifesto mais tabelas calculadas.
  // Uma conta só, usada pelas duas camadas de cache — duas contas separadas para
  // a "mesma" identidade divergiriam no primeiro arquivo que uma delas não
  // olhasse, e foi exatamente assim que os `calc.*.jsonl` ficaram de fora dele.
  //
  // **A HISTÓRIA DESTE MEMO, porque ela quase se repetiu.** Ler o carimbo custa
  // 0,57 ms — o maior custo fixo de um acerto de cache, mais que serializar uma
  // página de 96 KB. Memoizá-lo é tentador e foi tentado em 17/08/2026, atrás de
  // uma conferência barata: guardar o valor e só recalcular quando `mtime` e
  // tamanho do manifesto mudassem. Não funciona, e o teste provou antes de o
  // código sair daqui — reescrever o manifesto trocando só a hora de `geradoEm`
  // não muda um byte do tamanho (a data tem largura fixa), e o `mtime` desta
  // máquina tem granularidade medida de ~2,45 ms (4.000 escritas, 265 carimbos
  // distintos). Duas reescritas dentro dessa janela são indistinguíveis. O
  // comentário que sobrou daquele dia terminava assim: "0,4 ms não compra um
  // modo de desatualização silenciosa".
  //
  // **E aí o memo voltou assim mesmo**, guardado por um `fs.watch` com
  // `catch {}` vazio — comprando exatamente o modo de desatualização silenciosa
  // que aquele parágrafo proibia, por um caminho diferente. A F5 (08/09/2026)
  // não desfez o memo: ele é legítimo no caminho quente. O que ela fez foi
  // limitar a defasagem e torná-la visível, separando a leitura barata
  // (`carimboAtual`) da conferida de verdade (`confereCarimbo`), e publicando a
  // procedência em `GET /api/saude`. Ver `carimbo-vigiado.ts`.

  /**
   * O carimbo pelo caminho BARATO — memo quando há.
   *
   * É este que o caminho quente do HTTP usa, e é por isso que ele é memoizado:
   * 0,57 ms é o maior custo fixo de um acerto de cache, que inteiro tem de
   * caber em menos de 10 ms.
   *
   * **A defasagem que isto admite agora é LIMITADA**, e antes não era. Ver
   * `carimbo-vigiado.ts`: quando o `fs.watch` não entrega, quem reconcilia é
   * `confereCarimbo()`, chamada a cada volta do `Aquecedor`. Antes da F5, um
   * watch mudo deixava este memo velho por tempo indeterminado, sem log e sem
   * sintoma.
   */
  private carimboAtual(): string {
    return this.carimbo.doMemo();
  }

  /**
   * O carimbo de UMA página — só as tabelas que ela usa, não as 25 juntas.
   *
   * **Por que existe, com o número que mediu o problema.** `carimboAtual()` é
   * um hash sobre TODAS as tabelas: refresh de qualquer uma delas — 63 vezes em
   * 2h10 de processo, uma a cada ~2 min no grupo "quente" — muda o hash das 14
   * páginas de uma vez, mesmo nas que não leem a tabela que mudou. Isso é
   * exatamente o inverso do que o cache existe para fazer: cada virada joga
   * fora respostas que continuam certas, e o reaquecimento (~2,5 min para
   * requentar as 14) quase nunca termina uma passada antes da próxima virada
   * apagar tudo de novo.
   *
   * **O que NÃO muda.** `identidadeAtual()` (usada pela worker para saber se o
   * disco mudou por baixo) continua olhando o carimbo GLOBAL, e o `dia` UTC
   * (`diaDoCalculo`, na chave ao lado deste carimbo) continua sendo o mesmo
   * para as 14 páginas. `npm run snapshot`, a virada da meia-noite e o poller
   * de tempo quase real (`aoTabelaMudar`/`limpaPagina`, um mecanismo
   * inteiramente separado) continuam invalidando exatamente como sempre
   * invalidaram — nenhuma das garantias que os testes travam depende do
   * carimbo ser global.
   *
   * **Sempre a leitura barata.** `this.carimboAtual()` aquece (ou reaproveita)
   * `manifestoMemo`/`calculadasMemo` sem reler disco — a mesma leitura que já
   * acontecia, uma vez por mudança de verdade. Um `'(indeterminado)'` de
   * `queriesDe` (página cuja dependência não dá para calcular) cai para o
   * carimbo global: na dúvida, invalidar demais é seguro; invalidar de menos
   * não é.
   */
  private carimboDaPagina(dash: DashboardSpec): string {
    this.carimboAtual();
    const queries = this.queriesDe(dash);
    if (queries.includes('(indeterminado)')) return this.carimboAtual();
    return carimboDoSnapshot(this.manifestoMemo, this.calculadasMemo, queries);
  }

  /**
   * A identidade de UMA página: o carimbo das tabelas que ela lê, mais o dia.
   *
   * **O que ela é para `identidadeAtual()`, `carimboDaPagina` é para
   * `carimboAtual()`** — e existe pela mesma razão medida. `identidadeAtual()`
   * é global: qualquer tabela rematerializada muda o valor dela, e quem
   * escutava essa mudança (`Servidor.carrega()` aqui, `cacheDeCarga` dentro de
   * cada worker) jogava fora o dataset de TODAS as páginas. Amostrado na API no
   * ar em 21/09/2026, sem ninguém na tela: **4 mudanças de carimbo em 6
   * minutos**, uma a cada 1,5 min.
   *
   * O custo disso não é recalcular, é **reler o disco**. Medido nas mesmas
   * condições, `visao-geral`: 2 ms servida do cache, **219 ms** recalculada com
   * as tabelas em memória, **2250 ms** recalculada tendo de relê-las. Os ~2 s
   * de diferença eram o descarte, não o cálculo.
   *
   * **Lê o DISCO, não o memo** — é a mesma F5 de `identidadeAtual()`, e a razão
   * de `confereCarimbo()` vir antes do hash escopado: é essa chamada que
   * reabastece `manifestoMemo`/`calculadasMemo` (ver `leDoDisco` no construtor).
   * Um `fs.watch` mudo não pode deixar a worker presa ao `Carregado` de ontem,
   * e escopar por página não afrouxa isso: o que muda é QUAIS tabelas entram no
   * hash, não de onde elas são lidas.
   *
   * **O dia continua global**, de propósito: `diaDoCalculo` não depende de
   * página nenhuma, então a virada da meia-noite muda a identidade de todas de
   * uma vez — que é exatamente o que as 32 chamadas a `TODAY()` exigem.
   *
   * Página de dependência indeterminada cai no carimbo global, pelo mesmo
   * argumento de `carimboDaPagina`: na dúvida, invalidar demais é seguro.
   */
  private identidadeDaPagina(dash: DashboardSpec): string {
    const global = this.confereCarimbo();
    const queries = this.queriesDe(dash);
    const carimbo = queries.includes('(indeterminado)')
      ? global
      : carimboDoSnapshot(this.manifestoMemo, this.calculadasMemo, queries);
    return identidadeDoCalculo(carimbo, diaDoCalculo(this.opts.agora()));
  }

  /**
   * O carimbo lido do DISCO, reconciliando o memo — a segunda garantia da F5.
   *
   * **Não é um detector novo.** É a mesma chamada que o `Aquecedor` já fazia a
   * cada 5 s, que voltou a fazer o que o nome dela diz. O comentário de topo de
   * `aquecedor.ts` sempre afirmou que ele funciona "conferindo o carimbo do
   * snapshot de tempos em tempos"; com o memo no caminho, essa conferida tinha
   * virado um `return` de variável, e o `Aquecedor` ficou tão cego quanto o
   * cache quando o `fs.watch` calava.
   *
   * Custa 0,57 ms por volta de 5 s, e por cálculo de página (onde ele some ao
   * lado de 10–20 s de conta). Não entra no caminho de um acerto de cache.
   */
  private confereCarimbo(): string {
    return this.carimbo.confere();
  }

  /**
   * A identidade completa do que a API responderia agora: o dado em disco e o dia.
   *
   * **Pública porque o aquecedor precisa dela**, e precisa dela *exatamente* como as
   * duas camadas de cache a calculam. Um aquecedor que vigiasse só o carimbo dormiria
   * na virada da meia-noite — que é justamente o instante em que o cache inteiro fica
   * inalcançável de uma vez, pelas 32 chamadas a `TODAY()`. A tela do primeiro
   * expediente é a que pagaria.
   *
   * **Lê o disco, não o memo** (F5). É o que faz dela a segunda garantia contra
   * um `fs.watch` mudo — e o que devolve ao `Aquecedor` a capacidade de notar
   * um snapshot novo por conta própria.
   */
  identidadeAtual(): string {
    return identidadeDoCalculo(this.confereCarimbo(), diaDoCalculo(this.opts.agora()));
  }

  /**
   * Manda as workers soltarem o dataset de toda página cuja identidade mudou desde o
   * último aviso — e devolve quais foram. Chamada pelo `Aquecedor` no começo de cada
   * passada (`antesDeAquecer`), isto é, logo depois de ele perceber o snapshot novo e
   * ANTES de pedir a primeira página.
   *
   * **O defeito, medido em 16/10/2026.** Na troca de snapshot ninguém avisava as
   * workers: o dataset velho de uma página só saía de `cacheDeCarga` quando chegava o
   * próximo pedido DELA (a identidade não bate, `esqueceAPagina`) ou quando o teto
   * expulsava. O aquecedor aquece em série, e a piscina reparte as páginas entre as
   * workers: uma worker que não recebesse o pedido de uma página segurava o dataset
   * velho dela — até dois, de 250 MB–1 GB — enquanto a geração nova era carregada.
   * Velhas e novas juntas é parte da subida de +1 GB em ~45 s depois de cada refresh.
   *
   * **Por que é seguro soltar tudo o que mudou.** Depois da troca, todo pedido chega com
   * a identidade NOVA (`identidadeDaPagina` lê o disco), então o dataset velho não serve
   * a ninguém — a worker o descartaria no primeiro pedido de qualquer jeito. Soltar
   * antes só antecipa o descarte. Um cálculo em curso sobre ele termina normalmente: a
   * worker tira a entrada do cache, mas a referência do cálculo segura o dado até ele
   * acabar (ver `cache-de-carga.ts`).
   *
   * **A primeira chamada só anota.** Sem aviso anterior não há geração velha conhecida,
   * e invalidar tudo no arranque seria inofensivo mas mentiroso no retorno.
   *
   * A mensagem `invalida` vai pela mesma porta das tarefas, e a porta entrega em ordem:
   * qualquer pedido que o aquecedor fizer depois disto chega à worker DEPOIS do aviso.
   * A thread principal solta o dela junto, pela mesma regra de `carrega()`.
   */
  soltaGeracoesVelhas(): string[] {
    const soltas: string[] = [];
    for (const dash of this.dashboards) {
      const nova = this.identidadeDaPagina(dash);
      const anterior = this.identidadeAvisadaAsWorkers.get(dash.id);
      this.identidadeAvisadaAsWorkers.set(dash.id, nova);
      if (anterior === undefined || anterior === nova) continue;
      soltas.push(dash.id);
      this.piscina.invalidaPagina(dash.id);
      // O dataset desta thread (o do cálculo em linha) também: a MESMA conferência que
      // `carrega()` faria no próximo pedido, feita agora.
      const daThread = this.identidadeDasCarregadas.get(dash.id);
      if (daThread !== undefined && daThread !== nova) {
        this.esqueceAPagina(dash.id);
        this.identidadeDasCarregadas.delete(dash.id);
      }
    }
    return soltas;
  }

  /**
   * As colunas sob demanda e as tabelas de grão reduzido que **este** visual amarra
   * — e só elas.
   *
   * Pedir um visual não libera o texto livre da base inteira, nem escala toda tabela
   * de grão reduzido do modelo: libera só o que aquele visual de fato mostra ou
   * filtra. É o que mantém o custo do pedido proporcional ao que ele entrega — o
   * mesmo raciocínio para as duas listas, por isso uma função só produz as duas.
   *
   * **Varre `fields` E `filters`.** Só `fields` ficava de fora um caso real: um
   * visual pode filtrar por uma coluna sem listá-la como campo (ex.: um card de
   * `visao-geral` que filtra por `'FIELD AGENDA'[Data]` sem citar a tabela em
   * `entities_used`). Sem isto, um filtro assim tocaria coluna/tabela sob demanda
   * sem liberá-la — a carga erraria alto em vez de resolver sozinha.
   */
  private sobDemandaDoVisual(dash: DashboardSpec, visualId: string): { colunas: string[]; tabelasCompletas: string[] } {
    const v = (dash.visuals ?? []).find((x) => x.id === visualId);
    if (!v) return { colunas: [], tabelasCompletas: [] };

    const { colunas, tabelasCompletas } = this.amarraGraoReduzido();
    const foraColunas = new Set<string>();
    const foraTabelas = new Set<string>();
    const olha = (entity: string | null, property: string | null): void => {
      if (!entity || !property) return;
      const rotulo = normalizeName(rotuloDeColuna(entity, property));
      const r = colunas.get(rotulo);
      if (r) foraColunas.add(r);
      const t = tabelasCompletas.get(rotulo);
      if (t) foraTabelas.add(t);
    };
    for (const c of v.fields ?? []) {
      if (c.kind === 'measure') continue;
      olha(c.entity, c.property);
    }
    for (const f of v.filters ?? []) olha(f.entity, f.property);

    return { colunas: [...foraColunas], tabelasCompletas: [...foraTabelas] };
  }

  /**
   * A liberação de colunas sob demanda e as tabelas na forma completa de **uma página
   * inteira** — a união do que TODOS os visuais dela amarram, mais os filtros de página e
   * as fontes do tempo real (`tabelasCompletasDaPagina`). Uma por página, para todo tipo
   * de pedido: abertura, `?visual=`, `/valores` e o cálculo em linha.
   *
   * **Por que a página e não os visuais pedidos (16/10/2026).** As duas listas entram na
   * chave do dataset (`chaveDeCarga` na worker, `carregadas` aqui). A rota da página as
   * montava só com os visuais PEDIDOS e `/valores` com todos: o mesmo dataset da mesma
   * página podia nascer duas vezes na mesma worker, cada um de 250 MB–1 GB, disputando o
   * teto de 2 (`TETO_CACHE_POR_WORKER`) com as outras páginas — e uma carga inteira a mais
   * a cada recorte novo. Desde 05/10 a worker já carrega as colunas da página inteira
   * (`paginaInteiraDe`); faltava a liberação acompanhar.
   *
   * **Não muda resultado.** Liberar coluna só ACRESCENTA coluna à carga (`omissiveis`,
   * `carrega.ts`): um visual que calculava com a liberação menor calcula igual com a maior,
   * e um que voltava com a coluna omitida passa a vir calculado. E com as specs de hoje
   * as listas já coincidiam — conferido para as 14 páginas em `test/geracao-de-dataset.test.ts`:
   * `sob_demanda` está vazio em `projecao.yaml`, e a única página com visual que toca coluna
   * gatilho do grão reduzido (`agendamento-field`, 6 de 39) já levava a FIELD AGENDA
   * completa pelas fontes do tempo real (ACHADOS #194). O que esta função fecha é o
   * mecanismo, para o dia em que uma das duas condições deixar de valer.
   *
   * **O custo, e por que ele não cai nas páginas leves.** Cada página paga só o que OS
   * VISUAIS DELA amarram — página sem visual de coluna sob demanda ou gatilho continua com
   * as listas vazias, exatamente como antes. O que muda é a página que TEM um visual
   * desses: a abertura dela passa a trazer a coluna/forma completa que antes só a rolagem
   * até aquele visual trazia. Hoje isso é zero (ver acima). No dia em que `projecao.yaml`
   * ganhar uma coluna sob demanda, o trade-off é este: uma carga um pouco mais larga na
   * abertura contra DOIS datasets inteiros da mesma página na worker — e o segundo é o que
   * estourava a memória.
   *
   * Memo por página: o modelo e as specs não mudam durante a vida do `Servidor`. Devolve
   * cópias porque quem recebe ordena e manda pela `postMessage`.
   */
  #liberacaoDaPagina(dash: DashboardSpec): { libera: string[]; formaCompleta: string[] } {
    let memo = this.liberacaoPorPagina.get(dash.id);
    if (memo === undefined) {
      const amarrado = (dash.visuals ?? []).map((v) => this.sobDemandaDoVisual(dash, v.id));
      memo = {
        libera: [...new Set(amarrado.flatMap((a) => a.colunas))].sort((a, b) => a.localeCompare(b)),
        formaCompleta: this.#soAsQueOSnapshotTem([
          ...new Set([...amarrado.flatMap((a) => a.tabelasCompletas), ...this.tabelasCompletasDaPagina(dash)]),
        ]).sort((a, b) => a.localeCompare(b)),
      };
      this.liberacaoPorPagina.set(dash.id, memo);
    }
    return { libera: [...memo.libera], formaCompleta: [...memo.formaCompleta] };
  }

  /**
   * A carga de um RECORTE de uma página servida ao vivo — os visuais que ficaram fora dela,
   * ou os seletores que listam do snapshot: o que OS VISUAIS DO RECORTE amarram e os
   * filtros de página — sem as fontes do tempo real, que `#liberacaoDaPagina` soma para a
   * página inteira (o overlay não vai junto, ver os pedidos à worker).
   */
  #liberacaoDoRecorte(dash: DashboardSpec, recorte: DashboardSpec): { libera: string[]; formaCompleta: string[] } {
    const amarrado = (recorte.visuals ?? []).map((v) => this.sobDemandaDoVisual(dash, v.id));
    const { tabelasCompletas } = this.amarraGraoReduzido();
    const completas = new Set(amarrado.flatMap((a) => a.tabelasCompletas));
    for (const f of dash.filters ?? []) {
      if (!f.entity || !f.property) continue;
      const t = tabelasCompletas.get(normalizeName(rotuloDeColuna(f.entity, f.property)));
      if (t) completas.add(t);
    }
    return { libera: [...new Set(amarrado.flatMap((a) => a.colunas))].sort((a, b) => a.localeCompare(b)), formaCompleta: this.#soAsQueOSnapshotTem([...completas]).sort((a, b) => a.localeCompare(b)) };
  }

  /**
   * As tabelas de grão reduzido que o snapshot NÃO tem na forma completa
   * (`completa_no_snapshot: false`, `projecao.yaml`), em nome normalizado. Vazio enquanto a
   * agenda completa estiver no refresh — até o passo 5 do ao vivo, nada do que depende
   * disto muda (docs/DECISAO-AO-VIVO.md, passo 3b).
   */
  #semCompletaNoSnapshot(): ReadonlySet<string> {
    this.semCompletaMemo ??= new Set(this.model.graoReduzido.filter((g) => !g.completaNoSnapshot).map((g) => normalizeName(g.tabela)));
    return this.semCompletaMemo;
  }

  /**
   * A forma completa que uma carga do SNAPSHOT pode pedir: sem as tabelas que ele não tem
   * completas. Pedida assim mesmo, a carga leria um arquivo que o refresh não atualiza
   * mais. O que dependia dela tem destino próprio: o visual de relato sai indisponível
   * (`#indisponiveisNoSnapshot`), e o recálculo do tempo real que a lia perde o overlay
   * (`#overlayDoSnapshot`).
   */
  #soAsQueOSnapshotTem(tabelas: readonly string[]): string[] {
    const sem = this.#semCompletaNoSnapshot();
    return sem.size === 0 ? [...tabelas] : tabelas.filter((t) => !sem.has(normalizeName(t)));
  }

  /**
   * O overlay do tempo real para uma carga do SNAPSHOT da página, sem as fontes que
   * recalculariam uma calculada que o snapshot não sabe mais recalcular: a que cita coluna
   * gatilho de uma tabela que ele não tem completa. É o `Status Protocolo Dia` (lê relato,
   * data do relato e skill da agenda): recalculado sobre a agenda de slot, sairia errado;
   * sem o overlay das fontes dele, fica o congelado do refresh (15 min). O `calendar` lê só
   * protocolo e data, e segue recalculando. Igual ao recebido enquanto o snapshot tiver
   * tudo completo. A página AO VIVO não passa por aqui: a pasta do mês tem a agenda completa.
   */
  #overlayDoSnapshot(dash: DashboardSpec, overlays: ReadonlyMap<string, OverlayDeTabela>): Map<string, OverlayDeTabela> {
    const fora = this.#fontesSemRecalculo(dash);
    return new Map([...overlays].filter(([tabela]) => !fora.has(tabela)));
  }

  /** As fontes (nome normalizado) do recálculo pelo tempo real das calculadas da página que citam coluna que o snapshot não tem. */
  #fontesSemRecalculo(dash: DashboardSpec): ReadonlySet<string> {
    const fontes = new Set<string>();
    if (this.#semCompletaNoSnapshot().size === 0) return fontes;
    for (const c of this.calculadasPorDashboard.get(dash.id) ?? []) {
      const r = RECALCULOS_AO_VIVO.get(c);
      if (!r || !this.#citaColunaSemCompleta(c)) continue;
      for (const f of r.fontes) fontes.add(normalizeName(f));
      if (r.aoVivo) fontes.add(normalizeName(r.aoVivo));
    }
    return fontes;
  }

  /** O DAX da calculada cita coluna gatilho de uma tabela que o snapshot não tem completa? */
  #citaColunaSemCompleta(calculada: string): boolean {
    const dax = this.model.table(calculada)?.tableDax ?? '';
    const escapa = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return this.model.graoReduzido
      .filter((g) => !g.completaNoSnapshot)
      .some((g) => g.colunasGatilho.some((c) => new RegExp(`'?${escapa(g.tabela)}'?\\s*\\[${escapa(c)}\\]`, 'i').test(dax)));
  }

  /**
   * Os visuais de um pedido pelo SNAPSHOT que ele não pode calcular, com o motivo — vazio
   * enquanto o snapshot tiver tudo completo (passo 3b). Sem a agenda completa:
   *
   *   - visual que lê coluna de relato (os históricos de relato e o motivo
   *     improdutivo/produtivo da Agendamento Field): sobre a agenda de slot ele sairia com
   *     parte dos relatos, calado;
   *   - com filtro de tela em coluna de relato, todo visual que calcula: o filtro sobre a
   *     agenda de slot recortaria pela metade, e não há como saber que visual ele alcança.
   *
   * O ao vivo responde os dois (o mês da agenda vem completo); por aqui só passa a queda:
   * período maior que um mês, o SRD fora, ou a página fora de `AO_VIVO_PAGINAS`.
   */
  #indisponiveisNoSnapshot(dash: DashboardSpec, alvo: DashboardSpec, daTela: readonly FiltroSpec[]): Map<string, VisualCalculado> {
    const sem = this.#semCompletaNoSnapshot();
    const fora = new Map<string, VisualCalculado>();
    if (sem.size === 0) return fora;
    const { tabelasCompletas } = this.amarraGraoReduzido();
    const semCompleta = (rotulo: string) => {
      const t = tabelasCompletas.get(normalizeName(rotulo));
      return t !== undefined && sem.has(normalizeName(t)) ? t : null;
    };
    const filtro = daTela.find((f) => f.entity && f.property && semCompleta(rotuloDeColuna(f.entity, f.property)));
    for (const v of alvo.visuals ?? []) {
      let motivo: string | null = null;
      if (filtro) {
        motivo =
          `O filtro em ${rotuloDeColuna(filtro.entity!, filtro.property!)} lê os relatos da agenda, que só chegam pelo ` +
          'ao vivo — e este pedido saiu pelo snapshot. Escolha um mês só no período, ou tente de novo em instantes.';
      } else {
        const t = this.sobDemandaDoVisual(dash, v.id).tabelasCompletas.find((x) => sem.has(normalizeName(x)));
        if (t) {
          motivo =
            `Este visual lê os relatos da agenda (${t} completa), que só chegam pelo ao vivo — e este pedido saiu ` +
            'pelo snapshot. Escolha um mês só no período, ou tente de novo em instantes.';
        }
      }
      const indisponivel = motivo ? visualIndisponivel(v, motivo) : null;
      if (indisponivel) fora.set(v.id, indisponivel);
    }
    return fora;
  }

  /** Mapas rótulo-normalizado → (nome declarado | tabela), montados uma vez por chamada. */
  private amarraGraoReduzido(): { colunas: Map<string, string>; tabelasCompletas: Map<string, string> } {
    const colunas = new Map(
      this.model.sobDemanda.map((s) => [
        normalizeName(rotuloDeColuna(s.tabela, s.coluna)),
        rotuloDeColuna(s.tabela, s.coluna),
      ]),
    );
    const tabelasCompletas = new Map<string, string>();
    for (const g of this.model.graoReduzido) {
      for (const coluna of g.colunasGatilho) {
        tabelasCompletas.set(normalizeName(rotuloDeColuna(g.tabela, coluna)), g.tabela);
      }
    }
    return { colunas, tabelasCompletas };
  }

  /**
   * As tabelas de grão reduzido que os FILTROS DE PÁGINA (não de visual) amarram.
   *
   * Filtro de página vale para todo pedido a esta página, liberado ou não — ao
   * contrário do de visual, não faz sentido pedir para "não aplicar" um filtro de
   * página. Por isso entra incondicionalmente na chave/carga, sem depender de
   * `visuaisPedidos`.
   */
  private tabelasCompletasDaPagina(dash: DashboardSpec): string[] {
    const { tabelasCompletas } = this.amarraGraoReduzido();
    const fora = new Set<string>(this.#formaCompletaDoTempoReal(dash));
    for (const f of dash.filters ?? []) {
      if (!f.entity || !f.property) continue;
      const t = tabelasCompletas.get(normalizeName(rotuloDeColuna(f.entity, f.property)));
      if (t) fora.add(t);
    }
    return [...fora];
  }

  private queriesDe(dash: DashboardSpec): string[] {
    try {
      // **As queries que a carga LÊ, não as que o plano nomeia.** Para tabela de grão
      // reduzido o plano nomeia a canônica (`field-agenda`), e a carga troca pela padrão
      // (`field-agenda-slot`) quando não pede a completa (`carrega.ts`). Com só a canônica
      // aqui, o refresh da padrão (15 min) não chegava ao carimbo da página — quem o
      // levava era, por acaso, o carimbo global das calculadas recongeladas depois dele. E
      // sem a completa no snapshot (passo 5 do ao vivo) ela sai daqui: nunca mais muda, e
      // num snapshot novo nem existe — a página ficaria "não pronta" para sempre.
      const queries = new Set(planeja([dash], this.model).queries);
      for (const g of this.model.graoReduzido) {
        if (!queries.has(g.queryCompleta)) continue;
        queries.add(g.queryPadrao);
        if (!g.completaNoSnapshot) queries.delete(g.queryCompleta);
      }
      return [...queries].sort((a, b) => a.localeCompare(b));
    } catch {
      // `planeja` erra alto em página com tabela que não tem como ser
      // materializada. Na listagem isso é "não está pronta", não uma falha: um id
      // impossível faz `pronta` dar falso em vez de derrubar a rota inteira.
      return ['(indeterminado)'];
    }
  }
}

/**
 * O corpo de `GET /api/dashboards/:id`, sem o campo `cache`.
 *
 * Existe como tipo nomeado desde o single-flight (F2): o corpo passou a ser o
 * valor que UM cálculo devolve e que N pedidos compartilham, então ele precisa
 * de um nome para atravessar `VooUnico.faz<T>`. O campo `cache` fica de fora de
 * propósito — ele descreve o PEDIDO (acertou, calculou, pegou carona), não a
 * resposta, e é o único pedaço que difere entre os N que dividem o mesmo voo.
 */
type CorpoDaPagina = PaginaCalculada & {
  dadoDe: string | null;
  omitidas: string[];
  filtrosDaTela: { tabela: string | null; coluna: string | null; nivel?: string; valores: unknown[] }[];
  tabelas: { nome: string; linhas: number }[];
  /** Presente quando parte da página saiu ao vivo do SRD. Ver `#paginaAoVivo`. */
  aoVivo?: InfoDoAoVivo;
};

interface InfoDoAoVivo {
  periodo: PeriodoAoVivo;
  /** Quando o SRD foi lido para este período. */
  dadoDe: string;
  /** Visuais que vieram do ao vivo, e os pedidos que seguiram pelo snapshot. */
  visuais: number;
  foraDoAoVivo: number;
}

interface PaginaAoVivoDoPedido {
  pagina: PaginaCalculada;
  fora: ReadonlyMap<string, string>;
  dadoDe: string;
  tabelas: { nome: string; linhas: number }[];
  info: InfoDoAoVivo;
}

/**
 * Quanto um pedido espera a PRIMEIRA busca de um período no SRD. Passou disso, ele sai
 * pelo snapshot de hoje e a busca segue por baixo: o pedido seguinte já a encontra.
 * Medido em 23–24/10/2026: 17–25 s para um mês.
 */
const TETO_AO_VIVO_MS = 45_000;

/** A promessa, ou um erro dizendo o que passou do tempo. A promessa original segue viva. */
function comTeto<T>(p: Promise<T>, ms: number, oQue: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const teto = new Promise<never>((_, recusa) => {
    timer = setTimeout(() => recusa(new Error(`${oQue} passou de ${Math.round(ms / 1000)} s (segue por baixo)`)), ms);
    timer.unref?.();
  });
  return Promise.race([p, teto]).finally(() => clearTimeout(timer));
}

