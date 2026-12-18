// A entrada pelo HUBBI (`src/hub-sso.ts`) e o HUB_ONLY, ponta a ponta: o token do HUBBI
// conferido (algoritmo fixo, assinatura, datas, cartão, domínio, uso único), a sessão da
// ABA no cabeçalho `Authorization`, o bilhete do tempo real, e o que o HUB_ONLY fecha.
// Mesmo padrão de `seguranca.test.ts`: `Servidor` real, `listen(0)`, `fetch` de verdade.

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import type http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { Servidor } from '../src/servidor.ts';
import {
  ErroHub,
  confereTokenHub,
  criaRegistroDeUso,
  leConfigDoHub,
  type ConfigDoHub,
} from '../src/hub-sso.ts';
import { criaSessao, identificaPorSessao, type Sessoes } from '../src/identidade.ts';
import { decideLogin } from '../src/portao-login.ts';
import { ACESSO_LIBERADO } from './fixtures/acesso.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const WEB = path.join(ROOT, 'frontend', 'dist');

const SEGREDO = 'segredo-de-teste-do-hubbi-com-mais-de-32-caracteres';
const CARTAO = 'cartao-instalacao';
const AGORA_MS = Date.parse('2026-12-17T12:00:00.000Z');
const AGORA_S = Math.floor(AGORA_MS / 1000);

const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');

/** Um token como o HUBBI emite; `extra` sobrescreve o payload, `cab` o cabeçalho. */
function tokenDoHub(
  extra: Record<string, unknown> = {},
  { segredo = SEGREDO, cab = { alg: 'HS256', typ: 'JWT' } as Record<string, unknown> } = {},
): string {
  const corpo = {
    sub: '123',
    email: 'Fulano@Sebratel.com.br',
    name: 'Fulano de Tal',
    appId: CARTAO,
    aud: 'https://instalacao.exemplo',
    iss: 'hubbi',
    jti: crypto.randomUUID(),
    iat: AGORA_S - 10,
    exp: AGORA_S + 290,
    ...extra,
  };
  const base = `${b64(cab)}.${b64(corpo)}`;
  const sig = crypto.createHmac('sha256', segredo).update(base).digest('base64url');
  return `${base}.${sig}`;
}

const confere = (token: unknown, appIds: readonly string[] = [CARTAO], usados = criaRegistroDeUso()) =>
  confereTokenHub(token, { segredo: SEGREDO, appIds, usados, dominio: 'sebratel.com.br', agora: AGORA_S });

const motivo = (fn: () => unknown): string => {
  try {
    fn();
  } catch (e) {
    if (e instanceof ErroHub) return e.motivo;
    throw e;
  }
  return '(aceitou)';
};

// ----------------------------------------------------------- o token do HUBBI

test('token válido entra, com o e-mail normalizado e o nome', () => {
  assert.deepEqual(confere(tokenDoHub()), { email: 'fulano@sebratel.com.br', nome: 'Fulano de Tal' });
});

test('reuso do mesmo token é recusado; recusa por outro motivo não queima o uso', () => {
  const usados = criaRegistroDeUso();
  const token = tokenDoHub();
  assert.equal(motivo(() => confere(token, ['outro-cartao'], usados)), 'cartao fora da lista');
  confere(token, [CARTAO], usados);
  assert.equal(motivo(() => confere(token, [CARTAO], usados)), 'reuso');
});

test('vencido, emitido no futuro e validade longa são recusados', () => {
  assert.equal(motivo(() => confere(tokenDoHub({ iat: AGORA_S - 400, exp: AGORA_S - 1 }))), 'vencido');
  assert.equal(motivo(() => confere(tokenDoHub({ iat: AGORA_S + 120, exp: AGORA_S + 400 }))), 'emitido no futuro');
  assert.equal(motivo(() => confere(tokenDoHub({ iat: AGORA_S, exp: AGORA_S + 3600 }))), 'validade longa demais');
});

test('assinatura com outro segredo é recusada', () => {
  assert.equal(motivo(() => confere(tokenDoHub({}, { segredo: 'outro-segredo-qualquer-com-32-caracteres!' }))), 'assinatura');
});

test('alg none e RS256 são recusados antes da assinatura', () => {
  const semAssinatura = `${b64({ alg: 'none', typ: 'JWT' })}.${b64({ email: 'a@sebratel.com.br', appId: CARTAO })}.`;
  assert.equal(motivo(() => confere(semAssinatura)), 'algoritmo');
  assert.equal(motivo(() => confere(tokenDoHub({}, { cab: { alg: 'RS256', typ: 'JWT' } }))), 'algoritmo');
  assert.equal(motivo(() => confere('isto-nao-e-jwt')), 'formato');
});

