// `DATAHUB_BASE_URL` tolerante: o valor que derrubou o refresh e a Senior em 29/12/2026 era só
// o domínio. Os casos abaixo travam o formato aceito e a mensagem de erro.

import assert from 'node:assert/strict';
import test from 'node:test';
import { DATAHUB_BASE_PADRAO, erroDeBaseDataHub, normalizaBaseDataHub } from '../src/config.ts';

test('só o domínio (o valor da stack em 29/12/2026) vira o endereço completo', () => {
  assert.equal(normalizaBaseDataHub('data-hub.sebratel.net.br'), DATAHUB_BASE_PADRAO);
});

test('com https, com ou sem o caminho, com barra no fim: todos chegam ao mesmo endereço', () => {
  for (const v of [
    'https://data-hub.sebratel.net.br',
    'https://data-hub.sebratel.net.br/',
    'https://data-hub.sebratel.net.br/api/public/v1',
    'https://data-hub.sebratel.net.br/api/public/v1/',
    '  data-hub.sebratel.net.br/api/public/v1  ',
  ]) {
    assert.equal(normalizaBaseDataHub(v), DATAHUB_BASE_PADRAO, v);
  }
});

test('vazio ou ausente usa o padrão', () => {
  assert.equal(normalizaBaseDataHub(''), DATAHUB_BASE_PADRAO);
  assert.equal(normalizaBaseDataHub(undefined), DATAHUB_BASE_PADRAO);
});

test('endereço interno com outro caminho fica como veio, sem a barra final', () => {
  assert.equal(normalizaBaseDataHub('http://datahub-api:3000/api/public/v1/'), 'http://datahub-api:3000/api/public/v1');
  assert.equal(normalizaBaseDataHub('http://datahub-api:3000'), 'http://datahub-api:3000/api/public/v1');
});

test('valor que não vira endereço http(s) gera mensagem com o nome da variável', () => {
  const v = normalizaBaseDataHub('ftp://data-hub');
  const msg = erroDeBaseDataHub(v);
  assert.ok(msg);
  assert.match(msg, /DATAHUB_BASE_URL inválido/);
  assert.equal(erroDeBaseDataHub(DATAHUB_BASE_PADRAO), null);
});
