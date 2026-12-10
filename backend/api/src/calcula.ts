// De uma página do relatório para o JSON que a tela consome.
//
// **Nada de cálculo mora aqui.** As engines já sabem calcular card, tabela,
// gráfico e matriz; este arquivo só decide a **forma da resposta** e três coisas
// que são de API, não de engine:
//
// 1. **Um visual que falha não derruba a página.** São 306 visuais no relatório e
//    189 deles não têm número nenhum (imagem, caixa de texto, forma, segmentação).
//    Dos que têm, um erro é informação — vira `erro` naquele visual, com a
//    mensagem inteira, e a página soma quantos falharam. O que **não** pode
//    acontecer é o erro sumir: por isso ele viaja no payload e é contado.
// 2. **Tabela grande não vai inteira.** As duas tabelas de detalhe de
//    `protocolos-detalhados` têm 32.462 linhas e 23,8 MB de JSON somadas. A
//    resposta manda uma janela e **diz o total** — corte silencioso seria pior que
//    o peso.
// 3. **O tipo do valor viaja junto.** JSON não tem data: sem o tipo por coluna, a
//    tela não sabe se `"2026-03-15T00:00:00.000Z"` é uma data ou um texto que por
//    acaso se parece com uma. É a mesma razão do formato do snapshot.

import {
  calculaCard,
  calculaGrafico,
  calculaMatriz,
  calculaTabela,
  calculaTabelaIndexada,
  dataDaPagina,
  ignoraDataDaTela,
  NOTA_HORIZONTE,
  projetaNivel,
  TIPOS_DE_GRAFICO,
} from '../../packages/widget-engine/src/index.ts';
import type { DashboardSpec, FiltroSpec, VisualSpec } from '../../packages/widget-engine/src/spec.ts';
import { TIPO_DE_TELA } from '../../packages/widget-engine/src/filtro-url.ts';
import { casasDoNumero, casasDoPercentual } from '../../packages/widget-engine/src/percentual.ts';
import { normalizeName as normaliza } from '../../packages/semantic-model/src/model.ts';
import { dicionarioDaColuna, indiceDaLinha, type Row } from '../../packages/measure-engine/src/dataset.ts';
import type { Evaluator } from '../../packages/measure-engine/src/evaluator.ts';
import { isBlank, type DaxValue } from '../../packages/measure-engine/src/value.ts';

/**
 * A coluna que uma segmentação (`slicer`) recorta, quando a tela consegue recortá-la.
 *
 * **Por que a segmentação viaja no payload.** Ela não produz número — nunca produziu —
 * mas produz *escolha*, e sem a coluna a tela não tem como desenhar um controle: ela
 * desenhava uma caixa morta rotulada "sem número". Com a coluna, o mesmo visual vira o
 * filtro que o relatório sempre teve.
 */
export interface Segmentacao {
  tabela: string;
  coluna: string;
  rotulo: string;
  /**
   * Nível da hierarquia de datas que esta segmentação recorta, quando é uma.
   *
   * A tela o devolve intacto no filtro; é ele que faz a comparação acontecer sobre
   * `YEAR(data)` em vez de sobre a data.
   */
  nivel?: string;
  /**
   * Por que esta segmentação **não** filtra, quando não filtra.
   *
   * Presente é o caso interessante: a tela desenha o controle desabilitado com este
   * motivo, em vez de um controle que parece funcionar e não muda número nenhum. Uma
   * segmentação que finge filtrar é a mesma classe de erro que um BLANK calado.
   */
  naoFiltra?: string;
  /**
   * Os níveis, quando a segmentação é uma HIERARQUIA que não reduz a um nível só.
   *
   * Existe para a rota `/valores` distinguir estruturalmente esse caso dos outros
   * dois motivos de `naoFiltra` — sem ter de ler a frase em português do
   * `naoFiltra`, que é texto para humano e pode ser reescrito a qualquer momento.
   *
   * A tela usa a lista para montar a árvore Ano > Mês > Dia, que É o controle certo
   * para um poço de drill: a escolha ali é um caminho, e um caminho precisa dos
   * níveis todos.
   */
  niveis?: string[];
  /**
   * Esta segmentação veio de uma HIERARQUIA de datas — independente de quantos níveis
   * estão ativos.
   *
   * **Por que não dava para deduzir isto de `niveis`** (QA D-22, 13/11/2026). `niveis`
   * só aparece quando a hierarquia NÃO reduz a um nível só; quando reduz, a
   * segmentação sai daqui como se fosse uma coluna comum com `nivel: 'Ano'`. A rota
   * `/valores` usava `niveis` como sinônimo de "é hierarquia" para liberar o pedido SEM
   * `nivel` — que é o que a árvore Ano > Mês > Dia da tela faz para descobrir quais
   * meses cada ano tem. Resultado: na Manutenção Inicial, cujo poço de data tem só o
   * `Ano` ativo, a árvore "Período" levava 404 e abria vazia.
   *
   * Este campo separa as duas perguntas. `niveis` continua respondendo "é um caminho de
   * drill, não filtra"; `hierarquia` responde "a coluna é um poço de data desta página,
   * e as datas cruas dela são o que a árvore precisa".
   */
  hierarquia?: true;
}

/** Quantas linhas de tabela a resposta manda quando ninguém pede outra coisa. */
export const LINHAS_PADRAO = 200;
/** Teto duro DA TELA. Acima disto a resposta passa de dezenas de MB e o navegador engasga. */
export const LINHAS_MAXIMO = 5000;
/**
 * Teto do EXPORT (`origem=export`). Mais alto que o da tela porque quem baixa CSV quer a
 * tabela INTEIRA, e o navegador já acumula todas as linhas para montar o arquivo — então o
 * pico de memória do browser é o mesmo paginando ou não. Pedir até aqui de uma vez evita
 * repaginar e RECALCULAR a tabela N vezes (o export não usa cache; cada janela a mais é a
 * tabela toda recomputada). Medido em 21/10/2026: a lista da Reincidência (>15 mil linhas)
 * paginava em 4 lotes de 5.000 e o 4º estourava os 90 s de `TETO_PEDIDO_MS`. Ver
 * `exportacaoService.ts`. A tela segue em `LINHAS_MAXIMO` — este teto é só do download.
 */
export const LINHAS_MAXIMO_EXPORT = 30000;

/** O tipo de um valor, para a tela saber formatar. `null` quando é BLANK. */
export type TipoDeValor = 'number' | 'string' | 'boolean' | 'date' | null;

export function tipoDe(v: DaxValue): TipoDeValor {
  if (isBlank(v)) return null;
  if (v instanceof Date) return 'date';
  const t = typeof v;
  return t === 'number' || t === 'string' || t === 'boolean' ? t : 'string';
}

