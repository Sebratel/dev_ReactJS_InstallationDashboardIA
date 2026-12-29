-- =============================================================================
-- PROTOCOLOS PRODUTIVIDADE — tabela pronta para o dash de instalação (etapa final)
-- =============================================================================
-- Lê a etapa base (`prata_protocolos_produtividade_base`: vencedora por SOLICITACAO em cada ramo, já com
-- os textos, o técnico auxiliar e sem cancelados) e soma o que o relatório fazia depois:
--   * ALOCAÇÃO PATRIMONIO (um protocolo com vários itens vira várias linhas) e
--     TROCA ENDEREÇO;
--   * STATUS FINANCEIRO, INSTALADOR por ramo e GESTOR (QUADRO FUNCIONAL, cópia da Senior);
--   * as colunas calculadas em DAX: DATA INSTALAÇÃO, INSTALADOR_PAD, instalador_Unificado.
-- Recalcula em cascata depois da base. Saída: as 45 colunas da tabela PROTOCOLOS
-- PRODUTIVIDADE do relatório + `_ATUALIZADO_EM`, que repassa a hora da base (a mais
-- antiga das duas etapas), para a dash recusar dado velho.
--
-- Regras que viraram explícitas:
--   * a alocação recebe os 11 tipos + os tipos novos da aba Configurações
--     (é o tipos-protocolo-sql.ts da dash);
--   * dois relatos de troca na mesma data, ou dois auxiliares na mesma data: fica o
--     relato de maior id (no original era sorteio);
--   * GESTOR: o QUADRO FUNCIONAL agrupa nomes como o MariaDB (sem diferenciar
--     maiúscula/minúscula nem acento) e fica com o colaborador ativo, com líder, de
--     admissão mais recente.
-- =============================================================================
WITH
agora AS (
    SELECT CAST(now() AT TIME ZONE 'America/Sao_Paulo' AS timestamp) AS ts  -- @AGORA
),
tipos_ativos AS (
    SELECT pt.incident_type_id AS id                                     -- @TIPOS
    FROM DB_InstallationDashboard.protocol_types pt
    WHERE pt.active = 1
),
tipos_alocacao AS (
    SELECT v.id
    FROM (VALUES (12),(15),(249),(279),(1014),(1015),(1136),(1254),(1255),(1297),(1298)) AS v(id)
    UNION
    SELECT id FROM tipos_ativos
    WHERE id NOT IN (12,15,249,268,279,1014,1015,1136,1160,1254,1255,1256,1297,1298)
),
pb AS (
    SELECT * FROM prata_protocolos_produtividade_base
),
contratos_cobrados AS (
    SELECT DISTINCT frt.contract_id
    FROM erp.financial_receivable_titles frt
    WHERE frt.title IS NOT NULL
      AND frt.contract_id IN (SELECT contrato_id FROM pb)
),
-- ALOCAÇÃO PATRIMONIO: sem PERSONA; um protocolo com vários itens vira várias linhas
alocacao AS (
    SELECT
        a.title AS "SOLICITACAO",
        plis.out_date AS data_saida,
        plis.created AS data_hora_saida,
        p3.name AS alocado_por,
        CASE WHEN p3.outsourced IS TRUE THEN 'TERCEIRO' ELSE 'EFETIVO' END AS posicao
    FROM erp.patrimony_packing_list_items plis
    JOIN erp.patrimony_packing_lists ppl ON ppl.id = plis.patrimony_packing_list_id
    JOIN erp.assignments a ON a.id = ppl.assignment_id
    JOIN erp.assignment_incidents ai ON ai.assignment_id = a.id
    JOIN erp.incident_types it ON it.id = ai.incident_type_id
    LEFT JOIN erp.people p3 ON p3.id = plis.person_allocator_id
    WHERE it.id IN (SELECT id FROM tipos_alocacao)
      AND plis.out_date > DATE_TRUNC('year', CURRENT_DATE)
      AND a.title IN (SELECT "SOLICITACAO" FROM pb)
),
-- TROCA ENDEREÇO: o relato final mais recente por protocolo (só protocolos da base)
troca_bruta AS (
    SELECT
        ai.protocol AS protocolo,
        p.name AS tecnico,
        r.final_date AS data_troca,
        ROW_NUMBER() OVER (PARTITION BY ai.protocol ORDER BY r.final_date DESC, r.id DESC) AS persona
    FROM erp.assignment_incidents ai
    JOIN erp.incident_types it ON it.id = ai.incident_type_id
    JOIN erp.reports r ON r.assignment_id = ai.assignment_id
    LEFT JOIN erp.people p ON p.id = r.person_id
    WHERE it.id IN (15, 1298, 1256)
      AND ai.protocol IN (SELECT "N°PROTOCOLO" FROM pb)
      AND r.final_date >= DATE_TRUNC('year', CURRENT_DATE)
      AND (r.description LIKE '%O condomínio é adequado?%'
           OR r.description LIKE '%Foi feita a instalação?%')
),
troca AS (
    SELECT protocolo, tecnico, data_troca FROM troca_bruta WHERE persona = 1
),
-- QUADRO FUNCIONAL (MariaDB API_WebDeveloper.db_senior_collaborators)
quadro AS (
    SELECT UPPER(nome) AS upper_name, gestor                             -- @QUADRO
    FROM (
        SELECT TRIM(sc.name) AS nome,
               COALESCE(NULLIF(TRIM(sc.supervisor_name), ''), NULLIF(TRIM(sc.coordinator_name), ''),
                        NULLIF(TRIM(sc.manager_name), '')) AS gestor,
               ROW_NUMBER() OVER (
                   -- o MariaDB agrupa sem diferenciar maiúscula/minúscula nem acento
                   PARTITION BY UPPER(strip_accents(TRIM(sc.name)))
                   ORDER BY (sc.termination_date IS NULL) DESC,
                            (COALESCE(NULLIF(TRIM(sc.supervisor_name), ''), NULLIF(TRIM(sc.coordinator_name), ''),
                                      NULLIF(TRIM(sc.manager_name), '')) IS NOT NULL) DESC,
                            sc.admission_date DESC, sc.id DESC
               ) AS ordem
        FROM API_WebDeveloper.db_senior_collaborators sc
        WHERE TRIM(sc.name) <> ''
    ) q
    WHERE q.ordem = 1                                                    -- @FIM_QUADRO
),
-- 4) mescla, filtro de cancelado e passos de M
mesclado AS (
    SELECT
        u.*,
        CASE WHEN cc.contract_id IS NOT NULL THEN 'Cobrado' ELSE 'Pendente' END AS "STATUS FINANCEIRO",
        al.data_saida, al.data_hora_saida, al.alocado_por, al.posicao,
        tr.tecnico AS tecnico_troca, CAST(tr.data_troca AS date) AS data_troca
    FROM pb u
    LEFT JOIN contratos_cobrados cc ON cc.contract_id = u.contrato_id
    LEFT JOIN alocacao al ON al."SOLICITACAO" = u."SOLICITACAO"
    LEFT JOIN troca tr ON tr.protocolo = u."N°PROTOCOLO"
    WHERE u."STATUS" IS DISTINCT FROM 'Cancelado'
),
final AS (
    SELECT
        m.*,
        INITCAP(m."CIDADE") AS cidade_p,
        INITCAP(m."BAIRRO") AS bairro_p,
        CASE WHEN m.ramo = 'A' THEN m.auxiliar
             WHEN m."TIPO DE PROTOCOLO" = 'TEC - Troca de Endereço' THEN m.tecnico_troca
             ELSE m.alocado_por END AS instalador
    FROM mesclado m
),
siglas AS (
    SELECT f.*,
        REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(
            f.cidade_p,
            'Canoas', 'CAN'), 'São Leopoldo', 'SLE'), 'Novo Hamburgo', 'NHO'),
            'Sapucaia Do Sul', 'SPS'), 'Nova Santa Rita', 'NSR'), 'Brochier', 'BROCHIER'),
            'Esteio', 'EIO'), 'Triunfo', 'TRF'), 'Porto Alegre', 'POA') AS sigla
    FROM final f
)
SELECT
    s."SOLICITACAO",
    s."N°PROTOCOLO",
    s."CLIENTE",
    s."STATUS",
    s."TIPO DE PROTOCOLO",
    s."EQUIPE",
    s."NUMERO CONTRATO",
    s."STATUS CONTRATO",
    s."ESTAGIO CONTRATO",
    s."STATUS FINANCEIRO",
    s."CRIADO POR",
    s."SLOT",
    s."PORTA",
    CAST(s."DATA CRIADO" AS date) AS "DATA CRIADO",
    CAST(s."DATA ENCERRADO" AS date) AS "DATA ENCERRADO",
    CAST(s."DATA AGENDA" AS date) AS "DATA AGENDA",
    CAST(s."DATA CRIADO" AS time) AS "HORA CRIADO",
    CAST(s."DATA AGENDA" AS time) AS "HORA AGENDA",
    s.cidade_p AS "CIDADE",
    s.bairro_p AS "BAIRRO",
    s.sigla AS "SIGLA CIDADE",
    REPLACE(REPLACE(s.bairro_p || '/' || s.sigla,
        'Centro - Assentamento /NSR', 'Centro - Assentamento/NSR'),
        'Duque De Caxias /SLE', 'Duque De Caxias/SLE') AS "INDICE 2",
    COALESCE(UPPER(s."RESPONSÁVEL"), 'SEM INFORMAÇÃO') AS "RESPONSÁVEL",
    COALESCE(s."PONTO DE ACESSO", 'Sem Informação') AS "PONTO DE ACESSO",
    COALESCE(s."ITEM", 'Sem Informação') AS "ITEM",
    COALESCE(s."CONTEXTO", 'Sem Informação') AS "CONTEXTO",
    COALESCE(s."PROBLEMA", 'Sem Informação') AS "PROBLEMA",
    COALESCE(s."OLT", 'Sem Informação') AS "OLT",
    COALESCE(s."EQUIPAMENTO", 'Sem Informação') AS "EQUIPAMENTO",
    COALESCE(NULLIF(SPLIT_PART(s."CODIGO", '-', 1), ''), 'Sem Informação') AS "POP",
    COALESCE('VLAN ' || NULLIF(SPLIT_PART(s."CODIGO", '-', 2), ''), 'Sem Informação') AS "VLAN",
    NULLIF(SPLIT_PART(s."CTO", '-', 3), '') AS "CTO",
    CAST(s.data_saida AS date) AS "DATA ALOCAÇÃO",
    CAST(s.data_hora_saida AS time) AS "HR. ALOCAÇÃO",
    s.posicao AS "POSIÇÃO",
    s.alocado_por AS "TÉCNICO INSTALAÇÃO",
    s.tecnico_troca AS "TÉCNICO TROCA",
    s.data_troca AS "DATA DA TROCA",
    CASE WHEN s."TIPO DE PROTOCOLO" = 'TEC - Troca de Endereço'
         THEN s.data_troca ELSE CAST(s.data_saida AS date) END AS "DATA FINAL",
    CASE WHEN s.ramo = 'A' THEN NULL ELSE s.auxiliar END AS "TECNICOS AUXILIARES.AUXILIAR",
    s.instalador AS "INSTALADOR",
    q.gestor AS "GESTOR",
    CASE
        WHEN s.data_saida IS NULL
         AND s."TIPO DE PROTOCOLO" = 'TEC - Migração com troca de Equipamento'
         AND s."EQUIPE" = 'Financeiro'
         AND CAST(s."DATA AGENDA" AS date) <= CAST((SELECT ts FROM agora) AS date)
            THEN CAST(s."DATA AGENDA" AS date)
        WHEN s."TIPO DE PROTOCOLO" IN ('TEC - Troca de Endereço', 'TEC-CORP-TROCA-ENDERECO', '#HR - TEC - Troca de Endereço')
            THEN s.data_troca
        ELSE CAST(s.data_saida AS date)
    END AS "DATA INSTALAÇÃO",
    -- DAX: LOWER(BLANK) dá texto vazio, não nulo
    REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(
        COALESCE(LOWER(s.instalador), ''),
        'á', 'a'), 'à', 'a'), 'â', 'a'), 'ã', 'a'), 'é', 'e'), 'ê', 'e'), 'í', 'i'), 'î', 'i'),
        'ó', 'o'), 'ô', 'o'), 'õ', 'o'), 'ú', 'u'), 'û', 'u'), 'ç', 'c') AS "INSTALADOR_PAD",
    COALESCE(s.instalador, s.tecnico_troca) AS "instalador_Unificado",
    (SELECT min("_ATUALIZADO_EM") FROM pb) AS "_ATUALIZADO_EM"
FROM siglas s
LEFT JOIN quadro q ON q.upper_name = s.instalador
