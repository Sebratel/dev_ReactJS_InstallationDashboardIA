// Quais segmentações a tela desenha, e em que forma. Usado pela barra de filtros e
// pela vizinhança (`useVizinhanca`), que pré-carrega um clique em cada uma — as duas
// têm de ver a MESMA lista, na mesma ordem.

import type { FiltroDaTela, Segmentacao, VisualCalculado } from '../services/dashboardService.ts';

export interface SegmentacoesDaTela {
  /** TIPO DE PROTOCOLO como fileira de chips, quando a página o segmenta. */
  chips: Segmentacao | null;
  /** As demais, como botão + diálogo, na ordem do relatório. */
  dropdowns: { id: string; spec: Segmentacao }[];
  /** Filtros aplicados que nenhuma segmentação desta tela mostra. */
  ocultos: FiltroDaTela[];
}

/**
 * TIPO DE PROTOCOLO vira fileira de chips, não dropdown — é o "TIPO DE SOLICITAÇÃO" do
 * BY, poucos valores e sempre visíveis (ver `SegmentacaoChips.tsx`). Casado por
 * tabela+coluna, não por página: é o mesmo padrão de `dataDaPagina`, não uma config nova.
 *
 * **LISTA FECHADA, de propósito — não é heurística.** Eleger "coluna que parece tipo"
 * ou "coluna com poucos valores" faria uma segmentação nova virar barra de chips sem
 * ninguém decidir isso, e uma coluna de 300 valores que encolhe num filtro viraria uma
 * fileira de 300 botões. Entrar aqui exige contar os valores distintos antes.
 *
 * **Pedido do Cerqueira, 01/12/2026:** "Botões interativos para seleção de tipos de
 * protocolos, sem necessidade de acesso ao menu suspenso". O componente já existia e
 * já era usado — o que faltava era a mesma coluna, nas OUTRAS tabelas que as outras
 * páginas segmentam. Toda página citada por ele JÁ TINHA o filtro; nenhuma ganhou
 * recorte novo aqui, só trocou o menu suspenso pela fileira de botões.
 *
 * Valores distintos em 01/12/2026 — MEDIDOS nos goldens (`profiledRows` de 1.457 a
 * 5.000 linhas), menos onde está escrito que é dedução:
 *
 *   PROTOCOLOS GERAL[TIPO DE PROTOCOLO]          8   medido  (o caso original)
 *   PROTOCOLOS[TIPO DE PROTOCOLO]                8   DEDUZIDO (Relatório do Mês)
 *   PROTOCOLOS PRODUTIVIDADE[TIPO DE PROTOCOLO]  11  medido  (Diário Instalação)
 *   REINCIDÊNCIA[protocol_type]                  10  medido  (Manutenção Inicial)
 *
 * `PROTOCOLOS` não tem golden — ela é `DISTINCT('PROTOCOLOS GERAL'[TIPO DE PROTOCOLO])`
 * (`_catalog/tables/protocolos.spec.yaml`), então os 8 saem da linha de cima por
 * definição, não de uma contagem. A diferença está escrita porque medição e dedução não
 * envelhecem igual: se um dia a dimensão ganhar filtro próprio, o número de cima
 * continua certo e este para de valer.
 *
 * **Cuidado ao varrer as specs por estas colunas:** a segmentação pode ser do tipo
 * `slicer` OU `advancedSlicerVisual` (as duas estão em `SEGMENTACOES`, em
 * `backend/api/src/calcula.ts`). Procurar só por `slicer` deixa de fora metade das
 * páginas. Isso custou DOIS erros no mesmo dia: primeiro a conclusão de que o Relatório
 * do Mês não segmentava tipo; depois, já sabendo do `advancedSlicerVisual`, um slicer
 * nativo duplicado na `visao-geral` — porque a conclusão sobre aquela página tinha sido
 * tirada com a varredura defeituosa e não foi refeita. Corrigir a ferramenta não corrige
 * o que já foi concluído com ela.
 *
 * A entrada de `PROTOCOLOS` ainda atende, de quebra, o pedido da Liathiele de
 * "segmentação/filtro por tipo de solicitação" no BACKLOG: aquela dimensão está
 * ligada às DUAS tabelas do gráfico (`BACKLOG INSTALAÇÃO` e `BACKLOG AGENDADO
 * FUTURO`, ver `_catalog/relationships.yaml`), então o filtro recorta as duas séries
 * de uma vez — o que uma coluna da tabela de fato não faria.
 */