/** O tipo de uma coluna: o primeiro não-branco decide, `null` se todos forem. */
function tipoDaColuna(valores: readonly DaxValue[]): TipoDeValor {
  for (const v of valores) {
    const t = tipoDe(v);
    if (t !== null) return t;
  }
  return null;
}

/** Data vira ISO; o resto atravessa. BLANK é `null`, que é o que a tela desenha. */
function serializa(v: DaxValue): unknown {
  if (isBlank(v)) return null;
  return v instanceof Date ? v.toISOString() : v;
}

/** Teto do termo de busca. Acima disto é colagem acidental, não pesquisa. */
export const TERMO_MAXIMO = 100;

export interface Janela {
  de: number;
  linhas: number;
  /**
   * O termo do campo "Filtrar…" da tabela, já em minúsculas e sem espaço nas pontas.
   *
   * **Por que ele viaja até aqui, e não fica na tela.** Ele ficava: `Tabela.tsx`
   * peneirava `d.linhas`, que são as 200 linhas da janela JÁ baixada. Numa tabela de
   * 95.157 linhas isso são 476 janelas, e achar um protocolo exigia clicar até a
   * janela onde ele estava para só então o filtro servir — o que não é buscar, é
   * adivinhar a página. Com o termo aqui, o recorte acontece sobre o resultado
   * inteiro.
   *
   * **E o custo é quase nada porque ele entra DEPOIS do cálculo.** `dadosDo` calcula
   * o `Completo` uma vez e o memoiza; o termo só muda o `slice` em `janelaDe`. É a
   * mesma razão pela qual `chaveDoCompleto` (`cache-resposta.ts`) NÃO o inclui e
   * `chaveDaResposta` inclui: se ele entrasse na chave do completo, cada tecla
   * digitada recalcularia as 33.462 linhas — os 2,9 s por clique que o
   * `CacheDeVisual` existe para não pagar.
   */
  termo?: string;
  /**
   * A coluna por onde ordenar e a direção — o clique no cabeçalho da tabela.
   *
   * **Pelo mesmo motivo do `termo`** (QA D-17). A tela ordenava `d.linhas`, que são as
   * 200 linhas da janela JÁ baixada: numa tabela de 95.157 linhas, clicar em "maior
   * primeiro" reordenava a página e deixava o maior valor de verdade em alguma janela
   * que ninguém abriu. Ordenação que vale só para o pedaço visível é pior que nenhuma,
   * porque parece que valeu.
   *
   * `coluna` é o ÍNDICE na lista de colunas do visual; quem valida que ele existe é a
   * rota (`servidor.ts`), não aqui.
   *
   * Entra DEPOIS do cálculo, como o termo: `chaveDoCompleto` não o inclui, então trocar
   * a ordem não recalcula nada — e `chaveDaResposta` inclui, senão a janela ordenada
   * sairia do cache da não ordenada.
   */
  ordem?: { coluna: number; desc: boolean };
}

/**
 * Uma linha casa com o termo se QUALQUER célula dela o contiver.
 *
 * **Esta função veio da tela, palavra por palavra** (`Tabela.tsx`,
 * `linhasFiltradasEOrdenadas`), e veio inteira de propósito: escrever uma segunda
 * regra de casamento aqui faria a busca mudar de resultado ao mudar de lado, e o
 * sintoma seria "sumiu uma linha que eu tinha visto", sem erro nenhum.
 *
 * Opera sobre a linha **já serializada** — data virou ISO em `serializa`, e é essa a
 * forma que a tela comparava. Casar contra o `Date` cru daria outro resultado.
 *
 * `null`/`undefined` nunca casam: BLANK não é texto vazio que contém tudo.
 */
/**
 * Ordena as linhas por uma coluna — **esta função veio da tela, palavra por palavra**
 * (`frontend/src/utils/tabelaDados.ts`, `ordenaLinhas`), pelo mesmo motivo de
 * `casaComTermo`: duas regras de comparação fariam a tabela mudar de ordem ao mudar de
 * lado, e o sintoma seria "a linha trocou de lugar sozinha", sem erro nenhum.
 *
 * Opera sobre a linha **já serializada**, onde data é texto ISO — que ordena igual à
 * data, porque ISO é ordenável como texto. Nulo vai para o fim nas duas direções: ele
 * não é "o menor", é ausência.
 */
export function ordenaLinhas(
  linhas: readonly unknown[][],
  coluna: number,
  desc: boolean,
): unknown[][] {
  const fora = [...linhas];
  fora.sort((a, b) => {
    const vA = a[coluna];
    const vB = b[coluna];
    if (vA === null || vA === undefined) return 1;
    if (vB === null || vB === undefined) return -1;
    if (typeof vA === 'number' && typeof vB === 'number') return desc ? vB - vA : vA - vB;
    const sA = String(vA).toLowerCase();
    const sB = String(vB).toLowerCase();
    if (sA < sB) return desc ? 1 : -1;
    if (sA > sB) return desc ? -1 : 1;
    return 0;
  });
  return fora;
}

export function casaComTermo(linha: readonly unknown[], termo: string): boolean {
  for (const v of linha) {
    if (v === null || v === undefined) continue;
    if (String(v).toLowerCase().includes(termo)) return true;
  }
  return false;
}

/**
 * Onde o resultado **inteiro** de um visual paginável é guardado entre um pedido e
 * outro. Quem implementa é `backend/api/src/cache-visual.ts`; aqui só o contrato.
 *
 * **Por que este arquivo precisa saber disso.** Tabela e matriz calculam todas as
 * linhas e devolvem uma janela. Sem memória entre pedidos, clicar em "próxima"
 * recalcula as 33.462 linhas para serializar 200 — 2,9 s por clique, medido. Com
 * ela, o cálculo acontece uma vez e cada janela é um `slice`.
 *
 * É opcional em todo lugar de propósito: `backend/tools/paginas` e `backend/tools/paridade` chamam
 * `calculaPagina` uma vez por página e nada teriam a ganhar guardando resultado —
 * só pagariam a memória.
 */
export interface MemoDeCompletos {
  le(visualId: string): unknown | undefined;
  guarda(visualId: string, completo: unknown): void;
}

/**
 * O resultado inteiro de uma tabela: todas as linhas, já serializadas.
 *
 * `especie` não viaja na resposta — ela existe para que `janelaDe` recorte a forma
 * certa sem receber o tipo do visual por fora, que seria um segundo lugar por onde
 * tabela e matriz poderiam divergir.
 */
