// @vitest-environment jsdom
//
// `useEstadoDaTela` contra o roteador de verdade: filtros vivem na memória da sessão
// (`filtrosSessaoStore.ts`), sobrevivem à troca de aba e voltam ao padrão no F5/Refresh.
// A URL guarda apenas `?pagina=<id>` (sem link compartilhável de filtro).

import { afterEach, beforeEach, expect, test } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import { BrowserRouter } from 'react-router';
import { useEstadoDaTela, type EstadoDaTela } from '../src/hooks/useEstadoDaTela.ts';
import { useFiltrosSessaoStore } from '../src/store/filtrosSessaoStore.ts';
import type { DashboardDaLista } from '../src/services/dashboardService.ts';
import { leRota } from '../src/utils/rota.ts';
import { faixaDePremiacaoDaLinha } from '../src/utils/tabelaDados.ts';

afterEach(cleanup);
beforeEach(() => {
  useFiltrosSessaoStore.getState().limpaSessao();
  window.history.replaceState(null, '', '/?pagina=capa');
});

/** Renderiza o hook e devolve uma função que lê o estado do último render. */
function monta(paginas: readonly DashboardDaLista[] = []): () => EstadoDaTela {
  let ultimo: EstadoDaTela | null = null;
  function Sonda() {
    ultimo = useEstadoDaTela(paginas);
    return null;
  }
  render(
    <BrowserRouter>
      <Sonda />
    </BrowserRouter>,
  );
  return () => ultimo!;
}

const naUrl = () => leRota(window.location.search, window.location.pathname);

test('duas mudanças de filtro na mesma ação: as duas ficam na memória e a URL segue limpa', () => {
  const estado = monta();
  act(() => {
    estado().mudaFiltro('calendar', 'Data', [6], 'Dia');
    estado().mudaFiltro('calendar', 'Data', ['julho'], 'Mês');
  });
  expect(estado().filtros.map((f) => f.nivel)).toEqual(['Dia', 'Mês']);
  expect(naUrl().filtros).toEqual([]);
  expect(window.location.search).toBe('?pagina=capa');
});

test('seletor SUBSTITUI no histórico; clique num visual EMPILHA sem gravar filtro na URL', () => {
  const estado = monta();
  const antes = window.history.length;
  act(() => estado().mudaFiltro('T', 'cidade', ['Canoas']));
  expect(window.history).toHaveLength(antes);
  act(() => estado().aoFiltrarAlvos([{ tabela: 'T', coluna: 'equipe', valor: 'A' }]));
  expect(window.history).toHaveLength(antes + 1);
  expect(estado().clicados).toEqual([{ tabela: 'T', coluna: 'equipe' }]);
  expect(naUrl().clicados).toEqual([]);
});

test('trocar de aba e voltar mantém os filtros na sessão; F5 (limpar sessão) volta ao padrão', () => {
  window.history.replaceState(null, '', '/?pagina=visao-geral');
  const paginas: DashboardDaLista[] = [
    {
      id: 'visao-geral',
      nome: 'VISÃO GERAL',
      visuais: 1,
      pronta: true,
      colunas: [
        { tabela: 'PROTOCOLOS GERAL', coluna: 'CIDADE' },
        { tabela: 'PROTOCOLOS GERAL', coluna: 'STATUS PROTOCOLO' },
      ],
    },
    {
      id: 'relatorio-do-mes',
      nome: 'RELATÓRIO DO MÊS',
      visuais: 1,
      pronta: true,
      colunas: [{ tabela: 'PROTOCOLOS', coluna: 'TIPO DE PROTOCOLO' }],
    },
  ];
  const estado = monta(paginas);

  // Visão Geral abre com o padrão Instalado (removível)
  expect(estado().filtros).toEqual([
    { tabela: 'PROTOCOLOS GERAL', coluna: 'STATUS PROTOCOLO', valores: ['Instalado'] },
  ]);

  // Aplica filtro de cidade na Visão Geral, troca para Relatório do Mês e volta
  act(() => estado().mudaFiltro('PROTOCOLOS GERAL', 'CIDADE', ['Canoas']));
  act(() => estado().escolhe('relatorio-do-mes'));
  expect(estado().atual).toBe('relatorio-do-mes');
  act(() => estado().escolhe('visao-geral'));
  expect(estado().atual).toBe('visao-geral');
  expect(estado().filtros).toEqual([
    { tabela: 'PROTOCOLOS GERAL', coluna: 'STATUS PROTOCOLO', valores: ['Instalado'] },
    { tabela: 'PROTOCOLOS GERAL', coluna: 'CIDADE', valores: ['Canoas'] },
  ]);

  // Simula F5/Refresh: memória da sessão zera -> volta para o padrão da página
  act(() => useFiltrosSessaoStore.getState().limpaSessao());
  expect(estado().filtros).toEqual([
    { tabela: 'PROTOCOLOS GERAL', coluna: 'STATUS PROTOCOLO', valores: ['Instalado'] },
  ]);
});

test('classifica faixas oficiais de premiação na tabela Resumo', () => {
  const colunas = [{ nome: 'INSTALADOR' }, { nome: 'QTD.' }, { nome: 'FAIXAS' }];
  expect(faixaDePremiacaoDaLinha(colunas, ['ELIEL', 118, 'FAIXA 4'])).toBe('4');
  expect(faixaDePremiacaoDaLinha(colunas, ['MATHEUS', 99, 'FAIXA 3'])).toBe('3');
  expect(faixaDePremiacaoDaLinha(colunas, ['ANDRE', 89, 'FAIXA 2'])).toBe('2');
  expect(faixaDePremiacaoDaLinha(colunas, ['EDUARDO', 74, 'FAIXA 1'])).toBe('1');
  expect(faixaDePremiacaoDaLinha(colunas, ['JOAO', 125, 'FAIXA 5'])).toBe('5');
  expect(faixaDePremiacaoDaLinha(colunas, ['MARIA', 140, 'FAIXA 6'])).toBe('6');
  expect(faixaDePremiacaoDaLinha(colunas, ['ALEX', 55, ' '])).toBe('sem');
  expect(faixaDePremiacaoDaLinha([{ nome: 'INSTALADOR' }, { nome: 'QTD.' }], ['ALEX', 55])).toBeNull();
});