test('cartão fora da lista é recusado; lista com 2 ids aceita os dois', () => {
  assert.equal(motivo(() => confere(tokenDoHub({ appId: 'outro' }))), 'cartao fora da lista');
  const hub = leConfigDoHub({ HUB_SSO_SECRET: SEGREDO, HUB_APP_ID: ` ${CARTAO} , segundo-cartao ` });
  assert.deepEqual(hub.appIds, [CARTAO, 'segundo-cartao']);
  assert.equal(confere(tokenDoHub({ appId: 'segundo-cartao' }), hub.appIds).email, 'fulano@sebratel.com.br');
  assert.equal(confere(tokenDoHub({ appId: CARTAO }), hub.appIds).email, 'fulano@sebratel.com.br');
});

test('e-mail de fora do domínio é recusado, inclusive com o domínio no meio', () => {
  for (const email of ['fulano@gmail.com', 'x@sebratel.com.br.evil.com', 'a@b@sebratel.com.br', '']) {
    assert.equal(motivo(() => confere(tokenDoHub({ email }))), 'dominio', email);
  }
});

// ----------------------------------------------------------- as variáveis

test('HUB_ONLY sem segredo (ou sem cartão, ou com segredo curto) é ignorado', () => {
  assert.equal(leConfigDoHub({ HUB_ONLY: 'true' }).only, false);
  assert.equal(leConfigDoHub({ HUB_ONLY: 'true' }).onlyIgnorado, true);
  assert.equal(leConfigDoHub({ HUB_ONLY: 'true', HUB_SSO_SECRET: SEGREDO }).only, false);
  assert.equal(leConfigDoHub({ HUB_ONLY: 'true', HUB_SSO_SECRET: 'curto', HUB_APP_ID: CARTAO }).only, false);
  assert.equal(leConfigDoHub({ HUB_ONLY: 'true', HUB_SSO_SECRET: SEGREDO, HUB_APP_ID: CARTAO }).only, true);
  // Sem nenhuma variável: desligado, e o portão de login decide como sempre.
  assert.deepEqual(leConfigDoHub({}).sso, false);
  assert.equal(decideLogin({ NODE_ENV: 'production' }).tipo, 'recusa');
});

test('HUB_ONLY desliga o SEM_LOGIN; a entrada pelo HUBBI conta como provedor', () => {
  const env = { HUB_ONLY: 'true', HUB_SSO_SECRET: SEGREDO, HUB_APP_ID: CARTAO, SEM_LOGIN: '1' };
  assert.deepEqual(decideLogin(env), { tipo: 'exige-credencial', semLogin: false });
  assert.deepEqual(decideLogin({ ...env, HUB_ONLY: 'false', SEM_LOGIN: '1' }), { tipo: 'sem-login-declarado', semLogin: true });
});

// ----------------------------------------------------------- a sessão (unidade)

function pedido(cabecalhos: Record<string, string>): http.IncomingMessage {
  return { headers: cabecalhos } as unknown as http.IncomingMessage;
}

test('com HUB_ONLY, sessão antiga (Google) cai e o cookie não leva a sessão do HUBBI', () => {
  const sessoes: Sessoes = new Map();
  const google = criaSessao(sessoes, 'a@sebratel.com.br', 8, { agora: AGORA_MS });
  const hub = criaSessao(sessoes, 'a@sebratel.com.br', 8, { agora: AGORA_MS, via: 'hub' });
  const politica = { agora: AGORA_MS, exigeHub: true };

  assert.equal(identificaPorSessao(sessoes, pedido({ cookie: `sessao=${google}` }), politica), null);
  assert.equal(identificaPorSessao(sessoes, pedido({ authorization: `Bearer ${google}` }), politica), null);
  assert.equal(sessoes.has(google), false, 'a sessão antiga sai da memória');
  assert.equal(identificaPorSessao(sessoes, pedido({ cookie: `sessao=${hub}` }), politica), null, 'cookie não conta');
  assert.equal(identificaPorSessao(sessoes, pedido({ authorization: `Bearer ${hub}` }), politica)?.via, 'hub');
  // Sem HUB_ONLY, o cookie segue valendo como sempre.
  const outra = criaSessao(sessoes, 'b@sebratel.com.br', 8, { agora: AGORA_MS });
  assert.equal(identificaPorSessao(sessoes, pedido({ cookie: `sessao=${outra}` }), { agora: AGORA_MS })?.usuario, 'b@sebratel.com.br');
});

// ----------------------------------------------------------- o servidor

function dirVazio(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'api-hub-'));
}

async function sobe(hub: ConfigDoHub | null, extra: { firebaseProjectId?: string } = {}) {
  const servidor = new Servidor({
    acesso: ACESSO_LIBERADO,
    root: ROOT,
    snapshotDir: dirVazio(),
    webDir: WEB,
    agora: () => new Date(AGORA_MS),
    ...(hub ? { hub } : {}),
    ...extra,
  });
  const servidorHttp = servidor.criaHttp();
  await new Promise<void>((ok) => servidorHttp.listen(0, '127.0.0.1', ok));
  const { port } = servidorHttp.address() as { port: number };
  const base = `http://127.0.0.1:${port}`;
  return {
    busca: (rota: string, init?: RequestInit) => fetch(`${base}${rota}`, init),
    entra: async (token: string) =>
      fetch(`${base}/auth/hub`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ token }),
      }),
    fecha: () =>
      new Promise<void>((ok) => {
        servidor.destroi();
        servidorHttp.close(() => ok());
      }),
  };
}

