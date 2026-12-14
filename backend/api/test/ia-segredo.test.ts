// A chave do provedor de IA não sai em mensagem de erro (14/12/2026).
//
// O erro do provedor vira `ErroDeIa`, que é `publico`: vai inteiro para quem clicou em
// "Insights" e para o `ultimoTeste` do admin. Um proxy compatível em `baseUrl` que repete o
// cabeçalho no corpo do erro entregava a chave em claro — este teste reprovava no código
// anterior. `semSegredo` (`provedor.ts`) troca a chave cadastrada e qualquer `sk-…`/`AIza…`
// por `[chave oculta]` em todo erro de `conversar` e `modelos`.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { criaLojaDeIaArquivo, ErroDeIa } from '../src/ia/loja-ia.ts';
import { gerarInsightsDoVisual } from '../src/ia/insights.ts';
import { semSegredo } from '../src/ia/provedor.ts';

const CHAVE_SECRETA = 'chave-de-proxy-super-secreta-123456';

test('semSegredo: troca a chave cadastrada e padrões sk-/AIza', () => {
  assert.equal(
    semSegredo(`x ${CHAVE_SECRETA} y`, CHAVE_SECRETA),
    'x [chave oculta] y',
  );
  assert.equal(
    semSegredo('use sk-proj-abcdefghijklmnop', null),
    'use [chave oculta]',
  );
  assert.equal(
    semSegredo('AIzaSyABCDEFGHIJKLMNOPQRSTUVWX!', ''),
    '[chave oculta]!',
  );
  assert.equal(
    semSegredo('cota excedida', CHAVE_SECRETA),
    'cota excedida',
    'texto útil fica',
  );
});

test('erro do provedor que ecoa a chave não leva a chave para a tela, o teste nem os modelos', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ia-segredo-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const loja = criaLojaDeIaArquivo({
    dir,
    env: {},
    fetchFn: async () =>
      new Response(
        JSON.stringify({
          error: {
            message: `Unauthorized: header "Bearer ${CHAVE_SECRETA}" recusado; tente sk-proj-abcdefghijklmnop ou AIzaSyABCDEFGHIJKLMNOPQRSTUVWX`,
          },
        }),
        { status: 401 },
      ),
  });
  await loja.salvar(
    {
      tipo: 'openai',
      modelo: 'gpt-x',
      chave: CHAVE_SECRETA,
      baseUrl: 'https://proxy.interno/v1',
    },
    'admin@sebratel.com.br',
  );

  const leitura = gerarInsightsDoVisual({
    loja,
    pagina: 'visao-geral',
    visualId: 'd9713da4535926b79bd8',
    visualCalculado: {
      id: 'd9713da4535926b79bd8',
      tipo: 'columnChart',
      conteudo: 'grafico',
      dados: {
        series: [{ chave: 's1', nome: 'Solicitações' }],
        pontos: [{ chaves: ['CANOAS'], valores: { s1: 420 } }],
      },
    },
    filtros: [],
    clicados: [],
  });
  await assert.rejects(leitura, (err: Error) => {
    assert.ok(err instanceof ErroDeIa);
    assert.ok(!err.message.includes(CHAVE_SECRETA), err.message);
    assert.ok(!err.message.includes('sk-proj-abcdefghijklmnop'), err.message);
    assert.ok(
      !err.message.includes('AIzaSyABCDEFGHIJKLMNOPQRSTUVWX'),
      err.message,
    );
    assert.match(err.message, /\[chave oculta\]/);
    return true;
  });

  const teste = await loja.testar();
  assert.equal(teste.ok, false);
  assert.ok(
    !String(teste.erro).includes(CHAVE_SECRETA),
    'ultimoTeste não guarda a chave',
  );
  assert.ok(
    !fs.readFileSync(path.join(dir, 'ia.json'), 'utf8').includes(CHAVE_SECRETA),
  );

  await assert.rejects(
    loja.listarModelos({}),
    (err: Error) => !err.message.includes(CHAVE_SECRETA),
  );
});
