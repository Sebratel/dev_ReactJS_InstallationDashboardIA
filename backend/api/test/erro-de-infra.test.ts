// Mensagem de erro de infraestrutura não chega crua à tela (varredura de 14/12/2026).
//
// O que se prova:
//   - `mensagemDeInfra` devolve a frase + `ref` e manda o detalhe só para o log;
//   - as lojas de metas e de tipos de protocolo, com o banco fora, respondem sem usuário,
//     IP nem porta do banco;
//   - GUARDA ESTÁTICA: nenhum `new ErroDe*(…)` em `backend/api/src` é montado com
//     `.message` de outro erro — o caminho pelo qual o MySQL/Voalle/provedor falavam direto
//     com o navegador. As duas exceções passam o erro do PROVEDOR de IA, que já sai de
//     `construirProvedor` sem a chave (`semSegredo`) e cujo texto (cota, modelo inexistente)
//     é o que o admin precisa ler.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { mensagemDeInfra } from '../src/erro-de-infra.ts';
import { ErroDeMeta, lojaDeMetasMaria } from '../src/loja-metas-maria.ts';
import { ErroDeTipoProtocolo, lojaDeTiposProtocoloMaria } from '../src/loja-tipos-protocolo-maria.ts';

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'src');
const INFRA = /10\.20\.30\.40|installation_access|3306|ECONNREFUSED|Access denied/;

const poolQuebrado = () =>
  ({
    query: () =>
      Promise.reject(
        new Error("Access denied for user 'installation_access'@'10.20.30.40' (using password: YES)"),
      ),
    getConnection: () => Promise.reject(new Error('connect ECONNREFUSED 10.20.30.40:3306')),
  }) as never;

test('mensagemDeInfra: frase e ref para a tela; detalhe só no log', () => {
  const linhas: string[] = [];
  const msg = mensagemDeInfra('Banco fora.', new Error('connect ECONNREFUSED 10.20.30.40:3306'), 'x', (l) =>
    linhas.push(l),
  );
  assert.doesNotMatch(msg, INFRA);
  const ref = /ref ([0-9a-f]{8})/.exec(msg)?.[1];
  assert.ok(ref);
  assert.equal(linhas.length, 1);
  assert.match(linhas[0]!, new RegExp(`ref ${ref}.*ECONNREFUSED`), 'o log tem o detalhe e a mesma ref');
});

test('metas e tipos de protocolo com o banco fora não mostram usuário, IP nem porta', async () => {
  const semInfra = (classe: typeof ErroDeMeta | typeof ErroDeTipoProtocolo) => (err: Error) => {
    assert.ok(err instanceof classe);
    assert.doesNotMatch(err.message, INFRA, err.message);
    return true;
  };
  const metas = lojaDeMetasMaria(poolQuebrado());
  await assert.rejects(metas.le('2026-12'), semInfra(ErroDeMeta));
  await assert.rejects(metas.grava('meta_mes', '2026-12', 10, 'a', '2026-12'), semInfra(ErroDeMeta));
  const tipos = lojaDeTiposProtocoloMaria(poolQuebrado());
  await assert.rejects(tipos.le(), semInfra(ErroDeTipoProtocolo));
  await assert.rejects(tipos.adiciona(1500, 'Novo', 'a'), semInfra(ErroDeTipoProtocolo));
});

/** As exceções aceitas, por arquivo e trecho — ver o cabeçalho. */
const EXCECOES = [
  { arquivo: path.join('ia', 'insights.ts'), trecho: "new ErroDeIa(502, (err as Error).message ||" },
  { arquivo: path.join('ia', 'loja-ia.ts'), trecho: 'new ErroDeIa(400, (err as Error).message)' },
];

function arquivosTs(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? arquivosTs(path.join(dir, e.name)) : e.name.endsWith('.ts') ? [path.join(dir, e.name)] : [],
  );
}

test('guarda: nenhum ErroDe* é montado com a mensagem crua de outro erro', () => {
  const achados: string[] = [];
  for (const arquivo of arquivosTs(SRC)) {
    const texto = fs.readFileSync(arquivo, 'utf8');
    for (const m of texto.matchAll(/new ErroDe\w+\(\s*\d{3},[^;]*?;/gs)) {
      if (!/\.message\b|String\(err\)/.test(m[0])) continue;
      const relativo = path.relative(SRC, arquivo);
      if (EXCECOES.some((x) => x.arquivo === relativo && m[0].includes(x.trecho))) continue;
      achados.push(`${relativo}: ${m[0].replace(/\s+/g, ' ').slice(0, 120)}`);
    }
  }
  assert.deepEqual(achados, [], `use mensagemDeInfra(...) em vez de repassar .message:\n${achados.join('\n')}`);
});
