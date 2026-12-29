-- =============================================================================
-- PROTOCOLOS GERAL — a tabela pronta, num SQL só (conjunto derivado do Data Hub)
-- =============================================================================
-- Substitui, no Data Hub, o que o container `refresh` do dashboard de instalação faz
-- hoje em memória (o maior pico dele: 109 mil linhas x 63 colunas):
--   1. o SQL da spec `protocolos-geral` (34 colunas);
--   2. os 45 passos de Power Query (cidade/bairro, siglas, POP/VLAN, CTO, "Sem Informação"…);
--   3. as 4 mesclagens: ALOCAÇÃO PATRIMONIO, TROCA ENDEREÇO, GESTORES EQUIPES (MariaDB)
--      e TECNICOS AUXILIARES;
--   4. as 12 colunas calculadas em DAX (GRUPO, TMA, DATA INSTALAÇÃO…).
-- Saída: as 63 colunas da tabela PROTOCOLOS GERAL, com os mesmos nomes.
--
-- Dialeto: Postgres. O Data Hub traduz para DuckDB (pgCompat.ts) e resolve
-- `erp.<tabela>` e `DB_InstallationDashboard.<tabela>` pelos conjuntos de fonte.
--
-- Desempenho (v2): a prévia/salvar do Data Hub tem teto de 30 s. Por isso:
--   * a escolha de "uma linha por SOLICITACAO" roda só com chaves (ids e datas);
--     os textos (cliente, rua, equipe…) entram depois, só nas linhas vencedoras;
--   * títulos financeiros, planos, alocação e troca leem só o que pertence aos
--     protocolos da base (filtro por partição inteira: não muda nenhum resultado).
-- A v2 foi conferida contra a v1 no Voalle, linha a linha (mesmo resultado).
--
-- Regras que viraram explícitas (no M dependiam da ordem das linhas):
--   * várias alocações no mesmo protocolo: fica a do maior "INSTALADO POR:" em ordem
--     binária (é o Table.Sort descendente + Table.Distinct do M); empate -> menor id
--     do item de alocação;
--   * vários gestores para o mesmo técnico/dia: fica o de menor id em team_capacities;
--   * dois auxiliares (ou dois relatos de troca) na mesma data: fica o relato de maior id.
--
-- Conferido em 28/12/2026 contra o snapshot do materializador da dash: 109.340 = 109.340
-- linhas, 62/62 colunas, ~45 células diferentes em 6,8 milhões (empates acima, 2 bairros
-- só em maiúscula/minúscula — INITCAP x Text.Proper — e protocolos alterados no Voalle
-- durante as execuções). Relatório: protocolos-geral.conferencia.md.
-- Colunas que dependem do relógio (TMA_DIAS, TMA_HORA_AGENDA, DATA INSTALAÇÃO) usam
-- a hora de São Paulo no momento da materialização.
-- =============================================================================
WITH
agora AS (
    SELECT CAST(now() AT TIME ZONE 'America/Sao_Paulo' AS timestamp) AS ts  -- @AGORA
),
tipos_ativos AS (
    -- Tipos de protocolo cadastrados na aba Configurações da dash.
    SELECT pt.incident_type_id AS id                                     -- @TIPOS
    FROM DB_InstallationDashboard.protocol_types pt
    WHERE pt.active = 1
),
tipos_gerais AS (
    -- Lista ativa; sem nenhuma ativa, os 14 padrão (aplicaTiposProtocoloNoSql).
    SELECT id FROM tipos_ativos
    UNION ALL
    SELECT v.id
    FROM (VALUES (12),(15),(249),(268),(279),(1014),(1015),(1136),(1160),(1254),(1255),(1256),(1297),(1298)) AS v(id)
    WHERE NOT EXISTS (SELECT 1 FROM tipos_ativos)
),
tipos_alocacao AS (
    -- Os 11 da alocação + os ativos que não estão entre os 14 padrão.
    SELECT v.id
    FROM (VALUES (12),(15),(249),(279),(1014),(1015),(1136),(1254),(1255),(1297),(1298)) AS v(id)
    UNION
    SELECT id FROM tipos_ativos
    WHERE id NOT IN (12,15,249,268,279,1014,1015,1136,1160,1254,1255,1256,1297,1298)
),
-- 1) protocolos do período (só chaves e datas)
incidentes AS (
    SELECT
        a.id AS a_id, a.title, ai.protocol, a.created, a.modified,
        a.requestor_id, a.responsible_id, a.created_by,
        ai.incident_status_id, ai.team_id, ai.contract_service_tag_id,
        ai.catalog_service_item_id, ai.solicitation_problem_id, ai.solicitation_classification_id,
        it.title AS tipo_titulo
    FROM erp.assignment_incidents ai
    JOIN erp.assignments a ON a.id = ai.assignment_id
    JOIN erp.incident_types it ON it.id = ai.incident_type_id
    WHERE it.id IN (SELECT id FROM tipos_gerais)
      AND a.created >= (DATE_TRUNC('year', CURRENT_DATE) - INTERVAL '1 year')
),
-- 2) combinações agenda x endereço x conexão x porta, e a vencedora por SOLICITACAO
candidatos AS (
    SELECT
        i.*,
        s.start_date, ac.id AS ac_id, asp.authentication_splitter_id AS splitter_id,
        ac.authentication_access_point_id AS aap_id, cst.contract_id AS contrato_id,
        ROW_NUMBER() OVER (
            PARTITION BY i.title
            ORDER BY ((ac.contract_id = cst.contract_id) IS TRUE) DESC,
                     (ac.active IS TRUE) DESC,
                     s.start_date DESC NULLS LAST,
                     ac.created DESC NULLS LAST, ac.id DESC NULLS LAST,
                     asp.id DESC NULLS LAST, s.id DESC NULLS LAST,
                     pa.id DESC NULLS LAST
        ) AS persona1
    FROM incidentes i
    LEFT JOIN erp.schedules s ON s.assignment_id = i.a_id
    LEFT JOIN erp.people pr ON pr.id = i.requestor_id
    LEFT JOIN erp.people_addresses pa ON pa.person_id = pr.id
    LEFT JOIN erp.authentication_contracts ac ON ac.people_address_id = pa.id
    LEFT JOIN erp.contract_service_tags cst ON cst.id = i.contract_service_tag_id
    LEFT JOIN erp.authentication_splitter_ports asp ON asp.authentication_contract_id = ac.id
),
-- 3) só as vencedoras ganham os textos
personalizado AS MATERIALIZED (
    SELECT
        v.title AS "SOLICITACAO",
        v.protocol AS "N°PROTOCOLO",
        v.start_date AS "DATA AGENDA",
        v.modified AS "DATA ENCERRADO",
        v.created AS "DATA CRIADO",
        is2.title AS "STATUS",
        p.city AS "CIDADE",
        p.neighborhood AS "BAIRRO",
        p.street AS "RUA",
        p.number AS "NUMERO PATRIMÔNIO",
        p.name AS "CLIENTE",
        p.phone AS "TELEFONE",
        t.title AS "EQUIPE",
        ac.lat AS "LATITUDE",
        ac.lng AS "LONGITUDE",
        p2.name AS "RESPONSÁVEL",
        TRIM(v.tipo_titulo) AS "TIPO DE PROTOCOLO",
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
        ac.user AS "USUÁRIO",
        vu.name AS "CRIADO POR",
        c.id AS contrato_id
    FROM candidatos v
    LEFT JOIN erp.incident_status is2 ON is2.id = v.incident_status_id
    LEFT JOIN erp.people p ON p.id = v.requestor_id
    LEFT JOIN erp.teams t ON t.id = v.team_id
    LEFT JOIN erp.authentication_contracts ac ON ac.id = v.ac_id
    LEFT JOIN erp.people p2 ON p2.id = v.responsible_id
    LEFT JOIN erp.authentication_access_points aap ON aap.id = v.aap_id
    LEFT JOIN erp.contracts c ON c.id = v.contrato_id
    LEFT JOIN erp.catalog_services_items csi ON csi.id = v.catalog_service_item_id
    LEFT JOIN erp.authentication_sites as3 ON as3.id = aap.authentication_site_id
    LEFT JOIN erp.manufacturers m ON m.id = aap.manufacturer_id
    LEFT JOIN erp.solicitation_problems sp ON sp.id = v.solicitation_problem_id
    LEFT JOIN erp.solicitation_classifications sc ON sc.id = v.solicitation_classification_id
    LEFT JOIN erp.authentication_splitters as2 ON as2.id = v.splitter_id
    -- v_users e a view 'users WHERE synsuite_code IS NULL' (definição conferida no Voalle)
    LEFT JOIN erp.users vu ON vu.id = v.created_by AND vu.synsuite_code IS NULL
    WHERE v.persona1 = 1
),
-- STATUS FINANCEIRO: só os contratos da base (a tabela de títulos tem 17 mi linhas)
contratos_cobrados AS (
    SELECT DISTINCT frt.contract_id
    FROM erp.financial_receivable_titles frt
    WHERE frt.title IS NOT NULL
      AND frt.contract_id IN (SELECT contrato_id FROM personalizado)
),
planos_contrato AS (
    SELECT
        c.contract_number,
        STRING_AGG(DISTINCT sp2.title, '/ ' ORDER BY sp2.title) AS "PLANO"
    FROM erp.contracts c
    LEFT JOIN erp.contract_service_tags cst ON cst.contract_id = c.id
    LEFT JOIN erp.service_products sp2 ON sp2.id = cst.service_product_id
    WHERE c.contract_number IN (SELECT "NUMERO CONTRATO" FROM personalizado)
      AND cst.deleted = false
    GROUP BY c.contract_number
),
base AS (
    SELECT per.*, pc."PLANO",
           CASE WHEN cc.contract_id IS NOT NULL THEN 'Cobrado' ELSE 'Pendente' END AS "STATUS FINANCEIRO"
    FROM personalizado per
    LEFT JOIN planos_contrato pc ON pc.contract_number = per."NUMERO CONTRATO"
    LEFT JOIN contratos_cobrados cc ON cc.contract_id = per.contrato_id
),
-- ALOCAÇÃO PATRIMONIO (só protocolos da base; as janelas são por SOLICITACAO inteira)
alocacao AS (
    SELECT
        a.title AS "SOLICITACAO",
        plis.id AS plis_id,
        MIN(plis.out_date) OVER (PARTITION BY a.title) AS data_saida_primeira,
        FIRST_VALUE(plis.created) OVER (
            PARTITION BY a.title ORDER BY plis.out_date ASC, plis.id ASC
        ) AS data_hora_saida_primeira,
        p3.name AS alocado_por,
        CASE WHEN p3.outsourced IS TRUE THEN 'TERCEIRO' ELSE 'EFETIVO' END AS posicao
    FROM erp.patrimony_packing_list_items plis
    JOIN erp.patrimony_packing_lists ppl ON ppl.id = plis.patrimony_packing_list_id
    JOIN erp.assignments a ON a.id = ppl.assignment_id
    JOIN erp.assignment_incidents ai ON ai.assignment_id = a.id
    JOIN erp.incident_types it ON it.id = ai.incident_type_id
    LEFT JOIN erp.people p3 ON p3.id = plis.person_allocator_id
    WHERE it.id IN (SELECT id FROM tipos_alocacao)
      AND plis.out_date >= (DATE_TRUNC('year', CURRENT_DATE) - INTERVAL '1 year')
      AND a.title IN (SELECT "SOLICITACAO" FROM personalizado)
),
-- TROCA ENDEREÇO (um registro por protocolo: o relato final mais recente; só protocolos da base)
troca_bruta AS (
    SELECT
        ai.protocol AS protocolo,
        p.name AS tecnico,
        r.final_date AS data_troca,
        ROW_NUMBER() OVER (PARTITION BY ai.protocol ORDER BY r.final_date DESC, r.id DESC) AS persona1
    FROM erp.assignment_incidents ai
    JOIN erp.incident_types it ON it.id = ai.incident_type_id
    JOIN erp.reports r ON r.assignment_id = ai.assignment_id
    LEFT JOIN erp.people p ON p.id = r.person_id
    WHERE it.id IN (15, 1298, 1256)
      AND ai.protocol IN (SELECT "N°PROTOCOLO" FROM personalizado)
      AND r.final_date >= (DATE_TRUNC('year', CURRENT_DATE) - INTERVAL '1 year')
      AND (r.description LIKE '%O condomínio é adequado?%'
           OR r.description LIKE '%Foi feita a instalação?%')
),
troca AS (
    SELECT protocolo, tecnico, CAST(data_troca AS date) AS data_troca
    FROM troca_bruta WHERE persona1 = 1
),
-- GESTORES EQUIPES (MariaDB: capacidade das equipes, copiada pelo n8n a cada 15 min)
capacidades AS (
    SELECT tc.id, CAST(tc.capacity_date AS date) AS data,                -- @CAPACIDADES
           COALESCE(tc.technician_1, '') AS t1, COALESCE(tc.technician_2, '') AS t2,
           COALESCE(tc.manager_name, '') AS gerente,
           tc.morning_capacity AS manha, tc.afternoon_capacity AS tarde
    FROM DB_InstallationDashboard.team_capacities tc
    WHERE tc.capacity_date >= (DATE_TRUNC('year', CURRENT_DATE) - INTERVAL '1 year')
),
gestores AS (
    SELECT data, t1, t2, gerente,
           ROW_NUMBER() OVER (PARTITION BY data, t1 ORDER BY primeiro_id) AS ordem
    FROM (
        SELECT data, t1, t2,
               CASE WHEN gerente = '' THEN 'TERCEIROS' ELSE gerente END AS gerente,
               MIN(id) AS primeiro_id
        FROM capacidades
        WHERE manha IS NOT NULL AND tarde IS NOT NULL
          AND data > DATE '2024-12-31'
        GROUP BY data, t1, t2, CASE WHEN gerente = '' THEN 'TERCEIROS' ELSE gerente END
    ) g
),
-- TECNICOS AUXILIARES (auxiliar mais recente por protocolo, ano corrente)
tecaux_bruta AS (
    SELECT
        r.tags AS tags,
        p.name AS auxiliar,
        -- desempate por relato: com 2 auxiliares na mesma tarefa o original sorteava
        ROW_NUMBER() OVER (PARTITION BY r.tags ORDER BY a.final_date DESC, r.id DESC) AS persona
    FROM erp.reports r
    LEFT JOIN erp.assignments a ON a.id = r.assignment_id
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
-- Passos de Power Query linha a linha
etapa1 AS (
    SELECT
        b."SOLICITACAO",
        b."N°PROTOCOLO",
        b."STATUS",
        INITCAP(b."CIDADE") AS "CIDADE",
        b."RUA",
        b."EQUIPE",
        b."TELEFONE",
        b."CLIENTE",
        INITCAP(b."BAIRRO") AS "BAIRRO",
        b."LATITUDE",
        b."LONGITUDE",
        COALESCE(UPPER(b."RESPONSÁVEL"), 'SEM INFORMAÇÃO') AS "RESPONSÁVEL",
        CAST(b."DATA CRIADO" AS date) AS "DATA CRIADO",
        CAST(b."DATA CRIADO" AS time) AS "HORA CRIADO",
        CAST(b."DATA AGENDA" AS date) AS "DATA AGENDA",
        CAST(b."DATA AGENDA" AS time) AS "HORA AGENDA",
        CAST(b."DATA ENCERRADO" AS date) AS "DATA ENCERRADO",
        b."TIPO DE PROTOCOLO",
        COALESCE(b."PONTO DE ACESSO", 'Sem Informação') AS "PONTO DE ACESSO",
        b."STATUS CONTRATO",
        b."NUMERO CONTRATO",
        COALESCE(b."ITEM", 'Sem Informação') AS "ITEM",
        b."SLOT",
        b."PORTA",
        -- CODIGO "POP-VLAN-…": 1ª parte vira POP, 2ª (inteiro) vira "VLAN n"
        CASE WHEN b."CODIGO" IS NULL THEN 'Sem Informação'
             ELSE SPLIT_PART(b."CODIGO", '-', 1) END AS "POP",
        COALESCE(
            CASE WHEN STRPOS(b."CODIGO", '-') > 0
                  AND SPLIT_PART(b."CODIGO", '-', 2) ~ '^\s*[0-9]+\s*$'
                 THEN 'VLAN ' || CAST(CAST(TRIM(SPLIT_PART(b."CODIGO", '-', 2)) AS bigint) AS varchar)
            END, 'Sem Informação') AS "VLAN",
        -- CTO: texto entre o 2º e o 3º hífen; com menos de 3 hífens, vazio (como o M)
        CASE WHEN b."CTO" IS NULL THEN NULL
             WHEN LENGTH(b."CTO") - LENGTH(REPLACE(b."CTO", '-', '')) >= 3
                 THEN SPLIT_PART(b."CTO", '-', 3)
             ELSE '' END AS "CTO",
        COALESCE(b."OLT", 'Sem Informação') AS "OLT",
        COALESCE(b."EQUIPAMENTO", 'Sem Informação') AS "EQUIPAMENTO",
        COALESCE(b."CONTEXTO", 'Sem Informação') AS "CONTEXTO",
        COALESCE(b."PROBLEMA", 'Sem Informação') AS "PROBLEMA",
        b."USUÁRIO",
        b."STATUS FINANCEIRO",
        b."NUMERO PATRIMÔNIO",
        b."ESTAGIO CONTRATO",
        b."CRIADO POR",
        b."PLANO"
    FROM base b
    WHERE b."STATUS" IS DISTINCT FROM 'Cancelado'
),
etapa2 AS (
    SELECT e.*,
        REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(
            e."CIDADE",
            'Canoas', 'CAN'), 'São Leopoldo', 'SLE'), 'Novo Hamburgo', 'NHO'),
            'Sapucaia Do Sul', 'SPS'), 'Nova Santa Rita', 'NSR'), 'Brochier', 'BROCHIER'),
            'Esteio', 'EIO'), 'Triunfo', 'TRF'), 'Porto Alegre', 'POA') AS "SIGLA CIDADE"
    FROM etapa1 e
),
etapa3 AS (
    SELECT e.*,
        REPLACE(REPLACE(
            COALESCE(e."BAIRRO", '') || '/' || COALESCE(e."SIGLA CIDADE", ''),
            'Centro - Assentamento /NSR', 'Centro - Assentamento/NSR'),
            'Duque De Caxias /SLE', 'Duque De Caxias/SLE') AS "INDICE 2",
        al.plis_id,
        al.data_saida_primeira AS "DATA ALOCAÇÃO",
        CAST(al.data_hora_saida_primeira AS time) AS "HR. ALOCAÇÃO",
        al.alocado_por AS "TÉCNICO INSTALAÇÃO",
        al.posicao AS "POSIÇÃO",
        tr.tecnico AS "TÉCNICO TROCA",
        tr.data_troca AS "DATA DA TROCA",
        CASE WHEN e."TIPO DE PROTOCOLO" = 'TEC - Troca de Endereço'
             THEN tr.tecnico ELSE al.alocado_por END AS instalado_por,
        CASE WHEN e."TIPO DE PROTOCOLO" = 'TEC - Troca de Endereço'
             THEN tr.data_troca ELSE CAST(al.data_saida_primeira AS date) END AS data_final
    FROM etapa2 e
    LEFT JOIN alocacao al ON al."SOLICITACAO" = e."SOLICITACAO"
    LEFT JOIN troca tr ON tr.protocolo = e."N°PROTOCOLO"
),
etapa4 AS (
    -- Uma linha por SOLICITACAO (Table.Sort desc + Table.Distinct do M)
    SELECT e.*,
        ROW_NUMBER() OVER (
            PARTITION BY e."SOLICITACAO"
            ORDER BY e.instalado_por DESC NULLS LAST, e.plis_id ASC NULLS LAST   -- @ORDEM
        ) AS rn
    FROM etapa3 e
),
etapa5 AS (
    SELECT e.*,
        g.t2 AS "TÉCNICO 2",
        g.gerente AS "GERENTE/SUPERVISOR",
        CASE
            WHEN e."DATA ALOCAÇÃO" IS NULL
             AND e."TIPO DE PROTOCOLO" = 'TEC - Migração com troca de Equipamento'
             AND e."EQUIPE" = 'Financeiro'
             AND e."DATA AGENDA" <= CAST((SELECT ts FROM agora) AS date)
                THEN CAST(e."DATA AGENDA" AS timestamp)
            WHEN e."TIPO DE PROTOCOLO" IN ('TEC - Troca de Endereço', 'TEC-CORP-TROCA-ENDERECO', '#HR - TEC - Troca de Endereço')
                THEN CAST(e."DATA DA TROCA" AS timestamp)
            ELSE CAST(e."DATA ALOCAÇÃO" AS timestamp)
        END AS "DATA INSTALAÇÃO"
    FROM etapa4 e
    LEFT JOIN gestores g ON g.ordem = 1 AND g.t1 = e.instalado_por AND g.data = e.data_final
    WHERE e.rn = 1
),
etapa6 AS (
    SELECT e.*,
        -- minutos para o TMA_HORA_AGENDA (DATEDIFF ... MINUTE do DAX)
        CAST(FLOOR(EXTRACT(EPOCH FROM (
            CASE
                WHEN e."DATA INSTALAÇÃO" IS NOT NULL THEN e."DATA INSTALAÇÃO"
                WHEN e."DATA AGENDA" IS NULL THEN (SELECT ts FROM agora)
                ELSE CAST(e."DATA AGENDA" AS timestamp)
            END - CAST(e."DATA CRIADO" AS timestamp))) / 60) AS bigint) AS minutos_tma
    FROM etapa5 e
)
SELECT
    e."SOLICITACAO",
    e."N°PROTOCOLO",
    e."STATUS",
    e."CIDADE",
    e."RUA",
    e."EQUIPE",
    e."TELEFONE",
    e."CLIENTE",
    e."INDICE 2",
    e."BAIRRO",
    e."SIGLA CIDADE",
    e."LATITUDE",
    e."LONGITUDE",
    e."RESPONSÁVEL",
    e."DATA CRIADO",
    e."DATA AGENDA",
    CASE
        WHEN e."EQUIPE" IN ('Equipe de Reparo EIO/CAN', 'Equipe de Reparo NHO/SLE/SPS',
                            'Equipe de Tecnologia EIO/CAN', 'Equipe de Tecnologia NHO/SLE/SPS',
                            'Operacional Fibra – Manutenções') THEN 'MANUTENÇÃO'
        WHEN e."TIPO DE PROTOCOLO" IN ('TEC - Ativação Diversos - CORPOATIVO', 'TEC - Fibra - Reativação',
                            'TEC - Instalação de Fibra', 'TEC - Instalação de Fibra – CORPORATIVO',
                            'TEC-CORP-ATIVACAO', 'TEC - Instalação de Fibra - Cortesia',
                            'TEC - Instalação de Rádio',
                            'TEC - Instalação de Roteador (Wi-fi) e Migração de Plano',
                            'TEC - Instalação Telefonia',
                            'TEC - Instalação Telefonia com Portabilidade - Telefonia') THEN 'INSTALAÇÃO'
        WHEN e."EQUIPE" IN ('Instalação [Brochier]', 'Instalação [Nova Santa Rita, Esteio]',
                            'Instalação [SLE/SPS/NHO/EIO/CAN]', 'Operacional Fibra – Instalações') THEN 'INSTALAÇÃO'
        WHEN e."TIPO DE PROTOCOLO" IN ('TEC - Troca de Endereço', 'TEC-CORP-TROCA-ENDERECO') THEN 'INSTALAÇÃO'
        WHEN e."TIPO DE PROTOCOLO" = 'TEC - Suporte / Roubo, Furto, Quebra e/ou Equipamento Danificado' THEN 'MANUTENÇÃO'
        WHEN e."EQUIPE" = 'Troca equipamentos enchente' THEN 'MANUTENÇÃO'
        WHEN e."EQUIPE" = 'Instalação Corporativo' THEN 'INSTALAÇÃO'
        ELSE 'OUTROS'
    END AS "GRUPO",
    e."TIPO DE PROTOCOLO",
    e."HORA AGENDA",
    e."PONTO DE ACESSO",
    e."STATUS CONTRATO",
    e."NUMERO CONTRATO",
    e."ITEM",
    CASE WHEN e."ITEM" = 'Sem Informação' THEN 'Sem Informação' ELSE 'Com Informação' END AS "CONDICAO ITEM",
    e."SLOT",
    e."PORTA",
    e."POP",
    e."VLAN",
    e."CTO",
    e."OLT",
    e."EQUIPAMENTO",
    CASE
        WHEN e."CIDADE" IN ('Novo Hamburgo', 'São Leopoldo', 'Sapucaia Do Sul') THEN 'BASE (NHO/SLE/SPS)'
        WHEN e."CIDADE" IN ('Esteio', 'Canoas') THEN 'BASE (EIO/CAN)'
        ELSE 'OUTROS'
    END AS "EQUIPES TEMPORARIAS",
    e."CONTEXTO",
    e."PROBLEMA",
    1 AS "CONTAGEM",
    CASE WHEN COALESCE(EXTRACT(HOUR FROM e."HORA AGENDA"), 0) >= 12 THEN 'TARDE' ELSE 'MANHÃ' END AS "TURNO",
    e."USUÁRIO",
    e."HORA CRIADO",
    CASE
        -- Como a dash mostra hoje (o DAX dá BLANK, e FORMAT(BLANK) sai "0")
        WHEN e."STATUS" IN ('Encerrado', 'Cancelado') AND e."DATA INSTALAÇÃO" IS NULL THEN '0 Dias'
        WHEN e."DATA INSTALAÇÃO" IS NULL
            THEN CAST(e."DATA ENCERRADO" - e."DATA CRIADO" AS varchar) || ' Dias'
        ELSE CAST(CAST(e."DATA INSTALAÇÃO" AS date) - e."DATA CRIADO" AS varchar) || ' Dias'
    END AS "TMA",
    CASE
        WHEN e."DATA INSTALAÇÃO" IS NULL THEN CAST((SELECT ts FROM agora) AS date) - e."DATA CRIADO"
        ELSE CAST(e."DATA INSTALAÇÃO" AS date) - e."DATA CRIADO"
    END AS "TMA_DIAS",
    CAST(FLOOR(e.minutos_tma / 60.0) AS bigint) || ' Horas '
        || CAST(e.minutos_tma - 60 * CAST(FLOOR(e.minutos_tma / 60.0) AS bigint) AS bigint) || ' Minutos' AS "TMA_HORA_AGENDA",
    e."DATA ALOCAÇÃO",
    CASE WHEN e."DATA INSTALAÇÃO" IS NOT NULL THEN 'Instalado' ELSE 'Não Instalado' END AS "STATUS PROTOCOLO",
    e."DATA INSTALAÇÃO",
    e."HR. ALOCAÇÃO",
    CASE WHEN e."HR. ALOCAÇÃO" < TIME '12:00:00' AND e."HR. ALOCAÇÃO" > TIME '00:00:00'
         THEN 'MANHÃ' ELSE 'TARDE' END AS "TURNO ALOCADO",
    e."TÉCNICO INSTALAÇÃO",
    e."POSIÇÃO",
    e."STATUS FINANCEIRO",
    e."DATA ENCERRADO",
    e."NUMERO PATRIMÔNIO",
    e."ESTAGIO CONTRATO",
    e."CRIADO POR",
    e."GERENTE/SUPERVISOR",
    e."DATA DA TROCA",
    e."TÉCNICO TROCA",
    e.instalado_por AS "TÉCNICO 1",
    e.data_final AS "DATA FINAL",
    e."TÉCNICO 2",
    CAST(NULL AS varchar) AS "EQUIPE_BASE",
    ta.auxiliar AS "TECNICOS AUXILIARES.AUXILIAR",
    COALESCE(e."TÉCNICO INSTALAÇÃO", e."TÉCNICO TROCA") AS "instalador_Unificado",
    e."PLANO",
    -- hora da materialização: a dash recusa o dado se estiver velho
    (SELECT ts FROM agora) AS "_ATUALIZADO_EM"
FROM etapa6 e
LEFT JOIN tecaux ta ON ta.protocolo = e."N°PROTOCOLO"
