// O estado da tela — página na URL (`?pagina=<id>`), filtros e cliques na memória da
// sessão da aba (`store/filtrosSessaoStore.ts`).
//
// Decisão de 08/12/2026 (item 15 — Liathiele, aprovado pelo Erick):
//   - Trocar de aba e voltar mantém os filtros selecionados durante a sessão (tanto os
//     próprios de cada aba quanto os compatíveis herdados entre abas).
//   - Nenhum filtro viaja na URL (sem link compartilhável de filtro).
//   - Atualizar a página (F5/Refresh) ou fechar a guia limpa a memória da sessão e
//     devolve todas as telas ao filtro padrão (`filtrosPadrao`).
//
// **As ações leem o estado síncrono do store (`getState()`)**, e não o último render:
// duas mudanças seguidas antes do render seguinte (marcar Dia e Mês na árvore de data)
// enxergam a mudança anterior imediatamente, sem uma apagar a outra.

import { useCallback, useEffect, useMemo } from 'react';
import { useLocation, useNavigate } from 'react-router';
import type { DashboardDaLista, FiltroDaTela, Valor } from '../services/dashboardService.ts';
import { useFiltrosSessaoStore, type EstadoDeFiltrosDaAba } from '../store/filtrosSessaoStore.ts';
import { filtrosAoTrocarDeAba } from '../utils/filtrosEntreAbas.ts';
import { filtrosPadrao } from '../utils/filtrosPadrao.ts';
import {
  alternaAlvos,
  aplicaSelecao,
  chaveDeCampo,
  leRota,
  type AlvoDeFiltro,
  type CampoClicado,
} from '../utils/rota.ts';

export interface EstadoDaTela {
  /** A página aberta; `null` até a lista chegar, quando a URL não traz uma. */
  atual: string | null;
  filtros: FiltroDaTela[];
  clicados: CampoClicado[];
  /** Mantido por compatibilidade com a casca; sempre vazio sem filtros na URL. */
  invalidos: string[];
  /**
   * Troca de aba: preserva os filtros salvos da aba de destino nesta sessão (ou o padrão
   * dela, se ainda não visitada) MAIS os filtros compatíveis da aba atual. Substitui.
   */
  escolhe: (id: string) => void;
  /** A URL não trouxe página: abre esta com os filtros da sessão (ou o padrão dela). */
  iniciaEm: (id: string) => void;
  /** Um seletor mudou (ou o chip saiu). Tira a marca de clique daquela coluna. Substitui. */
  mudaFiltro: (tabela: string, coluna: string, valores: Valor[], nivel?: string | null) => void;
  /** O clique num visual: aplica a tupla inteira, ou a desfaz se já estiver valendo. Empilha. */
  aoFiltrarAlvos: (alvos: readonly AlvoDeFiltro[]) => void;
  /** Tira TODO filtro da página — seletores, cliques e o recorte padrão. Empilha. */
  limpaFiltros: () => void;
}

const SEM_INVALIDOS: string[] = [];

/** Query string limpa contendo apenas a página ativa — nunca carrega filtros na URL. */
function buscaDaPagina(pagina: string): string {
  const parametros = new URLSearchParams();
  parametros.set('pagina', pagina);
  return `?${parametros.toString()}`;
}

/** O estado atual da página (sessão em memória ou padrão de abertura). */
function estadoDaPagina(
  pagina: string | null,
  porPagina: Record<string, EstadoDeFiltrosDaAba>,
): EstadoDeFiltrosDaAba {
  if (!pagina) return { filtros: [], clicados: [] };
  const salvo = porPagina[pagina];
  if (salvo) return salvo;
  return { filtros: filtrosPadrao(pagina), clicados: [] };
}

/** O estado de AGORA (página da URL + filtros síncronos do store em memória). */
function agora(): { pagina: string | null; filtros: FiltroDaTela[]; clicados: CampoClicado[] } {
  const rota = leRota(window.location.search, window.location.pathname);
  const { porPagina } = useFiltrosSessaoStore.getState();
  const atual = estadoDaPagina(rota.pagina, porPagina);
  return { pagina: rota.pagina, filtros: atual.filtros, clicados: atual.clicados };
}

/**
 * O que um clique num visual faz com os campos marcados como clicados: as colunas do
 * alvo que CONTINUAM filtradas depois da alternância entram; as que saíram (o segundo
 * clique, que desfaz) saem. Exportado para a previsão do clique (`usePreCargas`).
 */
export function aplicaClique(
  filtros: readonly FiltroDaTela[],
  clicados: readonly CampoClicado[],
  alvos: readonly AlvoDeFiltro[],
  padrao: readonly FiltroDaTela[],
): { filtros: FiltroDaTela[]; clicados: CampoClicado[] } {
  const depois = alternaAlvos(filtros, alvos, padrao);
  const aindaFiltradas = new Set(
    depois.filter((filtro) => filtro.valores.length > 0).map(chaveDeCampo),
  );
  const mapa = new Map(clicados.map((campoClicado) => [chaveDeCampo(campoClicado), campoClicado]));
  for (const alvo of alvos) {
    const indiceSerie = chaveDeCampo(alvo);
    if (aindaFiltradas.has(indiceSerie))
      mapa.set(indiceSerie, { tabela: alvo.tabela, coluna: alvo.coluna });
    else mapa.delete(indiceSerie);
  }
  return { filtros: depois, clicados: [...mapa.values()] };
}

