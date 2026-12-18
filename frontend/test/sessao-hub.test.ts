// @vitest-environment jsdom
//
// A sessão do HUBBI na tela (`services/sessaoHub.ts`): o token sai da URL, a sessão fica
// no `sessionStorage` da aba e vai no `Authorization` só para a própria API.

import { afterEach, expect, test, vi } from 'vitest';
import {
  enderecoDosEventos,
  instalaCabecalhoDoHub,
  levaSessaoHub,
  limpaSessaoHub,
  retiraTokenDaUrl,
  tokenDaSessaoHub,
  trocaTokenDoHub,
} from '../src/services/sessaoHub.ts';

afterEach(() => {
  limpaSessaoHub();
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

const respostaJson = (corpo: unknown, status = 200) =>
  new Response(JSON.stringify(corpo), { status, headers: { 'content-type': 'application/json' } });

test('o sso_token sai da URL e o resto (caminho, página, filtros) fica', () => {
  window.history.replaceState(null, '', '/condominios?pagina=visao-geral&sso_token=abc.def.ghi#x');
  expect(retiraTokenDaUrl()).toBe('abc.def.ghi');
  expect(`${window.location.pathname}${window.location.search}${window.location.hash}`).toBe(
    '/condominios?pagina=visao-geral#x',
  );
  expect(retiraTokenDaUrl()).toBeNull();
});

test('a troca guarda a sessão na aba; recusa devolve o motivo e não guarda nada', async () => {
  const expiraEm = new Date(Date.now() + 3_600_000).toISOString();
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValueOnce(respostaJson({ token: 'sessao-1', expiraEm })),
  );
  expect(await trocaTokenDoHub('jwt')).toBeNull();
  expect(tokenDaSessaoHub()).toBe('sessao-1');

  limpaSessaoHub();
  vi.stubGlobal(
    'fetch',
    vi
      .fn()
      .mockResolvedValueOnce(respostaJson({ erro: 'Não foi possível entrar pelo HUBBI.' }, 401)),
  );
  expect(await trocaTokenDoHub('jwt')).toBe('Não foi possível entrar pelo HUBBI.');
  expect(tokenDaSessaoHub()).toBeNull();
});

test('sessão vencida não vale', () => {
  sessionStorage.setItem(
    'inst.sessao-hubbi',
    JSON.stringify({ token: 't', expiraEm: Date.now() - 1 }),
  );
  expect(tokenDaSessaoHub()).toBeNull();
});

test('só a própria API leva a sessão', () => {
  const origem = 'https://painel.exemplo';
  expect(levaSessaoHub('/api/dashboards', origem)).toBe(true);
  expect(levaSessaoHub('/auth/sessao', origem)).toBe(true);
  expect(levaSessaoHub('/assets/app.js', origem)).toBe(false);
  expect(levaSessaoHub('https://identitytoolkit.googleapis.com/api/x', origem)).toBe(false);
  expect(levaSessaoHub('https://painel.exemplo.evil.com/api/x', origem)).toBe(false);
});

test('o fetch embrulhado põe o Authorization só com sessão e só para a API', async () => {
  const original = vi.fn().mockResolvedValue(respostaJson({}));
  const alvo = {
    fetch: original as unknown as typeof fetch,
    location: { origin: 'https://painel.exemplo' },
  };
  instalaCabecalhoDoHub(alvo);

  await alvo.fetch('/api/dashboards');
  expect(original.mock.calls[0]?.[1]).toBeUndefined();

  sessionStorage.setItem(
    'inst.sessao-hubbi',
    JSON.stringify({ token: 'sessao-1', expiraEm: Date.now() + 60_000 }),
  );
  await alvo.fetch('/api/dashboards', { cache: 'no-store' });
  const init = original.mock.calls[1]?.[1] as RequestInit;
  expect(new Headers(init.headers).get('authorization')).toBe('Bearer sessao-1');
  expect(init.cache).toBe('no-store');

  await alvo.fetch('https://tile.openstreetmap.org/1/1/1.png');
  expect(original.mock.calls[2]?.[1]).toBeUndefined();
});

test('o tempo real usa bilhete só com a sessão do HUBBI', async () => {
  expect(await enderecoDosEventos()).toBe('/api/eventos');
  sessionStorage.setItem(
    'inst.sessao-hubbi',
    JSON.stringify({ token: 'sessao-1', expiraEm: Date.now() + 60_000 }),
  );
  vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(respostaJson({ bilhete: 'b-1' })));
  expect(await enderecoDosEventos()).toBe('/api/eventos?bilhete=b-1');
});
