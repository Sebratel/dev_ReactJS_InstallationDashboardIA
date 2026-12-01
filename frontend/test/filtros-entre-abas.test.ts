// O filtro que sobrevive à troca de aba — pedido da operação (01/12/2026, item 15).
//
// O teste que mais importa é o do item 1: filtro que o destino NÃO recorta não pode
// viajar. Ele recortaria o número sem deixar nada na tela para desfazê-lo.

import { describe, expect, it } from 'vitest';
import type { FiltroDaTela } from '../src/services/dashboardService.ts';
import { filtrosAoTrocarDeAba } from '../src/utils/filtrosEntreAbas.ts';

const equipe: FiltroDaTela = { tabela: 'PROTOCOLOS', coluna: 'EQUIPE', valores: ['NORTE'] };
const tipo: FiltroDaTela = {
  tabela: 'PROTOCOLOS',
  coluna: 'TIPO DE PROTOCOLO',
  valores: ['INSTALAÇÃO'],
};
const mesDoDestino: FiltroDaTela = {
  tabela: 'calendar',
  coluna: 'Data',
  nivel: 'Mês',
  valores: ['dezembro'],
};

describe('filtrosAoTrocarDeAba', () => {
  it('leva o filtro que a aba de destino também recorta', () => {
    const r = filtrosAoTrocarDeAba([equipe], [], [{ tabela: 'PROTOCOLOS', coluna: 'EQUIPE' }]);
    expect(r).toEqual([equipe]);
  });

  it('NÃO leva filtro que a aba de destino não recorta — não haveria como desfazê-lo', () => {
    const r = filtrosAoTrocarDeAba(
      [equipe, tipo],
      [],
      [{ tabela: 'PROTOCOLOS', coluna: 'TIPO DE PROTOCOLO' }],
    );
    expect(r).toEqual([tipo]);
  });

  it('o padrão do destino vem primeiro e vence na mesma coluna', () => {
    const outroMes: FiltroDaTela = {
      tabela: 'calendar',
      coluna: 'Data',
      nivel: 'Mês',
      valores: ['agosto'],
    };
    const r = filtrosAoTrocarDeAba(
      [outroMes, equipe],
      [mesDoDestino],
      [
        { tabela: 'calendar', coluna: 'Data' },
        { tabela: 'PROTOCOLOS', coluna: 'EQUIPE' },
      ],
    );
    expect(r).toEqual([mesDoDestino, equipe]);
  });

  it('filtro sem valor nenhum não viaja — "Todos" é ausência de escolha', () => {
    const vazio: FiltroDaTela = { tabela: 'PROTOCOLOS', coluna: 'EQUIPE', valores: [] };
    const r = filtrosAoTrocarDeAba([vazio], [], [{ tabela: 'PROTOCOLOS', coluna: 'EQUIPE' }]);
    expect(r).toEqual([]);
  });

  it('sem a lista de colunas (API velha) não herda nada — falha fechado', () => {
    const r = filtrosAoTrocarDeAba([equipe, tipo], [mesDoDestino], undefined);
    expect(r).toEqual([mesDoDestino]);
  });

  it('mesmo nome de coluna em tabela diferente não é a mesma coluna', () => {
    const r = filtrosAoTrocarDeAba(
      [equipe],
      [],
      [{ tabela: 'PROTOCOLOS GERAL', coluna: 'EQUIPE' }],
    );
    expect(r).toEqual([]);
  });
});
