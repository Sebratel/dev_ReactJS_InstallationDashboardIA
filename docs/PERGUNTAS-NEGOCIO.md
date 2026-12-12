# Perguntas que só a operação responde

Coisas que o código não decide. Cada uma tem a evidência do lado, para a conversa
não virar "acho que". O texto de cada pergunta está pronto para copiar e enviar.

Decisão geral do projeto: **replicar fielmente** o comportamento atual
(ver [ACHADOS.md](./ACHADOS.md)). Então nenhuma resposta aqui bloqueia
desenvolvimento — o que elas mudam é se, mais para frente, vale registrar uma
divergência deliberada em relação ao Power BI de hoje.

(A pergunta 3 chegou a ser um bloqueio e foi resolvida no mesmo dia, sem depender de
terceiro: `QUADRO FUNCIONAL` fica no Google Sheets.)

| # | Pergunta | Para quem | Status |
|---|---|---|---|
| 1 | Quanto vale um sábado no cálculo de dia útil? | Fabrício | ⏳ aberta |
| 2 | As 5 medidas sem uso eram de painel descontinuado? (+ 1 relacionamento inativo) | Fabrício | ⏳ aberta (limpeza) |
| 3 | ~~O Data Hub não tem gestor: liberar o campo, ou mapear time → gestor?~~ | — | ✅ resolvida em 05/08/2026: fica no Google Sheets |
| 4 | `categoria4`/`categoria5` de `Base Categorias Field` estão trocadas — é bug ou proposital? | Fabrício | ⏳ aberta |
| 5 | Técnico recontratado contaria duas vezes na produtividade — junta por nome ou por vínculo? | Fabrício | ⏳ aberta (latente: 0 efeito hoje) |
| 6 | O card `CLIENTES` da telefonia mostra 466 ou 558? (contagem distinta ou não) | Erick, olhando a tela | ⏳ aberta (afeta 2 de 64 cards) |

---

## 1. Quanto vale um sábado no cálculo de dia útil?

**Por que estou perguntando.** O relatório tem duas contas de "dia útil" que
discordam entre si, e as duas alimentam médias que a operação usa.

**Onde uma diz que sábado vale 1 dia inteiro** — coluna `PESO`, e a decisão está
escrita no próprio cálculo, com data e autor:

```dax
SWITCH(
    'CALENDARIO INSTALADO'[DIA_SEMANA],
    "domingo", 0,
    --"sábado", 0.5, -- Cerqueira afirmou que o sábado era 100% 19/05/2025 12:00
    1
)
```

Essa é a regra que vale para 8 medidas, incluindo `# MEDIA INSTALADO MENSAL`,
`#DIAS_ÚTEIS_TRABALHADOS` e as projeções.

**Onde a outra diz que sábado vale 1,5** — medida `# MEDIA CRIADOS`:

```dax
VAR Dias_Uteis_No_Mes  = ... exclui domingo e feriado ...   -- sábado já entra como 1
VAR Quantidade_Sabados = ... conta os sábados ...
VAR Dias_Uteis_Ajustados = Dias_Uteis_No_Mes + (Quantidade_Sabados * 0.5)
```

`Dias_Uteis_No_Mes` **já conta o sábado como um dia**, porque o filtro só remove
domingo e feriado. Somar 0,5 por sábado leva o sábado a **1,5**.

**O efeito prático.** Um "dia útil ajustado" acima de 1 não corresponde a nada que
exista na operação. Como esse número é o **denominador** de uma média diária, ele
infla e a média de protocolos criados por dia sai **mais baixa do que deveria**
nos meses com sábado trabalhado.

**A pergunta.**

> Fabrício, no cálculo de dia útil, quanto vale um sábado trabalhado?
>
> Pergunto porque o relatório de instalação usa duas regras diferentes. Na coluna
> `PESO` — que alimenta as médias de instalação e as projeções — sábado vale **1
> dia inteiro**, e tem um comentário no cálculo dizendo que foi o Cerqueira que
> definiu isso em 19/05/2025.
>
> Já na medida `# MEDIA CRIADOS` o sábado acaba valendo **1,5 dia**: a conta já
> contava o sábado como 1 e ainda soma outro 0,5 em cima. Como esse valor é o
> divisor da média, a média de protocolos criados por dia está saindo mais baixa
> do que deveria nos meses com sábado.
>
> Se a regra certa é 1 (como no `PESO`), a `# MEDIA CRIADOS` tem um erro de conta
> e o número que a operação vê hoje está subestimado. Se por algum motivo sábado
> realmente conta como 1,5 nessa medida, me diz o porquê que eu registro.
>
> Não estou mudando nada por conta própria — a plataforma nova está replicando o
> comportamento atual como está. Só quero saber qual dos dois números é o certo
> antes de alguém tomar decisão em cima deles.

**Nota de 04/08/2026 — existe uma terceira regra, mas ela não muda a pergunta.**
Ao implementar o avaliador apareceu `CALENDARIO CRIADO[PESO]`, que trata sábado
como **0,5** e traz os feriados chumbados no próprio DAX (2020, 2021 e um
`DATE(2026,6,4)`; nada de 2022 a 2025). Conferi antes de incluir na pergunta:
**nenhuma medida a soma e ela não está em nenhum dos 306 visuais.** É DAX morto,
então não vale ocupar o tempo do Fabrício — fica só registrada em ACHADOS.md #7.
A pergunta continua sendo entre as duas regras que estão em uso.

