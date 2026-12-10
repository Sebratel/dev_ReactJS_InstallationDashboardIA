// A aba "Metas" (`/api/admin/metas`, mensal desde 07/12/2026): o portão, o CSRF, a
// validação de mês/valor, a gravação por competência e a falha fechada.
//
// O que se prova:
//   - sem a aba `metas`, é 403 do SERVIDOR (não basta a tela esconder o campo);
//   - com a aba, lê as metas mensais + `mesAtual`, e grava para mês atual, futuro ou passado;
//   - gravar um mês novo (ex.: dezembro) NÃO sobrescreve o mês anterior (ex.: novembro);
//   - mês sem meta cadastrada retorna `null` (nunca herda meta de outro mês);
//   - POST sem `Origin` é 403 (CSRF);
//   - mês inválido, valor quebrado, fora de faixa ou meta desconhecida dão 400 e não tocam o banco;
//   - sem loja configurada é 503 — nunca um "salvo" que não salvou.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { ErroDeAcesso, type AcessoDasTelas } from '../src/permissoes.ts';
import {
  ErroDeMeta,
  mesDe,
  validaMes,
  validaMeta,
  validaMetaMensal,
  type IdDeMeta,
  type LojaDeMetas,
  type MetaDeNegocio,
  type MetaMensalSalva,
} from '../src/loja-metas-maria.ts';
import { Servidor } from '../src/servidor.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const WEB = path.join(ROOT, 'frontend', 'dist');

/** Um acesso que libera SÓ as abas da lista — é o que distingue o 403 do 200 aqui. */
function acessoCom(telas: readonly string[]): AcessoDasTelas {
  return {
    podeVer: (_quem, tela) => telas.includes(tela),
    papelDe: () => 'viewer',
    podeGerir: () => false,
    matriz: () => ({ telas: [], pessoas: [], pedidos: [], perfis: [] }),
    muda: () => Promise.reject(new ErroDeAcesso(403, 'teste')),
    estado: () => ({ ok: true, origem: '(teste)' }),
    registraPedido: () => undefined,
    bloqueio: () => null,
    historico: () => Promise.resolve([]),
  };
}

/** Uma loja em memória com o MESMO contrato mensal da de MariaDB — validação inclusive. */
function lojaFalsa(
  iniciais: Record<string, number> = { '2026-11': 2566 },
): LojaDeMetas & { gravacoes: number } {
  const registros = new Map<string, MetaMensalSalva>();
  for (const [mes, valor] of Object.entries(iniciais)) {
    registros.set(mes, {
      mes,
      valor,
      em: '2026-11-12T12:00:00.000Z',
      por: 'semente',
    });
  }
  const estado = {
    gravacoes: 0,
    le: (mesReferencia = '2026-11'): Promise<MetaDeNegocio[]> => {
      const mensal = [...registros.values()].sort((a, b) => b.mes.localeCompare(a.mes));
      const atual = registros.get(mesReferencia);
      return Promise.resolve([
        {
          id: 'meta_mes',
          nome: 'Meta do mês',
          descricao: 'teste',
          casas: 0,
          minimo: 0,
          maximo: 1_000_000,
          valor: atual?.valor ?? null,
          em: atual?.em ?? null,
          por: atual?.por ?? null,
          mensal,
        },
      ]);
    },
    leDoMes: (_id: IdDeMeta, mes: string): Promise<number | null> => {
      const mesValido = validaMes(mes);
      return Promise.resolve(registros.get(mesValido)?.valor ?? null);
    },
    grava: (
      id: unknown,
      mes: unknown,
      valor: unknown,
      porQuem: string,
      mesReferencia = '2026-11',
    ): Promise<MetaDeNegocio[]> => {
      const alvo = validaMetaMensal(id, mes, valor);
      estado.gravacoes += 1;
      registros.set(alvo.mes, {
        mes: alvo.mes,
        valor: alvo.valor,
        em: '2026-12-07T14:00:00.000Z',
        por: porQuem,
      });
      return estado.le(mesReferencia);
    },
  };
  return estado;
}

