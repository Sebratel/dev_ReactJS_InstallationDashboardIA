#!/usr/bin/env node
// `npm run snapshot:calculadas` — congela as tabelas calculadas em disco.
//
// **Ele não toca em fonte nenhuma.** Diferente do `npm run snapshot`, que busca das
// fontes e materializa a camada M, este lê o que já está no snapshot e grava o que o
// DAX produz a partir dali. É a segunda metade do refresh, e não precisa de credencial.
//
// **Por que existe, com o número.** `agendamento-field` levava ~25 minutos de cálculo,
// e ~21 deles eram quatro colunas calculadas de `Status Protocolo Dia` — cada uma
// varrendo `FIELD AGENDA` por linha das ~30 mil da tabela, e cada uma amarrada por um
// visual diferente como chave de agrupamento. O Power BI calcula isso no refresh, uma
// vez. Ver ACHADOS #53.
//
// **O momento é o problema, não a velocidade.** É o achado #46 pela terceira vez, e o
// remédio é o do #47: mover o trabalho caro para onde não há teto de tempo.
//
// REGRA DE SAÍDA: nunca imprime valor de linha — só nome, contagem e tempo.
//
// Uso:
//   npm run snapshot:calculadas -- --pagina=agendamento-field
//   npm run snapshot:calculadas -- --tabela="Status Protocolo Dia"
//   npm run snapshot:calculadas -- --pagina=agendamento-field --plano
//
// E o modo de **medir**, que não grava nada:
//
//   npm run snapshot:calculadas -- --tabela="Status Protocolo Dia" --amostra=300
//   … --amostra=300 --coluna="Tipo Protocolo Dia" --coluna="Base Dia"
//
// **Por que a amostra existe.** Congelar `Status Protocolo Dia` leva 14 h 28 min, e
// 12 h 50 é UMA coluna — enquanto três irmãs com a **mesma** expressão custam 6 e 45
// min (ACHADOS #66). Descobrir por quê exigia rodar de novo, e um ciclo de 14 horas por
// hipótese é o erro do #46 outra vez. Com `--amostra=N` a mesma conta roda em 1/100 das
// linhas: se a razão entre as colunas se mantém, o número sai em minutos.
//
// **E `--coluna=` existe porque a ordem mente.** `columnValue` memoiza na linha, então a
// primeira coluna a tocar `FIELD AGENDA` paga o que as seguintes reusam. Medir
// `[Tipo Protocolo Dia]` **sozinha e primeiro** é o que separa "esta coluna é cara" de
// "esta coluna pagou a conta das outras".

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SemanticModel, normalizeName } from '../../../packages/semantic-model/src/model.ts';
import type { ModelTable } from '../../../packages/semantic-model/src/types.ts';
import { loadDashboards, type DashboardSpec } from '../../../packages/widget-engine/src/spec.ts';
import { carrega, todaFormaCompleta } from '../../../packages/snapshot/src/carrega.ts';
import { escreve, le, leCabecalho, type Escalar } from '../../../packages/snapshot/src/formato.ts';
import { adquireTrava } from '../../../packages/snapshot/src/trava.ts';
import { arquivoDaQuery, DIRETORIO_PADRAO } from '../../../packages/snapshot/src/manifesto.ts';
import { paginaDasFontesDoStatusDia, statusProtocoloDiaDasContagens } from '../../../packages/ao-vivo/src/status-dia.ts';
import { planeja } from '../../../packages/snapshot/src/plano.ts';
import { traducaoDe } from '../../../packages/snapshot/src/nativas.ts';
import {
  arquivoDaCalculada,
  paraGravacao,
  shaDaCalculada,
  shaDasChaves,
} from '../../../packages/snapshot/src/tabelas-calculadas.ts';
import { calculatedTableOrder } from '../../../packages/measure-engine/src/calculated.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const DIR = path.join(ROOT, DIRETORIO_PADRAO);

const args = process.argv.slice(2);
const soPlano = args.includes('--plano');
const todasFlag = args.includes('--todas');
const paginas = args
  .filter((a) => a.startsWith('--pagina='))
  .flatMap((a) => a.slice('--pagina='.length).split(',').map((s) => s.trim()))
  .filter(Boolean);
