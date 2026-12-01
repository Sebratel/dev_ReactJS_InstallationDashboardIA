#!/usr/bin/env node
// `npm run worktree:prepara` — deixa uma worktree pronta para rodar a plataforma SEM
// tocar no snapshot do checkout principal.
//
// **Por que existe (01/12/2026, ACHADOS #275).** A API acha o snapshot sozinha:
// `DIR_SNAPSHOT = path.join(ROOT, 'snapshot')`, e `ROOT` sai do caminho do próprio
// arquivo (`backend/api/src/index.ts`). Não há variável de ambiente para redirecionar.
// Numa worktree sem `snapshot/`, a saída tentadora é criar uma junção para o do
// checkout principal — e isso NÃO é isolamento: a API carrega o agendador de refresh
// dentro dela, que no arranque marca os três grupos como vencidos e começa a gravar.
// Numa tentativa de um minuto, quatro `.jsonl.gz` do checkout principal foram
// regravados e a trava de materialização ficou órfã.
//
// A ferramenta faz UMA coisa: uma CÓPIA do snapshot dentro da worktree, depois de
// recusar as condições que tornam o teste perigoso. Subir a API é outro comando — e
// ela imprime qual, com as flags obrigatórias.
//
// Uso:
//   npm run worktree:prepara                  # copia (ou reaproveita) e explica o resto
//   npm run worktree:prepara -- --refazer     # descarta a cópia velha e copia de novo
//   npm run worktree:prepara -- --porta 3100  # a porta que será conferida

import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  comandoParaSubir,
  decideACopia,
  entraNaCopia,
  FLAGS_DO_AMBIENTE_ISOLADO,
  motivoParaRecusar,
  principalDoApontador,
  type EstadoDoAmbiente,
} from './regras.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const SNAPSHOT_DA_WORKTREE = path.join(ROOT, 'snapshot');

/** O argumento `--chave valor` da linha de comando, ou `undefined`. */
function argumento(chave: string): string | undefined {
  const i = process.argv.indexOf(chave);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

/**
 * O checkout principal — a origem da cópia.
 *
 * `git worktree list` sempre imprime o checkout PRINCIPAL na primeira linha, e é por
 * isso que ele é descoberto e não configurado: um caminho fixo aqui apodrece na
 * primeira vez que alguém mover a pasta.
 */
function checkoutPrincipal(): string | null {
  const gitDir = path.join(ROOT, '.git');
  // Numa worktree, `.git` é um ARQUIVO com "gitdir: <caminho>/.git/worktrees/<nome>".
  if (!fs.existsSync(gitDir) || fs.statSync(gitDir).isDirectory()) return null;
  return principalDoApontador(fs.readFileSync(gitDir, 'utf8'));
}

/** O diretório existe e tem ao menos um arquivo dentro? */
function temConteudo(dir: string): boolean {
  return fs.existsSync(dir) && fs.readdirSync(dir).length > 0;
}

/** É junção do Windows ou symlink? `lstat` não segue o link; `stat` seguiria. */
function ehLink(caminho: string): boolean {
  if (!fs.existsSync(caminho)) return false;
  return fs.lstatSync(caminho).isSymbolicLink();
}

/** Alguém já ouve nesta porta? */
async function portaOcupada(porta: number): Promise<boolean> {
  return new Promise((resolve) => {
    const tentativa = net
      .connect({ port: porta, host: '127.0.0.1' })
      .once('connect', () => {
        tentativa.destroy();
        resolve(true);
      })
      .once('error', () => resolve(false));
  });
}

/** Copia o snapshot, pulando o que `entraNaCopia` recusa. Devolve quantos arquivos foram. */
function copiaSnapshot(origem: string, destino: string): number {
  let copiados = 0;
  fs.mkdirSync(destino, { recursive: true });
  for (const entrada of fs.readdirSync(origem, { withFileTypes: true })) {
    if (!entraNaCopia(entrada.name)) continue;
    const de = path.join(origem, entrada.name);
    const para = path.join(destino, entrada.name);
    if (entrada.isDirectory()) {
      fs.cpSync(de, para, { recursive: true });
      copiados += fs.readdirSync(de).length;
    } else {
      fs.copyFileSync(de, para);
      copiados += 1;
    }
  }
  return copiados;
}

/** Quantos dias tem o arquivo mais novo do diretório — para dizer a idade da cópia. */
function idadeEmHoras(dir: string): number {
  const maisNovo = fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => fs.statSync(path.join(dir, e.name)).mtimeMs)
    .reduce((maior, atual) => Math.max(maior, atual), 0);
  return maisNovo === 0 ? 0 : (Date.now() - maisNovo) / 3_600_000;
}

async function main(): Promise<void> {
  const principal = checkoutPrincipal();
  if (!principal) {
    console.error(
      'Esta pasta não é uma worktree (o `.git` dela não é um arquivo apontador).\n' +
        'Rode a ferramenta de dentro de uma worktree — ver a regra 4 do CLAUDE.md.',
    );
    process.exit(1);
  }

  const origem = path.join(principal, 'snapshot');
  const porta = Number.parseInt(argumento('--porta') ?? '3100', 10);

  const estado: EstadoDoAmbiente = {
    origemExiste: temConteudo(origem),
    destinoExiste: fs.existsSync(SNAPSHOT_DA_WORKTREE),
    destinoEhLink: ehLink(SNAPSHOT_DA_WORKTREE),
    portaOcupada: await portaOcupada(porta),
    destinoEhAPrincipal: path.resolve(ROOT) === path.resolve(principal),
  };

  const recusa = motivoParaRecusar(estado);
  if (recusa) {
    console.error(`Não dá para preparar: ${recusa}`);
    process.exit(1);
  }

  const plano = decideACopia(estado.destinoExiste, process.argv.includes('--refazer'));
  if (plano === 'reaproveitar') {
    const horas = idadeEmHoras(SNAPSHOT_DA_WORKTREE);
    console.log(
      `Cópia reaproveitada (${horas.toFixed(1)} h desde o arquivo mais novo).\n` +
        'Use `--refazer` para descartar e copiar de novo.',
    );
  } else {
    if (plano === 'apagar-e-copiar') fs.rmSync(SNAPSHOT_DA_WORKTREE, { recursive: true, force: true });
    const inicio = Date.now();
    const n = copiaSnapshot(origem, SNAPSHOT_DA_WORKTREE);
    console.log(`Copiados ${n} arquivos em ${((Date.now() - inicio) / 1000).toFixed(1)} s.`);
  }

  console.log(`\n  origem : ${origem}`);
  console.log(`  destino: ${SNAPSHOT_DA_WORKTREE}  (CÓPIA — escrever aqui não afeta a origem)\n`);
  console.log('Suba a API com as flags obrigatórias:\n');
  console.log(`  ${comandoParaSubir()}\n`);
  for (const { flag, porque } of FLAGS_DO_AMBIENTE_ISOLADO) {
    console.log(`  ${flag.padEnd(15)} ${porque}`);
  }
}

await main();
