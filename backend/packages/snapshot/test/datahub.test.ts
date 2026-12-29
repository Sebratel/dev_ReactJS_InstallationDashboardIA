import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  baixaConjunto,
  converteLinhas,
  converteValor,
  DataHubError,
  instanteDeSaoPaulo,
  leCatalogoDataHub,
  recusaPorVariacao,
  type ConsultaDataHub,
} from '../src/datahub.ts';

const ROOT = path.resolve(import.meta.dirname, '..', '..', '..', '..');

function catalogo(conteudo: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'datahub-'));
  const arq = path.join(dir, 'datahub.yaml');
  fs.writeFileSync(arq, conteudo);
  return arq;
}

const YAML_OK = `formato: 1
ligado: true
consultas:
  q1:
    conjunto: prata-q1
    colunas:
      - { nome: "SOLICITACAO", tipo: texto }
      - { nome: "DATA CRIADO", tipo: data }
`;

test('catálogo: lê, aplica padrões e respeita a chave de volta', () => {
  const arq = catalogo(YAML_OK);
  const c = leCatalogoDataHub(arq, {});
  assert.equal(c.ligado, true);
  const q = c.consultas.get('q1')!;
  assert.equal(q.conjunto, 'prata-q1');
  assert.equal(q.idadeMaximaMin, 120);
  assert.equal(q.variacaoMaxima, 0.1);
  assert.equal(leCatalogoDataHub(arq, { DATAHUB_REFRESH: 'desligado' }).ligado, false);
  assert.equal(leCatalogoDataHub(catalogo(YAML_OK.replace('ligado: true', 'ligado: false')), {}).ligado, false);
  assert.equal(leCatalogoDataHub(path.join(os.tmpdir(), 'nao-existe.yaml'), {}).ligado, false);
});

test('catálogo: recusa tipo desconhecido e coluna repetida em caixa diferente', () => {
  assert.throws(() => leCatalogoDataHub(catalogo(YAML_OK.replace('tipo: data', 'tipo: inteiro')), {}), DataHubError);
  assert.throws(
    () => leCatalogoDataHub(catalogo(YAML_OK.replace('"DATA CRIADO"', '"solicitacao"')), {}),
    /repetida/,
  );
});

test('catálogo do repositório: carrega e cada coluna tem tipo válido', () => {
  const c = leCatalogoDataHub(path.join(ROOT, 'backend', 'specs', '_catalog', 'datahub.yaml'), {});
  assert.ok(c.consultas.size >= 1);
  for (const q of c.consultas.values()) assert.ok(q.colunas.length > 0, q.query);
});

/** fetch falso: serve `linhas` em páginas, como a API pública do Data Hub. */
function fetchFalso(linhas: object[], opts: { mudaTotalNaPagina?: number; status?: number } = {}): typeof fetch {
  let pagina = 0;
  return (async (url: string | URL, init?: RequestInit) => {
    const u = new URL(String(url));
    assert.equal((init?.headers as Record<string, string>)['X-Api-Token'], 'tk');
    assert.equal(u.searchParams.has('token'), false, 'token nunca na URL');
    if (opts.status) return new Response(JSON.stringify({ error: 'Este token não tem acesso' }), { status: opts.status });
    const limit = Number(u.searchParams.get('limit'));
    const offset = Number(u.searchParams.get('offset'));
    pagina++;
    const total = opts.mudaTotalNaPagina === pagina ? linhas.length + 1 : linhas.length;
    return new Response(JSON.stringify({ total, rows: linhas.slice(offset, offset + limit) }), { status: 200 });
  }) as typeof fetch;
}

const linhas = (n: number) => Array.from({ length: n }, (_, i) => ({ SOLICITACAO: `S${i}` }));

test('baixaConjunto: junta as páginas e confere o total', async () => {
  const r = await baixaConjunto('c', { baseUrl: 'http://hub/api/public/v1/', token: 'tk', tamanhoPagina: 3, fetchImpl: fetchFalso(linhas(7)) });
  assert.equal(r.length, 7);
  assert.equal((r[6] as { SOLICITACAO: string }).SOLICITACAO, 'S6');
});

test('baixaConjunto: conjunto que muda no meio do download é recusado', async () => {
  await assert.rejects(
    baixaConjunto('c', { baseUrl: 'http://hub', token: 'tk', tamanhoPagina: 3, fetchImpl: fetchFalso(linhas(7), { mudaTotalNaPagina: 2 }) }),
    /mudou durante o download/,
  );
});