const tabelas = args
  .filter((a) => a.startsWith('--tabela='))
  .map((a) => a.slice('--tabela='.length).trim())
  .filter(Boolean);
const colunas = args
  .filter((a) => a.startsWith('--coluna='))
  .map((a) => a.slice('--coluna='.length).trim())
  .filter(Boolean);
const amostra = args.some((a) => a.startsWith('--amostra='))
  ? Number.parseInt(args.find((a) => a.startsWith('--amostra='))!.slice('--amostra='.length), 10)
  : 0;
/**
 * Pula as primeiras N linhas da amostra.
 *
 * Sem ele toda amostra é um **prefixo**, e prefixo não distingue duas causas que
 * produzem a mesma curva: custo que cresce com o trabalho já feito, e dado que fica mais
 * caro no fim da tabela. Medir uma faixa do fim separa as duas em um minuto.
 */
const pular = args.some((a) => a.startsWith('--pular='))
  ? Number.parseInt(args.find((a) => a.startsWith('--pular='))!.slice('--pular='.length), 10)
  : 0;
/**
 * Modo filho: calcule **uma** coluna e grave o resultado neste arquivo parcial.
 *
 * O parcial é um snapshot de verdade, escrito com o mesmo `escreve` e lido com o mesmo
 * `le`. Não é preciosismo: os valores incluem `Date`, e um formato próprio de troca entre
 * processos teria de reimplementar a codificação — na primeira divergência, uma data
 * viraria texto e o cabeçalho final diria `"tipo":"string"` sem ninguém notar.
 */
const parcial = args.find((a) => a.startsWith('--parcial='))?.slice('--parcial='.length) ?? '';
const isolarPedido = args.includes('--isolar');
const semIsolar = args.includes('--sem-isolar');
/**
 * De quantas linhas em diante vale gastar um processo por coluna.
 *
 * A penalidade de compartilhar processo **cresce com a escala** (ACHADOS #67): em 12.800
 * linhas ela é ~5×; nas 30.404 de `Status Protocolo Dia` é 36×. Abaixo disso o custo fixo
 * ganha — as outras seis tabelas calculadas congelam em **7 segundos somados**, e quatro
 * cargas de snapshot a 16 s cada tornariam o caminho comum pior.
 *
 * O número é um proxy: o que encarece é varrer tabela grande, não ter muitas linhas. Mas
 * é o proxy que a medição sustenta, e `--isolar` / `--sem-isolar` mandam mais que ele.
 */
const MINIMO_PARA_ISOLAR = 5_000;
for (const a of args) {
  const conhecido =
    a === '--plano' ||
    a === '--todas' ||
    a.startsWith('--pagina=') ||
    a.startsWith('--tabela=') ||
    a.startsWith('--coluna=') ||
    a.startsWith('--amostra=') ||
    a.startsWith('--pular=') ||
    a.startsWith('--parcial=') ||
    a === '--isolar' ||
    a === '--sem-isolar';
  if (!conhecido) {
    console.error(`argumento desconhecido: ${a}`);
    console.error(
      'use: --pagina=<id> | --tabela="<nome>" | --todas | --plano | --amostra=N | --pular=N |\n' +
        '     --coluna="<nome>" | --isolar | --sem-isolar',
    );
    process.exit(2);
  }
}
if (isolarPedido && semIsolar) {
  console.error('--isolar e --sem-isolar ao mesmo tempo. Escolha um.');
  process.exit(2);
}
if (parcial && colunas.length !== 1) {
  console.error('--parcial= é o modo filho: exige exatamente um --coluna=.');
  process.exit(2);
}
if (!Number.isFinite(amostra) || amostra < 0) {
  console.error('--amostra= espera um número de linhas (0 = todas, e aí GRAVA).');
  process.exit(2);
}
// `--coluna=` sem `--amostra=` seria uma gravação com colunas de menos: o arquivo sairia
// com a coluna omitida ausente do cabeçalho, e a carga a criaria nula em silêncio — o
// sintoma exato que o #54 levou dias para achar.
if (colunas.length && amostra === 0 && !parcial) {
  console.error('--coluna= só faz sentido com --amostra= ou --parcial=: sem uma das duas,');
  console.error('gravaria o arquivo sem as colunas que você não pediu, e a carga as leria');
  console.error('como nulas.');
  process.exit(2);
}
if (!todasFlag && paginas.length === 0 && tabelas.length === 0) {
  console.error('diga o que congelar: --pagina=<id>, --tabela="<nome>" ou --todas');
  process.exit(2);
}