export interface TabelaCompleta {
  especie: 'tabela';
  colunas: {
    nome: string | null;
    tipo: TipoDeValor;
    chave: boolean;
    /** A entidade e a propriedade de origem da coluna — o alvo de um clique na linha. */
    tabela: string | null;
    coluna: string | null;
    /** Nível da hierarquia de datas (`Ano`, `Mês`) quando a coluna é um deles. */
    nivel: string | null;
    /**
     * Só presente em coluna de porcentagem — a medida tem `%` no `format` do catálogo
     * (ver `percentual.ts`). `casas` são as decimais que o próprio formato pede: a
     * `% Diferença` da Premiação é `0.00%` e sai com duas, a `ANO · VARIAÇÃO` é `0.0%`
     * e sai com uma.
     */
    percentual?: true;
    /**
     * As casas decimais do `format` da medida. Com `percentual`, as da porcentagem;
     * sozinha, as do número comum — `PRAZO MÉDIO (DIAS)` é `"0.0"` e sai com uma
     * (19/11/2026), onde antes o genérico da tela dava até duas.
     */
    casas?: number;
  }[];
  linhas: unknown[][];
  linhasTotais: number;
  filtros: string[];
}

export interface MatrizCompleta {
  especie: 'matriz';
  chavesDeLinha: unknown;
  chavesDeColuna: unknown;
  medidas: unknown;
  linhas: unknown[][];
  colunas: unknown[][];
  tiposDeLinha: TipoDeValor[];
  tiposDeColuna: TipoDeValor[];
  tiposDeMedida: TipoDeValor[];
  celulas: unknown[][][];
  linhasTotais: number;
  descartadas: unknown;
  filtros: string[];
}

/**
 * Tabela plana de chaves puras de UMA tabela, guardada só como índices (`Int32Array`)
 * apontando para `ev.dataset.rows(tabela)`.
 *
 * Não segura referência nenhuma a `Row`, `Dataset` ou `Evaluator` — quando o
 * `cacheDeCarga` despeja o dataset da worker, a memória é liberada pelo GC. E para
 * 104 mil linhas ocupa ~0,4 MB no `CacheDeVisual` (em vez de 104,4 MB em `unknown[][]`),
 * então cabe com folga no teto de 64 MB sem inflar o RSS.
 */
export interface TabelaIndexada {
  especie: 'tabela-indexada';
  tabela: string;
  linhasDaTabela: number;
  colunas: TabelaCompleta['colunas'];
  indices: Int32Array;
  linhasTotais: number;
  filtros: string[];
}

export type Completo = TabelaCompleta | TabelaIndexada | MatrizCompleta;

export interface VisualCalculado {
  id: string;
  tipo: string;
  posicao: VisualSpec['position'];
  /** O título do relatório (`VisualSpec.title`), quando o visual tem um. */
  titulo?: string;
  /** Um dos quatro tipos de conteúdo, ou `null` quando o visual não calcula. */
  conteudo: 'card' | 'tabela' | 'grafico' | 'matriz' | null;
  /** Por que não calcula, quando `conteudo` é `null`. */
  semCalculo?: string;
  /**
   * Colunas fora da carga por decisão que este visual precisa, como `'T'[c]`.
   *
   * Presente só nos visuais sob demanda. É o que a tela usa para desenhar "abrir" em
   * vez de "erro", e o que diz ao pedido seguinte o que carregar.
   */
  sobDemanda?: string[];
  /** Presente só nas segmentações. Ver `Segmentacao`. */
  segmentacao?: Segmentacao;
  /**
   * Uma ressalva de leitura, para a tela escrever no cabeçalho do visual.
   *
   * Hoje só o horizonte de previsão a usa (`NOTA_HORIZONTE`): aquele visual ignora
   * o mês do seletor, e quem olha precisa saber disso ao comparar com os vizinhos.
   */
  nota?: string;
  /**
   * Por que este pedido não calcula o visual, quando o dado dele não está no caminho por
   * onde o pedido saiu — hoje, a agenda completa fora do snapshot (passo 3b,
   * docs/DECISAO-AO-VIVO.md). Não é erro nem "sem dados": a tela escreve o motivo, e o
   * número volta pelo caminho que tem o dado (o ao vivo).
   */
  indisponivel?: string;
  erro?: string;
  dados?: unknown;
  /**
   * Quanto este visual custou, em ms.
   *
   * **Existe porque a página inteira em milissegundos não diz onde gastar esforço.**
   * `agendamento-field` levava 104 minutos e a suspeita apontava para o carregamento;
   * eram 90% de uma coluna calculada (ACHADOS #46). Cada rodada de suspeita custava
   * uma hora de relógio. Um número por visual troca a suspeita por uma lista ordenada.
   */
  ms: number;
}

export interface PaginaCalculada {
  id: string;
  nome: string;
  tamanho: DashboardSpec['size'];
  /** ISO da materialização mais antiga entre as tabelas usadas. */
  dadoDe: string | null;
  visuais: VisualCalculado[];
  resumo: { calculados: number; falharam: number; semCalculo: number };
  ms: number;
}

/** Tipos de visual que não produzem número — medidos na base, não deduzidos. */
const SEM_CALCULO: Record<string, string> = {
  image: 'imagem',
  textbox: 'caixa de texto',
  shape: 'forma',
  slicer: 'segmentação de dados',
  advancedSlicerVisual: 'segmentação de dados',
  actionButton: 'botão',
  basicShape: 'forma',
};

/** Os dois tipos de segmentação que o relatório usa. */
const SEGMENTACOES = new Set(['slicer', 'advancedSlicerVisual']);

/**
 * A coluna que uma segmentação recorta — ou o motivo de ela não recortar nada.
 *
 * **Dois formatos filtram.** `kind: 'column'` é o caso direto. `kind:
 * 'hierarchy_level'` é a segmentação de Ano/Mês/Dia sobre uma hierarquia de datas:
 * ela não filtra a coluna, filtra uma **projeção** dela, e por isso devolve o
 * `nivel` junto — é ele que faz `traduzFiltros` comparar `YEAR(data)` em vez de
 * `data`. Sem o nível o filtro não sai errado em silêncio: o guarda de espécie do
 * `filtro.ts` recusa comparar número com data e erra alto. O nível é o que torna a
 * segmentação **possível**.
 *
 * **Uma hierarquia com mais de um nível ativo não filtra.** Ela é um controle de
 * *drill* — Ano → Mês → Dia — e a escolha do usuário ali não é um conjunto de
 * valores de um nível, é um caminho. Tratá-la como se fosse o primeiro nível
 * aplicaria um filtro que o usuário não pediu.
 */
/** Uma coluna que uma página sabe recortar. */
export interface ColunaQueRecorta {
  tabela: string;
  coluna: string;
}

/**
 * As colunas que esta página oferece como filtro, sem repetição.
 *
 * Serve para a tela LEVAR o filtro de uma aba para a outra (pedido da operação de
 * 01/12/2026, item 15): ela só leva o que o destino também recorta.
 *
 * **Quem não entra, e por quê.** Segmentação de hierarquia de data (`niveis`) e
 * segmentação que não filtra (`naoFiltra`) ficam de fora. Um filtro levado tem de
 * aparecer no destino como controle que a pessoa vê e desfaz; filtro que chega e não
 * tem onde ser desfeito é número mudando sem explicação — exatamente o que a tela
 * existe para não fazer.
 *
 * Lê só a spec, que o servidor já tem em memória: sem disco e sem cálculo.
 */
