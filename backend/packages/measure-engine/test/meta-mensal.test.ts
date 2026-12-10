// Prova o comportamento mensal da medida `# META` e `# FALTA MÊS ATIVO` no measure-engine:
//   - mês passado filtrado usa a meta daquele mês (ex.: 2026-11 -> 2566);
//   - mês atual sem filtro de calendário usa TODAY() (ex.: 2026-12);
//   - mês sem meta cadastrada devolve BLANK — NUNCA herda a meta de outro mês;
//   - `# FALTA MÊS ATIVO` devolve BLANK quando `# META` é BLANK (nunca subtrai zero);
//   - múltiplos meses filtrados juntos devolve BLANK (nunca usa meta de um mês errado).

import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { SemanticModel } from '../../semantic-model/src/model.ts';
import { Dataset } from '../src/dataset.ts';
import { Evaluator } from '../src/evaluator.ts';
import { BLANK, isBlank, makeDate } from '../src/value.ts';

const SPECS = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  '..',
  'specs',
);

function montaAvaliador(
  metas: { MES: string; META: number }[],
  hoje: Date = new Date('2026-12-07T15:00:00.000Z'),
): Evaluator {
  const model = SemanticModel.fromSpecsDir(SPECS);
  const dataset = new Dataset();
  dataset.addTable('METAS', metas);
  dataset.addTable('CALENDARIO INSTALADO', [
    { 'DATA INSTALADO': makeDate(2026, 10, 15) },
    { 'DATA INSTALADO': makeDate(2026, 11, 1) },
    { 'DATA INSTALADO': makeDate(2026, 11, 30) },
    { 'DATA INSTALADO': makeDate(2026, 12, 1) },
    { 'DATA INSTALADO': makeDate(2026, 12, 7) },
  ]);
  dataset.addTable('PROTOCOLOS GERAL', [
    {
      SOLICITACAO: 'S1',
      'TIPO DE PROTOCOLO': 'TEC - Instalação de Fibra',
      'DATA INSTALAÇÃO': makeDate(2026, 11, 1),
    },
    {
      SOLICITACAO: 'S2',
      'TIPO DE PROTOCOLO': 'TEC - Instalação de Fibra',
      'DATA INSTALAÇÃO': makeDate(2026, 12, 1),
    },
  ]);
  return new Evaluator({ model, dataset, now: hoje });
}

test('# META usa o mês filtrado na tela e preserva meses passados', () => {
  const ev = montaAvaliador([
    { MES: '2026-11', META: 2566 },
    { MES: '2026-12', META: 2800 },
  ]);

  assert.equal(
    ev.evaluateExpression(
      "CALCULATE([# META], DATESBETWEEN('CALENDARIO INSTALADO'[DATA INSTALADO], DATE(2026, 11, 1), DATE(2026, 11, 30)))",
      ev.rootScope(),
    ),
    2566,
  );
  assert.equal(
    ev.evaluateExpression(
      "CALCULATE([# META], DATESBETWEEN('CALENDARIO INSTALADO'[DATA INSTALADO], DATE(2026, 12, 1), DATE(2026, 12, 31)))",
      ev.rootScope(),
    ),
    2800,
  );

  // Sem filtro de calendário (ex.: card META DO MÊS na abertura do Relatório do Mês): usa TODAY() (2026-12).
  assert.equal(ev.measure('# META'), 2800);

  // Múltiplos meses distintos filtrados juntos: devolve BLANK (nunca usa meta de um único mês).
  const doisMeses = ev.evaluateExpression(
    "CALCULATE([# META], DATESBETWEEN('CALENDARIO INSTALADO'[DATA INSTALADO], DATE(2026, 11, 1), DATE(2026, 12, 7)))",
    ev.rootScope(),
  );
  assert.ok(isBlank(doisMeses));
});

test('# META devolve BLANK quando o mês em tela não tem meta — nunca herda outro mês', () => {
  const ev = montaAvaliador([{ MES: '2026-11', META: 2566 }], new Date('2026-12-07T15:00:00.000Z'));

  // Dezembro (hoje) não tem meta: sem filtro devolve BLANK, nunca 2566.
  assert.ok(isBlank(ev.measure('# META')));

  // Outubro filtrado também não tem meta: devolve BLANK.
  assert.ok(
    isBlank(
      ev.evaluateExpression(
        "CALCULATE([# META], DATESBETWEEN('CALENDARIO INSTALADO'[DATA INSTALADO], DATE(2026, 10, 1), DATE(2026, 10, 31)))",
        ev.rootScope(),
      ),
    ),
  );

  // Novembro filtrado continua achando 2566.
  assert.equal(
    ev.evaluateExpression(
      "CALCULATE([# META], DATESBETWEEN('CALENDARIO INSTALADO'[DATA INSTALADO], DATE(2026, 11, 1), DATE(2026, 11, 30)))",
      ev.rootScope(),
    ),
    2566,
  );

  // `# FALTA MÊS ATIVO` em dezembro (sem meta) devolve BLANK em vez de subtrair zero.
  assert.equal(
    ev.evaluateExpression(
      "CALCULATE([# FALTA MÊS ATIVO], DATESBETWEEN('CALENDARIO INSTALADO'[DATA INSTALADO], DATE(2026, 12, 1), DATE(2026, 12, 31)))",
      ev.rootScope(),
    ),
    BLANK,
  );
  assert.equal(
    ev.evaluateExpression(
      "CALCULATE([# FALTA MÊS ATIVO], DATESBETWEEN('CALENDARIO INSTALADO'[DATA INSTALADO], DATE(2026, 11, 1), DATE(2026, 11, 30)))",
      ev.rootScope(),
    ),
    1 - 2566,
  );
});