test('baixaConjunto: erro do Data Hub sobe com a mensagem dele; sem token nem tenta', async () => {
  await assert.rejects(
    baixaConjunto('c', { baseUrl: 'http://hub', token: 'tk', fetchImpl: fetchFalso([], { status: 403 }) }),
    /403 — Este token não tem acesso/,
  );
  await assert.rejects(baixaConjunto('c', { baseUrl: 'http://hub', token: '' }), /DATAHUB_TOKEN ausente/);
});

test('converteValor: cada tipo sai como a camada M deixava', () => {
  assert.equal(converteValor(1481704, 'texto', 'c'), '1481704');
  assert.equal(converteValor('3', 'numero', 'c'), 3);
  assert.equal((converteValor('2026-01-06', 'data', 'c') as Date).toISOString(), '2026-01-06T00:00:00.000Z');
  assert.equal((converteValor('2026-01-06 00:00:00', 'data', 'c') as Date).toISOString(), '2026-01-06T00:00:00.000Z');
  assert.equal((converteValor('2026-01-06 14:02:26.3155', 'data_hora', 'c') as Date).toISOString(), '2026-01-06T14:02:26.315Z');
  assert.equal((converteValor('11:20:45.63685', 'hora', 'c') as Date).toISOString(), '1899-12-30T11:20:45.636Z');
  assert.equal(converteValor('11:20:45.636850', 'hora_texto', 'c'), '11:20:45.63685');
  assert.equal(converteValor('09:00:00', 'hora_texto', 'c'), '09:00:00');
  assert.equal(converteValor(null, 'data', 'c'), null);
  assert.throws(() => converteValor('ontem', 'data', 'c'), DataHubError);
  assert.throws(() => converteValor('abc', 'numero', 'c'), DataHubError);
});

const CONSULTA: ConsultaDataHub = {
  query: 'q1',
  conjunto: 'prata-q1',
  idadeMaximaMin: 120,
  variacaoMaxima: 0.1,
  colunas: [
    { nome: 'SOLICITACAO', tipo: 'texto' },
    { nome: 'DATA CRIADO', tipo: 'data' },
  ],
};
const AGORA = new Date('2026-12-28T16:00:00Z'); // 13:00 em São Paulo

test('converteLinhas: chaves normalizadas, sem a coluna de controle', () => {
  const r = converteLinhas(
    [{ SOLICITACAO: 'S1', 'DATA CRIADO': '2026-12-01', _ATUALIZADO_EM: '2026-12-28 12:30:00' }],
    CONSULTA,
    AGORA,
  );
  assert.deepEqual(Object.keys(r.linhas[0]!), ['solicitacao', 'data criado']);
  assert.equal(r.atualizadoEm.toISOString(), '2026-12-28T15:30:00.000Z');
});

test('converteLinhas: recusa vazio, coluna ausente e dado velho', () => {
  assert.throws(() => converteLinhas([], CONSULTA, AGORA), /vazio/);
  assert.throws(
    () => converteLinhas([{ SOLICITACAO: 'S1', _ATUALIZADO_EM: '2026-12-28 12:30:00' }], CONSULTA, AGORA),
    /sem as colunas DATA CRIADO/,
  );
  assert.throws(
    () => converteLinhas([{ SOLICITACAO: 'S1', 'DATA CRIADO': null, _ATUALIZADO_EM: '2026-12-28 10:00:00' }], CONSULTA, AGORA),
    /velho — materializado há 180 min/,
  );
  assert.throws(() => converteLinhas([{ SOLICITACAO: 'S1', 'DATA CRIADO': null }], CONSULTA, AGORA), /_ATUALIZADO_EM/);
});

test('instanteDeSaoPaulo: texto sem fuso é hora de São Paulo', () => {
  assert.equal(instanteDeSaoPaulo('2026-12-31 23:30:00')!.toISOString(), '2027-01-01T02:30:00.000Z');
  assert.equal(instanteDeSaoPaulo(42), null);
});

test('recusaPorVariacao: teto de variação, livre na virada do ano de São Paulo', () => {
  assert.equal(recusaPorVariacao(105, { linhas: 100, geradoEm: '2026-12-28T15:00:00Z' }, AGORA, 0.1), null);
  assert.match(recusaPorVariacao(50, { linhas: 100, geradoEm: '2026-12-28T15:00:00Z' }, AGORA, 0.1)!, /50\.0%/);
  // 31/12 23:30 em SP (já 2027 em UTC) contra 01/01 00:30 em SP: virou o ano DAQUI.
  const virada = new Date('2027-01-01T03:30:00Z');
  assert.equal(recusaPorVariacao(5, { linhas: 100_000, geradoEm: '2027-01-01T02:30:00Z' }, virada, 0.1), null);
  assert.equal(recusaPorVariacao(5, null, AGORA, 0.1), null);
});
