// Estado de filtros em memória da sessão da aba (08/12/2026 — pedido #15, aprovado pelo Erick).
//
// Por que em memória (sem URL e sem sessionStorage):
//   - Ao trocar de aba e voltar, cada aba mantém os filtros aplicados durante a sessão
//     (e a aba nova herda filtros compatíveis da aba anterior via `filtrosEntreAbas.ts`).
//   - Ao atualizar a página (F5/Refresh) ou fechar a guia, a memória da aba zera e
//     todas as telas voltam automaticamente ao padrão (`filtrosPadrao`).
//   - Links deixam de carregar filtros na URL.

import { create } from 'zustand';
import type { FiltroDaTela } from '../services/dashboardService.ts';
import type { CampoClicado } from '../utils/rota.ts';

export interface EstadoDeFiltrosDaAba {
  filtros: FiltroDaTela[];
  clicados: CampoClicado[];
}

interface FiltrosSessaoState {
  porPagina: Record<string, EstadoDeFiltrosDaAba>;
  salva: (pagina: string, estado: EstadoDeFiltrosDaAba) => void;
  limpaSessao: () => void;
}

export const useFiltrosSessaoStore = create<FiltrosSessaoState>((set) => ({
  porPagina: {},
  salva: (pagina, estado) =>
    set((atual) => ({
      porPagina: {
        ...atual.porPagina,
        [pagina]: estado,
      },
    })),
  limpaSessao: () => set({ porPagina: {} }),
}));