/** O que mexer num seletor faz: a seleção nova, e a coluna deixa de ser "clicada". */
export function aplicaSeletor(
  filtros: readonly FiltroDaTela[],
  clicados: readonly CampoClicado[],
  tabela: string,
  coluna: string,
  valores: Valor[],
  nivel?: string | null,
): { filtros: FiltroDaTela[]; clicados: CampoClicado[] } {
  return {
    filtros: aplicaSelecao(filtros, tabela, coluna, valores, nivel),
    clicados: clicados.filter(
      (campoClicado) => chaveDeCampo(campoClicado) !== chaveDeCampo({ tabela, coluna }),
    ),
  };
}

/**
 * @param paginas a lista da API. Serve para saber o que a aba de DESTINO recorta, na
 *   troca de aba. Vazia (a lista ainda não chegou) herda nada — falha fechado.
 */
export function useEstadoDaTela(paginas: readonly DashboardDaLista[] = []): EstadoDaTela {
  const { search, pathname } = useLocation();
  const navigate = useNavigate();
  const porPagina = useFiltrosSessaoStore((estado) => estado.porPagina);
  const rota = useMemo(() => leRota(search, pathname), [search, pathname]);
  const atualDaSessao = useMemo(
    () => estadoDaPagina(rota.pagina, porPagina),
    [rota.pagina, porPagina],
  );

  // Links antigos com `?filtro=`, `?clicado=` ou `?limpo=` são higienizados na abertura:
  // filtros vivem só na memória da sessão, e F5 sempre volta ao padrão da página.
  useEffect(() => {
    if (!rota.pagina) return;
    const temParametroDeFiltro =
      rota.filtros.length > 0 || rota.clicados.length > 0 || rota.limpo || rota.invalidos.length > 0;
    if (temParametroDeFiltro) {
      void navigate({ pathname: '/', search: buscaDaPagina(rota.pagina) }, { replace: true });
    }
  }, [rota, navigate]);

  const vaiParaPagina = useCallback(
    (pagina: string, empilha: boolean) =>
      navigate({ pathname: '/', search: buscaDaPagina(pagina) }, { replace: !empilha }),
    [navigate],
  );

  const escolhe = useCallback(
    (id: string) => {
      const estadoAtual = agora();
      const store = useFiltrosSessaoStore.getState();
      const destino = paginas.find((pagina) => pagina.id === id);
      const salvoNoDestino = store.porPagina[id];
      const baseDoDestino = salvoNoDestino ? salvoNoDestino.filtros : filtrosPadrao(id);
      const proximosFiltros = filtrosAoTrocarDeAba(
        estadoAtual.filtros,
        baseDoDestino,
        destino?.colunas,
      );
      store.salva(id, {
        filtros: proximosFiltros,
        clicados: salvoNoDestino ? salvoNoDestino.clicados : [],
      });
      void vaiParaPagina(id, false);
    },
    [vaiParaPagina, paginas],
  );

  const iniciaEm = useCallback(
    (id: string) => {
      void vaiParaPagina(id, false);
    },
    [vaiParaPagina],
  );

  const mudaFiltro = useCallback(
    (tabela: string, coluna: string, valores: Valor[], nivel?: string | null) => {
      const estadoAtual = agora();
      if (!estadoAtual.pagina) return;
      const proximo = aplicaSeletor(
        estadoAtual.filtros,
        estadoAtual.clicados,
        tabela,
        coluna,
        valores,
        nivel,
      );
      useFiltrosSessaoStore.getState().salva(estadoAtual.pagina, proximo);
      void vaiParaPagina(estadoAtual.pagina, false);
    },
    [vaiParaPagina],
  );

  const aoFiltrarAlvos = useCallback(
    (alvos: readonly AlvoDeFiltro[]) => {
      const estadoAtual = agora();
      if (!estadoAtual.pagina) return;
      const proximo = aplicaClique(
        estadoAtual.filtros,
        estadoAtual.clicados,
        alvos,
        filtrosPadrao(estadoAtual.pagina),
      );
      useFiltrosSessaoStore.getState().salva(estadoAtual.pagina, proximo);
      void vaiParaPagina(estadoAtual.pagina, true);
    },
    [vaiParaPagina],
  );

  const limpaFiltros = useCallback(() => {
    const estadoAtual = agora();
    if (!estadoAtual.pagina) return;
    useFiltrosSessaoStore.getState().salva(estadoAtual.pagina, { filtros: [], clicados: [] });
    void vaiParaPagina(estadoAtual.pagina, true);
  }, [vaiParaPagina]);

  return {
    atual: rota.pagina,
    filtros: atualDaSessao.filtros,
    clicados: atualDaSessao.clicados,
    invalidos: SEM_INVALIDOS,
    escolhe,
    iniciaEm,
    mudaFiltro,
    aoFiltrarAlvos,
    limpaFiltros,
  };
}