async function sobe(o: {
  telas: readonly string[];
  metas?: LojaDeMetas;
  agora?: Date;
}): Promise<{
  base: string;
  busca: (rota: string, init?: RequestInit) => Promise<Response>;
  fecha: () => Promise<void>;
}> {
  const instante = o.agora ?? new Date('2026-12-07T15:00:00.000Z');
  const servidor = new Servidor({
    acesso: acessoCom(o.telas),
    root: ROOT,
    snapshotDir: fs.mkdtempSync(path.join(os.tmpdir(), 'api-metas-')),
    webDir: WEB,
    agora: () => instante,
    ...(o.metas ? { metas: o.metas } : {}),
  });
  const servidorHttp: http.Server = servidor.criaHttp();
  await new Promise<void>((ok) => servidorHttp.listen(0, '127.0.0.1', ok));
  const { port } = servidorHttp.address() as { port: number };
  const base = `http://127.0.0.1:${port}`;
  return {
    base,
    busca: (rota, init) => fetch(`${base}${rota}`, init),
    fecha: () =>
      new Promise<void>((ok) => {
        servidor.destroi();
        servidorHttp.close(() => ok());
      }),
  };
}

const postaMeta = (
  base: string,
  valor: unknown,
  mes: unknown = '2026-12',
  id: unknown = 'meta_mes',
): RequestInit => ({
  method: 'POST',
  headers: { 'content-type': 'application/json', origin: base },
  body: JSON.stringify({ id, mes, valor }),
});

test('sem a aba metas, o GET é 403 do servidor', async () => {
  const s = await sobe({ telas: ['visao-geral'], metas: lojaFalsa() });
  try {
    const r = await s.busca('/api/admin/metas');
    assert.equal(r.status, 403);
  } finally {
    await s.fecha();
  }
});

test('sem a aba metas, o POST também é 403 — e nada é gravado', async () => {
  const loja = lojaFalsa();
  const s = await sobe({ telas: [], metas: loja });
  try {
    const r = await s.busca('/api/admin/metas', postaMeta(s.base, 999, '2026-12'));
    assert.equal(r.status, 403);
    assert.equal(loja.gravacoes, 0, 'o 403 tem de barrar ANTES da loja');
  } finally {
    await s.fecha();
  }
});

test('com a aba liberada, lê a lista mensal e NÃO herda meta de novembro em dezembro', async () => {
  const s = await sobe({
    telas: ['metas'],
    metas: lojaFalsa({ '2026-11': 2566 }),
    agora: new Date('2026-12-07T15:00:00.000Z'),
  });
  try {
    const r = await s.busca('/api/admin/metas');
    assert.equal(r.status, 200);
    const corpo = (await r.json()) as { mesAtual: string; metas: MetaDeNegocio[] };
    assert.equal(corpo.mesAtual, '2026-12');
    assert.equal(corpo.metas[0]!.id, 'meta_mes');
    assert.equal(corpo.metas[0]!.valor, null, 'dezembro sem meta não pode herdar novembro');
    assert.equal(corpo.metas[0]!.mensal.length, 1);
    assert.equal(corpo.metas[0]!.mensal[0]!.mes, '2026-11');
    assert.equal(corpo.metas[0]!.mensal[0]!.valor, 2566);
  } finally {
    await s.fecha();
  }
});

test('gravar dezembro e janeiro preserva novembro intacto e registra quem alterou', async () => {
  const loja = lojaFalsa({ '2026-11': 2566 });
  const s = await sobe({
    telas: ['metas'],
    metas: loja,
    agora: new Date('2026-12-07T15:00:00.000Z'),
  });
  try {
    const rDez = await s.busca('/api/admin/metas', postaMeta(s.base, 2700, '2026-12'));
    assert.equal(rDez.status, 200);
    const rJan = await s.busca('/api/admin/metas', postaMeta(s.base, 2850, '2027-01'));
    assert.equal(rJan.status, 200);
    const corpo = (await rJan.json()) as { mesAtual: string; metas: MetaDeNegocio[] };
    const mensal = corpo.metas[0]!.mensal;
    assert.deepEqual(
      mensal.map((item) => [item.mes, item.valor]),
      [
        ['2027-01', 2850],
        ['2026-12', 2700],
        ['2026-11', 2566],
      ],
    );
    assert.equal(corpo.metas[0]!.valor, 2700);
    assert.equal(loja.gravacoes, 2);
    assert.equal(await loja.leDoMes('meta_mes', '2026-10'), null);
    assert.equal(await loja.leDoMes('meta_mes', '2026-11'), 2566);
    assert.equal(await loja.leDoMes('meta_mes', '2027-01'), 2850);
  } finally {
    await s.fecha();
  }
});

