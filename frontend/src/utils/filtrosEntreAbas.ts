// O que acontece com os filtros quando se troca de aba.
//
// Pedido da Liathiele (planilha da operação, 01/12/2026, item 15 — "Navegação e Filtros
// de Todas as Abas"): «Ao aplicar filtros em uma aba, mudar para outra página e voltar,
// todos os filtros selecionados somem. Isso obriga a refazer a seleção toda vez durante
// o acompanhamento da operação, causando retrabalho e perda de agilidade.»
//
// **O que do pedido NÃO está aqui, e por quê.** O mesmo item termina com «Os filtros
// devem voltar ao padrão apenas quando o usuário atualizar a página do navegador
// (F5/Refresh) ou fechar a guia». Isso NÃO foi feito, e não por esquecimento: aqui o
// estado mora na URL (`useEstadoDaTela.ts`), então F5 mantém o filtro — é o que faz um
// link com recorte abrir recortado para quem recebe. Fazer F5 limpar significaria
// descartar os parâmetros na abertura, e aí mandar uma tela filtrada por WhatsApp
// deixaria de funcionar. Trocar uma coisa pela outra é decisão de quem usa, não minha.
//
// **Antes:** trocar de aba jogava fora tudo e aplicava o padrão da página nova. Quem
// estava olhando uma equipe na Visão Geral e ia ao Relatório do Mês tinha de escolher a
// equipe de novo, toda vez.
//
// A regra, em uma frase: **a aba nova herda os filtros que ela também sabe recortar, e
// o padrão dela vence onde os dois falam da mesma coluna.**
//
// **A DATA NÃO VIAJA, e isso é de propósito.** O recorte de período de toda página é uma
// segmentação de HIERARQUIA (Ano > Mês > Dia), e hierarquia não entra na lista de colunas
// que a API manda (`colunasQueRecortam`, em `calcula.ts`). Logo o padrão de data de cada
// página continua exatamente como estava — que é o que a paridade com o Power BI exige:
// `agendamento-field` abre no mês corrente porque a matriz de previsão fica vazia em mês
// fechado (`filtros-padrao.ts`), e herdar agosto de outra aba traria de volta o
// `0 × 0 · 26 posição(ões) vazia(s) podada(s)`. O que viaja é equipe, tipo de protocolo,
// status — os recortes que a operação repete a cada troca de aba.
//
// Os três cuidados, que são o motivo de isto ser uma função e não um `...spread`:
//
//  1. **Só entra coluna que o destino oferece.** A lista vem da API (`colunas` de
//     `/api/dashboards`). Não é por medo de filtro invisível — a barra já desenha como
//     pill removível todo filtro ativo sem controle (`segmentacoesDaTela.ts` →
//     `ocultos` → `ActiveFilterPill`). É por outro motivo: herdado de verdade é o que
//     o destino sabe recortar. Uma coluna que ele não oferece cai em um de dois casos
//     ruins — ou a tabela não entra no modelo dele e a pill não faz nada (sujeira), ou
//     entra e o número muda num recorte que a página nunca expôs. Levar só o que tem
//     controle no destino faz o filtro aterrissar onde a pessoa o procuraria.
//  2. **O padrão do destino vence na mesma coluna.** Hoje nenhuma página trava valor
//     numa coluna não-hierárquica, então o caso não acontece; a guarda fica porque o
//     dia em que acontecer, o padrão da página é o que tem motivo escrito.
//  3. **Filtro sem valor nenhum não viaja.** "Todos" não é escolha, é ausência de
//     escolha; levá-lo só encheria a barra de chips vazios.

import type { FiltroDaTela } from '../services/dashboardService.ts';

/** Uma coluna que a página de destino sabe recortar, como a API a informa. */
export interface ColunaDoDestino {
  tabela: string;
  coluna: string;
}

/** Identidade de uma coluna. `\u0000` porque nome de tabela e de coluna têm espaço e ponto. */
const chave = (alvo: { tabela: string; coluna: string }): string =>
  `${alvo.tabela}\u0000${alvo.coluna}`;

/**
 * Os filtros com que a aba nova deve abrir.
 *
 * @param atuais       o que está valendo na aba que se está deixando
 * @param doDestino    o padrão da página nova (`filtrosPadrao(id)`) — tem prioridade
 * @param colunas      as colunas que a página nova sabe recortar; `undefined` quando a
 *                     API é velha e não manda o campo, e aí NADA é herdado (falhar
 *                     fechado: sem a lista não dá para garantir que o filtro é visível)
 */
export function filtrosAoTrocarDeAba(
  atuais: readonly FiltroDaTela[],
  doDestino: readonly FiltroDaTela[],
  colunas: readonly ColunaDoDestino[] | undefined,
): FiltroDaTela[] {
  if (!colunas) return [...doDestino];

  const oferecidas = new Set(colunas.map(chave));
  const jaNoDestino = new Set(doDestino.map(chave));

  const herdados = atuais.filter(
    (filtro) =>
      filtro.valores.length > 0 && oferecidas.has(chave(filtro)) && !jaNoDestino.has(chave(filtro)),
  );

  return [...doDestino, ...herdados];
}