const model = SemanticModel.fromSpecsDir(path.join(ROOT, 'backend', 'specs'));
const todas = loadDashboards(path.join(ROOT, 'backend', 'specs'));

const alvo: DashboardSpec[] = paginas.length
  ? todas.filter((d) => paginas.includes(d.id))
  : todas;
const faltando = paginas.filter((p) => !todas.some((d) => d.id === p));
if (faltando.length) {
  console.error(`página(s) que não existem: ${faltando.join(', ')}`);
  process.exit(2);
}

// Quais tabelas calculadas: as do plano das páginas pedidas, ou as nomeadas à mão.
const plano = planeja(alvo, model);
const doPlano = new Set(plano.calculadas.map(normalizeName));
const escolhidas = calculatedTableOrder(model).filter((t) =>
  tabelas.length
    ? tabelas.some((n) => normalizeName(n) === normalizeName(t.name))
    : doPlano.has(normalizeName(t.name)),
);

if (escolhidas.length === 0) {
  console.error('nenhuma tabela calculada no alcance. Nada a fazer.');
  process.exit(2);
}

console.error(`Congelar ${escolhidas.length} tabela(s) calculada(s):`);
for (const t of escolhidas) {
  console.error(`  ${t.name}  ->  ${path.relative(ROOT, arquivoDaCalculada(DIR, t.name))}`);
}
if (soPlano) process.exit(0);

// Sozinha (`npm run snapshot:calculadas`) ela é um materializador como outro qualquer e
// pede a vez; chamada pelo `index.ts`, herda a trava dele (ACHADOS #159).
const trava = await adquireTrava(DIR, { comando: `calculadas ${args.join(' ')}` });
process.on('exit', () => trava.solta());

const t0 = Date.now();

/** Quantas linhas o arquivo congelado diz ter, ou `null` se ele não existe. */
function linhasCongeladas(t: ModelTable): number | null {
  const arq = arquivoDaCalculada(DIR, t.name);
  if (!fs.existsSync(arq)) return null;
  try {
    return leCabecalho(arq).linhas;
  } catch {
    return null;
  }
}

/**
 * Quais tabelas ganham **um processo por coluna calculada**.
 *
 * Ver ACHADOS #67: num processo só, a primeira coluna sai barata e todas as outras ficam
 * ~5× mais caras, e a penalidade cresce com a escala — 36× nas 30.404 linhas de
 * `Status Protocolo Dia` (14 h 28 min contra ~24 min).
 *
 * A decisão é tomada **antes** de carregar o snapshot, de propósito: no caminho isolado o
 * pai não carrega nada, e é isso que mantém um único processo pesado por vez nesta
 * máquina de 16 GB.
 */
const paraIsolar = new Set<string>();
if (!parcial && amostra === 0 && !semIsolar) {
  for (const t of escolhidas) {
    if (t.columns.filter((x) => x.calculated && x.dax).length < 2) continue;
    // Tabela com tradução nativa não se isola: a tradução calcula TODAS as colunas
    // numa passada de agregação, e não há trabalho por coluna para dividir. Isolar
    // pagaria 4 cargas de snapshot (7,4 s cada) para rodar 4 vezes o avaliador que a
    // tradução existe para não rodar — medido em 04/09/2026: 194 s isolada contra
    // ~12 s nativa. `--isolar` não muda isto, porque isolar aqui não é uma
    // preferência: é pedir o caminho lento. Para reconferir o DAX contra a tradução,
    // o que existe é `npm run probe:status-dia`.
    const nativa = traducaoDe(t);
    if ('traducao' in nativa) {
      console.error(`  ${t.name}: tradução nativa (nativas.ts) — num processo só, sem isolar.`);
      continue;
    }
    if (nativa.porque !== 'sem tradução nativa') {
      console.error(`  ${t.name}: ${nativa.porque}`);
    }
    const n = linhasCongeladas(t);
    if (isolarPedido || (n !== null && n >= MINIMO_PARA_ISOLAR)) {
      paraIsolar.add(t.name);
    } else if (n === null) {
      console.error(
        `  ${t.name}: nunca foi congelada, então não sei quantas linhas tem — ` +
          'vai num processo só. Se demorar, refaça com --isolar.',
      );
    }
  }
}

