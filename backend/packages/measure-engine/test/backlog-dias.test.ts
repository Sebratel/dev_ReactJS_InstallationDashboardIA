// Backlog EM DIAS, dia a dia (pedido do John Lenon, 29/12/2026).
//
// As medidas vêm do arquivo de verdade (`backlog-dias.measures.yaml`) e a média base
// (`# MEDIA INSTALADO BACKLOG`) do catálogo do PBIP — o teste confere o DAX que vai para
// produção, não uma cópia dele. Os dados são sintéticos e pequenos o bastante para a
// conta caber de cabeça; a conferência com dado real (dezembro contra o Power BI) está
// no As-Built.
//
// O caso que importa é o segundo teste: `PROTOCOLOS GERAL` liga em
// `CALENDARIO AGENDAMENTO` por DATA AGENDA. Sem o `REMOVEFILTERS`, o dia do eixo filtra
// os instalados pela data de AGENDA e a média despenca — número plausível e errado.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { SemanticModel } from '../../semantic-model/src/model.ts';
import type { ModelColumn, ModelRelationship } from '../../semantic-model/src/types.ts';
import { Dataset, type Row } from '../src/dataset.ts';
import { Evaluator } from '../src/evaluator.ts';
import { isBlank, makeDate } from '../src/value.ts';

const MEDIDAS = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../specs/_catalog/measures',
);

interface MedidaYaml { name: string; dax: string }

function medidasDe(arquivo: string): MedidaYaml[] {
  const doc = parse(fs.readFileSync(path.join(MEDIDAS, arquivo), 'utf8')) as { measures: MedidaYaml[] };
  return doc.measures;
}

function col(name: string, extra: Partial<ModelColumn> = {}): ModelColumn {
  return { name, type: null, format: null, sourceColumn: null, calculated: false, dax: null, ...extra };
}

function rel(r: Pick<ModelRelationship, 'id' | 'fromTable' | 'fromColumn' | 'toTable' | 'toColumn'>): ModelRelationship {
  return { fromCardinality: 'many', toCardinality: 'one', active: true, crossFilter: 'oneDirection', joinOnDateBehavior: null, ...r };
}

const dia = (d: number, m = 12) => makeDate(2026, m, d);

/** 25/11 a 31/12/2026. Domingo pesa 0, como em `CALENDARIO INSTALADO[PESO]`. */
function datas(): Date[] {
  const out: Date[] = [];
  for (let d = Date.UTC(2026, 10, 25); d <= Date.UTC(2026, 11, 31); d += 86_400_000) out.push(new Date(d));
  return out;
}

/**
 * D = terça 08/12. Janela da média: 01/12 a 07/12, com o domingo 06/12 pesando 0 →
 * 6 dias úteis. 12 instalados na janela → média 2. Fora dela: 30/11 e o próprio D.
 * Um dos 12 não tem DATA AGENDA (instalado sem agenda, caso real do protocolo 1943708).
 */
function montar(): Evaluator {
  const model = new SemanticModel();
  model.addTable({ id: 'ca', name: 'CALENDARIO AGENDAMENTO', queryRef: null, columns: [col('Data Agendado', { type: 'dateTime' })] });
  model.addTable({
    id: 'ci', name: 'CALENDARIO INSTALADO', queryRef: null,
    columns: [col('DATA INSTALADO', { type: 'dateTime' }), col('PESO')],
  });
  model.addTable({
    id: 'pg', name: 'PROTOCOLOS GERAL', queryRef: null,
    columns: [col('SOLICITACAO'), col('DATA AGENDA', { type: 'dateTime' }), col('DATA INSTALAÇÃO', { type: 'dateTime' })],
  });
  model.addTable({ id: 'baf', name: 'BACKLOG AGENDADO FUTURO', queryRef: null, columns: [col('protocolo_id'), col('data_carga', { type: 'dateTime' })] });
  model.relationships.push(
    rel({ id: 'pg-ca', fromTable: 'PROTOCOLOS GERAL', fromColumn: 'DATA AGENDA', toTable: 'CALENDARIO AGENDAMENTO', toColumn: 'Data Agendado' }),
    rel({ id: 'baf-ca', fromTable: 'BACKLOG AGENDADO FUTURO', fromColumn: 'data_carga', toTable: 'CALENDARIO AGENDAMENTO', toColumn: 'Data Agendado' }),
    rel({ id: 'pg-ci', fromTable: 'PROTOCOLOS GERAL', fromColumn: 'DATA INSTALAÇÃO', toTable: 'CALENDARIO INSTALADO', toColumn: 'DATA INSTALADO' }),
  );

  const base = medidasDe('protocolos-geral.measures.yaml').find((m) => m.name === '# MEDIA INSTALADO BACKLOG');
  assert.ok(base, '# MEDIA INSTALADO BACKLOG sumiu do catálogo');
  for (const m of [base, ...medidasDe('backlog-dias.measures.yaml')]) {
    model.addMeasure({ name: m.name, table: 'PROTOCOLOS GERAL', format: null, displayFolder: null, dax: m.dax });
  }

  const pg: Row[] = [];
  let n = 0;
  const instala = (d: Date, agenda: Date | null) => pg.push({ SOLICITACAO: `S${++n}`, 'DATA AGENDA': agenda, 'DATA INSTALAÇÃO': d });
  for (const d of [1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 7]) instala(dia(d), dia(d));
  instala(dia(7), null);
  instala(dia(30, 11), dia(30, 11)); // antes da janela
  instala(dia(8), dia(8)); // o próprio D: fora (a janela termina em D-1)

  const baf: Row[] = [];
  const carga = (d: Date, qtd: number) => { for (let i = 0; i < qtd; i++) baf.push({ protocolo_id: `P${baf.length}`, data_carga: d }); };
  carga(dia(8), 5);
  carga(dia(6), 9); // domingo: tem carga, mas a medida devolve vazio
  carga(dia(9), 7);

  const dataset = new Dataset();
  dataset.addTable('CALENDARIO AGENDAMENTO', datas().map((d) => ({ 'Data Agendado': d })));
  dataset.addTable('CALENDARIO INSTALADO', datas().map((d) => ({ 'DATA INSTALADO': d, PESO: d.getUTCDay() === 0 ? 0 : 1 })));
  dataset.addTable('PROTOCOLOS GERAL', pg);
  dataset.addTable('BACKLOG AGENDADO FUTURO', baf);
  return new Evaluator({ model, dataset, now: dia(29) });
}

