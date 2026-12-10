// Gestão de tipos de protocolo (`/api/admin/tipos-protocolo`, `/api/admin/tipos-protocolo/voalle`
// e `/api/tipos-protocolo/ativos`): permissão exclusiva de admin, proteção CSRF, validações,
// impedimento de zerar a lista ativa e integração por token Bearer para scripts externos.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { ErroDeAcesso, type AcessoDasTelas } from '../src/permissoes.ts';
import {
  ErroDeTipoProtocolo,
  validaIdProtocolo,
  validaTipoProtocolo,
  type CatalogoTiposVoalle,
  type LojaDeTiposProtocolo,
  type TipoProtocoloSalvo,
} from '../src/loja-tipos-protocolo-maria.ts';
import { Servidor } from '../src/servidor.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const WEB = path.join(ROOT, 'frontend', 'dist');

function acessoComPapel(papel: 'admin' | 'dev' | 'viewer'): AcessoDasTelas {
  return {
    podeVer: () => true,
    papelDe: () => papel,
    podeGerir: () => papel !== 'viewer',
    matriz: () => ({ telas: [], pessoas: [], pedidos: [], perfis: [] }),
    muda: () => Promise.reject(new ErroDeAcesso(403, 'teste')),
    estado: () => ({ ok: true, origem: '(teste)' }),
    registraPedido: () => undefined,
    bloqueio: () => null,
    historico: () => Promise.resolve([]),
  };
}

function lojaFalsa(
  iniciais: readonly { id: number; title: string; active?: boolean }[] = [
    { id: 12, title: 'TEC - Instalação de Fibra', active: true },
    { id: 1297, title: 'TEC-CORP-ATIVACAO', active: true },
  ],
): LojaDeTiposProtocolo {
  const mapa = new Map<number, TipoProtocoloSalvo>();
  for (const item of iniciais) {
    mapa.set(item.id, {
      id: item.id,
      title: item.title,
      active: item.active ?? true,
      em: '2026-12-08T12:00:00.000Z',
      por: 'semente',
    });
  }
  const lista = () =>
    [...mapa.values()].sort(
      (a, b) => Number(b.active) - Number(a.active) || a.title.localeCompare(b.title) || a.id - b.id,
    );

  return {
    le: async () => lista(),
    idsAtivos: async () => lista().filter((i) => i.active).map((i) => i.id).sort((a, b) => a - b),
    adiciona: async (id, title, porQuem) => {
      const alvo = validaTipoProtocolo(id, title);
      mapa.set(alvo.id, {
        id: alvo.id,
        title: alvo.title,
        active: true,
        em: '2026-12-08T15:00:00.000Z',
        por: porQuem,
      });
      return lista();
    },
    alternaAtivo: async (id, active, porQuem) => {
      const alvoId = validaIdProtocolo(id);
      if (typeof active !== 'boolean') throw new ErroDeTipoProtocolo(400, 'active inválido');
      const atual = mapa.get(alvoId);
      if (!atual) throw new ErroDeTipoProtocolo(404, 'não encontrado');
      if (!active && [...mapa.values()].filter((i) => i.active).length <= 1 && atual.active) {
        throw new ErroDeTipoProtocolo(400, 'Mantenha pelo menos 1 tipo ativo.');
      }
      mapa.set(alvoId, { ...atual, active, por: porQuem });
      return lista();
    },
    remove: async (id) => {
      const alvoId = validaIdProtocolo(id);
      const atual = mapa.get(alvoId);
      if (!atual) throw new ErroDeTipoProtocolo(404, 'não encontrado');
      if (atual.active && [...mapa.values()].filter((i) => i.active).length <= 1) {
        throw new ErroDeTipoProtocolo(400, 'Não é possível remover o único tipo ativo.');
      }
      mapa.delete(alvoId);
      return lista();
    },
  };
}

function catalogoFalso(): CatalogoTiposVoalle & { chamadas: number } {
  const obj = {
    chamadas: 0,
    async lista() {
      obj.chamadas++;
      return {
        itens: [
          { id: 12, title: 'TEC - Instalação de Fibra', active: true },
          { id: 1500, title: 'TEC - Novo Protocolo Fibra', active: true },
        ],
        atualizadoEm: '2026-12-08T15:00:00.000Z',
      };
    },
  };
  return obj;
}

async function sobe(
  papel: 'admin' | 'dev' | 'viewer',
  opcoes: {
    tiposProtocolo?: LojaDeTiposProtocolo;
    catalogoTiposVoalle?: CatalogoTiposVoalle;
    tokenTiposProtocolo?: string;
    comLogin?: boolean;
  } = {},
) {
  const snap = fs.mkdtempSync(path.join(os.tmpdir(), 'tipos-proto-test-'));
  const srv = new Servidor({
    root: ROOT,
    snapshotDir: snap,
    webDir: WEB,
    acesso: acessoComPapel(papel),
    identifica: () => (opcoes.comLogin ? null : { usuario: 'admin@sebratel.com.br', papeis: [] }),
    ...(opcoes.comLogin ? { googleClientId: 'cid-teste' } : {}),
    ...(opcoes.tiposProtocolo ? { tiposProtocolo: opcoes.tiposProtocolo } : {}),
    ...(opcoes.catalogoTiposVoalle ? { catalogoTiposVoalle: opcoes.catalogoTiposVoalle } : {}),
    ...(opcoes.tokenTiposProtocolo ? { tokenTiposProtocolo: opcoes.tokenTiposProtocolo } : {}),
  });
  const server = srv.criaHttp();
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const porta = (server.address() as { port: number }).port;
  const pede = (
    metodo: string,
    caminho: string,
    corpo?: unknown,
    headers: Record<string, string> = {},
  ) =>
    new Promise<{ status: number; json: Record<string, unknown> }>((resolve, reject) => {
      const payload = corpo === undefined ? undefined : JSON.stringify(corpo);
      const req = http.request(
        {
          host: '127.0.0.1',
          port: porta,
          method: metodo,
          path: caminho,
          headers: {
            ...(payload ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) } : {}),
            ...headers,
          },
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () => {
            const texto = Buffer.concat(chunks).toString('utf8');
            resolve({ status: res.statusCode ?? 0, json: texto ? (JSON.parse(texto) as Record<string, unknown>) : {} });
          });
        },
      );
      req.on('error', reject);
      if (payload) req.write(payload);
      req.end();
    });
  return {
    porta,
    pede,
    fecha: async () => {
      srv.destroi();
      await new Promise<void>((r) => server.close(() => r()));
      fs.rmSync(snap, { recursive: true, force: true });
    },
  };
}

