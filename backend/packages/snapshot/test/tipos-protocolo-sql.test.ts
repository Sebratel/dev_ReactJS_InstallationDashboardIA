import assert from 'node:assert/strict';
import test from 'node:test';
import {
  aplicaTiposProtocoloNoSql,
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
