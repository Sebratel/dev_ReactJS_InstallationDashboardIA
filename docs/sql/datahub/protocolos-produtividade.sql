-- =============================================================================
-- PROTOCOLOS PRODUTIVIDADE — a tabela pronta, num SQL só (conjunto derivado do Data Hub)
-- =============================================================================
-- Substitui o que o container `refresh` da dash de instalação monta em memória
-- (~1 GB de pico, medido em 28/12/2026, para 106 mil linhas x 45 colunas):
--   1. o SQL da spec `protocolos-produtividade` (os dois ramos do append —
--      PRODUTIVIDADE e AUXILIARES —, ALOCAÇÃO PATRIMONIO e TROCA ENDEREÇO);
--   2. os passos de M que sobraram: mescla com TECNICOS AUXILIARES, INSTALADOR por
--      ramo e GESTOR (QUADRO FUNCIONAL, cópia da Senior);
--   3. as 3 colunas calculadas em DAX: DATA INSTALAÇÃO, INSTALADOR_PAD,
--      instalador_Unificado.
-- Grão: uma linha por (solicitação x item de patrimônio), nos dois ramos (um protocolo
-- que atende aos dois ramos aparece duas vezes — é o Table.Combine do relatório).
--
-- Dialeto: Postgres (o Data Hub traduz para DuckDB). Fontes no lake: as `erp.*`
-- citadas, `DB_InstallationDashboard.protocol_types` e
-- `API_WebDeveloper.db_senior_collaborators`.
--
-- Desempenho: a escolha da linha por SOLICITACAO roda só com chaves; os textos
-- entram depois, só nas vencedoras; alocação e troca leem só os protocolos da base.
--
-- Regras que viraram explícitas:
--   * tipos de protocolo: a lista ativa da aba Configurações troca os 14 padrão
--     (sem nenhuma ativa, os 14); o ramo AUXILIARES fica com os 12 fixos; a alocação
--     recebe os 11 + os tipos novos (é o tipos-protocolo-sql.ts da dash);
--   * dois relatos de troca na mesma data, ou dois auxiliares na mesma data: fica o
--     relato de maior id (no original era sorteio);
--   * GESTOR: o QUADRO FUNCIONAL agrupa nomes como o MariaDB (sem diferenciar
--     maiúscula/minúscula nem acento) e fica com o colaborador ativo, com líder, de
--     admissão mais recente.
-- `_ATUALIZADO_EM`: hora da materialização; a dash recusa o dado se estiver velho.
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
tipos_gerais AS (
    SELECT id FROM tipos_ativos
    UNION ALL
    SELECT v.id
    FROM (VALUES (12),(15),(249),(268),(279),(1014),(1015),(1136),(1160),(1254),(1255),(1256),(1297),(1298)) AS v(id)
    WHERE NOT EXISTS (SELECT 1 FROM tipos_ativos)
),
tipos_auxiliares AS (
    SELECT v.id FROM (VALUES (12),(1014),(1297),(1254),(1255),(1136),(249),(268),(1160),(1015),(15),(1298)) AS v(id)
),
tipos_alocacao AS (
    SELECT v.id
    FROM (VALUES (12),(15),(249),(279),(1014),(1015),(1136),(1254),(1255),(1297),(1298)) AS v(id)
    UNION
    SELECT id FROM tipos_ativos
    WHERE id NOT IN (12,15,249,268,279,1014,1015,1136,1160,1254,1255,1256,1297,1298)
),
-- 1) protocolos do ano (só chaves e datas)
incidentes AS (
    SELECT
        a.id AS a_id, a.title, ai.protocol, a.created, a.modified,
        a.requestor_id, a.responsible_id, a.created_by,
        ai.incident_status_id, ai.team_id, ai.contract_service_tag_id,
        ai.catalog_service_item_id, ai.solicitation_problem_id, ai.solicitation_classification_id,
        it.id AS tipo_id, it.title AS tipo_titulo,
        CASE WHEN it.id IN (SELECT id FROM tipos_auxiliares) THEN 1 ELSE 0 END AS no_auxiliar
    FROM erp.assignment_incidents ai
    JOIN erp.assignments a ON a.id = ai.assignment_id
    JOIN erp.incident_types it ON it.id = ai.incident_type_id
    WHERE it.id IN (SELECT id FROM tipos_gerais)
      AND a.created >= DATE_TRUNC('year', CURRENT_DATE)
),
-- 2) a vencedora por SOLICITACAO em cada ramo (o ramo AUXILIARES desempata só entre
--    as linhas dos tipos dele, como o ROW_NUMBER do original, que roda após o filtro)
candidatos AS (
    SELECT
        i.*,
        s.start_date, ac.id AS ac_id, asp.authentication_splitter_id AS splitter_id,
        ac.authentication_access_point_id AS aap_id, cst.contract_id AS contrato_id,
        ROW_NUMBER() OVER (
            PARTITION BY i.title
            ORDER BY ((ac.contract_id = cst.contract_id) IS TRUE) DESC, (ac.active IS TRUE) DESC,
                     s.start_date DESC NULLS LAST, ac.created DESC NULLS LAST, ac.id DESC NULLS LAST,
                     asp.id DESC NULLS LAST, s.id DESC NULLS LAST,
                     pa.created DESC NULLS LAST, pa.id DESC NULLS LAST
        ) AS rn_produtividade,
        ROW_NUMBER() OVER (
            PARTITION BY i.title, i.no_auxiliar
            ORDER BY ((ac.contract_id = cst.contract_id) IS TRUE) DESC, (ac.active IS TRUE) DESC,
                     s.start_date DESC NULLS LAST, ac.created DESC NULLS LAST, ac.id DESC NULLS LAST,
                     asp.id DESC NULLS LAST, s.id DESC NULLS LAST,
                     pa.created DESC NULLS LAST, pa.id DESC NULLS LAST
        ) AS rn_auxiliar
    FROM incidentes i
    LEFT JOIN erp.schedules s ON s.assignment_id = i.a_id
    LEFT JOIN erp.people pr ON pr.id = i.requestor_id
    LEFT JOIN erp.people_addresses pa ON pa.person_id = pr.id
    LEFT JOIN erp.authentication_contracts ac ON ac.people_address_id = pa.id
    LEFT JOIN erp.contract_service_tags cst ON cst.id = i.contract_service_tag_id
    LEFT JOIN erp.authentication_splitter_ports asp ON asp.authentication_contract_id = ac.id
),
vencedoras AS (
    SELECT c.*, 'P' AS ramo FROM candidatos c WHERE c.rn_produtividade = 1
    UNION ALL
    SELECT c.*, 'A' AS ramo FROM candidatos c WHERE c.no_auxiliar = 1 AND c.rn_auxiliar = 1
),
-- 3) só as vencedoras ganham os textos
unificado AS MATERIALIZED (
    SELECT
        v.ramo,
        v.title AS "SOLICITACAO",
        v.protocol AS "N°PROTOCOLO",
        v.start_date AS "DATA AGENDA",
        v.modified AS "DATA ENCERRADO",
        v.created AS "DATA CRIADO",
        is2.title AS "STATUS",
        p.city AS "CIDADE",
        p.neighborhood AS "BAIRRO",
        p.name AS "CLIENTE",
        t.title AS "EQUIPE",
        p2.name AS "RESPONSÁVEL",
        v.tipo_titulo AS "TIPO DE PROTOCOLO",
        aap.title AS "PONTO DE ACESSO",
        aap.code AS "CODIGO",
        aap.slots_first_number AS "SLOT",
        aap.ports_first_number AS "PORTA",
        as2.title AS "CTO",
        c.v_status AS "STATUS CONTRATO",
        c.v_stage AS "ESTAGIO CONTRATO",
        c.contract_number AS "NUMERO CONTRATO",
        csi.title AS "ITEM",
        sc.title AS "CONTEXTO",
        sp.title AS "PROBLEMA",
        as3.title AS "OLT",
        m.title AS "EQUIPAMENTO",
        vu.name AS "CRIADO POR",
        c.id AS contrato_id
    FROM vencedoras v
    LEFT JOIN erp.incident_status is2 ON is2.id = v.incident_status_id
    LEFT JOIN erp.people p ON p.id = v.requestor_id
    LEFT JOIN erp.teams t ON t.id = v.team_id
    LEFT JOIN erp.people p2 ON p2.id = v.responsible_id
    LEFT JOIN erp.authentication_access_points aap ON aap.id = v.aap_id
    LEFT JOIN erp.contracts c ON c.id = v.contrato_id
    LEFT JOIN erp.catalog_services_items csi ON csi.id = v.catalog_service_item_id
    LEFT JOIN erp.authentication_sites as3 ON as3.id = aap.authentication_site_id
    LEFT JOIN erp.manufacturers m ON m.id = aap.manufacturer_id
    LEFT JOIN erp.solicitation_problems sp ON sp.id = v.solicitation_problem_id
    LEFT JOIN erp.solicitation_classifications sc ON sc.id = v.solicitation_classification_id
    LEFT JOIN erp.authentication_splitters as2 ON as2.id = v.splitter_id
    -- v_users é a view 'users WHERE synsuite_code IS NULL'
    LEFT JOIN erp.users vu ON vu.id = v.created_by AND vu.synsuite_code IS NULL
),
contratos_cobrados AS (
    SELECT DISTINCT frt.contract_id
    FROM erp.financial_receivable_titles frt
    WHERE frt.title IS NOT NULL
      AND frt.contract_id IN (SELECT contrato_id FROM unificado)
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
      AND a.title IN (SELECT "SOLICITACAO" FROM unificado)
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
      AND ai.protocol IN (SELECT "N°PROTOCOLO" FROM unificado)
      AND r.final_date >= DATE_TRUNC('year', CURRENT_DATE)
      AND (r.description LIKE '%O condomínio é adequado?%'
           OR r.description LIKE '%Foi feita a instalação?%')
),
troca AS (
    SELECT protocolo, tecnico, data_troca FROM troca_bruta WHERE persona = 1
),
-- TECNICOS AUXILIARES (query `tecnicos-auxiliares`: RAUX do ano, relato mais recente por "PROTOCOLO:")
tecaux_bruta AS (
    SELECT
        r.tags,
        p.name AS auxiliar,
        ROW_NUMBER() OVER (PARTITION BY r.tags ORDER BY a.final_date DESC, r.id DESC) AS persona
    FROM erp.reports r
    JOIN erp.assignments a ON a.id = r.assignment_id
    LEFT JOIN erp.people p ON p.id = r.person_id
    WHERE a.corresponding_parent_id IS NOT NULL
      AND a.assignment_type = 'RAUX'
      AND a.final_date >= DATE_TRUNC('year', CURRENT_DATE)
),
tecaux AS (
    SELECT CAST(TRIM(tags) AS bigint) AS protocolo, auxiliar
    FROM tecaux_bruta
    WHERE persona = 1 AND tags ~ '^\s*[0-9]+\s*$'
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
        tr.tecnico AS tecnico_troca, CAST(tr.data_troca AS date) AS data_troca,
        ta.auxiliar
    FROM unificado u
    LEFT JOIN contratos_cobrados cc ON cc.contract_id = u.contrato_id
    LEFT JOIN alocacao al ON al."SOLICITACAO" = u."SOLICITACAO"
    LEFT JOIN troca tr ON tr.protocolo = u."N°PROTOCOLO"
    LEFT JOIN tecaux ta ON ta.protocolo = CAST(u."N°PROTOCOLO" AS bigint)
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
    (SELECT ts FROM agora) AS "_ATUALIZADO_EM"
FROM siglas s
LEFT JOIN quadro q ON q.upper_name = s.instalador