/** Onde os parciais vivem. Subdiretório para nenhuma varredura de `*.jsonl` os ver. */
const DIR_PARCIAIS = path.join(DIR, '_parciais');

/**
 * Congela uma tabela calculada com **um processo por coluna**, e junta no fim.
 *
 * A ordem importa: os filhos rodam **em série** (a máquina tem 16 GB e cada um passa de
 * 2 GB), e o pai só junta depois de todos. É o mesmo desenho de `npm run snapshot`, com
 * uma diferença que é a parte perigosa: lá cada filho grava um arquivo **inteiro**, e aqui
 * as colunas caem no **mesmo** arquivo e são juntadas **por posição**.
 *
 * Daí o `shaDasChaves`. Se dois filhos produzirem as linhas em ordens diferentes, o valor
 * de uma linha entraria em outra — plausível e errado, o único resultado que este projeto
 * não aceita. O pai confere antes de juntar, e recusa em vez de improvisar.
 */
async function congelaIsolada(t: ModelTable): Promise<void> {
  const inicio = Date.now();
  const fisicas = t.columns.filter((x) => !x.calculated).map((x) => x.name);
  const calc = t.columns.filter((x) => x.calculated && x.dax).map((x) => x.name);
  const slug = normalizeName(t.name).replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  process.stderr.write(
    `\n${t.name}… um processo por coluna (${calc.length} colunas, ACHADOS #67)\n`,
  );

  fs.mkdirSync(DIR_PARCIAIS, { recursive: true });
  const parciais = calc.map((_c, k) => path.join(DIR_PARCIAIS, `${slug}.${k}.jsonl`));
  // Restos de uma execução interrompida seriam lidos como se fossem desta. O `chaveSha`
  // provavelmente os pegaria; apagar é mais barato que depender disso.
  for (const p of parciais) fs.rmSync(p, { force: true });

  try {
    for (const [k, nome] of calc.entries()) {
      const tc = Date.now();
      process.stderr.write(`  --- [${nome}] processo ${k + 1}/${calc.length}\n`);
      const r = spawnSync(
        process.execPath,
        // `execArgv` para o filho herdar o `--max-old-space-size` que o operador deu ao
        // pai: sem ele o filho sobe com o heap padrão e morre onde o pai ia bem.
        [...process.execArgv, fileURLToPath(import.meta.url),
          `--tabela=${t.name}`, `--coluna=${nome}`, `--parcial=${parciais[k]}`],
        { cwd: ROOT, stdio: ['ignore', 'ignore', 'inherit'] },
      );
      if (r.status !== 0) {
        console.error(
          `\nERRO: o processo de '${nome}' saiu com ${r.status ?? r.signal}. ` +
            'Nada foi gravado — o arquivo congelado continua sendo o de antes.',
        );
        process.exit(1);
      }
      process.stderr.write(`  --- [${nome}] ${(Date.now() - tc).toLocaleString('pt-BR')} ms\n`);
    }

    // Junta. O primeiro parcial dá as colunas físicas; os outros só a sua calculada.
    let base: Record<string, Escalar>[] | null = null;
    let sha: string | null = null;
    for (const [k, arq] of parciais.entries()) {
      const { linhas } = await le(arq);
      const s = shaDasChaves(linhas, fisicas);
      if (base === null) {
        base = linhas;
        sha = s;
        continue;
      }
      if (linhas.length !== base.length || s !== sha) {
        console.error(
          `\nERRO: '${calc[k]}' descreve linhas diferentes de '${calc[0]}' ` +
            `(${linhas.length} linhas / ${s} contra ${base.length} / ${sha}).\n` +
            'Juntar por posição poria o valor de uma linha em outra. Nada foi gravado.\n' +
            'Provável causa: a origem mudou no meio da execução. Rode de novo.',
        );
        process.exit(1);
      }
      const chave = normalizeName(calc[k]!);
      for (let i = 0; i < linhas.length; i++) base[i]![chave] = linhas[i]![chave]!;
    }

    const nomes = [...fisicas, ...calc];
    const cab = await escreve(
      arquivoDaCalculada(DIR, t.name),
      {
        query: `calc.${slug}`,
        tabelas: [t.name],
        geradoEm: new Date().toISOString(),
        tabelaSha: shaDaCalculada(t),
      },
      nomes,
      paraGravacao(base ?? [], nomes, t.name),
    );
    const bytes = fs.statSync(arquivoDaCalculada(DIR, t.name)).size;
    process.stderr.write(
      `  ${cab.linhas.toLocaleString('pt-BR')} linhas, ${cab.colunas.length} colunas, ` +
        `${(bytes / 1048576).toFixed(1)} MB, ${(Date.now() - inicio).toLocaleString('pt-BR')} ms\n`,
    );
  } finally {
    for (const p of parciais) fs.rmSync(p, { force: true });
    try {
      if (fs.readdirSync(DIR_PARCIAIS).length === 0) fs.rmdirSync(DIR_PARCIAIS);
    } catch {
      // Diretório com resto de outra execução em curso: deixar é melhor que apagar.
    }
  }
}

