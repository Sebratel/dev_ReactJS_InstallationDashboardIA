import { describe, expect, it } from 'vitest';
import { segmentacoesDaTela } from '../src/utils/segmentacoesDaTela.ts';
import type { Segmentacao } from '../src/services/dashboardService.ts';

/** Um visual que só existe para segmentar — é o que a barra de filtros lê. */
function slicer(id: string, tabela: string, coluna: string, extra: Partial<Segmentacao> = {}) {
  return {
    id,
    segmentacao: { tabela, coluna, rotulo: coluna, ...extra } as Segmentacao,
  };
}

describe('segmentacoesDaTela', () => {
  // Pedido do Cerqueira, 01/12/2026: tipo de protocolo em botões, sem menu suspenso.
  // O componente de chips já existia; faltava casar as tabelas das outras páginas.
  it('põe TIPO DE PROTOCOLO em chips nas quatro tabelas que as páginas segmentam', () => {
    for (const [tabela, coluna] of [
      ['PROTOCOLOS GERAL', 'TIPO DE PROTOCOLO'], // já era: visão geral, agendamento, ano
      ['PROTOCOLOS', 'TIPO DE PROTOCOLO'], // a DIMENSÃO — Relatório do Mês
      ['PROTOCOLOS PRODUTIVIDADE', 'TIPO DE PROTOCOLO'], // Diário Instalação
      ['REINCIDÊNCIA', 'protocol_type'], // Manutenção Inicial
    ] as const) {
      const saida = segmentacoesDaTela([slicer('v1', tabela, coluna)], null, []);
      expect(saida.chips, `${tabela}[${coluna}] devia virar chips`).toMatchObject({
        tabela,
        coluna,
      });
      expect(saida.dropdowns).toHaveLength(0);
    }
  });

  it('deixa as demais colunas como dropdown', () => {
    const saida = segmentacoesDaTela(
      [
        slicer('v1', 'PROTOCOLOS GERAL', 'TIPO DE PROTOCOLO'),
        slicer('v2', 'PROTOCOLOS GERAL', 'CIDADE'),
        slicer('v3', 'REINCIDÊNCIA', 'Tipo'),
      ],
      null,
      [],
    );
    expect(saida.chips?.coluna).toBe('TIPO DE PROTOCOLO');
    expect(saida.dropdowns.map((d) => d.spec.coluna)).toEqual(['CIDADE', 'Tipo']);
  });

  // Nenhuma página tem duas colunas da lista hoje (medido nas 14 specs em 01/12/2026),
  // mas a barra desenha UMA fileira de chips. Sem esta garantia, a segunda não viraria
  // chip nem dropdown: sumiria da tela, e um recorte invisível é pior que um a mais.
  it('mantém a segunda coluna elegível como dropdown em vez de sumir com ela', () => {
    const saida = segmentacoesDaTela(
      [
        slicer('v1', 'PROTOCOLOS GERAL', 'TIPO DE PROTOCOLO'),
        slicer('v2', 'PROTOCOLOS PRODUTIVIDADE', 'TIPO DE PROTOCOLO'),
      ],
      null,
      [],
    );
    expect(saida.chips?.tabela).toBe('PROTOCOLOS GERAL');
    expect(saida.dropdowns).toHaveLength(1);
    expect(saida.dropdowns[0]?.spec.tabela).toBe('PROTOCOLOS PRODUTIVIDADE');
  });

  it('tira da lista a coluna de data da página, que a árvore de período já controla', () => {
    const saida = segmentacoesDaTela(
      [slicer('v1', 'CALENDARIO INSTALADO', 'DATA INSTALADO', { niveis: ['Ano', 'Mês'] })],
      { tabela: 'CALENDARIO INSTALADO', coluna: 'DATA INSTALADO' },
      [],
    );
    expect(saida.chips).toBeNull();
    expect(saida.dropdowns).toHaveLength(0);
  });

  it('expõe como oculto o filtro que nenhuma segmentação da página mostra', () => {
    const saida = segmentacoesDaTela(
      [slicer('v1', 'PROTOCOLOS GERAL', 'TIPO DE PROTOCOLO')],
      null,
      [{ tabela: 'PROTOCOLOS GERAL', coluna: 'CIDADE', valores: ['Canoas'] }],
    );
    expect(saida.ocultos.map((f) => f.coluna)).toEqual(['CIDADE']);
  });
});