test('somente admin acessa /api/admin/tipos-protocolo (dev e viewer levam 403)', async () => {
  for (const papel of ['dev', 'viewer'] as const) {
    const app = await sobe(papel, { tiposProtocolo: lojaFalsa(), catalogoTiposVoalle: catalogoFalso() });
    try {
      const rGet = await app.pede('GET', '/api/admin/tipos-protocolo');
      assert.equal(rGet.status, 403);
      const rVoalle = await app.pede('GET', '/api/admin/tipos-protocolo/voalle');
      assert.equal(rVoalle.status, 403);
      const rPost = await app.pede(
        'POST',
        '/api/admin/tipos-protocolo',
        { id: 1500, title: 'Teste' },
        { origin: `http://127.0.0.1:${app.porta}` },
      );
      assert.equal(rPost.status, 403);
    } finally {
      await app.fecha();
    }
  }
});

test('POST sem Origin é recusado por CSRF (403)', async () => {
  const app = await sobe('admin', { tiposProtocolo: lojaFalsa() });
  try {
    const r = await app.pede('POST', '/api/admin/tipos-protocolo', { id: 1500, title: 'Novo' });
    assert.equal(r.status, 403);
  } finally {
    await app.fecha();
  }
});

test('admin consulta catálogo do Voalle, adiciona, desativa, remove e não pode deixar 0 ativos', async () => {
  const catalogo = catalogoFalso();
  const app = await sobe('admin', { tiposProtocolo: lojaFalsa(), catalogoTiposVoalle: catalogo });
  const origin = { origin: `http://127.0.0.1:${app.porta}` };
  try {
    const rCat = await app.pede('GET', '/api/admin/tipos-protocolo/voalle');
    assert.equal(rCat.status, 200);
    assert.equal((rCat.json.itens as unknown[]).length, 2);

    const rAdd = await app.pede(
      'POST',
      '/api/admin/tipos-protocolo',
      { id: 1500, title: 'TEC - Novo Protocolo Fibra' },
      origin,
    );
    assert.equal(rAdd.status, 200);
    assert.deepEqual(rAdd.json.idsAtivos, [12, 1297, 1500]);

    const rDes = await app.pede(
      'POST',
      '/api/admin/tipos-protocolo/ativo',
      { id: 1297, active: false },
      origin,
    );
    assert.equal(rDes.status, 200);
    assert.deepEqual(rDes.json.idsAtivos, [12, 1500]);

    const rRem = await app.pede('POST', '/api/admin/tipos-protocolo/remover', { id: 1500 }, origin);
    assert.equal(rRem.status, 200);
    assert.deepEqual(rRem.json.idsAtivos, [12]);

    // Tentar desativar ou remover o último ativo deve dar 400
    const rUltimo = await app.pede(
      'POST',
      '/api/admin/tipos-protocolo/ativo',
      { id: 12, active: false },
      origin,
    );
    assert.equal(rUltimo.status, 400);
  } finally {
    await app.fecha();
  }
});

test('GET /api/tipos-protocolo/ativos funciona com Bearer token para scripts externos e nega sem auth', async () => {
  const app = await sobe('viewer', {
    comLogin: true,
    tiposProtocolo: lojaFalsa(),
    tokenTiposProtocolo: 'segredo-script-externo-123',
  });
  try {
    const semAuth = await app.pede('GET', '/api/tipos-protocolo/ativos');
    assert.equal(semAuth.status, 401);

    const errado = await app.pede('GET', '/api/tipos-protocolo/ativos', undefined, {
      authorization: 'Bearer errado',
    });
    assert.equal(errado.status, 401);

    const ok = await app.pede('GET', '/api/tipos-protocolo/ativos', undefined, {
      authorization: 'Bearer segredo-script-externo-123',
    });
    assert.equal(ok.status, 200);
    assert.equal(ok.json.tabela, 'DB_InstallationDashboard.protocol_types');
    assert.deepEqual(ok.json.ids, [12, 1297]);
  } finally {
    await app.fecha();
  }
});

test('validaIdProtocolo e validaTipoProtocolo recusam entradas inválidas', () => {
  assert.equal(validaIdProtocolo('1297'), 1297);
  assert.throws(() => validaIdProtocolo(0), ErroDeTipoProtocolo);
  assert.throws(() => validaIdProtocolo(-5), ErroDeTipoProtocolo);
  assert.throws(() => validaIdProtocolo('abc'), ErroDeTipoProtocolo);
  assert.throws(() => validaTipoProtocolo(12, '   '), ErroDeTipoProtocolo);
});