/** O snapshot traz a forma completa desta tabela de grão reduzido (`completa_no_snapshot`)? */
function completaNoSnapshot(tabela: string): boolean {
  return model.graoReduzido.find((g) => normalizeName(g.tabela) === normalizeName(tabela))?.completaNoSnapshot ?? true;
}

/** `Status Protocolo Dia` congela pelas contagens: a agenda completa saiu do snapshot. */
function ehStatusDiaSemCompleta(t: ModelTable): boolean {
  return amostra === 0 && normalizeName(t.name) === 'status protocolo dia' && !completaNoSnapshot('FIELD AGENDA');
}

/**
 * As páginas da carga principal SEM os visuais que põem `Status Protocolo Dia` no plano,
 * quando ela congela pelas contagens: com a calculada no plano e `lerCalculadas: false`, a
 * carga materializaria o corpo dela pelo DAX, que lê o grão relato que não veio.
 */
function semOStatusDia(paginas: readonly DashboardSpec[]): DashboardSpec[] {
  if (!emProcessoUnico.some(ehStatusDiaSemCompleta)) return [...paginas];
  return paginas.map((d) => ({
    ...d,
    visuals: (d.visuals ?? []).filter(
      (v) => !planeja([{ ...d, visuals: [v] }], model).calculadas.some((n) => normalizeName(n) === 'status protocolo dia'),
    ),
  }));
}

/**
 * `Status Protocolo Dia` sem a agenda completa no snapshot (docs/DECISAO-AO-VIVO.md, passo
 * 2): a agenda de slot, PROTOCOLOS GERAL e as contagens de relato que o refresh grava em
 * `relatos-do-dia` (`statusProtocoloDiaDasContagens`, a mesma função de `nativas.ts` com
 * entrada equivalente ao grão relato). `null` quando a tabela não é essa, ou quando a
 * agenda completa ainda está no snapshot — aí vale a tradução nativa de sempre.
 */
async function statusDiaPelasContagens(t: ModelTable): Promise<Record<string, Escalar>[] | null> {
  if (!ehStatusDiaSemCompleta(t)) return null;
  let arq: string;
  try {
    arq = arquivoDaQuery(DIR, 'relatos-do-dia');
    leCabecalho(arq);
  } catch {
    console.error(
      `\nERRO: ${t.name}: a agenda completa saiu do snapshot e 'relatos-do-dia' não está nele. ` +
        'Ela entra no mesmo grupo de refresh da agenda (refresh.yaml).',
    );
    process.exit(1);
  }
  const { linhas: relatos } = await le(arq);
  // Carga própria, só das fontes: a da Agendamento Field, com `lerCalculadas: false`,
  // materializaria o corpo desta calculada pelo DAX — e ele lê o grão relato.
  const fontes = await carrega({
    dir: DIR,
    model,
    dashboards: [paginaDasFontesDoStatusDia(alvo[0] ?? todas[0]!)],
    now: new Date(),
    lerCalculadas: false,
    pulaCalculadas: new Set([normalizeName(t.name)]),
    precisaFormaCompleta: [],
  });
  const agenda = fontes.ev.dataset.rows('FIELD AGENDA') as unknown as Record<string, Escalar>[];
  const pg = fontes.ev.dataset.rows('PROTOCOLOS GERAL') as unknown as Record<string, Escalar>[];
  if (agenda.length === 0 || pg.length === 0) {
    // Mesmo guarda da tradução nativa: fonte vazia daria tabela vazia de cabeçalho honesto.
    console.error(`\nERRO: ${t.name}: FIELD AGENDA ou PROTOCOLOS GERAL chegou sem linha nenhuma.`);
    process.exit(1);
  }
  return statusProtocoloDiaDasContagens(agenda, relatos, pg);
}