const COLUNAS_EM_CHIPS: readonly { tabela: string; coluna: string }[] = [
  { tabela: 'PROTOCOLOS GERAL', coluna: 'TIPO DE PROTOCOLO' },
  { tabela: 'PROTOCOLOS', coluna: 'TIPO DE PROTOCOLO' },
  { tabela: 'PROTOCOLOS PRODUTIVIDADE', coluna: 'TIPO DE PROTOCOLO' },
  { tabela: 'REINCIDÊNCIA', coluna: 'protocol_type' },
];

const ehChipDeSolicitacao = (serie: { tabela: string; coluna: string }): boolean =>
  COLUNAS_EM_CHIPS.some(
    (alvo) => alvo.tabela === serie.tabela && alvo.coluna === serie.coluna,
  );

export function segmentacoesDaTela(
  /** As do layout (chegam antes) ou, sem elas, os visuais calculados. */
  visuais: readonly Pick<VisualCalculado, 'id' | 'segmentacao'>[],
  dataDaTela: { tabela: string; coluna: string } | null,
  filtros: readonly FiltroDaTela[],
): SegmentacoesDaTela {
  // A segmentação de hierarquia da coluna de data sai da lista: a árvore ocupa o
  // lugar dela. O motor marca aquela como `naoFiltra` ("controle de drill... a
  // escolha ali é um caminho, não um conjunto de valores de um nível"), então ela
  // desenhava um botão que dizia "todos" com a página filtrada em julho. Deixar os
  // dois seria oferecer dois controles para a mesma coluna, um deles morto.
  //
  // E hierarquia que NÃO é a data da página também sai: um menu dela lista datas soltas,
  // e escolher uma manda texto contra data — os cards caem em "não calculou" (PREMIAÇÃO,
  // 20/10/2026). Hierarquia só se filtra pela árvore; se ela aparecer sem árvore, o
  // defeito é a página faltar em `filtros-padrao.ts` (há teste para isso).
  const todas = visuais.filter(
    (visual) =>
      visual.segmentacao &&
      !visual.segmentacao.niveis &&
      !(
        dataDaTela !== null &&
        visual.segmentacao.tabela === dataDaTela.tabela &&
        visual.segmentacao.coluna === dataDaTela.coluna
      ),
  );
  // A barra desenha UMA fileira de chips. Se um dia duas colunas da lista caírem na
  // mesma página, a segunda continua como dropdown — excluir por `id`, e não por
  // "casa a lista", é o que impede o segundo filtro de sumir da tela sem virar nada.
  const visualDosChips = todas.find((visual) => ehChipDeSolicitacao(visual.segmentacao!)) ?? null;
  const chips = visualDosChips?.segmentacao ?? null;
  const dropdowns = todas
    .filter((visual) => visual.id !== visualDosChips?.id)
    .map((visual) => ({ id: visual.id, spec: visual.segmentacao! }));

  // FILTRO SEM SEGMENTAÇÃO NA TELA É RECORTE INVISÍVEL.
  //
  // Nem todo filtro nasce de um slicer: clicar num card ou numa barra faz filtragem
  // cruzada, e a URL pode trazer um filtro de coluna que esta página nem segmenta.
  // Esses não apareciam em lugar nenhum — os números mudavam, a causa não estava na
  // tela e a única saída era recarregar. É a diferença entre "o dashboard está com
  // número errado" e "há um recorte aplicado".
  //
  // Os que TÊM slicer ficam de fora de propósito: o botão já mostra a seleção e a
  // contagem, e repetir a mesma informação em dois lugares vira ruído. A árvore de data
  // cobre TODOS os níveis da sua coluna (Ano, Mês, Dia) de uma vez — por isso ela sai
  // por coluna, não por nível, senão o mês padrão apareceria também como pill ao lado
  // do controle que já o mostra.
  const comSlicer = new Set(
    todas.map(
      (visual) =>
        `${visual.segmentacao!.tabela}.${visual.segmentacao!.coluna}.${visual.segmentacao!.nivel ?? ''}`,
    ),
  );
  const ocultos = filtros.filter(
    (filtro) =>
      filtro.valores.length > 0 &&
      !comSlicer.has(`${filtro.tabela}.${filtro.coluna}.${filtro.nivel ?? ''}`) &&
      !(
        dataDaTela !== null &&
        filtro.tabela === dataDaTela.tabela &&
        filtro.coluna === dataDaTela.coluna
      ),
  );

  return { chips, dropdowns, ocultos };
}