export function colunasQueRecortam(dash: DashboardSpec): ColunaQueRecorta[] {
  const vistas = new Set<string>();
  const colunas: ColunaQueRecorta[] = [];
  for (const visual of dash.visuals ?? []) {
    const seg = segmentacaoDe(visual);
    if (!seg || seg.naoFiltra || seg.niveis) continue;
    const chave = `${seg.tabela}\u0000${seg.coluna}`;
    if (vistas.has(chave)) continue;
    vistas.add(chave);
    colunas.push({ tabela: seg.tabela, coluna: seg.coluna });
  }
  return colunas;
}

export function segmentacaoDe(v: VisualSpec): Segmentacao | undefined {
  if (!SEGMENTACOES.has(v.type)) return undefined;

  const campos = (v.fields ?? []).filter((c) => c.role === 'Values');
  if (campos.length === 0) return undefined;

  const primeiro = campos[0]!;
  if (!primeiro.entity || !primeiro.property) return undefined;

  const base = {
    tabela: primeiro.entity,
    coluna: primeiro.property,
    rotulo: primeiro.name ?? primeiro.property,
  };

  if (campos.some((c) => c.kind === 'hierarchy_level')) {
    // `active !== false` — a mesma regra de `campoAtivo` do widget-engine. `null`
    // conta como ativo e é distinto de `true`: o PBIP não declara estado em poço de
    // um campo só (ACHADOS #32). Duplicar a regra com `=== true` faria esta função
    // discordar do agrupamento sobre a mesma spec.
    const ativos = campos.filter((c) => c.active !== false);

    if (ativos.length !== 1) {
      return {
        ...base,
        hierarquia: true,
        niveis: ativos.map((c) => c.level ?? '?'),
        naoFiltra:
          `segmentação de hierarquia com ${ativos.length} níveis ativos ` +
          `(${ativos.map((c) => c.level ?? '?').join('/')}). Ela é um controle de drill, ` +
          `e a escolha ali é um caminho, não um conjunto de valores de um nível — ` +
          `filtrar pelo primeiro aplicaria um filtro que ninguém pediu.`,
      };
    }

    const nivel = ativos[0]!.level;
    if (!nivel) {
      return { ...base, hierarquia: true, naoFiltra: 'nível de hierarquia sem nome do nível na spec.' };
    }
    return {
      ...base,
      hierarquia: true,
      coluna: ativos[0]!.property ?? base.coluna,
      nivel,
      rotulo: ativos[0]!.name ?? base.rotulo,
    };
  }

  // Um `kind` novo do Power BI cai aqui. Desabilitar dizendo o nome é melhor que
  // presumir que se comporta como coluna: presumir é o caminho do zero calado.
  if (primeiro.kind !== 'column') {
    return { ...base, naoFiltra: `segmentação com kind '${primeiro.kind}', que a tela não sabe filtrar.` };
  }

  return base;
}

/**
 * O visual `v` indisponível neste pedido, com o motivo (`VisualCalculado.indisponivel`) — ou
 * `null` quando ele não calcula número de todo jeito (seletor, imagem, texto): esses saem
 * como sempre.
 */
export function visualIndisponivel(v: VisualSpec, motivo: string): VisualCalculado | null {
  const conteudo = conteudoDe(v.type);
  if (conteudo === null) return null;
  return {
    id: v.id,
    tipo: v.type,
    posicao: v.position,
    ...(v.title ? { titulo: v.title } : {}),
    conteudo,
    indisponivel: motivo,
    ms: 0,
  };
}

function conteudoDe(tipo: string): VisualCalculado['conteudo'] {
  if (tipo === 'card' || tipo === 'multiRowCard') return 'card';
  if (tipo === 'tableEx' || tipo === 'table') return 'tabela';
  if (tipo === 'pivotTable' || tipo === 'matrix') return 'matriz';
  if (TIPOS_DE_GRAFICO.includes(tipo)) return 'grafico';
  return null;
}

/**
 * Chamado ao fim de cada visual, se quem chamou quiser acompanhar.
 *
 * **Existe porque uma página pode levar 40 minutos.** Sem isto, `npm run paginas`
 * fica meia hora sem escrever nada e a única saída aparece no fim — então descobrir
 * qual visual é o caro custa a execução inteira, e interromper para investigar joga
 * fora tudo o que já foi calculado. Com isto, o visual caro se denuncia enquanto ainda
 * está rodando o seguinte.
 */
export type AoTerminarVisual = (v: VisualCalculado, indice: number, total: number) => void;

/**
 * Uma página do relatório, calculada.
 *
 * O `memo` é o único parâmetro que muda o **custo** sem mudar o resultado: com ele,
 * tabela e matriz calculadas uma vez servem todas as janelas seguintes por `slice`.
 * Quem chama uma vez por página (`backend/tools/paginas`, `backend/tools/paridade`) não passa nada e
 * não paga nada; quem serve cliques (`backend/api/src/servidor.ts`) passa.
 */
const JANELA_PADRAO: Janela = { de: 0, linhas: LINHAS_PADRAO };

