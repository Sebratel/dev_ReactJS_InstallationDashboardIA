import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { QueryRegistry } from '../../query-engine/src/registry.ts';
import {
  aplicaTiposProtocoloNoSql,
  acrescentaTiposNovosNaAlocacao,
  ANCORA_ALOCACAO_PATRIMONIO,
  aplicaTiposNaQuery,
  fonteDeTiposAtivos,
  IDS_GERAIS_PADRAO,
} from '../src/tipos-protocolo-sql.ts';

test('mantém o SQL byte a byte igual quando os IDs ativos são idênticos aos 14 padrão', () => {
  const sql =
    "SELECT * FROM assignment_incidents ai JOIN incident_types it ON it.id = ai.incident_type_id " +
    "WHERE it.id IN ('12', '1014', '1297', '1254', '1255', '1256', '1136', '249', '268', '1160', '1015', '279', '15', '1298')";
  assert.equal(aplicaTiposProtocoloNoSql(sql, IDS_GERAIS_PADRAO), sql);
  assert.equal(aplicaTiposProtocoloNoSql(sql, []), sql);
});

test('substitui apenas a lista dos 14 IDs gerais e preserva subconjuntos específicos (troca, equipes)', () => {
  const sql = [
    "WHERE it.id IN ('12','1014','1297','1254','1255','1256','1136','249','268','1160','1015','279','15','1298')",
    "AND it.id IN ('15','1298','1256')",
    "AND t.id IN ('1050', '65', '1065')",
    "AND b._tipo IN ('12', '1014', '1297', '1254', '1255', '1256', '1136', '249', '268', '1160', '1015', '279', '15', '1298')",
  ].join('\n');

  const novos = [...IDS_GERAIS_PADRAO, 1500];
  const resultado = aplicaTiposProtocoloNoSql(sql, novos);

  const esperadoLista =
    "IN ('12', '15', '249', '268', '279', '1014', '1015', '1136', '1160', '1254', '1255', '1256', '1297', '1298', '1500')";
  const linhas = resultado.split('\n');
  assert.equal(linhas[0], `WHERE it.id ${esperadoLista}`);
  assert.equal(linhas[1], "AND it.id IN ('15','1298','1256')");
  assert.equal(linhas[2], "AND t.id IN ('1050', '65', '1065')");
  assert.equal(linhas[3], `AND b._tipo ${esperadoLista}`);
});

test('fonteDeTiposAtivos: lê uma vez por TTL, normaliza e guarda a última lista boa', async () => {
  let relogio = 0;
  const respostas: (readonly number[] | null | Error)[] = [[1342, 12, 12], null, new Error('fora'), [15]];
  let leituras = 0;
  const fonte = fonteDeTiposAtivos(
    async () => {
      const r = respostas[leituras++]!;
      if (r instanceof Error) throw r;
      return r;
    },
    { ttlMs: 1_000, agora: () => relogio },
  );
  assert.deepEqual(await fonte(), [12, 1342]);
  assert.deepEqual(await fonte(), [12, 1342], 'dentro do TTL não relê');
  assert.equal(leituras, 1);
  relogio = 1_000;
  assert.deepEqual(await fonte(), [12, 1342], 'null do banco mantém a última boa');
  relogio = 2_000;
  assert.deepEqual(await fonte(), [12, 1342], 'erro mantém a última boa');
  relogio = 3_000;
  assert.deepEqual(await fonte(), [15]);
  assert.equal(leituras, 4);
});

test('fonteDeTiposAtivos: pedidos simultâneos dividem a mesma leitura; sem lista boa, null', async () => {
  let leituras = 0;
  const fonte = fonteDeTiposAtivos(async () => {
    leituras += 1;
    return null;
  });
  assert.deepEqual(await Promise.all([fonte(), fonte(), fonte()]), [null, null, null]);
  assert.equal(leituras, 1);
});

// 14/12/2026: o tipo novo chegava na PROTOCOLOS GERAL, mas a DATA INSTALAÇÃO dele vem da
// alocação de patrimônio, que tinha lista própria — nascia "Não Instalado" e sumia das
// páginas de instalação. Na alocação a regra é só ACRESCENTAR os tipos novos.
const SPECS = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'specs');
const catalogo = QueryRegistry.fromSpecsDir(SPECS);
const COM_NOVOS = [...IDS_GERAIS_PADRAO, 1322, 1323, 1342];

test('a âncora da alocação existe exatamente uma vez no SQL da spec', () => {
  const sql = catalogo.get('alocacao-patrimonio').sql!;
  assert.equal(sql.split(ANCORA_ALOCACAO_PATRIMONIO).length, 2, 'a cadeia de or da alocacao-patrimonio mudou');
});

test('alocacao-patrimonio: tipos novos entram no fim da cadeia; sem tipo novo, SQL idêntico', () => {
  const sql = catalogo.get('alocacao-patrimonio').sql!;
  const novo = aplicaTiposNaQuery('alocacao-patrimonio', sql, COM_NOVOS);
  assert.ok(novo.includes("it.id = '1015' or it.id IN ('1322', '1323', '1342'))"));
  assert.equal(novo.replace(" or it.id IN ('1322', '1323', '1342')", ''), sql, 'mudou mais do que a cadeia');
  assert.equal(aplicaTiposNaQuery('alocacao-patrimonio', sql, IDS_GERAIS_PADRAO), sql);
  // Desativar um dos 14 sem cadastrar tipo novo não mexe na alocação.
  assert.equal(aplicaTiposNaQuery('alocacao-patrimonio', sql, IDS_GERAIS_PADRAO.filter((id) => id !== 279)), sql);
  assert.equal(acrescentaTiposNovosNaAlocacao('sem a âncora', COM_NOVOS), 'sem a âncora');
});

test('produtividade: a lista de 11 da alocação ganha os novos; a de 12 dos auxiliares e a da troca não mudam', () => {
  const sql = catalogo.get('protocolos-produtividade').sql!;
  const novo = aplicaTiposNaQuery('protocolos-produtividade', sql, COM_NOVOS);
  assert.ok(novo.includes("IN ('12', '15', '249', '279', '1014', '1015', '1136', '1254', '1255', '1297', '1298', '1322', '1323', '1342')"));
  assert.ok(novo.includes("b._tipo IN ('12','1014','1297','1254','1255','1136','249','268','1160','1015','15', '1298')"));
  assert.ok(novo.includes("AND it.id IN ('15','1298','1256')"));
  assert.equal((novo.match(/'1342'/g) ?? []).length, 3, 'duas listas gerais e a da alocação');
  assert.equal(aplicaTiposNaQuery('protocolos-produtividade', sql, IDS_GERAIS_PADRAO), sql);
});

test('query fora da lista dinâmica volta intacta', () => {
  const sql = catalogo.get('protocolos-auxiliares').sql!;
  assert.equal(aplicaTiposNaQuery('protocolos-auxiliares', sql, COM_NOVOS), sql);
});