test('editar mês passado funciona com a mesma permissão de metas e registra autor', async () => {
  const loja = lojaFalsa({ '2026-11': 2566 });
  const s = await sobe({
    telas: ['metas'],
    metas: loja,
    agora: new Date('2026-12-07T15:00:00.000Z'),
  });
  try {
    const r = await s.busca('/api/admin/metas', postaMeta(s.base, 2600, '2026-11'));
    assert.equal(r.status, 200);
    const corpo = (await r.json()) as { metas: MetaDeNegocio[] };
    assert.equal(corpo.metas[0]!.mensal[0]!.mes, '2026-11');
    assert.equal(corpo.metas[0]!.mensal[0]!.valor, 2600);
    assert.ok(corpo.metas[0]!.mensal[0]!.por.length > 0);
  } finally {
    await s.fecha();
  }
});

test('POST sem Origin é 403 — a proteção de CSRF da gestão vale aqui também', async () => {
  const loja = lojaFalsa();
  const s = await sobe({ telas: ['metas'], metas: loja });
  try {
    const r = await s.busca('/api/admin/metas', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'meta_mes', mes: '2026-12', valor: 1 }),
    });
    assert.equal(r.status, 403);
    assert.equal(loja.gravacoes, 0);
  } finally {
    await s.fecha();
  }
});

test('valor quebrado, mês inválido e meta desconhecida não chegam ao banco', async () => {
  const loja = lojaFalsa({ '2026-11': 2566 });
  const s = await sobe({ telas: ['metas'], metas: loja });
  try {
    for (const valor of [2566.5, -1, 'dois mil', null, 1_000_001]) {
      const r = await s.busca('/api/admin/metas', postaMeta(s.base, valor, '2026-12'));
      assert.equal(r.status, 400, `valor ${String(valor)} devia ser 400`);
    }
    for (const mes of ['', null, '2026-13', '2026-00', '12/2026', '2026-1', '1999-12']) {
      const r = await s.busca('/api/admin/metas', postaMeta(s.base, 2500, mes));
      assert.equal(r.status, 400, `mês ${String(mes)} devia ser 400`);
    }
    const r = await s.busca('/api/admin/metas', postaMeta(s.base, 10, '2026-12', 'meta_inventada'));
    assert.equal(r.status, 400);
    assert.equal(loja.gravacoes, 0, 'nenhuma gravação podia ter acontecido');
  } finally {
    await s.fecha();
  }
});

test('sem loja de metas configurada é 503 — nunca um salvo falso', async () => {
  const s = await sobe({ telas: ['metas'] });
  try {
    assert.equal((await s.busca('/api/admin/metas')).status, 503);
    assert.equal((await s.busca('/api/admin/metas', postaMeta(s.base, 10, '2026-12'))).status, 503);
  } finally {
    await s.fecha();
  }
});

test('validaMeta, validaMes, validaMetaMensal e mesDe cobrem os limites', () => {
  assert.equal(validaMeta('meta_mes', 2566).valor, 2566);
  assert.equal(validaMeta('meta_mes', '2566').valor, 2566, 'texto numérico do corpo JSON vale');
  assert.throws(() => validaMeta('meta_mes', 2566.5), ErroDeMeta);
  assert.throws(() => validaMeta('outra', 1), ErroDeMeta);

  assert.equal(validaMes('2026-11'), '2026-11');
  assert.throws(() => validaMes('2026-13'), ErroDeMeta);
  assert.throws(() => validaMes(202611), ErroDeMeta);

  assert.deepEqual(validaMetaMensal('meta_mes', '2026-12', '2700'), {
    id: 'meta_mes',
    mes: '2026-12',
    valor: 2700,
  });

  // 2026-12-01T01:30:00Z ainda é 30/11 às 22:30 em São Paulo (UTC-3).
  assert.equal(mesDe(new Date('2026-12-01T01:30:00.000Z')), '2026-11');
  assert.equal(mesDe(new Date('2026-12-01T03:00:00.000Z')), '2026-12');
});