export function calculaPagina(
  dash: DashboardSpec,
  ev: Evaluator,
  janela: Janela = JANELA_PADRAO,
  aoTerminar?: AoTerminarVisual,
  memo?: MemoDeCompletos,
  /** As colunas cujo filtro nasceu de clique. Ver `filtrosDoVisual`. */
  clicados: readonly { tabela: string; coluna: string }[] = [],
): PaginaCalculada {
  const inicio = Date.now();
  const visuais: VisualCalculado[] = [];
  const total = (dash.visuals ?? []).length;
  let calculados = 0;
  let falharam = 0;
  let semCalculo = 0;

  for (const v of dash.visuals ?? []) {
    const conteudo = conteudoDe(v.type);
    const tVisual = Date.now();
    const base: VisualCalculado = {
      id: v.id,
      tipo: v.type,
      posicao: v.position,
      ...(v.title ? { titulo: v.title } : {}),
      conteudo,
      ms: 0,
    };

    if (conteudo === null) {
      semCalculo++;
      const seg = segmentacaoDe(v);
      const feito: VisualCalculado = {
        ...base,
        semCalculo: SEM_CALCULO[v.type] ?? `tipo '${v.type}' não calcula`,
        ...(seg ? { segmentacao: seg } : {}),
      };
      visuais.push(feito);
      aoTerminar?.(feito, visuais.length, total);
      continue;
    }

    // Visual que amarra coluna deixada fora da carga por decisão não é falha: é um
    // visual **sob demanda**. Ver `backend/specs/_catalog/projecao.yaml`.
    //
    // A checagem vem antes do cálculo, e não depois do erro, por um motivo: depois do
    // erro seria adivinhação — a mensagem viria de dentro do avaliador, misturada com
    // erros de verdade. Aqui a página sabe, antes de tentar, que a coluna não está.
    const faltando = colunasSobDemanda(v, ev);
    if (faltando.length > 0) {
      semCalculo++;
      const feito = {
        ...base,
        conteudo: null,
        semCalculo: `sob demanda: ${faltando.join(', ')}`,
        sobDemanda: faltando,
      };
      visuais.push(feito);
      aoTerminar?.(feito, visuais.length, total);
      continue;
    }

    try {
      // Cada visual vê os filtros da página MENOS os campos que ele próprio desenha e
      // que vieram de clique — ver `filtrosDoVisual`. Sem clique, é o mesmo `dash`.
      const filtrosAqui = filtrosDoVisual(dash.filters ?? [], v, clicados, dash.id);
      const dashAqui =
        filtrosAqui === dash.filters ? dash : { ...dash, filters: [...filtrosAqui] };
      // A tela escreve isto no cabeçalho: um visual que desobedece o seletor em
      // silêncio é pior que um visual vazio. Ver `semDataDaTela`.
      if (ignoraDataDaTela(dash.id, v.id)) base.nota = NOTA_HORIZONTE;
      base.dados = dadosDo(conteudo, dashAqui, v, ev, janela, memo);
      calculados++;
    } catch (err) {
      falharam++;
      // A mensagem inteira, não um resumo: as das engines dizem o que fazer, e
      // encurtá-las aqui jogaria fora a parte útil.
      base.erro = err instanceof Error ? err.message : String(err);
    }
    // Também no caminho do erro: um visual que falha depois de 20 minutos é uma
    // informação diferente de um que falha na hora.
    base.ms = Date.now() - tVisual;
    visuais.push(base);
    aoTerminar?.(base, visuais.length, total);
  }

  return {
    id: dash.id,
    nome: dash.name,
    tamanho: dash.size,
    dadoDe: null,
    visuais,
    resumo: { calculados, falharam, semCalculo },
    ms: Date.now() - inicio,
  };
}

/**
 * AUTO-EXCLUSÃO: o visual que MOSTRA um campo é calculado sem o filtro daquele campo.
 *
 * **O que ela conserta.** Sem isto, clicar em SÃO LEOPOLDO no gráfico de cidades
 * deixa uma barra só — e some justamente a comparação que motivou o clique. Medido em
 * 28/08/2026 na VISÃO GERAL: o gráfico "TOTAL por CIDADE" caía de 6 categorias para 1.
 * O visual clicado tem de DESTACAR, não colapsar.
 *
 * **Só o que veio de CLIQUE se auto-exclui**, e essa distinção é o coração da função.
 * Um seletor filtra tudo, inclusive o visual que desenha aquela coluna — é assim no
 * Power BI e é o que a pessoa espera do controle que ela mesma abriu. Se a regra fosse
 * "todo filtro da tela se auto-exclui", o gráfico por Data Ano passaria a ignorar o
 * seletor de período e mostraria a base inteira — mais lento e simplesmente errado.
 * Por isso a lista `clicados` viaja em parâmetro próprio (`?clicado=`), separada dos
 * `?filtro=`.
 *
 * **"Mostra" quer dizer campo não-medida**: eixo, série, linha ou coluna de matriz. Uma
 * medida sobre a coluna não conta — `COUNT(cidade)` não desenha cidade nenhuma, e
 * excluir o filtro ali daria um número do universo inteiro num card que se diz filtrado.
 *
 * **Custo zero sem clique**: com `clicados` vazio a função devolve a mesma referência de
 * filtros que entrou, e nenhum visual paga nada.
 */
function filtrosDoVisual(
  filtros: readonly FiltroSpec[],
  v: VisualSpec,
  clicados: readonly { tabela: string; coluna: string }[],
  pagina: string,
): readonly FiltroSpec[] {
  return semAutoExcluidos(semDataDaTela(filtros, v, pagina), v, clicados);
}

/**
 * HORIZONTE DE PREVISÃO: o visual que mostra previsão sai do recorte de MÊS da tela.
 *
 * **Por que isto não é a auto-exclusão de novo.** A auto-exclusão é sobre o campo que
 * o visual DESENHA, e vale só para clique. Aqui é sobre a grandeza: previsão é uma
 * janela que anda todo dia, e mês é uma caixa com borda no dia 30 ou 31. Em 28/09 a
 * previsão de 01/10 a 13/10 já existe; qualquer filtro de "setembro" a joga fora, e
 * a matriz encolhe até esvaziar na virada — exatamente o defeito do ACHADOS #103,
 * que trocar o mês fechado pelo corrente apenas adiou por um mês.
 *
 * **Só a coluna de data que a PÁGINA trava sai, e só se veio da tela.** O visual
 * continua obedecendo os filtros da spec do relatório (é desenho do relatório, não
 * escolha de quem explora) e qualquer outro recorte da tela. Ver
 * `HORIZONTE_DE_PREVISAO` em `filtros-padrao.ts` para a lista, que é fechada de
 * propósito.
 */
function semDataDaTela(
  filtros: readonly FiltroSpec[],
  v: VisualSpec,
  pagina: string,
): readonly FiltroSpec[] {
  if (!ignoraDataDaTela(pagina, v.id)) return filtros;
  const data = dataDaPagina(pagina);
  if (!data) return filtros;
  return filtros.filter(
    (f) => f.type !== TIPO_DE_TELA || f.entity !== data.tabela || f.property !== data.coluna,
  );
}

/**
 * Os únicos papéis que "colapsam" quando filtrados sem exclusão: eixo/série de
 * gráfico (`grafico.ts`: `PAPEIS_DE_CHAVE`) e linha/coluna de matriz (`matriz.ts`).
 * `Values` fica de fora de propósito — é o papel de TODA coluna de uma tabela plana
 * (`tableEx`), inclusive a chave (N°PROTOCOLO). Uma tabela não desenha "TÉCNICO 1"
 * como dimensão que colapsaria a um grupo só: ela lista um registro por linha, e
 * filtrar por TÉCNICO 1 é encolher a lista, não apagar uma comparação.
 *
 * **O defeito que isto corrige, medido em 09/09/2026 na VISÃO GERAL.** Clicar numa
 * barra do ranking "TOTAL por INSTALADOR REFERÊNCIA" (campo TÉCNICO 1) filtrava os
 * KPIs e os outros gráficos certo, mas a tabela "PROTOCOLO · DATA CRIADO · ..."
 * continuava com as 94.166 linhas de sempre — porque TÉCNICO 1 também é um dos 23
 * campos `Values` que a tabela lista, e o código anterior tratava "aparece nos
 * campos do visual" como sinônimo de "é o eixo que este visual desenharia", quando o
 * próprio comentário desta função já dizia a intenção certa ("eixo, série, linha ou
 * coluna de matriz") — só o `kind !== 'measure'` da checagem não bastava para
 * cumpri-la, porque toda coluna de tabela também tem `kind: 'column'`.
 */