const HUB_ONLY = leConfigDoHub({ HUB_SSO_SECRET: SEGREDO, HUB_APP_ID: `${CARTAO},segundo-cartao`, HUB_ONLY: 'true' });

test('servidor: token válido vira sessão da aba (sem cookie); reuso e lixo levam 401', async () => {
  const s = await sobe(HUB_ONLY, { firebaseProjectId: 'projeto-teste' });
  try {
    const token = tokenDoHub();
    const r = await s.entra(token);
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('set-cookie'), null, 'a sessão do HUBBI não vai para cookie');
    const corpo = (await r.json()) as { token: string; usuario: string; expiraEm: string };
    assert.equal(corpo.usuario, 'fulano@sebratel.com.br');
    assert.equal(Date.parse(corpo.expiraEm), AGORA_MS + 8 * 3_600_000);

    const comSessao = { headers: { authorization: `Bearer ${corpo.token}` } };
    assert.deepEqual(await (await s.busca('/auth/sessao', comSessao)).json(), { logado: true });
    assert.equal((await s.busca('/api/dashboards', comSessao)).status, 200);

    assert.equal((await s.entra(token)).status, 401, 'reuso');
    assert.equal((await s.entra(tokenDoHub({ appId: 'outro' }))).status, 401, 'cartão fora da lista');
  } finally {
    await s.fecha();
  }
});

test('servidor: com HUB_ONLY, rota de dados sem sessão é 401 (sem dev-local) e outro login é 403', async () => {
  // Sem Firebase nem Google: antes, isto caía no bypass `dev-local`.
  const s = await sobe(HUB_ONLY);
  try {
    assert.equal((await s.busca('/api/dashboards')).status, 401);
    assert.deepEqual(await (await s.busca('/auth/sessao')).json(), { logado: false });
    for (const rota of ['/auth/google', '/auth/firebase', '/auth/interno']) {
      const r = await s.busca(rota, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ idToken: 'x', token: 'x' }),
      });
      assert.equal(r.status, 403, rota);
      assert.equal(((await r.json()) as { codigo?: string }).codigo, 'HUB_ONLY');
    }
    assert.deepEqual(await (await s.busca('/auth/config')).json(), {
      hub: true,
      hubOnly: true,
      hubUrl: 'https://bi.sebratel.net.br',
    });
  } finally {
    await s.fecha();
  }
});

test('servidor: HUB_ONLY libera o HUBBI no frame-ancestors e tira o X-Frame-Options', async () => {
  const s = await sobe(HUB_ONLY);
  try {
    const r = await s.busca('/auth/config');
    assert.equal(r.headers.get('x-frame-options'), null);
    assert.match(r.headers.get('content-security-policy') ?? '', /frame-ancestors 'self' https:\/\/bi\.sebratel\.net\.br /);
  } finally {
    await s.fecha();
  }
});

test('servidor: sem as variáveis HUB_*, nada muda (DENY, sem entrada pelo HUBBI)', async () => {
  const s = await sobe(null, { firebaseProjectId: 'projeto-teste' });
  try {
    const r = await s.busca('/auth/config');
    assert.deepEqual(await r.json(), { hub: false, hubOnly: false, hubUrl: 'https://bi.sebratel.net.br' });
    assert.equal(r.headers.get('x-frame-options'), 'DENY');
    assert.match(r.headers.get('content-security-policy') ?? '', /frame-ancestors 'none'/);
    assert.equal((await s.entra(tokenDoHub())).status, 404);
    assert.equal((await s.busca('/api/dashboards')).status, 401);
  } finally {
    await s.fecha();
  }
});

test('servidor: o tempo real da sessão do HUBBI abre com bilhete de uso único', async () => {
  const s = await sobe(HUB_ONLY);
  try {
    const { token } = (await (await s.entra(tokenDoHub())).json()) as { token: string };
    const comSessao = { headers: { authorization: `Bearer ${token}` } };
    const { bilhete } = (await (await s.busca('/api/eventos/bilhete', comSessao)).json()) as { bilhete: string };
    assert.equal(typeof bilhete, 'string');

    const ctrl = new AbortController();
    const sse = await s.busca(`/api/eventos?bilhete=${bilhete}`, { signal: ctrl.signal });
    assert.equal(sse.status, 200);
    assert.match(sse.headers.get('content-type') ?? '', /text\/event-stream/);
    ctrl.abort();
    await sse.body?.cancel().catch(() => undefined);

    assert.equal((await s.busca(`/api/eventos?bilhete=${bilhete}`)).status, 401, 'bilhete já usado');
    assert.equal((await s.busca('/api/eventos?bilhete=inventado')).status, 401);
    assert.equal((await s.busca('/api/eventos')).status, 401, 'sem cookie nem bilhete');
  } finally {
    await s.fecha();
  }
});
