# DECISÃO — tabelas pesadas prontas do Data Hub (28/12/2026)

**Protocolo:** 1762252 (Dashboard Instalação IA V2) · **Card:** MBA-1119 / épico MBA-1191
**Autor:** Erick (com Claude) · **Revisão:** Misael (Data Hub)

## 1. Por que

Em 27/12/2026 o container `refresh` entrou em loop (1.100+ reinícios, saída 137): os filhos
que materializam `protocolos-geral` (6 mortes), `field-agenda-slot`, `backlog-agendado-futuro`
e `base-categorias-field` eram mortos por SIGKILL. O filho da `protocolos-geral` montava em
JavaScript 109 mil linhas × 63 colunas — SQL de 20+ junções, 45 passos de M, 4 mesclagens e
12 colunas DAX — dentro de um heap de 2.500 MB num contêiner de 3 GB, para gravar 9 MB.

## 2. As-Is (antes)

| Query | Banco (média / pior, log de 27–28/12) | Onde roda o resto | Memória do filho |
|---|---|---|---|
| `protocolos-geral` | 111 s / 546 s | M + 12 DAX no `refresh` | heap 2.500 MB, morta 6× |
| `protocolos-produtividade` | 73 s / 561 s | M (aux., instalador, gestor) + 3 DAX | ~1 GB medido (heap 4 GB) |
| `protocolos-auxiliares` | 84 s / 537 s + poll a cada 30 s | — | tabela **fora do modelo** |
| `protocolos-telefonia` | 36 s / 361 s | 3 passos de M | pequena |

As quatro somavam ~64% do tempo de banco do refresh.

## 3. To-Be (desenho)

```
Voalle / MariaDB ──► Data Hub (fontes no lake)
                       └─ conjuntos calculados prata-protocolos-geral / -produtividade
                          (SQL único: junções + passos de M + colunas DAX)
                                │ API pública /datasets/:slug/rows (token de integração)
                                ▼
refresh ──► baixa página a página, confere (travas), grava o snapshot no MESMO formato
api     ──► igual a hoje: lê o snapshot e calcula as medidas; o ao vivo (ao-vivo.yaml)
            continua com o SQL e o M da spec em recortes pequenos no Voalle
```

- **Só o refresh muda.** Por isso o catálogo é um arquivo próprio
  (`backend/specs/_catalog/datahub.yaml`) e não um `datasource` novo na spec: a API usa o SQL e
  o M de `protocolos-geral` ao vivo (`ao-vivo.yaml`), e isso não pode quebrar.
- **Travas** (`backend/packages/snapshot/src/datahub.ts`) — qualquer uma mantém o snapshot
  anterior e acusa a falha no refresh e na saúde das fontes:
  1. download completo (páginas somam o `total`; `total` não muda no meio);
  2. colunas declaradas presentes; valor fora do tipo é erro, não nulo;
  3. `_ATUALIZADO_EM` (hora da materialização no Data Hub) dentro de `idade_maxima_min`
     — é a trava que faltou em agosto/2026, quando o Data Hub parou em julho sem ninguém ver;
  4. linhas dentro de `variacao_maxima` contra o snapshot anterior, livre na virada do ano
     de São Paulo (a produtividade recorta pelo ano corrente).
- **Volta sem deploy:** `DATAHUB_REFRESH=desligado` no `refresh` (ou `ligado: false` no
  catálogo) — as duas queries voltam ao SQL e ao M de sempre.

## 4. As-Built (o que foi entregue nesta branch)

| Item | Onde |
|---|---|
| Fonte Data Hub do refresh (download por página, conversão de tipos, travas) | `backend/packages/snapshot/src/datahub.ts` + `test/datahub.test.ts` (11 testes) |
| Desvio no materializador (`materializaDoDataHub`) | `backend/tools/snapshot/src/index.ts` |
| Catálogo com nome, ordem e tipo de cada coluna (gerado do snapshot atual) | `backend/specs/_catalog/datahub.yaml` |
| SQL dos conjuntos (Postgres; o Data Hub traduz para DuckDB) | `docs/sql/datahub/` |
| Portão antes de ligar: paridade Data Hub × snapshot, coluna a coluna | `npm run probe:datahub-paridade` |
| `protocolos-auxiliares` **desligada** (refresh, poller, cache, card da capa) | specs + `capaConteudo.ts` |
| `protocolos-telefonia` com SQL otimizado (continua no Voalle por causa do poller) | spec + costura em `realtime-poll.yaml` |
| Variáveis do Data Hub no `refresh` | `docker-compose.prod.yml`, `.env.example` |