/**
 * Uma página que só referencia estas calculadas: o plano dela é o fechamento delas (as
 * tabelas de que nascem, calculada e coluna calculada adentro) e nada mais. É o desenho de
 * `paginaDasFontesDoStatusDia`, generalizado.
 */
function paginaDasCalculadas(ts: readonly ModelTable[], base: DashboardSpec): DashboardSpec {
  return {
    ...base,
    id: 'fontes-das-calculadas-pedidas',
    name: 'fontes das calculadas pedidas',
    filters: [],
    filters_vazios: 0,
    visual_count: 1,
    visuals: [
      {
        id: 'calculadas',
        type: 'tableEx',
        position: { x: 0, y: 0, width: 0, height: 0 },
        entities_used: ts.map((t) => t.name),
        fields: ts.map((t) => ({ role: 'Values', kind: 'column', entity: t.name, property: t.columns[0]!.name, name: null })),
        filters: [],
        filters_vazios: 0,
      },
    ],
  } as DashboardSpec;
}

const isoladas = escolhidas.filter((t) => paraIsolar.has(t.name));
const emProcessoUnico = escolhidas.filter((t) => !paraIsolar.has(t.name));

for (const t of isoladas) await congelaIsolada(t);

// **`lerCalculadas: false`**: sem isto o carregamento leria o arquivo que este programa
// existe para produzir, e a segunda execução gravaria de volta o que já estava lá — um
// arquivo que nunca mais se atualizaria, e ninguém notaria.
//
// E só carrega se sobrou alguém: no caminho isolado quem carrega são os filhos, e um pai
// de 2 GB parado ao lado deles quebraria a regra de um processo pesado por vez.
let c: Awaited<ReturnType<typeof carrega>> | null = null;
if (emProcessoUnico.length > 0) {
  const tc = Date.now();
  // Pedidas pelo nome (`--tabela=`, o que o refresh manda desde 29/12/2026) e sem página:
  // a carga é a das FONTES delas, não a das 14 páginas. Com `alvo` (todas as páginas) o
  // congelamento das 6 calculadas pequenas carregava o snapshot inteiro — 879 MB de pico.
  const soAsPedidas = tabelas.length > 0 && paginas.length === 0;
  console.error(soAsPedidas ? '\ncarregando só as fontes das calculadas pedidas…' : '\ncarregando o snapshot…');
  c = await carrega({
    dir: DIR,
    model,
    dashboards: soAsPedidas ? [paginaDasCalculadas(emProcessoUnico, todas[0]!)] : alvo,
    now: new Date(),
    lerCalculadas: false,
    pulaCalculadas: new Set(escolhidas.filter(ehStatusDiaSemCompleta).map((t) => normalizeName(t.name))),
    // A forma COMPLETA de toda tabela com grão reduzido que a tem no snapshot (ACHADOS
    // #87) — este programa é o congelamento em lote, não um pedido de tela: não há
    // latência a proteger, e uma coluna calculada (ex.: 'Status Protocolo
    // Dia'[Base Dia], que lê 'FIELD AGENDA'[Relato]) pode legitimamente precisar
    // do grão fino. Pedir a forma padrão aqui só trocaria "rápido e certo" por
    // "rápido e errado alto no meio do congelamento". A que saiu do snapshot
    // (`completa_no_snapshot: false`, projecao.yaml) carrega a padrão, e quem dependia da
    // completa congela de outra fonte — ver `statusDiaPelasContagens`.
    precisaFormaCompleta: todaFormaCompleta(model).filter((t) => completaNoSnapshot(t)),
  });
  console.error(`  carga: ${(Date.now() - tc).toLocaleString('pt-BR')} ms`);
}

