# PROTOCOLOS GERAL no Data Hub — conferência do SQL

**Protocolo:** 1762252 (Dashboard Instalação IA V2) · **Data:** 28/12/2026 · **Para revisão:** Misael

## O que é
`protocolos-geral.datahub.sql` entrega a tabela **PROTOCOLOS GERAL pronta** (63 colunas) num SQL só:
o SQL da spec, os 45 passos de Power Query, as 4 mesclagens (ALOCAÇÃO PATRIMONIO, TROCA ENDEREÇO,
GESTORES EQUIPES, TECNICOS AUXILIARES) e as 12 colunas calculadas em DAX.

**Objetivo:** tirar do container `refresh` do dashboard o maior pico de memória (109 mil linhas ×
63 colunas montadas em JavaScript), que foi a causa da queda de 27/12. Com o conjunto no Data Hub,
o refresh só baixa a tabela pronta.

## Como foi conferido
- **Base:** o snapshot gerado pelo **próprio materializador da dash** (`npm run snapshot --
  --query=protocolos-geral --refazer`), num diretório separado.
- **Mesmo momento:** materializador e SQL rodaram **juntos**, às 10:38, contra a mesma réplica do Voalle.
  Na primeira rodada, com 14 min de intervalo, as diferenças eram de dado que mudou no caminho.
- **Fontes do MariaDB:** `protocol_types` e `team_capacities` lidas na hora e passadas ao SQL
  (o Voalle não alcança o MariaDB; no Data Hub isso é junção normal entre conjuntos).
- **Comparação:** linha a linha por SOLICITACAO, coluna a coluna, normalizando só o formato (data, hora, inteiro).
- **Script:** `confere.py` (somente leitura; reproduzível).

## Resultado

| Medida | Base (dash) | SQL |
|---|---|---|
| Linhas | 109.340 | **109.340** |
| Colunas | 62 | 62 + `EQUIPE_BASE` (existe no modelo, vem vazia nos dois) |
| Colunas 100% iguais | — | **48 de 62** |
| Células diferentes | — | **~45 em ~6,8 milhões** |
| Tempo | 153 s | 191 s (do PC, na réplica) |

**Todas as regras de negócio bateram 100%:** GRUPO, TMA, TMA_DIAS, TMA_HORA_AGENDA, DATA INSTALAÇÃO,
STATUS PROTOCOLO, TURNO, TURNO ALOCADO, POP/VLAN, SIGLA CIDADE, gestores, alocação e troca de endereço.

### As diferenças que sobraram (todas explicadas)

| Onde | Quantas | Causa | Tratamento |
|---|---|---|---|
| TECNICOS AUXILIARES.AUXILIAR | 21 | Dois auxiliares na mesma tarefa, mesma data: a regra original **sorteia** (conferido nos exemplos) | SQL fixa o relato de maior id |
| BAIRRO, INDICE 2 | 2 | Maiúscula/minúscula após `(` ou acento solto: `INITCAP` × `Text.Proper` | Cosmético; aceitar |
| ~10 colunas em 5 protocolos | ~20 | Protocolos alterados no Voalle durante as duas execuções (status, responsável, autenticação) | Não é diferença de regra |
| 1 protocolo | 1 | Título (SOLICITACAO) renomeado entre as execuções | Idem |

## Regras que ficaram explícitas
No Power Query elas dependiam da ordem das linhas:
1. **Várias alocações por protocolo:** fica a do maior "INSTALADO POR:" em ordem binária (é o
   `Table.Sort` desc + `Table.Distinct` do M); empate → menor id do item de alocação.
2. **Vários gestores para o mesmo técnico/dia:** menor id em `team_capacities`.
3. **Empate de auxiliar ou de relato de troca:** relato de maior id (antes era sorteio).
4. **TMA de protocolo encerrado/cancelado sem instalação:** `0 Dias`, como a dash mostra hoje.
   Vale confirmar com o negócio se é o desejado.

## Pendências para o Data Hub (revisão do Misael)
1. **Fontes no lake:** confirmar que estão sincronizadas as 22 tabelas `erp.*` (incluindo
   `financial_receivable_titles`, que é grande), a view `erp.v_users`, e do MariaDB
   `DB_InstallationDashboard.protocol_types` e `team_capacities`.
2. **Ainda não rodou no DuckDB:** validado no Postgres do Voalle. Falta um `/derived/preview` para
   confirmar a tradução do `pgCompat` em: `INITCAP`, `~` com âncoras, `AT TIME ZONE`,
   `STRING_AGG(DISTINCT … ORDER BY …)`, `SPLIT_PART`, `FIRST_VALUE`, subtração de datas e
   `CAST(... AS time)`. Também confirmar como ele resolve `DB_InstallationDashboard` (maiúsculas).
3. **Memória:** janelas sobre junções grandes; ver o comportamento com `DUCK_MEMORY_LIMIT` (2 GB)
   e se precisa de spill.
4. **Frescor:** a cadência de sincronização dessas tabelas define o atraso da tabela. Hoje a dash
   atualiza a cada 30 min (grupo `medio`).
5. **Dado de cliente:** a tabela tem nome, telefone e endereço. Definir acesso e mascaramento do conjunto.

## Próximo passo (depois da revisão)
Criar o conjunto derivado no Data Hub e apontar a spec `protocolos-geral` da dash para ele.
O refresh deixa de buscar no Voalle e de rodar o M dessa tabela, e o grupo `medio` perde o maior pico.