**Se a resposta for "vale 1":** a correção é remover `+ (Quantidade_Sabados * 0.5)`
de `# MEDIA CRIADOS`. Vale corrigir também no Power BI atual, que é o que a
operação usa hoje. Do nosso lado passa a ser divergência deliberada, registrada em
ACHADOS.md.

---

## 2. As 5 medidas sem uso eram de painel descontinuado?

**Por que estou perguntando.** Cinco das 78 medidas não são usadas por nenhuma
outra medida nem por nenhum dos 306 visuais das 14 páginas. Três delas nem
conseguiriam rodar.

| Medida | Problema | Verificado |
|---|---|---|
| `# AA MÉDIA GERAL` | aponta para `GESTORES[GERENTE/SUPERVISOR]`, tabela inexistente | ❌ não roda |
| `# AA TOTAL EQUIPES` | idem | ❌ não roda |
| `# AA MÉDIA EQUIPES` | aponta para `CAPACIDADE INSTALAÇÃO[EQUIPE_BASE]`, inexistente | ❌ não roda |
| `TOTAL_DIAS` | conta dia-do-mês (1..31) em vez de data — satura em 31 | ⚠️ roda, número enganoso |
| `TOTAL_DIAS_ENCERRADOS` | idem | ⚠️ roda, número enganoso |

Nas três primeiras parece renomeação de tabela: `CAPACIDADE EQUIPE` **tem** uma
coluna `GERENTE/SUPERVISOR`, que é exatamente o que `GESTORES` deveria ter. E
existe uma consulta `GESTORES EQUIPES` que hoje é mesclada dentro de
`PROTOCOLOS GERAL` em vez de virar tabela.

As duas últimas usam `[DATA CRIADO].[Dia]`, que no Power BI é `DAY(data)` — o dia
do mês. `DISTINCTCOUNT` disso nunca passa de 31, então num trimestre daria ~31 em
vez de ~90.

**A pergunta.**

> Fabrício, cinco medidas do relatório de instalação não são usadas em nenhuma das
> 14 páginas, e eu queria saber se são resto de painel antigo antes de deixá-las de
> fora da plataforma nova.
>
> Três são `# AA MÉDIA GERAL`, `# AA TOTAL EQUIPES` e `# AA MÉDIA EQUIPES`. Elas
> apontam para uma tabela `GESTORES` e outra `CAPACIDADE INSTALAÇÃO` que não
> existem mais no modelo — parece que as tabelas foram renomeadas e as medidas
> ficaram para trás. Hoje elas dariam erro se alguém as colocasse numa página.
>
> As outras duas são `TOTAL_DIAS` e `TOTAL_DIAS_ENCERRADOS`. Essas rodam, mas o
> cálculo conta o **dia do mês** em vez da data: o resultado nunca passa de 31, então
> num período de três meses daria 31 em vez de 90. Como ninguém as usa, isso não
> está errando número em tela — mas erraria no dia em que alguém as usasse como
> divisor de uma média.
>
> Eram de algum painel que saiu do ar? Se sim, dá para apagar as cinco e o modelo
> fica mais limpo. Se alguma ainda deveria funcionar, me diz o que ela calculava
> que eu ajusto.
>
> Aproveitando a limpeza: existe também um relacionamento **desativado** entre
> `PROTOCOLOS PRODUTIVIDADE[SOLICITACAO]` e `PROTOCOLOS GERAL[SOLICITACAO]`. Como
> nenhuma medida usa `USERELATIONSHIP`, ele não afeta número nenhum — só fica ali.
> Meu chute é que foi desativado porque criava dois caminhos entre as mesmas
> tabelas (elas já se ligam por `CALENDARIO INSTALADO`) e o Power BI não aceita
> isso. Se for esse o caso, pode apagar junto.

**Nota de 05/08/2026 — o relacionamento inativo.** Entrou como parágrafo aqui em vez
de virar pergunta 3 pelo mesmo critério que deixou o `CALENDARIO CRIADO[PESO]` de
fora: não erra número em tela, então não justifica uma rodada própria de conversa.
Evidência em ACHADOS.md #13 — `USERELATIONSHIP` não aparece em nenhuma das 127
expressões, conferido por varredura, junto com `RELATED`, `ALLEXCEPT` e `CROSSFILTER`.

**Impacto se ficar sem resposta:** nenhum. A plataforma nova entrega 75 medidas em
vez de 78 (as 3 que não rodam), e as 5 ficam registradas em ACHADOS.md #6 e #10.
`TOTAL_DIAS` e `TOTAL_DIAS_ENCERRADOS` são replicadas como estão, defeito incluído.

---

## 4. `categoria4`/`categoria5` de `Base Categorias Field` estão trocadas — é bug ou proposital?

**Por que estou perguntando.** O SQL de `Base Categorias Field` junta 5 categorias de
serviço (`ssc1`...`ssc5`), mas o `SELECT` tem um erro de cópia:

