// Relato padrão — demanda da operação de 12/12/2026.
//
// Dois relatos padrão caíam em BLANK na `ClassificacaoRelato` (e o protocolo do dia em
// "Inconclusivo" no lugar de "Improdutivo"):
// - "2.016 INST - IMPRODUTIVO - ERRO BACKOFFICE": cadastrado em out/2026, fora da lista
//   (33 relatos de out a 12/12);
// - "INST.016 -  IMPROD - RESP AUSENTE/MENOR NO LOCAL": ESTÁ na lista, mas no Voalle vem
//   com dois espaços antes de "IMPROD" e nunca casava (19 relatos desde julho).
//
// A correção inclui o 2.016 e normaliza o texto antes de procurar os códigos (`&nbsp;` e
// U+00A0 viram espaço; espaços repetidos colapsam). Este teste roda o DAX DE VERDADE da
// spec no motor; a contraparte SQL (ao vivo) está em `ao-vivo/test/status-dia.test.ts`.

import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { SemanticModel } from '../../semantic-model/src/model.ts';
import { materializaColunas } from '../src/colunas-calculadas.ts';
import type { Escalar } from '../src/formato.ts';

const SPECS = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'specs');
const model = SemanticModel.fromSpecsDir(SPECS);
const AGORA = new Date(Date.UTC(2026, 11, 12, 12, 0, 0));

function classifica(relatos: (string | null)[]): { classificacao: Escalar; categoria: Escalar }[] {
  const t = model.table('FIELD AGENDA')!;
  const linhas: Record<string, Escalar>[] = relatos.map((r, i) => ({ protocolo: String(1900000 + i), relato: r }));
  materializaColunas(t, model, linhas, AGORA, new Set(['classificacaorelato', 'categoriaprodutividade']));
  return linhas.map((l) => ({ classificacao: l.ClassificacaoRelato ?? null, categoria: l.CategoriaProdutividade ?? null }));
}

test('2.016 ERRO BACKOFFICE é Improdutiva, mesmo com o questionário falando em "improdutividade"', () => {
  const [r] = classifica([
    '<p>2.016 INST - IMPRODUTIVO - ERRO BACKOFFICE<br />Foi feita a instalação? Não<br />Qual o motivo da improdutividade? Endereço incorreto</p>',
  ]);
  assert.equal(r!.classificacao, '2.016 INST - IMPRODUTIVO - ERRO BACKOFFICE');
  assert.equal(r!.categoria, 'Improdutiva');
});

test('INST.016 digitado com espaço a mais, &nbsp; ou U+00A0 casa a regra', () => {
  const esperado = 'INST.016 - IMPROD - RESP AUSENTE/MENOR NO LOCAL';
  const res = classifica([
    '<p>INST.016 -  IMPROD - RESP AUSENTE/MENOR NO LOCAL</p>',
    '<p>INST.016 -&nbsp; IMPROD - RESP AUSENTE/MENOR NO LOCAL</p>',
    '<p>INST.016 - IMPROD - RESP AUSENTE/MENOR NO LOCAL</p>',
    '<p>INST.016 -     IMPROD -   RESP AUSENTE/MENOR NO LOCAL</p>',
  ]);
  for (const r of res) {
    assert.equal(r.classificacao, esperado);
    assert.equal(r.categoria, 'Improdutiva');
  }
});

test('o que já funcionava continua igual', () => {
  const [prod, improd, livre, vazio] = classifica([
    '<p>11/12/2026 - 15:06<br />2.04 - REL - PRODUTIVA - Fechamento de Instalação de Fibra</p>',
    '<p>INST.006 - IMPROD - CLI SOL REAGENDAMENTO</p>',
    '<p>operacional pediu para dar improdutivo</p>',
    null,
  ]);
  assert.equal(prod!.categoria, 'Produtiva', 'código fora da 1ª linha continua valendo');
  assert.equal(improd!.categoria, 'Improdutiva');
  assert.equal(livre!.classificacao ?? null, null, 'texto livre não é relato padrão');
  assert.equal(livre!.categoria ?? null, null);
  assert.equal(vazio!.categoria ?? null, null);
});
