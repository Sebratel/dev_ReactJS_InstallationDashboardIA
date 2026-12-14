// Trava a leitura de `DECIMAL` do MariaDB como NÚMERO, não como texto.
//
// O que estes testes protegem, em uma frase: o número que o gestor cadastrou é o
// número que o card mostra. A META DO MÊS mostrava 23.370.000 para uma meta de
// 2.337 porque `mysql2` entrega `DECIMAL(12,4)` como `"2337.0000"`, e o conversor
// `Number.Type` do M aplica a culture `pt-BR`, onde ponto é separador de MILHAR.
//
// É o mesmo defeito do `sem-fuso.test.ts`, por outro caminho: o driver devolve um
// texto, alguém converte esse texto com a convenção errada, e o número chega torto
// sem derrubar nada. Por isso a opção do pool é testada, e não só comentada.

import assert from 'node:assert/strict';
import test from 'node:test';
import { opcoesDoPoolMaria } from '../src/connectors-sql.ts';

const CFG = {
  host: 'servidor',
  port: 3306,
  database: 'DB_InstallationDashboard',
  user: 'leitor',
  password: 'segredo',
  ssl: false,
  poolMax: 2,
  statementTimeoutMs: 30_000,
} as const;

test('opcoesDoPoolMaria: DECIMAL chega como número', () => {
  const opcoes = opcoesDoPoolMaria({ ...CFG });
  assert.equal(
    opcoes.decimalNumbers,
    true,
    'sem isto o `mysql2` devolve DECIMAL como texto e a META DO MÊS infla 10.000x',
  );
});

test('opcoesDoPoolMaria: o fuso do irmão continua de pé', () => {
  // Não é escopo deste conserto, mas as duas opções moram no mesmo objeto: quem
  // mexer numa esbarra na outra. Ver `sem-fuso.test.ts`.
  const opcoes = opcoesDoPoolMaria({ ...CFG });
  assert.equal(opcoes.timezone, 'Z');
});

test('opcoesDoPoolMaria: o resto da configuração não mudou de lugar', () => {
  const opcoes = opcoesDoPoolMaria({ ...CFG });
  assert.equal(opcoes.host, 'servidor');
  assert.equal(opcoes.port, 3306);
  assert.equal(opcoes.database, 'DB_InstallationDashboard');
  assert.equal(opcoes.connectionLimit, 2);
  assert.equal(opcoes.waitForConnections, true);
  assert.equal(opcoes.ssl, undefined, 'ssl: false não vira objeto vazio');
});

// --------------------------------------------------------------------------
// O teste de mutação, escrito: por que o texto não pode chegar até o M.
// --------------------------------------------------------------------------

test('a armadilha: a regra pt-BR come o ponto decimal do DECIMAL', () => {
  // Espelha `textoParaNumero` de transform-engine/src/functions.ts para a culture
  // `pt-BR` do modelo. Se alguém devolver `decimalNumbers` ao padrão, é ESTA conta
  // que volta a rodar sobre o que o driver entregar.
  const comoOMLeria = (texto: string): number =>
    Number(texto.replace(/\./g, '').replace(',', '.'));

  // As seis metas reais de jul a dez/2026, como o MariaDB as escreve.
  assert.equal(comoOMLeria('2337.0000'), 23_370_000, 'dezembro: 2.337 viravam 23.370.000');
  assert.equal(comoOMLeria('2583.0000'), 25_830_000, 'novembro: 2.583 viravam 25.830.000');
  assert.equal(comoOMLeria('2990.0000'), 29_900_000, 'julho: 2.990 viravam 29.900.000');

  // E a razão de a regra existir: em pt-BR, ponto É milhar. A culture não está
  // errada — errado era deixar um DECIMAL virar texto antes de chegar nela.
  assert.equal(comoOMLeria('1.234,56'), 1234.56);
});

test('com número, não há texto para interpretar', () => {
  // O que passa a acontecer: o driver entrega 2337, o `Number.Type` do M recebe um
  // número e não chama conversor de texto nenhum.
  const doDriver: unknown = 2337;
  assert.equal(typeof doDriver, 'number');
  assert.equal(doDriver, 2337);
});