// As tabelas do plano já foram materializadas por `carrega` **sem** as colunas
// calculadas. Para gravá-las preenchidas, o dataset precisa recebê-las de novo — então
// este programa refaz a materialização numa cópia limpa do avaliador por tabela.
for (const t of emProcessoUnico) {
  const inicio = Date.now();
  process.stderr.write(`\n${t.name}… `);

  // O avaliador de `carrega` já tem a tabela dentro (sem as colunas calculadas
  // preenchidas). Preencher no lugar é o caminho barato e correto: `columnValue`
  // memoiza na própria linha, que é a linha que vai ser gravada. A exceção é a que congela
  // pelas contagens: ela saiu do plano da carga (`semOStatusDia`) e nasce inteira abaixo.
  const linhas = ehStatusDiaSemCompleta(t) ? [] : (c!.ev.dataset.rows(t.name) as unknown as Record<string, unknown>[]);
  const fisicas = t.columns.filter((x) => !x.calculated).map((x) => x.name);
  const todasCalc = t.columns.filter((x) => x.calculated && x.dax).map((x) => x.name);
  // `--coluna=` respeita a ORDEM em que foi pedida, não a do modelo: é ela que decide
  // quem paga a memoização de `FIELD AGENDA` e quem a reusa.
  const calculadas = colunas.length
    ? colunas.filter((n) => todasCalc.some((x) => normalizeName(x) === normalizeName(n)))
    : todasCalc;
  const pedidasQueNaoExistem = colunas.filter(
    (n) => !todasCalc.some((x) => normalizeName(x) === normalizeName(n)),
  );
  if (pedidasQueNaoExistem.length) {
    console.error(
      `\ncoluna(s) calculada(s) que ${t.name} não tem: ${pedidasQueNaoExistem.join(', ')}`,
    );
    console.error(`  tem: ${todasCalc.join(', ')}`);
    process.exit(2);
  }
  const de = amostra > 0 ? Math.min(pular, linhas.length) : 0;
  const ate = amostra > 0 ? Math.min(de + amostra, linhas.length) : linhas.length;
  const naAmostra = ate - de;
  if (amostra > 0) {
    process.stderr.write(
      `(amostra: linhas ${de.toLocaleString('pt-BR')}–${ate.toLocaleString('pt-BR')} de ` +
        `${linhas.length.toLocaleString('pt-BR')} — NÃO grava)`,
    );
  }

  // ------------------------------------------------------- o desvio nativo
  //
  // Quando há tradução nativa VÁLIDA para esta tabela, ela produz a tabela inteira —
  // corpo e colunas calculadas — numa passada de agregação, no lugar do laço de
  // `columnValue`. Medido em 04/09/2026 em `Status Protocolo Dia`: 211 s -> ~13 s
  // (8,7 s de carga + 4,4 s de cálculo), com 0 células divergentes contra o arquivo
  // que o avaliador produziu (`npm run probe:status-dia`). O porquê da exceção e os
  // três guardas que a seguram estão em `nativas.ts`.
  //
  // `--amostra=` não desvia: ela existe para medir ms/linha do AVALIADOR, e a
  // tradução não tem "por linha" para medir — é uma passada só.
  const nativa = amostra > 0 ? { porque: '--amostra mede o avaliador' } : traducaoDe(t);
  const pelasContagens = await statusDiaPelasContagens(t);
  if (pelasContagens) {
    linhas.length = 0;
    for (const l of pelasContagens) linhas.push(l as never);
    process.stderr.write(
      `\n  [sem a agenda completa] ${linhas.length.toLocaleString('pt-BR')} linha(s) pela agenda de slot + ` +
        'relatos-do-dia (status-dia.ts)',
    );
  } else if ('traducao' in nativa) {
    const tn = Date.now();
    const fontes = nativa.traducao.fontes.map(
      (nome) => c!.ev.dataset.rows(nome) as unknown as Record<string, unknown>[],
    );
    const vazias = nativa.traducao.fontes.filter((_n, k) => (fontes[k] ?? []).length === 0);
    if (vazias.length > 0) {
      // Fonte vazia sairia como tabela vazia, e o arquivo passaria pelo guarda de sha
      // do #47 sem reclamar — o DAX não mudou. Plausível e errado.
      console.error(
        `\nERRO: ${t.name} (nativa): ${vazias.join(', ')} chegou(aram) sem linha nenhuma. ` +
          'Gravar assim daria uma tabela vazia com cabeçalho honesto.',
      );
      process.exit(1);
    }
    // No lugar, e não num array novo: `paraGravacao` mais abaixo lê `linhas`.
    linhas.length = 0;
    for (const l of nativa.traducao.calcula(fontes as never)) linhas.push(l as never);
    process.stderr.write(
      `\n  [tradução nativa] ${(Date.now() - tn).toLocaleString('pt-BR')} ms para ` +
        `${linhas.length.toLocaleString('pt-BR')} linha(s) — sem avaliar DAX (nativas.ts)`,
    );
  } else {
    if (nativa.porque !== 'sem tradução nativa' && nativa.porque !== '--amostra mede o avaliador') {
      process.stderr.write(`\n  ATENÇÃO: ${nativa.porque}`);
    }
    for (const nome of calculadas) {
      const tc = Date.now();
      // A chave normalizada, que é como o `Dataset` guarda toda coluna de linha. Gravar
      // sob o nome original criaria uma chave paralela que só este programa enxerga.
      const chave = normalizeName(nome);
      for (let i = de; i < ate; i++) {
        const v = c!.ev.columnValue(t.name, nome, linhas[i] as never);
        linhas[i]![chave] = (v ?? null) as never;
      }
      const ms = Date.now() - tc;
      // Por linha, e não só o total: é o único jeito de comparar uma amostra com a
      // execução inteira, e a razão entre colunas é o que este modo existe para medir.
      const porLinha = naAmostra > 0 ? ms / naAmostra : 0;
      process.stderr.write(
        `\n  [${nome}] ${ms.toLocaleString('pt-BR')} ms` +
          (amostra > 0
            ? `  ·  ${porLinha.toFixed(1)} ms/linha  ·  projeção para ${linhas.length.toLocaleString('pt-BR')}: ` +
              `${(porLinha * linhas.length / 1000).toFixed(0)} s`
            : ''),
      );
    }
  }

  // Amostra nunca grava. Gravar com N linhas de 30.404 produziria um arquivo com
  // cabeçalho honesto e conteúdo truncado, e a guarda de sha do #47 o aceitaria: o DAX
  // não mudou. Seria o pior arquivo possível — plausível e errado.
  if (amostra > 0) {
    process.stderr.write(`\n  (nada gravado: --amostra=${amostra})\n`);
    continue;
  }

  // As linhas vão para o disco com as chaves que o cabeçalho declara — a mesma
  // função que `materializaCalculada` usa, com o mesmo guarda. Duas projeções
  // divergiriam no primeiro nome esquisito, e a divergência sairia como coluna nula.
  const nomes = [...fisicas, ...calculadas];
  let paraGravar: Record<string, unknown>[];
  try {
    paraGravar = paraGravacao(linhas as never, nomes, t.name) as never;
  } catch (err) {
    console.error(`\nERRO: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }

  // No modo filho o destino e o parcial, NUNCA o arquivo congelado. Um filho que grava
  // no arquivo final o deixa com uma coluna calculada so, e a carga le as outras como
  // nulas -- foi exatamente o que aconteceu no primeiro teste deste modo.
  const arq = parcial || arquivoDaCalculada(DIR, t.name);
  if (parcial) fs.mkdirSync(path.dirname(arq), { recursive: true });
  const cab = await escreve(
    arq,
    {
      query: `calc.${normalizeName(t.name).replace(/[^a-z0-9]+/g, '-')}`,
      tabelas: [t.name],
      geradoEm: new Date().toISOString(),
      tabelaSha: shaDaCalculada(t),
    },
    nomes,
    paraGravar as never,
  );

  const bytes = fs.statSync(arq).size;
  process.stderr.write(
    `\n  ${cab.linhas.toLocaleString('pt-BR')} linhas, ${cab.colunas.length} colunas, ` +
      `${(bytes / 1048576).toFixed(1)} MB, ${(Date.now() - inicio).toLocaleString('pt-BR')} ms\n`,
  );
}

console.error(`\nPronto em ${(Date.now() - t0).toLocaleString('pt-BR')} ms.`);
console.error(
  amostra > 0
    ? 'Medição só: nenhum arquivo foi escrito, e o congelamento continua sendo o de antes.'
    : 'A próxima abertura da página lê estes arquivos em vez de recalcular.',
);