const PAPEIS_DE_AGRUPAMENTO = new Set(['Category', 'Series', 'Rows', 'Columns']);

function semAutoExcluidos(
  filtros: readonly FiltroSpec[],
  v: VisualSpec,
  clicados: readonly { tabela: string; coluna: string }[],
): readonly FiltroSpec[] {
  if (clicados.length === 0) return filtros;

  const mostrados = new Set<string>();
  for (const c of v.fields ?? []) {
    if (!PAPEIS_DE_AGRUPAMENTO.has(c.role) || !c.entity || !c.property) continue;
    mostrados.add(`${c.entity}
${c.property}`);
  }
  if (mostrados.size === 0) return filtros;

  const excluir = new Set(
    clicados
      .filter((c) => mostrados.has(`${c.tabela}
${c.coluna}`))
      .map((c) => `${c.tabela}
${c.coluna}`),
  );
  if (excluir.size === 0) return filtros;

  // SÓ O FILTRO VINDO DA TELA sai. Um filtro da spec do relatório sobre a mesma coluna
  // é desenho do relatório, não escolha de quem está explorando — no Power BI o filtro
  // de página recorta o visual inclusive quando ele desenha aquele campo. Descartá-lo
  // aqui mostraria, num único visual, um universo maior do que o da página inteira.
  // `TIPO_DE_TELA` é o marcador que `filtro-url.ts` já carimba em tudo que veio de `?filtro=`.
  return filtros.filter(
    (f) => f.type !== TIPO_DE_TELA || !excluir.has(`${f.entity ?? ''}
${f.property ?? ''}`),
  );
}

/**
 * As colunas sob demanda que este visual amarra — vazio no caso normal.
 *
 * Só campo de visual e filtro de visual: se uma **medida** dependesse de coluna
 * omitida, o certo seria errar alto, e o avaliador já faz isso. Sob demanda é uma
 * decisão sobre o que a tela mostra, não sobre o que a conta pode ignorar.
 */
function colunasSobDemanda(v: VisualSpec, ev: Evaluator): string[] {
  const fora: string[] = [];
  const olha = (entity: string | null, property: string | null): void => {
    if (!entity || !property) return;
    if (ev.dataset.omitida(entity, property)) {
      const rotulo = `'${entity}'[${property}]`;
      if (!fora.includes(rotulo)) fora.push(rotulo);
    }
  };
  for (const c of v.fields ?? []) if (c.kind !== 'measure') olha(c.entity, c.property);
  for (const f of v.filters ?? []) olha(f.entity, f.property);
  return fora;
}

/**
 * Os dados de um visual, na janela pedida.
 *
 * Card e gráfico não têm janela e são calculados direto. Tabela e matriz passam pelo
 * `memo`: o resultado inteiro é calculado **uma vez** e cada janela sai de um `slice`
 * dele. Sem `memo` o comportamento é o de antes — calcula inteiro, recorta, descarta.
 */
function dadosDo(
  conteudo: NonNullable<VisualCalculado['conteudo']>,
  dash: DashboardSpec,
  v: VisualSpec,
  ev: Evaluator,
  janela: Janela,
  memo?: MemoDeCompletos,
): unknown {
  if (conteudo === 'tabela' || conteudo === 'matriz') {
    const guardado = memo?.le(v.id) as Completo | undefined;
    // A espécie é conferida, e não suposta: uma spec editada entre dois pedidos pode
    // trocar o tipo do visual com o mesmo id, e recortar uma matriz como tabela
    // devolveria uma tabela vazia sem erro nenhum — número plausível e errado.
    const reaproveitavel =
      conteudo === 'tabela'
        ? guardado?.especie === 'tabela' ||
          (guardado?.especie === 'tabela-indexada' &&
            ev.dataset.hasTable(guardado.tabela) &&
            ev.dataset.rows(guardado.tabela).length === guardado.linhasDaTabela)
        : guardado?.especie === 'matriz';
    const completo: Completo = reaproveitavel
      ? guardado!
      : conteudo === 'tabela'
        ? (tabelaIndexada(dash, v, ev) ?? tabelaCompleta(dash, v, ev))
        : matrizCompleta(dash, v, ev);
    if (completo !== guardado) memo?.guarda(v.id, completo);
    return janelaDe(completo, janela, ev);
  }

  if (conteudo === 'card') {
    const r = calculaCard(dash, v, ev);
    // QA D-12: o card de porcentagem sai marcado, com as casas do próprio formato. Até
    // 16/11/2026 a tela decidia pelo RÓTULO (nome com `%`), e `MÉDIA GERAL` — que é
    // `REINCIDÊNCIA[Porcentagem]`, formato `0.00%` — aparecia como `0,064`.
    const formato =
      r.origem.kind === 'measure' ? (ev.model.measure(r.origem.measure)?.format ?? null) : null;
    const casas = casasDoPercentual(formato);
    // Número comum com formato declarado (`"0.0"`): as casas vão junto, sem `percentual`.
    const casasDoValor = casas === null ? casasDoNumero(formato) : null;
    return {
      nome: r.nome,
      valor: serializa(r.valor),
      tipoDoValor: tipoDe(r.valor),
      origem: r.origem,
      filtros: r.filtros,
      ...(casas !== null ? { percentual: true as const, casas } : {}),
      ...(casasDoValor !== null ? { casas: casasDoValor } : {}),
    };
  }

  const r = calculaGrafico(dash, v, ev);
  return {
    tipo: r.tipo,
    chaves: r.chaves,
    series: r.series,
    tiposDeSerie: r.series.map((_, i) => tipoDaColuna(r.pontos.map((p) => p.valores[i]!))),
    // As casas que o `format` da medida pede, série a série (`null` = a tela decide).
    casasDasSeries: r.series.map((s) => s.casas),
    tiposDeChave: r.chaves.map((_, i) => tipoDaColuna(r.pontos.map((p) => p.categoria[i]!))),
    pontos: r.pontos.map((p) => ({
      categoria: p.categoria.map(serializa),
      valores: p.valores.map(serializa),
    })),
    filtros: r.filtros,
  };
}

/**
 * A tabela inteira, serializada.
 *
 * **Serializar tudo é trabalho novo, e é o trabalho certo.** Antes, só a janela
 * passava por `serializa` — mas o `tipoDaColuna` de cada coluna já varria todas as
 * linhas, então a varredura completa sempre esteve aqui. O que muda é o `map` sobre
 * o resultado inteiro, uma vez, em troca de todas as janelas seguintes saírem de um
 * `slice`. Guardar a forma crua da engine em vez desta seria pior: lá cada célula é
 * um objeto `{valor, chave}`, e são duas células por valor útil.
 */
