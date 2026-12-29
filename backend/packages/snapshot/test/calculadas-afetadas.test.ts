// Quais calculadas recongelar depois de um grupo do refresh — o conjunto que decide O QUE
// congelar (o `queries-que-alimentam.test.ts` cobre QUANDO).
//
// O erro que importa tem um lado só: deixar de fora uma calculada cuja origem mudou é
// servir número velho. Por isso os casos abaixo cobrem a cadeia (calculada que nasce de
// calculada) e a origem não apurável, que tem de cair em "todas", como era antes.

import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { SemanticModel } from '../../semantic-model/src/model.ts';
import type { ModelColumn } from '../../semantic-model/src/types.ts';
import { calculadasAfetadas, queriesQueAlimentamCalculada } from '../src/tabelas-calculadas.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');

function col(name: string, extra: Partial<ModelColumn> = {}): ModelColumn {
  return { name, type: null, format: null, sourceColumn: null, calculated: false, dax: null, ...extra };
}

/** `OS` e `ALMOXARIFADO` vêm de query; `CIDADES` nasce de `OS`; `UF` nasce de `CIDADES`. */
function modelo(): SemanticModel {
  const m = new SemanticModel();
  m.addTable({ id: 'os', name: 'OS', queryRef: 'q-os', columns: [col('CIDADE')] });
  m.addTable({ id: 'alm', name: 'ALMOXARIFADO', queryRef: 'q-alm', columns: [col('ITEM')] });
  m.addTable({
    id: 'cid', name: 'CIDADES', queryRef: null,
    tableDax: "DISTINCT('OS'[CIDADE])",
    columns: [col('CIDADE', { sourceColumn: 'CIDADE' })],
  });
  m.addTable({
    id: 'uf', name: 'UF', queryRef: null,
    tableDax: "DISTINCT('CIDADES'[CIDADE])",
    columns: [col('CIDADE', { sourceColumn: 'CIDADE' })],
  });
  return m;
}

test('só entra a calculada cuja origem foi buscada', () => {
  assert.deepEqual(calculadasAfetadas(modelo(), ['q-alm']), [], 'ALMOXARIFADO não alimenta calculada nenhuma');
});

test('calculada que nasce de calculada entra junto (a cadeia é seguida até a query)', () => {
  assert.deepEqual(calculadasAfetadas(modelo(), ['q-os']), ['CIDADES', 'UF']);
});

test('origem não apurável: null, e quem chama recongela todas como antes', () => {
  const m = modelo();
  m.addTable({ id: 'quebrada', name: 'QUEBRADA', queryRef: null, tableDax: 'DISTINCT(((((', columns: [col('X')] });
  assert.equal(calculadasAfetadas(m, ['q-alm']), null);
});

/**
 * A carga completa das 03:00 busca toda query: tem de recongelar TODAS, exatamente o que o
 * `--todas` fazia. Contra a spec real, para pegar uma calculada nova cuja origem escape.
 */
test('spec real: buscar toda query que alimenta calculada recongela todas', () => {
  const m = SemanticModel.fromSpecsDir(path.join(ROOT, 'backend', 'specs'));
  const { queries, seguro } = queriesQueAlimentamCalculada(m);
  assert.equal(seguro, true);
  const afetadas = calculadasAfetadas(m, [...queries]);
  assert.ok(afetadas);
  assert.deepEqual([...afetadas].sort(), m.calculatedTables.map((t) => t.name).sort());
});