/** A medida no contexto de UM dia do eixo, como o gráfico avalia cada ponto. */
function noDia(ev: Evaluator, medida: string, d: number) {
  return ev.evaluateExpression(`CALCULATE([${medida}], 'CALENDARIO AGENDAMENTO'[Data Agendado] = DATE(2026,12,${d}))`);
}

test('backlog em dias = agendados da carga de D ÷ média de instalados de D-7 a D-1', () => {
  const ev = montar();
  assert.equal(noDia(ev, '# TOTAL BACKLOG AGENDADO (evolução)', 8), 5);
  assert.equal(noDia(ev, '# MEDIA INSTALADO BACKLOG (fixo)', 8), 2);
  assert.equal(noDia(ev, '# BACKLOG (dias evolução)', 8), 2.5);
});

test('REMOVEFILTERS: o dia do eixo não filtra os instalados pela DATA AGENDA', () => {
  const ev = montar();
  // Os 12 da janela contam — inclusive o que não tem agenda. Se o filtro do eixo
  // passasse por DATA AGENDA, nenhum deles teria agenda em 08/12 e a média seria vazia.
  assert.equal(noDia(ev, '# MEDIA INSTALADO BACKLOG (fixo)', 8), 2);
  // Prova do contrário: a média base, sem o modificador, no mesmo dia do eixo.
  const semModificador = ev.evaluateExpression(
    "CALCULATE([# MEDIA INSTALADO BACKLOG], 'CALENDARIO AGENDAMENTO'[Data Agendado] = DATE(2026,12,8), " +
      "'CALENDARIO INSTALADO'[DATA INSTALADO] >= DATE(2026,12,1), 'CALENDARIO INSTALADO'[DATA INSTALADO] <= DATE(2026,12,7))",
  );
  // (Sai 0, não vazio: DISTINCTCOUNT de nada dividido pelos 6 dias úteis.)
  assert.ok(
    isBlank(semModificador) || semModificador === 0,
    `sem REMOVEFILTERS a média deveria despencar, saiu ${String(semModificador)}`,
  );
});

test('a janela anda com o dia: 09/12 usa 02/12 a 08/12', () => {
  const ev = montar();
  // 01/12 sai e 08/12 entra: 02–05 ×2, 07 ×2 (um sem agenda) e 08 = 11 instalados em
  // 6 dias úteis (06/12 é domingo) → ROUND(1,83) = 2.
  assert.equal(noDia(ev, '# MEDIA INSTALADO BACKLOG (fixo)', 9), 2);
  // 7 ÷ 2 = 3,5.
  assert.equal(noDia(ev, '# BACKLOG (dias evolução)', 9), 3.5);
});

test('domingo e dia sem carga ficam VAZIOS, não zero', () => {
  const ev = montar();
  assert.ok(isBlank(noDia(ev, '# BACKLOG (dias evolução)', 6)), 'domingo deveria ser vazio');
  assert.ok(isBlank(noDia(ev, '# BACKLOG (dias evolução)', 30)), 'dia sem carga deveria ser vazio');
});

/**
 * O gráfico dos últimos 12 meses (pedido do Erick, 29/12/2026) mostra um ponto por mês:
 * a média dos dias que TÊM backlog em dias. Em dezembro do modelo sintético são dois —
 * 08/12 (2,5) e 09/12 (3,5) — e a média é 3. O domingo 06/12 tem carga e os outros dias
 * não têm: se o vazio contasse como zero, a média despencaria para perto de 0,2.
 */
test('média do mês: só os dias com valor entram; domingo e dia sem carga ficam fora', () => {
  const ev = montar();
  const noMes = (mes: number, ultimo: number) =>
    ev.evaluateExpression(
      `CALCULATE([# BACKLOG (dias média do mês)], ` +
        `'CALENDARIO AGENDAMENTO'[Data Agendado] >= DATE(2026,${mes},1), ` +
        `'CALENDARIO AGENDAMENTO'[Data Agendado] <= DATE(2026,${mes},${ultimo}))`,
    );
  assert.equal(noMes(12, 31), 3);
  assert.ok(isBlank(noMes(11, 30)), 'mês sem nenhuma carga deveria ser vazio, não zero');
  // Um dia só: a média é o próprio valor do dia.
  assert.equal(noDia(ev, '# BACKLOG (dias média do mês)', 9), 3.5);
});

test('REMOVEFILTERS aceita só uma coluna ou tabela', () => {
  const ev = montar();
  assert.throws(() => ev.evaluateExpression("CALCULATE(1, REMOVEFILTERS())"), /REMOVEFILTERS/);
});