### Conferências (todas em 28/12/2026)

| O que | Resultado |
|---|---|
| SQL `protocolos-geral` × materializador (rodados juntos) | 109.340 = 109.340 linhas; ~45 células diferentes em 6,8 mi (empates de auxiliar, INITCAP×Text.Proper em 2 bairros, protocolos alterados no meio) — `docs/sql/datahub/protocolos-geral.conferencia.md` |
| SQL `protocolos-geral` v2 (leve) × v1 no Voalle | 109.384 linhas, **0** células diferentes |
| Prévia do conjunto no Data Hub | 50 linhas em < 30 s (teto da prévia) |
| SQL `protocolos-produtividade` × materializador | 105.875 de 105.999 linhas idênticas; as 124 restantes são protocolos alterados no Voalle entre as execuções e empates de auxiliar (conferidos: 2–3 relatos na mesma data) |
| SQL `protocolos-telefonia` (otimizado) × materializador | 2.252 = 2.252, **0** diferenças; banco 36 s → 6–8 s |
| Ponta a ponta: materializador da branch pela fonte Data Hub (simulada com as linhas do snapshot atual, no formato do DuckDB) × snapshot atual | **idênticos**: 215.407 linhas, cabeçalhos (nome, ordem, tipo) e todas as células |
| Memória do filho pela fonte nova | geral cabe em heap de **640 MB** (processo ~844 MB); produtividade em **512 MB**. Antes: 2.500 MB e morte. |
| Suíte do backend | ver o PR |

### Regras que viraram explícitas (no M dependiam da ordem das linhas)

- Várias alocações no mesmo protocolo: o maior "INSTALADO POR:" em ordem binária; empate → menor id do item.
- Vários gestores para o mesmo técnico/dia: o de menor id em `team_capacities`.
- Dois auxiliares ou dois relatos de troca na mesma data: o relato de maior id (era sorteio).
- GESTOR da produtividade: o QUADRO FUNCIONAL agrupa nomes sem diferenciar maiúscula/minúscula
  nem acento, como o MariaDB fazia.

## 5. Para ligar em produção (ordem)

1. **Misael (admin do Data Hub):** criar os conjuntos `prata-protocolos-geral` e
   `prata-protocolos-produtividade` com os SQLs de `docs/sql/datahub/`; publicar a fonte
   `API_WebDeveloper.db_senior_collaborators` se o conjunto da produtividade não a enxergar;
   ampliar o token da stack (`DATAHUB_TOKEN`) para ler os dois conjuntos; informar a cadência
   das fontes `erp.*` e ajustar `idade_maxima_min` no catálogo a ela (padrão 120 min).
2. Rodar `npm run probe:datahub-paridade` contra o snapshot de produção: precisa terminar em
   "paridade ok". Coluna com diferença perto de 100% é formato — não ligar antes de entender.
3. Deploy da branch (staging → produção) com `DATAHUB_TOKEN` no `refresh`.
4. Acompanhar a primeira carga das duas queries (log: `fonte: Data Hub`) e a saúde das fontes.
5. Voltar, se preciso: `DATAHUB_REFRESH=desligado`.

## 6. Próximos passos (fora desta branch)

- Medir o pico de `field-agenda-slot`, `base-categorias-field` (351 mil linhas) e
  `backlog-agendado-futuro` — as outras que já morreram — e então baixar `REFRESH_MEMORIA_MB`.
- Fase 3: telas com números já agregados no Data Hub (capa primeiro), para reduzir a memória
  fixa da `api`.
- Validar com o negócio: TMA de protocolo encerrado/cancelado sem instalação sai "0 Dias".
