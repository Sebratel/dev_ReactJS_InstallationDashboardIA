// Manutenção Inicial: a regra de data segue o "INST - Relatório Instalação Gerencial".
//
// Pedido da gerência (11/12/2026, ACHADOS #279). O PBIP extraído em agosto é do
// "INST - Relatório Instalação", onde a REINCIDÊNCIA data tudo pela MANUTENÇÃO
// (`data_suporte`). O Gerencial passou a datar pela INSTALAÇÃO, e é ele que a
// gerência usa. São três pontas que só fazem sentido juntas:
//
//   1. o passo M "Data Inserida" gera `Data` de `data_instalacao` — é a coluna que
//      liga a `REINCIDÊNCIA` ao `CALENDARIO INSTALADO` (filtro DATA INSTALADO e o
//      gráfico por mês);
//   2. `CASOS MÊS ATUAL (MTD)` e `MANUTENÇÕES ÚLTIMOS 30 DIAS` contam por
//      `data_instalacao`;
//   3. `Porcentagem` (card MÉDIA GERAL) divide pelos 3 tipos de instalação de fibra,
//      não só pelo `TEC - Instalação de Fibra`.
//
// As duas specs são GERADAS: um `npm run extract` traz de volta a regra do outro
// relatório sem erro nenhum, só com o número errado. Por isso é teste.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const CATALOGO = path.join(ROOT, 'backend', 'specs', '_catalog');
// CRLF no checkout do Windows, LF no CI: o recorte por `\n- name:` precisa de um só.
const le = (p: string): string => fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n');

const QUERY = le(path.join(CATALOGO, 'queries', 'reincidencia.spec.yaml'));
const MEDIDAS = le(path.join(CATALOGO, 'measures', 'reincidencia.measures.yaml'));

/** O DAX de uma medida, do `- name:` dela até a próxima. */
function daxDe(nome: string): string {
  const inicio = MEDIDAS.indexOf(`- name: ${nome}\n`);
  const inicioCitado = MEDIDAS.indexOf(`- name: "${nome}"\n`);
  const i = inicio >= 0 ? inicio : inicioCitado;
  assert.ok(i >= 0, `medida ${nome} sumiu de reincidencia.measures.yaml`);
  const fim = MEDIDAS.indexOf('\n- name:', i + 1);
  return MEDIDAS.slice(i, fim < 0 ? undefined : fim);
}

test('o passo M "Data Inserida" data a REINCIDÊNCIA pela instalação', () => {
  assert.match(
    QUERY,
    /#"Data Inserida" = Table\.AddColumn\(#"Duplicatas Removidas", "Data", each DateTime\.Date\(\[data_instalacao\]\), type date\)/,
    'a coluna Data voltou para data_suporte — é a regra do Relatório Instalação, não a do Gerencial',
  );
});

test('MTD e 30 dias contam pela data da instalação', () => {
  for (const nome of ['CASOS MÊS ATUAL (MTD)', 'MANUTENÇÕES ÚLTIMOS 30 DIAS']) {
    const dax = daxDe(nome);
    assert.match(dax, /ALL\('REINCIDÊNCIA'\[data_instalacao\]\)/, `${nome}: o recorte tem de ser data_instalacao`);
    assert.doesNotMatch(dax, /data_suporte/, `${nome}: voltou a contar pela data da manutenção`);
  }
});

test('Porcentagem divide pelos 3 tipos de instalação de fibra', () => {
  const dax = daxDe('Porcentagem');
  assert.doesNotMatch(dax, /\[CONTAGEM INSTALADO FIBRA\]/, 'voltou o denominador de um tipo só');
  for (const tipo of [
    '"TEC - Instalação de Fibra"',
    '"#HR - TEC - Instalação de Fibra"',
    '"TEC - Instalação de Fibra – CORPORATIVO"',
  ]) {
    assert.ok(dax.includes(tipo), `Porcentagem sem o tipo ${tipo}`);
  }
});