function tabelaIndexada(dash: DashboardSpec, v: VisualSpec, ev: Evaluator): TabelaIndexada | null {
  const r = calculaTabelaIndexada(dash, v, ev);
  if (r === null) return null;
  return {
    especie: 'tabela-indexada',
    tabela: r.tabela,
    linhasDaTabela: r.linhasDaTabela,
    colunas: r.colunas.map((nome, i) => ({
      nome,
      tipo: tipoDe(r.primeirosValores[i]!),
      chave: true,
      tabela: r.origemDasColunas[i]?.tabela ?? null,
      coluna: r.origemDasColunas[i]?.coluna ?? null,
      nivel: r.origemDasColunas[i]?.nivel ?? null,
    })),
    indices: r.indices,
    linhasTotais: r.indices.length,
    filtros: r.filtros,
  };
}

function tipoDaColunaNaTabela(
  linhas: readonly { valor: DaxValue }[][],
  indiceColuna: number,
): TipoDeValor {
  for (let i = 0; i < linhas.length; i++) {
    const t = tipoDe(linhas[i]![indiceColuna]!.valor);
    if (t !== null) return t;
  }
  return null;
}

function tabelaCompleta(dash: DashboardSpec, v: VisualSpec, ev: Evaluator): TabelaCompleta {
  const r = calculaTabela(dash, v, ev);
  return {
    especie: 'tabela',
    colunas: r.colunas.map((nome, i) => ({
      nome,
      tipo: tipoDaColunaNaTabela(r.linhas, i),
      chave: r.linhas[0]?.[i]?.chave ?? true,
      tabela: r.origemDasColunas[i]?.tabela ?? null,
      coluna: r.origemDasColunas[i]?.coluna ?? null,
      nivel: r.origemDasColunas[i]?.nivel ?? null,
      ...(r.percentuais[i] !== null && r.percentuais[i] !== undefined
        ? { percentual: true as const, casas: r.percentuais[i]! }
        : r.casas[i] !== null && r.casas[i] !== undefined
          ? { casas: r.casas[i]! }
          : {}),
    })),
    linhas: r.linhas.map((l) => l.map((c) => serializa(c.valor))),
    linhasTotais: r.linhas.length,
    filtros: r.filtros,
  };
}

function matrizCompleta(dash: DashboardSpec, v: VisualSpec, ev: Evaluator): MatrizCompleta {
  const r = calculaMatriz(dash, v, ev);
  return {
    especie: 'matriz',
    chavesDeLinha: r.chavesDeLinha,
    chavesDeColuna: r.chavesDeColuna,
    medidas: r.medidas,
    linhas: r.linhas.map((l) => l.valores.map(serializa)),
    colunas: r.colunas.map((c) => c.valores.map(serializa)),
    tiposDeLinha: r.chavesDeLinha.map((_, i) => tipoDaColuna(r.linhas.map((l) => l.valores[i]!))),
    tiposDeColuna: r.chavesDeColuna.map((_, i) => tipoDaColuna(r.colunas.map((c) => c.valores[i]!))),
    // O tipo de cada medida, varrendo as células dela. Sem isto a tela teria de
    // adivinhar pelo formato do valor — e adivinhar é justamente o que o tipo
    // explícito existe para evitar (uma medida de data viraria texto).
    tiposDeMedida: r.medidas.map((_, m) =>
      tipoDaColuna(r.celulas.flatMap((linha) => linha.map((celula) => celula[m]!))),
    ),
    celulas: r.celulas.map((linha) => linha.map((celula) => celula.map(serializa))),
    linhasTotais: r.linhas.length,
    descartadas: r.descartadas,
    filtros: r.filtros,
  };
}

/**
 * A janela recortada de um resultado inteiro — com a busca aplicada ANTES do recorte.
 *
 * `especie` fica de fora do que sai daqui: ela é de dentro do cache, e a tela nunca a
 * viu. Os demais campos saem idênticos ao que a resposta sempre teve — este recorte
 * não é um formato novo, é o mesmo `slice` que estava embutido no cálculo.
 *
 * **A ordem importa e é o ponto inteiro da busca no servidor:** filtrar e DEPOIS
 * cortar é procurar na tabela; cortar e depois filtrar é o que a tela fazia sozinha, e
 * é procurar na página. Com 200 linhas por janela e 95.157 linhas em `PROTOCOLOS
 * GERAL`, a segunda ordem obriga a acertar a janela antes de poder buscar.
 *
 * **`linhasTotais` passa a contar o resultado da busca**, porque é dele que o
 * paginador tira quantas janelas existem — se continuasse sendo o total bruto, uma
 * busca de 3 linhas anunciaria 476 páginas vazias. O total bruto continua disponível
 * em `totalSemBusca`, que é o que deixa a tela dizer "3 de 95.157".
 *
 * **A MATRIZ IGNORA O TERMO, de propósito.** Ela não tem campo de busca na tela, e as
 * `celulas` são indexadas pela posição da linha: filtrar `linhas` sem reindexar
 * `celulas` desalinharia as duas e cada número apareceria na linha errada — a classe
 * de erro que este projeto não pode cometer. Se um dia a matriz ganhar busca, os dois
 * arrays têm de ser recortados pelos MESMOS índices, num passo só.
 */
function comparaValoresSerializados(vA: unknown, vB: unknown, desc: boolean): number {
  const aNulo = vA === null || vA === undefined;
  const bNulo = vB === null || vB === undefined;
  if (aNulo) return bNulo ? 0 : 1;
  if (bNulo) return -1;
  if (typeof vA === 'number' && typeof vB === 'number') return desc ? vB - vA : vA - vB;
  const sA = String(vA).toLowerCase();
  const sB = String(vB).toLowerCase();
  if (sA < sB) return desc ? 1 : -1;
  if (sA > sB) return desc ? -1 : 1;
  return 0;
}

