// As regras de `npm run worktree:prepara`. Cada caso aqui é uma forma de perder o
// snapshot do checkout principal — ver ACHADOS #275.

import assert from 'node:assert/strict';
import test from 'node:test';
import {
  comandoParaSubir,
  decideACopia,
  entraNaCopia,
  FLAGS_DO_AMBIENTE_ISOLADO,
  motivoParaRecusar,
  principalDoApontador,
  type EstadoDoAmbiente,
} from '../src/regras.ts';

/** Um ambiente saudável, para cada teste estragar só o campo que lhe interessa. */
const SAUDAVEL: EstadoDoAmbiente = {
  origemExiste: true,
  destinoExiste: false,
  destinoEhLink: false,
  portaOcupada: false,
  destinoEhAPrincipal: false,
};

test('ambiente saudável não é recusado', () => {
  assert.equal(motivoParaRecusar(SAUDAVEL), null);
});

// O caso que originou a ferramenta: a junção parece isolamento e é o oposto.
test('recusa quando o snapshot do destino é um LINK, não uma cópia', () => {
  const motivo = motivoParaRecusar({ ...SAUDAVEL, destinoExiste: true, destinoEhLink: true });
  assert.match(motivo ?? '', /LINK/);
  assert.match(motivo ?? '', /cair no snapshot do outro lado/);
});

test('recusa quando já há runtime na porta — um runtime só por snapshot', () => {
  assert.match(motivoParaRecusar({ ...SAUDAVEL, portaOcupada: true }) ?? '', /porta da API/);
});

test('recusa quando não há snapshot de origem para copiar', () => {
  assert.match(motivoParaRecusar({ ...SAUDAVEL, origemExiste: false }) ?? '', /não existe/);
});

test('recusa quando o destino é o próprio checkout principal', () => {
  assert.match(motivoParaRecusar({ ...SAUDAVEL, destinoEhAPrincipal: true }) ?? '', /não isola nada/);
});

// A ordem importa: com origem ausente E porta ocupada, consertar a porta não adianta.
test('a recusa é a primeira que impede, não uma lista', () => {
  const motivo = motivoParaRecusar({ ...SAUDAVEL, origemExiste: false, portaOcupada: true });
  assert.match(motivo ?? '', /não existe/);
  assert.doesNotMatch(motivo ?? '', /porta/);
});

test('decideACopia: copia se não há destino, reaproveita se há, refaz sob pedido', () => {
  assert.equal(decideACopia(false, false), 'copiar');
  assert.equal(decideACopia(true, false), 'reaproveitar');
  assert.equal(decideACopia(true, true), 'apagar-e-copiar');
  // Sem destino, `--refazer` não tem o que apagar: continua sendo uma cópia simples.
  assert.equal(decideACopia(false, true), 'copiar');
});

test('a trava de materialização NÃO é copiada — chegaria apontando o PID de outro dono', () => {
  assert.equal(entraNaCopia('.materializando.trava'), false);
  assert.equal(entraNaCopia('diagnostico'), false);
  // Vale para o que está DENTRO da pasta recusada, nas duas barras (Windows e POSIX).
  assert.equal(entraNaCopia('diagnostico/fatal.log'), false);
  assert.equal(entraNaCopia('diagnostico\\fatal.log'), false);
  assert.equal(entraNaCopia('protocolos-geral.jsonl.gz'), true);
});

// O git escreve o apontador com barras POSIX MESMO NO WINDOWS. A primeira versão
// procurava `path.sep` e devolvia null em toda worktree do Windows: a ferramenta
// recusava com "esta pasta não é uma worktree" de dentro de uma.
test('principalDoApontador aceita as barras das duas plataformas', () => {
  const posix = 'gitdir: C:/Users/x/Desktop/proj/dev_Repo/.git/worktrees/minha\n';
  assert.equal(principalDoApontador(posix), 'C:/Users/x/Desktop/proj/dev_Repo');

  const windows = 'gitdir: C:\\Users\\x\\Desktop\\proj\\dev_Repo\\.git\\worktrees\\minha\n';
  assert.equal(principalDoApontador(windows), 'C:\\Users\\x\\Desktop\\proj\\dev_Repo');

  // Caminho com espaço — o repositório real mora em "DASHBOARD - Instalação".
  const comEspaco = 'gitdir: C:/Users/x/DASHBOARD - Instalação/dev_Repo/.git/worktrees/m';
  assert.equal(principalDoApontador(comEspaco), 'C:/Users/x/DASHBOARD - Instalação/dev_Repo');
});

test('principalDoApontador devolve null para o que não é apontador de worktree', () => {
  assert.equal(principalDoApontador('ref: refs/heads/staging'), null);
  assert.equal(principalDoApontador(''), null);
});

test('o comando sugerido traz as três flags, com o motivo de cada uma', () => {
  const comando = comandoParaSubir();
  for (const { flag, porque } of FLAGS_DO_AMBIENTE_ISOLADO) {
    assert.ok(comando.includes(flag), `faltou ${flag} no comando sugerido`);
    assert.ok(porque.length > 10, `${flag} sem motivo escrito`);
  }
  // `--sem-refresh` é a que impede o erro de ACHADOS #275. Sem ela o comando devolve
  // a armadilha pela porta da frente, e um teste que não cobra isso não serve.
  assert.ok(comando.includes('--sem-refresh'));
});
