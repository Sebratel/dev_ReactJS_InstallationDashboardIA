#!/usr/bin/env node
// `npm run probe:datahub-paridade` — o portão ANTES de ligar `datahub.yaml` num ambiente.
//
// Baixa cada conjunto do Data Hub pelo MESMO código do refresh (`baixaPorPagina`,
// `criaConversor`, `planoDeColunas`) e compara com o snapshot que está no disco, coluna
// por coluna. A comparação é pela DISTRIBUIÇÃO de valores (multiconjunto), não por linha:
// a ordem das linhas muda de uma fonte para a outra, e o que este portão procura é
// diferença de FORMATO — hora com outra quantidade de casas, número que virou texto,
// data deslocada —, que aparece como uma coluna inteira diferente.
//
// Resultado esperado: as colunas batem, salvo os protocolos que mudaram no Voalle entre
// a hora do snapshot e a do conjunto (algumas dezenas de células). Uma coluna com
// diferença perto de 100% é formato — não ligue até entender.
//
// REGRA DE SAÍDA: há dado de cliente. Imprime nome de coluna, contagens e a FORMA dos
// valores (dígito vira 9, letra vira x) — nunca o valor.
//
//   npm run probe:datahub-paridade                         # todas as do catálogo
//   npm run probe:datahub-paridade -- --query=protocolos-geral --snapshot=snapshot

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { applyDotEnv, loadConfig } from '../../../packages/query-engine/src/config.ts';
import { SemanticModel, normalizeName } from '../../../packages/semantic-model/src/model.ts';
import { materializaveis } from '../../../packages/snapshot/src/colunas-calculadas.ts';
import { baixaPorPagina, criaConversor, leCatalogoDataHub, planoDeColunas } from '../../../packages/snapshot/src/datahub.ts';
import { le, type Escalar } from '../../../packages/snapshot/src/formato.ts';
import { arquivoDaQuery } from '../../../packages/snapshot/src/manifesto.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
applyDotEnv(ROOT);
const cfg = loadConfig();

const arg = (nome: string): string | undefined =>
  process.argv.find((a) => a.startsWith(`--${nome}=`))?.slice(nome.length + 3);
const dirSnapshot = path.resolve(ROOT, arg('snapshot') ?? 'snapshot');
const so = arg('query');

const catalogo = leCatalogoDataHub(path.join(ROOT, 'backend', 'specs', '_catalog', 'datahub.yaml'), {});
const model = SemanticModel.fromSpecsDir(path.join(ROOT, 'backend', 'specs'));

/** A forma do valor, sem o valor: 2026-01-06 -> 9999-99-99. */
function forma(v: Escalar): string {
  if (v === null) return 'nulo';
  if (v instanceof Date) return `Date ${v.toISOString().replace(/\d/g, '9')}`;
  return `${typeof v} ${String(v).replace(/\d/g, '9').replace(/[^\W\d_]/gu, 'x').slice(0, 24)}`;
}
const chave = (v: Escalar): string => (v instanceof Date ? `D${v.getTime()}` : `${typeof v}:${String(v)}`);

let algumaRuim = false;
for (const consulta of catalogo.consultas.values()) {
  if (so && consulta.query !== so) continue;
  console.log(`\n== ${consulta.query} (conjunto ${consulta.conjunto})`);

  const tabelas = [...model.tables.values()].filter((t) => t.queryRef === consulta.query);
  const calculadas = new Set<string>();
  const exibicao = new Map<string, string>();
  for (const t of tabelas) {
    for (const c of t.columns) if (c.calculated) calculadas.add(normalizeName(c.name));
    for (const c of materializaveis(t, model)) exibicao.set(normalizeName(c.nome), c.nome);
  }
  const { chavesFinais, colunas } = planoDeColunas(consulta, calculadas, exibicao);

  const conversor = criaConversor(consulta, new Date(), chavesFinais);
  try {
    await baixaPorPagina(consulta.conjunto, { baseUrl: cfg.datahub.baseUrl, token: cfg.datahub.token }, (p) =>
      conversor.pagina(p),
    );
  } catch (err) {
    console.log(`   FALHOU no download/conferência: ${(err as Error).message}`);
    algumaRuim = true;
    continue;
  }
  const { linhas: hub, atualizadoEm } = conversor.fim();
  const { cabecalho, linhas: disco } = await le(arquivoDaQuery(dirSnapshot, consulta.query));
  console.log(
    `   linhas: Data Hub ${hub.length} (materializado ${atualizadoEm.toISOString()}) | ` +
      `snapshot ${disco.length} (gerado ${cabecalho.geradoEm})`,
  );

  const doDisco = cabecalho.colunas.map((c) => c.nome);
  const faltaNoHub = doDisco.filter((n) => !colunas.some((c) => normalizeName(c) === normalizeName(n)));
  const sobraNoHub = colunas.filter((c) => !doDisco.some((n) => normalizeName(c) === normalizeName(n)));
  if (faltaNoHub.length || sobraNoHub.length) {
    console.log(`   COLUNAS diferentes — falta no Data Hub: ${faltaNoHub.join(', ') || '—'}; sobra: ${sobraNoHub.join(', ') || '—'}`);
    algumaRuim = true;
  }

  for (const col of colunas) {
    const nomeDisco = doDisco.find((n) => normalizeName(n) === normalizeName(col));
    if (!nomeDisco) continue;
    const conta = new Map<string, number>();
    const formaDe = new Map<string, string>();
    for (const r of disco) {
      const v = r[nomeDisco] ?? r[normalizeName(nomeDisco)] ?? null;
      const k = chave(v);
      conta.set(k, (conta.get(k) ?? 0) + 1);
      formaDe.set(k, forma(v));
    }
    let soNoHub = 0;
    const formasHub = new Map<string, number>();
    for (const r of hub) {
      const v = r[col] ?? null;
      const k = chave(v);
      const n = conta.get(k) ?? 0;
      if (n > 0) conta.set(k, n - 1);
      else {
        soNoHub++;
        const f = forma(v);
        formasHub.set(f, (formasHub.get(f) ?? 0) + 1);
      }
    }
    const soNoDisco = [...conta.values()].reduce((a, b) => a + b, 0);
    if (soNoHub === 0 && soNoDisco === 0) continue;
    const pct = (100 * Math.max(soNoHub, soNoDisco)) / Math.max(1, disco.length);
    const formasDisco = new Map<string, number>();
    for (const [k, n] of conta) if (n > 0) formasDisco.set(formaDe.get(k)!, (formasDisco.get(formaDe.get(k)!) ?? 0) + n);
    const top = (m: Map<string, number>) =>
      [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, 2).map(([f, n]) => `${f} (${n})`).join('; ');
    const alerta = pct > 1 ? '  <<< FORMATO? não ligue antes de entender' : '';
    console.log(`   ${col}: ${soNoHub} só no Data Hub, ${soNoDisco} só no snapshot (${pct.toFixed(2)}%)${alerta}`);
    console.log(`      formas no Data Hub: ${top(formasHub) || '—'} | no snapshot: ${top(formasDisco) || '—'}`);
    if (pct > 1) algumaRuim = true;
  }
}
console.log(algumaRuim ? '\nRESULTADO: NÃO LIGAR — ver as colunas marcadas acima.' : '\nRESULTADO: paridade ok para ligar.');
process.exitCode = algumaRuim ? 1 : 0;