```sql
select ai.protocol, ai.beginning_service_date,
    ssc1.title categoria1, ssc2.title categoria2,
    ssc3.title categoria3, ssc4.title categoria3, ssc4.title categoria5
    -- ssc5 é juntado (LEFT JOIN) mas ssc5.title nunca aparece no SELECT
```

`categoria3` é selecionada duas vezes (uma de `ssc3`, outra de `ssc4`), e
`categoria5` repete `ssc4.title` em vez de usar `ssc5.title` — que está ali, juntado,
sem nunca ser lido. O texto do `SELECT` é fixo (não é pivot, não depende do dado, e
já tem data chumbada — achado #3), então não é uma coluna que varia: é sempre assim.

**O efeito no relatório de hoje.** Um passo de Power Query depois (`Table.RenameColumns`)
resolve a colisão dos dois `categoria3` renomeando o segundo para `categoria4` — é assim
que o Power BI evita erro. O resultado prático: `categoria4` e `categoria5`, que deveriam
mostrar a 4ª e a 5ª categoria de serviço, mostram **a mesma coisa** (`ssc4.title` nos
dois), e a 5ª categoria de serviço de verdade nunca aparece em lugar nenhum — mesmo
juntada, ninguém lê. Essas duas colunas aparecem em `manutencao-inicial`
(`backend/specs/dashboards/manutencao-inicial.spec.yaml`).

**A pergunta.**

> Fabrício, achei um erro de cópia no SQL de `Base Categorias Field` — a query que traz
> as até 5 categorias de serviço de um protocolo (usada no painel de manutenção inicial).
>
> A 4ª e a 5ª coluna de categoria (`categoria4` e `categoria5`) hoje mostram exatamente o
> mesmo valor (a 4ª categoria, repetida). A 5ª categoria de serviço de verdade nunca
> aparece — a tabela que ela vem de dentro é buscada, mas ninguém lê o campo certo.
>
> Isso já está assim no relatório atual, não é nada que a plataforma nova introduziu — e
> não estou corrigindo por conta própria porque pode ser que ninguém tenha reparado e
> vocês queiram saber antes de eu replicar um número que parece errado. Faz sentido
> corrigir (mostrar a 5ª categoria de verdade em vez de repetir a 4ª), ou tem algum motivo
> pra ficar como está?

**Se a resposta for "corrige":** troca `ssc4.title categoria5` por `ssc5.title categoria5`
no SQL — no Power BI atual e na spec daqui. Do nosso lado vira divergência deliberada,
registrada em [ACHADOS.md](./ACHADOS.md#19-base-categorias-field-renomeia-uma-coluna-que-o-sql-não-devolve).
**Se a resposta for "fica como está":** replicamos fielmente, sem mudar nada — é a
mesma regra que já vale para as perguntas 1 e 2.

**Impacto se ficar sem resposta:** nenhum a curto prazo. A plataforma replica o
comportamento atual (`categoria4` = `categoria5`, ambas `ssc4.title`) até haver decisão —
o motivo técnico de `categoria32` não aparecer no golden já está resolvido (ver
ACHADOS.md #19); o que falta é só a decisão de negócio sobre o conteúdo.

---

## 3. ~~O Data Hub não tem gestor~~ — RESOLVIDA em 05/08/2026, fica no Google Sheets

**Resolvida pela terceira saída, e sem precisar de ninguém de fora:** `QUADRO FUNCIONAL`
continua lendo do Google Sheets, como o Power BI faz hoje. Nenhuma divergência de fonte,
nenhuma regra de negócio nova. O texto abaixo fica registrado porque descreve uma
alternativa que continua válida se o Data Hub passar a trazer hierarquia — e porque o
diagnóstico (2448 vínculos, 121 CPFs repetidos, três campos de gestor vazios) é útil para
quem for consumir esse dataset para outra coisa.

O que **não** virou pergunta para o Fabrício: o mapa time → gestor. Ele só seria necessário
na saída 2, que não foi escolhida.

---

### O texto original da pergunta

**Por que estou perguntando.** A decisão de 05/08/2026 foi ler `QUADRO FUNCIONAL`
(dado de colaborador) do Data Hub interno em vez da planilha Google Sheets. Sondei a
API antes de escrever o connector, e ela tem tudo **menos** a única coluna que a
mesclagem usa.

**A evidência.** `npm run probe:datahub` contra `/p/dash-instalacao` (dataset
`db-senior-collaborators`), 2448 linhas, 19 campos:

| campo de hierarquia | preenchidos em 2448 linhas |
|---|---|
| `supervisor_name` | **0** |
| `coordinator_name` | **0** |
| `manager_name` | **0** |

E, do lado do Power BI, `PROTOCOLOS PRODUTIVIDADE` puxa da planilha exatamente uma
coluna: `Table.ExpandTableColumn(…, {"GESTOR"}, {"GESTOR"})`. A tabela inteira existe
para trazer o gestor; o resto das 37 colunas ninguém lê.

**O que quebra sem isso.** Não é medida — `[GESTOR]` não aparece em nenhum DAX. É
**slicer**: um em `diario-instalacao`, um em `premiacao-instalacao`, mais um campo de
visual. Coluna vazia = slicer sem opção nenhuma, e o filtro por gestor desses dois
dashboards deixa de existir. Sem erro, sem número torto: só desaparece.

**As três saídas** (a primeira é de longe a melhor):

1. **A publicação `dash-instalacao` preencher `manager_name` ou `supervisor_name`.**
   Os campos já estão no contrato da API — só vêm vazios. Se o Senior tem o dado na
   origem, é mudança na publicação, não no nosso lado. *Pergunta para quem publica.*
2. **Mapear `team` → gestor.** A API traz `team` com 24 valores (`ADM`, `SVA`, `SCM`,
   `GERAL`, `EXTERNO`, `TEC-INST FTTX`…) e `cost_center` com a mesma cardinalidade.
   Se existir "time X responde ao gestor Y", dá para derivar. Mas isso é **regra de
   negócio nova**, não replicação do que existe — precisa vir de alguém, por escrito.
   *Pergunta para o Fabrício.*
3. **`QUADRO FUNCIONAL` fica no Google Sheets** e o Data Hub entra depois, para o
   resto. Custo baixo: a credencial de service account já existe, falta só
   compartilhar a planilha como Leitor. *Decisão do Erick, não precisa de terceiro.*

**Como enviar (opção 1), pronto para copiar:**

> Oi! Estou consumindo a API pública do Data Hub `p/dash-instalacao` (dataset
> `db-senior-collaborators`) para montar o painel de instalação. Vem tudo certo —
> 2448 linhas, os campos de colaborador todos preenchidos. Só que os três campos de
> hierarquia (`supervisor_name`, `coordinator_name`, `manager_name`) vêm `null` em
> 100% das linhas. Preciso do gestor de cada colaborador; hoje esse dado vem de uma
> planilha manual que estou justamente tentando aposentar. A origem no Senior tem
> essa informação? Se tiver, dá para a publicação passar a trazer pelo menos um dos
> três campos?

**Enquanto não houver resposta**, o connector não é escrito e a divergência de fonte
fica registrada mas não implementada (ACHADOS.md #17). Um connector que casa o nome e
devolve `GESTOR` vazio passaria em todo teste de shape e falharia só em produção.

## 5. Técnico recontratado contaria duas vezes na produtividade — junta por nome ou por vínculo?

**Por que estou perguntando.** `QUADRO FUNCIONAL` é ligada aos protocolos pelo
**nome em maiúsculas** (`upper_name = Text.Upper([NOME])`), e nas 535 linhas que o
filtro de gestor deixa passar há **2 nomes repetidos**. Não é erro de cadastro: são
duas recontratações, a mesma pessoa com dois vínculos que não se sobrepõem.

| Nome | Vínculo 1 | Vínculo 2 |
|---|---|---|
| `DJONATA … WEDY` | 28/03/2023 → 27/05/2024, gestor **Luis Aranda** | 19/11/2024 → 25/07/2025, gestor **Pablo Borges** |
| `GABRIEL DA SILVA FREITAS` | 05/11/2024 → 17/06/2025, *Auxiliar*, demitido | em `Recrutamento` de novo, sem admissão, mesmo gestor |

**O número de hoje está certo — e é sorte, não desenho.** Medi: os dois nomes não
aparecem no dado de 2026, porque a consulta que traz o nome do técnico filtra
`out_date > 01/01/2026` e os dois vínculos encerraram em junho e julho de 2025. Então
nenhuma linha está duplicada hoje.

**O que acontece no dia em que um recontratado trabalhar dentro da janela.** A
mesclagem casa por nome e expande as duas linhas do quadro funcional, então **cada
serviço dele passa a valer duas linhas**. No caso de alguém como o `DJONATA`, uma com
`GESTOR = Luis Aranda` e outra com `GESTOR = Pablo Borges`: o mesmo serviço creditado
aos dois gestores ao mesmo tempo, sem olhar em qual vínculo foi executado. No caso do
`GABRIEL`, duas vezes para a mesma gestora. E não aparece como erro em lugar nenhum —
aparece como produtividade um pouco alta demais, e como total que não fecha com a soma
das partes.

**A pergunta, em duas partes:**

1. Quando um técnico é recontratado, o serviço do vínculo antigo deve continuar
   contando para o gestor antigo (é histórico) ou passar para o atual? Hoje conta
   para os dois, o que provavelmente não é o que ninguém pediu.
2. Existe matrícula, CPF ou ID de colaborador que a planilha e o ERP compartilhem?
   Juntar por nome é o que cria o problema — e também significa que **homônimo de
   verdade** já seria misturado hoje, sem aviso. `QUADRO FUNCIONAL` tem `ID`,
   `MATRÍCULA` e `CPF`; o que falta é saber se algum deles existe do lado do ERP.

**Enquanto não houver resposta, a plataforma replica o comportamento atual** — os
mesmos números do Power BI de hoje, duplicação inclusa, porque a regra é replicar
fielmente e um número "corrigido" aqui não fecharia com o relatório que a operação
confere. A correção é de modelagem (juntar por nome **+ período de vínculo**, ou por
matrícula), e muda número que alguém acompanha: não é decisão de quem escreve código.
Detalhe técnico em ACHADOS.md #25.

---

## 6. O card `CLIENTES` da telefonia mostra 466 ou 558?

Esta não é pergunta de negócio — é uma **observação de cinco segundos** que resolve uma
ambiguidade do PBIP. Está aqui porque não tenho como fazê-la sozinho: exige o relatório
aberto.

**O que está ambíguo.** O PBIP grava a agregação de um campo como número
(`Function: 2`). Provei pelo próprio PBIP que esse número se chama `Count` na
nomenclatura da ferramenta (ver ACHADOS.md #28), mas o nome não diz qual das duas
contagens do DAX ele é: `DISTINCTCOUNT` (valores distintos) ou `COUNTA` (linhas não
vazias).

**Quanto isso custa, medido.** Quase nada, e é por isso que não bloqueia nada: das 10
cartas que usam `count`, 8 estão sobre colunas 100% distintas no perfil dos goldens — as
duas leituras dão o mesmo número. Sobram **2 de 64 cards**, os dois sobre `CLIENTE`.

**A observação que decide.** Página `TELEFONIA/OUVIDORIA`, card **`CLIENTES`**:

| Se o card mostra | Então `count` é | E a plataforma usa |
|---|---|---|
| ~466 | contagem distinta | `DISTINCTCOUNT` |
| 558 (igual ao card `PROTOCOLOS`) | contagem de não-vazios | `COUNTA` |

(558 é o total de linhas de `PROTOCOLOS TELEFONIA`; 466 é quantos clientes distintos há
nelas. Os números do dia podem ter mudado — o que importa é se `CLIENTES` está **igual**
a `PROTOCOLOS` ou **menor**.)

**Enquanto não houver resposta**, adoto contagem distinta, com uma evidência de dentro do
próprio relatório: o card que alguém batizou de **`CLIENTES DISTINTOS`** na página
`VISÃO GERAL` usa exatamente essa agregação. Se a tela disser o contrário, muda uma linha.

### 6b. E se for distinta: o vazio conta como um valor?

Descoberto ao testar o card (06/08/2026), e é uma segunda pergunta **dentro** da primeira
— não uma nova. Só importa se a resposta acima for "distinta".

`DISTINCTCOUNT` do DAX conta o **vazio como um valor distinto**; quem o ignora é
`DISTINCTCOUNTNOBLANK`. Então, numa coluna com buracos, o card sai **um a mais** do que a
leitura intuitiva de "quantos valores diferentes existem":

| coluna | valores distintos "de verdade" | `DISTINCTCOUNT` |
|---|---|---|
| Alfa, Alfa, Beta, *(vazio)* | 2 | **3** |

A plataforma usa hoje o comportamento do DAX, que está correto para `DISTINCTCOUNT` — não
foi alterado, e há teste fixando o número (`card.test.ts`). O ponto é que **a mesma
observação de cinco segundos responde as duas perguntas**: se o card `CLIENTES` estiver
entre os dois números da tabela acima (nem 466 nem 558, mas 467), a resposta é "distinta,
e o vazio conta".

Vale conferir se a coluna `CLIENTE` de `PROTOCOLOS TELEFONIA` tem linha vazia — se não
tiver, a sub-pergunta não tem efeito neste card e fica adormecida até aparecer uma coluna
com buraco.

---

## 7. Com `Ano` e `Mês` ativos, o eixo do gráfico mostra `2026 janeiro` ou só `janeiro`?

Também não é pergunta de negócio — é outra **observação de cinco segundos**, e vale
para 10 dos 16 gráficos.

**O que está ambíguo.** A hierarquia de datas chega na spec sempre inteira (`Ano`,
`Mês`, `Dia`), e o `active` diz quais estão na tela (ACHADOS.md #32). Em 10 gráficos
há **mais de um nível ativo ao mesmo tempo**. As duas leituras possíveis são:

| leitura | eixo | `janeiro/2025` e `janeiro/2026` |
|---|---|---|
| **composta** (a que está implementada) | um ponto por combinação dos níveis ativos | dois pontos |
| só o nível mais fino | um ponto por `Mês` | um ponto, com os dois somados |

**Quanto isso custa, medido.** Menos do que parece, e por isso não bloqueia nada: os
gráficos com eixo de data estão filtrados a um período curto, e dentro de um único
ano as duas leituras dão **o mesmo número de pontos e os mesmos valores** — muda só
o rótulo. A diferença só aparece quando o período atravessa o ano, e aí a leitura
errada **soma anos diferentes no mesmo ponto** sem nada indicar.

**A observação que decide.** Qualquer gráfico de `RELATÓRIO DO MÊS` com eixo de
data: se o rótulo do eixo traz o ano junto do mês (ou se há um cabeçalho de ano
acima dos meses), é a leitura composta; se traz só `janeiro`, é a outra.

A plataforma usa hoje a composta, com teste que separa as duas
(`eixo-de-data.test.ts`, "agrupar por ano e mês distingue janeiro de 2025 de janeiro
de 2026").

---

## Pendência que é do Erick, não do Fabrício

Conferir os `rowCount` de `backend/specs/golden/` contra os números do Power BI. Não é
decisão de negócio — é verificar se cada query foi extraída certa. Se um número
divergir, toda medida construída sobre aquela query nasce errada.

**Nota de 05/08/2026 — a conferência é de 6 tabelas, não de 18.** Ao verificar a
camada Power Query apareceu que o `rowCount` do golden é a contagem do **SQL**, e
em **11 das 17** tabelas o M ainda filtra, deduplica ou expande linha depois disso
(`[STATUS] <> "Cancelado"` e `Table.Distinct` por `SOLICITACAO` em
`PROTOCOLOS GERAL`, por exemplo). Nessas 11 os dois números são diferentes **por
construção** — comparar acusaria erro que não existe.

Rode `npm run validate:tables` para ver em qual grupo cada tabela está e qual passo
faz a diferença. Detalhes em ACHADOS.md #15.

---

## 8. Coluna calculada em DAX deve entrar no snapshot?

**Não é pergunta de negócio — é de arquitetura, e por isso está aqui: ela muda o
que o snapshot é, e essa decisão tem dono.**

`agendamento-field` calcula em **104 minutos**, e ~90% disso é uma coluna:
`'FIELD AGENDA'[RankAtualProtocolo]`, um rank por protocolo sobre 1,46 milhão de
linhas (medido no ACHADOS #46). Duas saídas:

| | o que é | o que custa |
|---|---|---|
| **A. Acelerar mais o avaliador** | quarta rodada de otimização no mesmo lugar (o #38, o #44 e o #46 são as três primeiras) | mantém o desenho atual; ganho incerto, porque o custo que sobrou é constante por chamada, não quadrático |
| **B. Materializar no snapshot** | o snapshot passa a guardar **coluna calculada em DAX**, não só a camada M | é o que o Power BI faz: calcula no **refresh**, uma vez, não a cada abertura |

O argumento de B é que o problema não é a velocidade do cálculo — é o **momento**
dele. Nenhuma otimização de avaliador chega perto de não calcular.

O argumento contra B é que o snapshot deixa de ser "a camada M em disco" e vira
"o dataset materializado", o que muda a fronteira entre as fases 2b e 3 e o que
`npm run snapshot` promete.

**Pergunta:** vale mudar o que o snapshot guarda, ou o desenho atual (camada M em
disco, DAX sempre ao vivo) é para manter?

---

## 9. O `Qtd` de `FIELD AGENDA` deve contar relato, ou (relato × skill do relator)?

> **Corrigido em 22/09/2026 (`ACHADOS.md` #145), aviso de 01/10:** medido no arquivo em
> disco, **todo relator tem exatamente 1 skill** (182 relatores, mín = máx = 1) — o `LEFT JOIN
> person_skills` não multiplica nada. Quem multiplica é `reports`: o grão real é
> (slot, relato), ~13,4 relatos por solicitação.
> Na prática relato e (relato × skill) dão o mesmo número hoje; a pergunta só volta se
> alguém cadastrar uma segunda skill num relator.

**Do Fabrício.** Levantada em 12/08/2026, ao decidir a agregação de `FIELD AGENDA` —
não é pergunta de gosto, ela muda dois números na tela.

> **É o follow-up que o `ACHADOS.md` #2 reservou em 04/08/2026.** Lá a multiplicação
> por skill foi medida e decidida — **"replicar fielmente" (Erick)** — com a ressalva
> escrita de que *"continua valendo perguntar se a granularidade por skill é
> necessária, mas como melhoria futura"*. O futuro chegou porque agora ela custa
> velocidade, e porque descobriu-se algo que o #2 não sabia: as duas colunas que a
> multiplicação alimenta **não têm consumidor nenhum**.

O SQL de `field-agenda` junta o relator e depois as skills dele:

```sql
LEFT JOIN reports r        ON vsdspi.assignment_id = r.assignment_id
LEFT JOIN people p         ON p.id = r.person_id
LEFT JOIN person_skills ps ON ps.person_id = p.id      -- <── multiplica
LEFT JOIN skills s         ON s.id = ps.skill_id
```

Um relator com 3 skills cadastradas faz **cada relato dele aparecer 3 vezes**.

Duas colunas saem daí, `Relator` e `Skill`, e nenhuma das duas é usada por visual
nenhum nem por medida nenhuma — varredura em `backend/specs/dashboards/` e `backend/specs/_catalog/`:
zero ocorrências. Elas só existem no `SELECT`.

Mas as linhas que elas multiplicam **são contadas**:

| visual | campo | efeito |
|---|---|---|
| `0c0223c6` (Status SLA) | `Qtd` = `count(Protocolo)` | conta (relato × skill) |
| `084be384` (tabela de relatos) | `.` = `count(Protocolo)` | conta (relato × skill) |

Os cards de `DISTINCTCOUNT` **não** são afetados — `Protocolos Manhã` e companhia
contam protocolo distinto e passam ilesos.

**O Power BI faz a mesma multiplicação**, porque roda este mesmo SQL. Então hoje os
dois números batem com ele. Tirar os dois joins baixaria `Qtd` — e isso é
**divergência deliberada**, não conserto, então precisa de dono e de entrada em
`backend/specs/_catalog/divergencias.yaml`.

**Pergunta:** quando o painel diz `Qtd` numa linha de Status SLA, o número que se
espera ali é *quantos relatos* (tira-se os joins de skill) ou é para manter idêntico ao
Power BI de hoje (mantém-se)?

> Efeito colateral que vale saber junto: os joins de skill custam varredura em 1,46
> milhão de linhas para alimentar duas colunas que ninguém lê. Se a resposta for
> "quantos relatos", a decisão é de graça e ainda deixa a página mais rápida.

---

## 10. O `TMA` da telefonia está errado no Power BI — conserta lá ou divergimos aqui?

**Achada em 13/08/2026 pela conferência do snapshot (ACHADOS #65). É do Erick.**

Na query `PROTOCOLOS TELEFONIA`, a coluna `SITUAÇÃO` recebe o texto `"Finalizado"`.
Dois passos abaixo, duas expressões testam `[SITUAÇÃO] = "FINALIZADO"` — em caixa alta.
Comparação de texto em M é sensível a maiúscula, então **as duas são sempre falsas**:

```m
… "SITUAÇÃO",       each if … then "Finalizado" …            ← o valor que existe
… "PERSONALIZAÇÃO", each if [SITUAÇÃO] = "FINALIZADO" then [DATA MODIFICADO]-[DATA CRIADO]
                                                       else [DATA HOJE] - [DATA CRIADO]
… "DATA ENCERRADO", each if [SITUAÇÃO] = "FINALIZADO" then [DATA MODIFICADO] else null
```

A própria query tem, comentada logo abaixo do primeiro passo, a versão anterior que
escrevia `"FINALIZADO"` em caixa alta. O valor mudou; as duas comparações não.

**O que isso faz hoje, medido nas 562 linhas:**

| coluna | efeito |
|---|---|
| `DATA ENCERRADO` | **100% nula** — aparece vazia no visual de detalhe de `telefonia-ouvidoria` |
| `TMA` | mede **sempre contra hoje**, nunca contra a data de encerramento |

O segundo é o que importa: o tempo de atendimento de um protocolo **já encerrado**
continua crescendo todo dia. Quanto mais antigo o protocolo, maior o erro — e o número
está no mesmo visual, ao lado da coluna vazia.

**Isto não é diferença entre a plataforma e o Power BI.** O Power Query compara texto
do mesmo jeito, então o relatório mostra exatamente estes mesmos valores. A plataforma
está reproduzindo o defeito com fidelidade.

**Pergunta:** o conserto é trocar `"FINALIZADO"` por `"Finalizado"` nos dois lugares do
PBIP — trinta segundos no Power BI, e a mesma troca à mão na spec daqui (o
`npm run extract` saiu em 27/08). Faz
sentido? Ou o `TMA` "contra hoje" é intencional para algum uso que eu não conheço?

> Por que não foi consertado aqui: o PBIP é read-only para esta plataforma (regra 1), e
> criar um mecanismo de override na camada M para um erro de digitação seria construir
> uma peça permanente para um problema que tem conserto na origem. Se a resposta for
> "não posso mexer no PBIP agora", aí sim vale a divergência registrada — e ela é
> barata de fazer.

---

## 11. `Installation_Teams` parou de receber linha em 16/07/2025 — isso é esperado?

**Quem responde:** o Erick, ou quem alimenta a planilha/sistema que grava nessa tabela.

**O número.** `DB_Applicattion.Installation_Teams` no dbMaria, lida crua, sem nenhum
filtro nosso:

```
10.795 linhas · DATA de 2024-08-01 a 2025-07-16
2024: 5.153 linhas   ·   2025: 5.642   ·   2026: 0

últimos meses:  2025-05: 923  ·  2025-06: 988  ·  2025-07: 566  ← e para
```

Nenhuma linha de 2026. Julho de 2025 tem 566 contra ~900 de um mês cheio: parou no
meio do mês, não numa virada.

**O que isso quebra hoje.** A tabela é a origem de `TÉCNICO 2` e
`GERENTE/SUPERVISOR` em `PROTOCOLOS GERAL`, por uma mescla em
`{INSTALADO POR:, DATA FINAL} × {TÉCNICO 1, DATA}`. Como `PROTOCOLOS GERAL` só
carrega 2026 e a tabela de gestores termina em 2025, **as faixas de data não se
sobrepõem em um único dia** — a junção casa 0 de 26.130 linhas e as duas colunas
saem inteiras nulas.

O nome do técnico casa: 26 dos 70 técnicos da tabela existem no protocolo, cobrindo
11.703 linhas. **Se a tabela voltasse a ser alimentada, a junção funcionaria** sem
mudar uma linha de código.

**O efeito visível.** `visao-geral` filtra `TÉCNICO 2` com `not_in [null]`. Sobre uma
coluna 100% nula esse filtro descarta **toda** linha do visual. Ele está vazio aqui —
e está vazio no Power BI também, que lê a mesma tabela. Não é divergência nossa.

**Pergunta, em três partes:**

1. A tabela devia continuar sendo alimentada, e paramos de alimentá-la por acidente?
2. Ou ela foi substituída por outra origem de equipe/gestor, e a mescla do PBIP é que
   está apontando para o lugar velho?
3. Ou a informação de gestor/técnico 2 deixou de ser usada, e o visual de
   `visao-geral` que depende dela deve sair?

> Não há conserto em código para escolher no lugar dessa resposta. `juncoes.yaml`
> reconcilia **tipo** de chave; faixa de data disjunta não é problema de tipo — se um
> lado termina antes de o outro começar, não existe par possível em comparação
> nenhuma. Medido e registrado em [ACHADOS](ACHADOS.md) #73.

---

## 12. O painel do ano é "2026" ou "o ano corrente"? O corte está fixo em 11 lugares

**Quem responde:** o Erick, ou quem pediu o `relatorio-do-ano`.

**O número.** O recorte anual não é uma regra, são **onze literais iguais** escritos
à mão no SQL de onze queries:

```
'2026-01-01'  em  base-categorias-field, field-agenda, instalacoes-reincidentes,
                  protocolos-auxiliares, protocolos-geral, protocolos-produtividade,
                  protocolos-telefonia, reincidencia, retorno-prioritario,
                  tecnicos-auxiliares, troca-endereco
```

É o único literal de data em todo o corpus de 24 queries.

**O que isso quebra, e quando.** Em **01/01/2027** o painel do ano continua mostrando
2026, e vai mostrando 2026 + 2027 juntos conforme o ano anda. Não dá erro, não gera
alerta: só passa a somar dois anos sob o rótulo de um. É a pior forma de defeito de
data — a que o painel exibe com confiança.

**Um segundo problema, hoje.** As duas pontas da janela filtram **colunas
diferentes**:

```
piso  = SQL   a.created >= '2026-01-01'        → DATA CRIADO
teto  = DAX   DATA INSTALADO <= TODAY()        → DATA INSTALAÇÃO
```

Logo, protocolo **criado em 2025 e instalado em 2026** não entra — e para a operação
ele é instalação de 2026. Medindo a defasagem criar→instalar no que sobrou:
p50 0 dias, p95 **7 dias**, p99 30, máximo 227. Ou seja, o efeito é pequeno e se
concentra nos primeiros dias de janeiro.

> **Não consigo medir o tamanho exato daqui.** O que ficou de fora foi descartado
> pelo SQL antes de chegar ao snapshot; e os primeiros dias de janeiro também são
> feriado e recesso, então a queda ali não separa "corte" de "ninguém trabalhando".
> Para o número real preciso de um `SELECT` de contagem novo, read-only, com
> `a.created >= '2025-12-01'`.

**Pergunta, em três partes:**

1. O painel é **"2026"** (um ano fixo, que alguém troca à mão todo janeiro) ou
   **"o ano corrente"** (deveria virar sozinho)? Se for o segundo, o corte precisa
   deixar de ser literal.
2. Instalação **realizada** em 2026 de protocolo **aberto** em 2025 conta como
   instalação de 2026? Pela leitura operacional, sim — e hoje ela não entra.
3. Quer que eu meça primeiro quantos protocolos de dezembro/2025 foram instalados em
   2026, antes de decidir? É uma consulta de contagem, sem valor de linha.

> Consertar isso **não** é conserto de código nosso: o literal está na expressão M do
> PBIP, que é read-only aqui (regra 1). Divergir de propósito exigiria o
> `sql-override.yaml` que ainda não existe (item 3 da fila). Medido em
> [ACHADOS](ACHADOS.md) #74.

## 13. Relato padrão fora da lista: o "2.016" e o "INST.016" com espaço a mais

**Quem respondeu:** a operação pediu, o Fabrício validou em 12/12/2026.
**Decisão:** `divergencias.yaml` → `relato-padrao-2016-e-espacos`.

**O pedido.** Protocolos fechados com o relato padrão "INST. 2.016 - IMPROD - ERRO
BACKOFFICE" apareciam como **Inconclusivos** na Agendamento Field, e deveriam estar em
**Improdutivas**. É o relato que o técnico usa quando vai ao local e não instala por erro
de cadastro ou de endereço.

**O que a medição achou** (relatos de 01/06 a 12/12/2026, mesmos filtros da
`field-agenda`):

| Relato | Desde | Relatos | Por que caía em branco |
|---|---|---|---|
| 2.016 INST - IMPRODUTIVO - ERRO BACKOFFICE | out/2026 | 33 | Não estava na lista do `ClassificacaoRelato` |
| INST.016 - IMPROD - RESP AUSENTE/MENOR NO LOCAL | jul/2026 | 19 | Está na lista, mas no Voalle vem com dois espaços antes de "IMPROD" |

**Decisão.** Incluir o 2.016 na lista e normalizar o texto do relato antes de procurar os
códigos (`&nbsp;` e U+00A0 viram espaço; espaços repetidos colapsam). A busca continua no
texto inteiro, como no Power BI.

**Alternativa descartada:** classificar só pela 1ª linha do relato. Na mesma medição ela
perderia cerca de 14 relatos em que a 1ª linha é um carimbo de data ("11/12/2026 -
15:06") e o código vem depois, e passaria a classificar texto livre ("operacional pediu
para dar improdutivo") como se fosse relato padrão.

**Continua igual:** relato com o código digitado errado ("'- REL - PRODUTIVA…" sem o
2.04, "2.04-REL-PRODUTIVA" sem espaço, "NST.005" sem o I) segue sem classificação — cerca
de 8 em seis meses. É assunto de cadastro e treinamento, não da dash. Relato padrão novo
continua precisando entrar na lista.

**Diverge do Power BI:** o Power BI segue com a lista antiga e sem a normalização,
então mostra esses 52 relatos sem classificação até ser ajustado também.
