-- =============================================================================
-- PROTOCOLOS PRODUTIVIDADE (base) — 1ª etapa da tabela pronta da produtividade
-- =============================================================================
-- Por que existe: o SQL único da produtividade passava dos 30s do preview do Data
-- Hub (o limite vale também para salvar). Esta etapa faz a parte pesada — escolher
-- a linha por SOLICITACAO em cada ramo e buscar os textos — e fica materializada.
-- A etapa final (`prata_protocolos_produtividade`) lê daqui e recalcula em cascata.
--
-- Grão: uma linha por (SOLICITACAO x ramo). Ramo 'P' = PRODUTIVIDADE, 'A' = AUXILIARES
-- (um protocolo dos dois ramos aparece duas vezes — é o Table.Combine do relatório).
-- Cancelados já saem aqui (a etapa final os descartava; resultado igual).
-- Também traz o técnico auxiliar (TECNICOS AUXILIARES), usado pela etapa final.
--
-- Regras:
--   * tipos de protocolo: a lista ativa da aba Configurações troca os 14 padrão
--     (sem nenhuma ativa, os 14); o ramo AUXILIARES fica com os 12 fixos;
--   * o ramo AUXILIARES desempata só entre as linhas dos tipos dele, como o
--     ROW_NUMBER do original, que roda depois do filtro.
-- `_ATUALIZADO_EM`: hora desta materialização; a etapa final repassa este valor.
-- =============================================================================
WITH
tipos_ativos AS (
    SELECT pt.incident_type_id AS id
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
-- 2) a vencedora por SOLICITACAO em cada ramo (só chaves)
candidatos AS MATERIALIZED (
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
-- TECNICOS AUXILIARES (query `tecnicos-auxiliares`: RAUX do ano, relato mais recente por
-- "PROTOCOLO:"). Fica nesta etapa porque a final já lê erp.reports para a troca, e
-- duas leituras de erp.reports na mesma consulta passam dos 30s.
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
)
-- 3) só as vencedoras ganham os textos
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
    c.id AS contrato_id,
    ta.auxiliar,
    CAST(now() AT TIME ZONE 'America/Sao_Paulo' AS timestamp) AS "_ATUALIZADO_EM"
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
LEFT JOIN tecaux ta ON ta.protocolo = CAST(v.protocol AS bigint)
WHERE is2.title IS DISTINCT FROM 'Cancelado'
