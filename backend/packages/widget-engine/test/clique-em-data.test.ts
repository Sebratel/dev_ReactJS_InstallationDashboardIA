// O clique numa linha de tabela cuja primeira coluna com origem é DATA.
//
// `Tabela.tsx` filtra pela 1ª coluna com origem, e na tabela "BACKLOG DIA" ela é
// `'CALENDARIO AGENDAMENTO'[Data Agendado]`. A data chega da API como texto ISO (JSON não
// tem data) e volta igual no `?filtro=`. Antes daqui o guarda de espécie recusava o clique
// ("o filtro compara texto com data") e a página inteira caía.

import assert from 'node:assert/strict';
import test from 'node:test';
import { SemanticModel } from '../../semantic-model/src/model.ts';
import type { ModelColumn } from '../../semantic-model/src/types.ts';
import { Dataset, type Row } from '../../measure-engine/src/dataset.ts';
import { Evaluator } from '../../measure-engine/src/evaluator.ts';
import { makeDate } from '../../measure-engine/src/value.ts';
import { codificaFiltro, decodificaFiltro } from '../src/filtro-url.ts';
import { traduzFiltros } from '../src/filtro.ts';
import type { FiltroSpec } from '../src/spec.ts';

function col(name: string, extra: Partial<ModelColumn> = {}): ModelColumn {
  return { name, type: null, format: null, sourceColumn: null, calculated: false, dax: null, ...extra };
}

const LINHAS: Row[] = [
  { 'Data Agendado': makeDate(2026, 12, 17) },
  { 'Data Agendado': makeDate(2026, 12, 18) },
  { 'Data Agendado': makeDate(2026, 12, 19) },
];

function montar(): Evaluator {
  const model = new SemanticModel();
  model.addTable({ id: 'ca', name: 'CALENDARIO AGENDAMENTO', queryRef: null, columns: [col('Data Agendado')] });
  const dataset = new Dataset();
  dataset.addTable('CALENDARIO AGENDAMENTO', LINHAS);
  return new Evaluator({ model, dataset, now: makeDate(2026, 12, 29) });
}

const daTela = (valor: string): FiltroSpec =>
  decodificaFiltro(codificaFiltro({ tabela: 'CALENDARIO AGENDAMENTO', coluna: 'Data Agendado', valores: [valor] }));

/** As linhas como o dataset as guarda — é sobre elas que o `keep` do filtro roda. */
const guardadas = (ev: Evaluator): readonly Row[] => ev.dataset.rows('CALENDARIO AGENDAMENTO');

test('clique em data: o texto ISO que a API emitiu volta a ser data e filtra o dia certo', () => {
  const ev = montar();
  const [f] = traduzFiltros([daTela('2026-12-18T00:00:00.000Z')], ev, 'teste');
  assert.deepEqual(guardadas(ev).map((r) => f!.keep(r)), [false, true, false]);
});

test('texto que não é o ISO da API continua texto, e o guarda de espécie continua errando alto', () => {
  const ev = montar();
  const [f] = traduzFiltros([daTela('18/12/2026')], ev, 'teste');
  assert.throws(() => f!.keep(guardadas(ev)[0]!), /compara texto com data/);
});

test('só o filtro de TELA converte: filtro do PBIP com o mesmo texto continua recusado', () => {
  const ev = montar();
  const doPbip: FiltroSpec = { ...daTela('2026-12-18T00:00:00.000Z'), type: 'Categorical' };
  const [f] = traduzFiltros([doPbip], ev, 'teste');
  assert.throws(() => f!.keep(guardadas(ev)[0]!), /compara texto com data/);
});