function janelaDeTabelaIndexada(
  completo: TabelaIndexada,
  janela: Janela,
  ev: Evaluator,
): unknown {
  if (janela.ordem && (janela.ordem.coluna < 0 || janela.ordem.coluna >= completo.colunas.length)) {
    throw new Error(
      `?ordem= pede a coluna ${janela.ordem.coluna}, e esta tabela tem ${completo.colunas.length}.`,
    );
  }

  const rows = ev.dataset.rows(completo.tabela);
  const molde = rows.length > 0 && indiceDaLinha(rows[0]!) >= 0 ? Object.getPrototypeOf(rows[0]!) : null;
  const leitores: ((row: Row) => DaxValue)[] = completo.colunas.map((col) => {
    const lerBase = ev.leitorDeColuna(col.tabela!, col.coluna!);
    if (!col.nivel) return lerBase;
    const chave = { tabela: col.tabela!, coluna: col.coluna!, nivel: col.nivel, nome: col.nome };
    return (row: Row) => projetaNivel(chave, lerBase(row), `tabela-indexada/${completo.tabela}`);
  });

  const termo = janela.termo;
  let selecionados: Int32Array = completo.indices;

  if (termo) {
    // Pré-testa o termo UMA vez por valor distinto do dicionário em cada coluna física
    // colunar (ex.: 28 cidades, 159 planos), em vez de chamar `toLowerCase().includes()`
    // em 2,4 milhões de células.
    const dics = completo.colunas.map((col) => {
      if (col.nivel || molde === null) return null;
      const dic = dicionarioDaColuna(rows[0]!, normaliza(col.coluna!));
      if (!dic) return null;
      const casa = new Uint8Array(dic.valores.length);
      for (let i = 0; i < dic.valores.length; i++) {
        const s = serializa(dic.valores[i]!);
        if (s !== null && s !== undefined && String(s).toLowerCase().includes(termo)) {
          casa[i] = 1;
        }
      }
      return { ids: dic.ids, casa };
    });

    const achados: number[] = [];
    const nCol = completo.colunas.length;
    for (let k = 0; k < selecionados.length; k++) {
      const idx = selecionados[k]!;
      const row = rows[idx]!;
      const noMolde = molde !== null && Object.getPrototypeOf(row) === molde;
      const posDic = noMolde ? indiceDaLinha(row) : -1;
      let bateu = false;
      for (let c = 0; c < nCol; c++) {
        const d = dics[c];
        if (noMolde && d !== null) {
          if (d.casa[d.ids[posDic]!] === 1) {
            bateu = true;
            break;
          }
        } else {
          const s = serializa(leitores[c]!(row));
          if (s !== null && s !== undefined && String(s).toLowerCase().includes(termo)) {
            bateu = true;
            break;
          }
        }
      }
      if (bateu) achados.push(idx);
    }
    selecionados = Int32Array.from(achados);
  }

  let ordenados: Int32Array = selecionados;
  if (janela.ordem && selecionados.length > 1) {
    const colIdx = janela.ordem.coluna;
    const desc = janela.ordem.desc;
    const col = completo.colunas[colIdx]!;
    const ler = leitores[colIdx]!;
    const copia = selecionados.slice();

    const dic = !col.nivel && molde !== null ? dicionarioDaColuna(rows[0]!, normaliza(col.coluna!)) : null;
    let todosNoMolde = dic !== null;
    if (todosNoMolde) {
      for (let k = 0; k < copia.length; k++) {
        if (Object.getPrototypeOf(rows[copia[k]!]!) !== molde) {
          todosNoMolde = false;
          break;
        }
      }
    }

    if (todosNoMolde && dic !== null) {
      const nDic = dic.valores.length;
      const ser = new Array<unknown>(nDic);
      const ordemIds = new Array<number>(nDic);
      for (let i = 0; i < nDic; i++) {
        ser[i] = serializa(dic.valores[i]!);
        ordemIds[i] = i;
      }
      ordemIds.sort((a, b) => comparaValoresSerializados(ser[a], ser[b], desc));
      // Empates recebem o MESMO rank para que o TimSort estável preserve a ordem original.
      const rankPorId = new Int32Array(nDic);
      let rank = 0;
      for (let i = 0; i < nDic; i++) {
        if (i > 0 && comparaValoresSerializados(ser[ordemIds[i - 1]!], ser[ordemIds[i]!], desc) !== 0) {
          rank++;
        }
        rankPorId[ordemIds[i]!] = rank;
      }
      const ids = dic.ids;
      copia.sort((a, b) => rankPorId[ids[indiceDaLinha(rows[a]!)]!]! - rankPorId[ids[indiceDaLinha(rows[b]!)]!]!);
    } else {
      const cacheVal = new Map<number, unknown>();
      const valDe = (idx: number): unknown => {
        let v = cacheVal.get(idx);
        if (v === undefined && !cacheVal.has(idx)) {
          v = serializa(ler(rows[idx]!));
          cacheVal.set(idx, v);
        }
        return v;
      };
      copia.sort((a, b) => comparaValoresSerializados(valDe(a), valDe(b), desc));
    }
    ordenados = copia;
  }

  const ate = Math.min(janela.de + janela.linhas, ordenados.length);
  const inicio = Math.min(janela.de, ordenados.length);
  const linhasDaJanela: unknown[][] = new Array(Math.max(0, ate - inicio));
  const nCol = leitores.length;
  for (let k = inicio; k < ate; k++) {
    const row = rows[ordenados[k]!]!;
    const out = new Array<unknown>(nCol);
    for (let c = 0; c < nCol; c++) out[c] = serializa(leitores[c]!(row));
    linhasDaJanela[k - inicio] = out;
  }

  return {
    colunas: completo.colunas,
    linhas: linhasDaJanela,
    linhasTotais: ordenados.length,
    ...(termo ? { totalSemBusca: completo.linhasTotais } : {}),
    filtros: completo.filtros,
    de: janela.de,
  };
}

export function janelaDe(completo: Completo, janela: Janela, ev?: Evaluator): unknown {
  const ate = janela.de + janela.linhas;
  if (completo.especie === 'tabela-indexada') {
    if (!ev) {
      throw new Error('janelaDe: TabelaIndexada exige Evaluator para materializar a janela.');
    }
    return janelaDeTabelaIndexada(completo, janela, ev);
  }
  if (completo.especie === 'tabela') {
    const { especie: _, linhas, ...resto } = completo;
    const termo = janela.termo;
    const achadas = termo ? linhas.filter((l) => casaComTermo(l, termo)) : linhas;
    // A ordem vale sobre o resultado INTEIRO, e por isso vem antes do `slice` (D-17).
    //
    // Índice fora da tabela ERRA ALTO, em vez de ordenar por uma coluna que não existe:
    // o comparador compararia `undefined` com `undefined` em toda linha e devolveria
    // uma ordem que ninguém pediu, com cara de ordenada. O visual mostra o erro —
    // `calculaPagina` guarda a mensagem por visual —, que é o oposto de calar.
    if (janela.ordem && (janela.ordem.coluna < 0 || janela.ordem.coluna >= completo.colunas.length)) {
      throw new Error(
        `?ordem= pede a coluna ${janela.ordem.coluna}, e esta tabela tem ${completo.colunas.length}.`,
      );
    }
    const ordenadas = janela.ordem
      ? ordenaLinhas(achadas, janela.ordem.coluna, janela.ordem.desc)
      : achadas;
    return {
      ...resto,
      linhas: ordenadas.slice(janela.de, ate),
      linhasTotais: ordenadas.length,
      ...(termo ? { totalSemBusca: completo.linhasTotais } : {}),
      de: janela.de,
    };
  }
  const { especie: _, linhas, celulas, ...resto } = completo;
  return {
    ...resto,
    linhas: linhas.slice(janela.de, ate),
    celulas: celulas.slice(janela.de, ate),
    de: janela.de,
  };
}
