-- O banco da plataforma: `DB_InstallationDashboard`, no MariaDB 10.0.11.171 (o mesmo do
-- `DB_Applicattion` e do `DB_ComercialDashboard`). Nomes no padrão do servidor: banco
-- `DB_<Nome>` e tabelas em inglês, snake_case, no plural (como `DB_Hub_Apps`,
-- `DB_Management_Indicators`).
--
-- Idempotente: só CREATE ... IF NOT EXISTS — rodar de novo não apaga nem altera nada, e
-- nada aqui toca outro banco do servidor. Pode ser colado no DBeaver (Ctrl+A, Alt+X) ou
-- aplicado por `npm run banco:cria` (que também cria o usuário restrito, se houver
-- credencial com GRANT OPTION).
--
-- O que mora aqui, e o que NÃO mora (ACHADOS #208):
--   - quem abre cada aba (+ pedidos de acesso e o log de toda mudança);
--   - os eventos de segurança (login, 401, 403, 429), que antes morriam com o container;
--   - as três planilhas do Google, copiadas pelo n8n a cada 15 min, SÓ com as colunas que
--     a plataforma usa — do QUADRO FUNCIONAL, nome e gestor, e nada de CPF/RG/RH.
--   O snapshot e o cache NÃO vêm para cá: em memória/Redis é que a tela é rápida.

CREATE DATABASE IF NOT EXISTS DB_InstallationDashboard
  CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- ============================================================================
-- Acesso às abas (modelo do dashboard comercial: viewer / dev / admin)
-- ============================================================================

-- `viewer` não tem linha: é quem não está aqui.
CREATE TABLE IF NOT EXISTS DB_InstallationDashboard.user_roles (
  email      VARCHAR(254) NOT NULL PRIMARY KEY,
  role       ENUM('dev', 'admin') NOT NULL,
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  updated_by VARCHAR(254) NOT NULL
) ENGINE = InnoDB;

-- `screen_id` é o id da aba (`backend/specs/dashboards/*.spec.yaml`, campo `id:`). Aba sem
-- linha vale `list` vazia — só admin abre (falha fechada; no comercial nasceria aberta).
CREATE TABLE IF NOT EXISTS DB_InstallationDashboard.screens (
  screen_id   VARCHAR(64) NOT NULL PRIMARY KEY,
  access_mode ENUM('list', 'all') NOT NULL DEFAULT 'list',
  updated_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  updated_by  VARCHAR(254) NOT NULL
) ENGINE = InnoDB;

CREATE TABLE IF NOT EXISTS DB_InstallationDashboard.screen_users (
  screen_id  VARCHAR(64) NOT NULL,
  email      VARCHAR(254) NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  created_by VARCHAR(254) NOT NULL,
  PRIMARY KEY (screen_id, email),
  KEY by_email (email)
) ENGINE = InnoDB;

-- Quem entrou e caiu em "sem acesso". Uma linha por e-mail: tentar de novo só soma
-- `attempts`. Admin/dev aprova (dá as abas) ou dispensa pela tela "Acessos".
CREATE TABLE IF NOT EXISTS DB_InstallationDashboard.access_requests (
  email         VARCHAR(254) NOT NULL PRIMARY KEY,
  status        ENUM('pending', 'approved', 'dismissed') NOT NULL DEFAULT 'pending',
  attempts      INT UNSIGNED NOT NULL DEFAULT 1,
  first_seen_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  last_seen_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  resolved_at   DATETIME(3) NULL,
  resolved_by   VARCHAR(254) NULL,
  KEY by_status (status, last_seen_at)
) ENGINE = InnoDB;

-- O que vale para UMA pessoa além das abas (20/10/2026): suspensão manual, validade do
-- acesso e exceção à regra da Senior. A API também cria esta tabela ao subir
-- (`DDL_DA_API` em backend/api/src/loja-acesso-maria.ts) — os dois têm de andar juntos.
CREATE TABLE IF NOT EXISTS DB_InstallationDashboard.user_access_rules (
  email             VARCHAR(254) NOT NULL PRIMARY KEY,
  suspended         TINYINT(1) NOT NULL DEFAULT 0,
  suspended_reason  VARCHAR(200) NULL,
  suspended_until   DATETIME NULL,
  access_expires_at DATETIME NULL,
  senior_exempt     TINYINT(1) NOT NULL DEFAULT 0,
  updated_by        VARCHAR(254) NOT NULL,
  updated_at        DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3)
) ENGINE = InnoDB;

-- Perfis (grupos de abas, 20/10/2026): a pessoa abre as abas dela MAIS as do perfil; uma
-- pessoa, um perfil. Também criadas pela API ao subir (`DDL_DA_API`).
CREATE TABLE IF NOT EXISTS DB_InstallationDashboard.access_profiles (
  profile_id VARCHAR(64) NOT NULL PRIMARY KEY,
  name       VARCHAR(80) NOT NULL,
  screens    TEXT NOT NULL,
  updated_by VARCHAR(254) NOT NULL,
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3)
) ENGINE = InnoDB;

CREATE TABLE IF NOT EXISTS DB_InstallationDashboard.access_profile_members (
  email      VARCHAR(254) NOT NULL PRIMARY KEY,
  profile_id VARCHAR(64) NOT NULL,
  updated_by VARCHAR(254) NOT NULL,
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  KEY by_profile (profile_id)
) ENGINE = InnoDB;

-- Toda mudança feita pela tela "Acessos": quem, o quê, antes e depois. Só cresce — o
-- usuário restrito da API (quando a TI o criar) terá INSERT e SELECT aqui, nunca UPDATE
-- nem DELETE.
CREATE TABLE IF NOT EXISTS DB_InstallationDashboard.audit_logs (
  id           BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  created_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  actor_email  VARCHAR(254) NOT NULL,
  action       VARCHAR(32) NOT NULL,
  target       VARCHAR(254) NULL,
  before_value TEXT NULL,
  after_value  TEXT NULL,
  KEY by_created_at (created_at)
) ENGINE = InnoDB;

-- ============================================================================
-- Eventos de segurança — o que hoje é a linha `[seg]` do log do container
-- ============================================================================
-- Gravados em lote pela API (não atrasam a resposta). Nunca guardam corpo, token, senha
-- nem valor de dado: só quem, de onde, onde e por quê.
CREATE TABLE IF NOT EXISTS DB_InstallationDashboard.security_events (
  id         BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  event_type VARCHAR(32) NOT NULL,   -- login_ok, login_failed, unauthorized, forbidden, rate_limited, csrf, sessao_ip_mudou, sessao_derrubada, filtro_fora_da_pagina
  http_status SMALLINT UNSIGNED NULL,
  email      VARCHAR(254) NULL,
  ip         VARCHAR(45) NULL,
  method     VARCHAR(8) NULL,
  route      VARCHAR(255) NULL,
  reason     VARCHAR(64) NULL,
  KEY by_created_at (created_at),
  KEY by_email (email, created_at),
  KEY by_type (event_type, created_at)
) ENGINE = InnoDB;

-- Aberturas de aba agregadas por dia e pessoa. A API acumula em memória e grava em lote;
-- não há evento por clique, IP, filtro nem tempo de permanência.
CREATE TABLE IF NOT EXISTS DB_InstallationDashboard.screen_usage_daily (
  day            DATE NOT NULL,
  screen_id      VARCHAR(64) NOT NULL,
  email          VARCHAR(254) NOT NULL,
  opens          INT UNSIGNED NOT NULL DEFAULT 0,
  last_opened_at DATETIME(3) NOT NULL,
  PRIMARY KEY (day, screen_id, email),
  KEY by_screen (screen_id, day)
) ENGINE = InnoDB;

-- ============================================================================
-- Planilhas do Google, copiadas pelo n8n a cada 15 min
-- ============================================================================
-- A cópia é TROCA INTEIRA dentro de uma transação (DELETE + INSERT + data_syncs, COMMIT):
-- quem lê no meio nunca vê a tabela vazia nem pela metade.

-- QUADRO FUNCIONAL: das 37 colunas da planilha (CPF, RG, nascimento, celular, ações
-- trabalhistas, antecedentes...), a plataforma usa DUAS — o nome, para cruzar com o
-- INSTALADOR da produtividade, e o gestor. Só elas entram.
CREATE TABLE IF NOT EXISTS DB_InstallationDashboard.employee_managers (
  id            INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  employee_name VARCHAR(200) NOT NULL,
  manager_name  VARCHAR(200) NULL,
  synced_at     DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY by_employee (employee_name)
) ENGINE = InnoDB;

-- CAPACIDADE EQUIPE (aba STAGING): as colunas que a plataforma usa, sem COLOR / EDITOR /
-- DATA MODIFICAÇÃO / TÉCNICO (OPCIONAL), que a carga já descartava.
CREATE TABLE IF NOT EXISTS DB_InstallationDashboard.team_capacities (
  id                 INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  capacity_date      DATE NOT NULL,
  technician_1       VARCHAR(200) NULL,
  technician_2       VARCHAR(200) NULL,
  team               VARCHAR(200) NULL,
  origin_base        VARCHAR(200) NULL,
  manager_name       VARCHAR(200) NULL,
  morning_capacity   INT NULL,
  afternoon_capacity INT NULL,
  synced_at          DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY by_date (capacity_date)
) ENGINE = InnoDB;

-- #APURAÇÃO PREMIAÇÃO: INSTALADOR, QTD., FAIXAS.
CREATE TABLE IF NOT EXISTS DB_InstallationDashboard.installer_awards (
  id             INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  installer_name VARCHAR(200) NOT NULL,
  quantity       INT NULL,
  award_band     VARCHAR(100) NULL,
  synced_at      DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY by_installer (installer_name)
) ENGINE = InnoDB;

-- Uma linha por planilha: a última cópia boa, a última tentativa e o último erro. É o que
-- a saúde da plataforma lê para avisar "a planilha X parou de chegar há N horas".
CREATE TABLE IF NOT EXISTS DB_InstallationDashboard.data_syncs (
  source          VARCHAR(64) NOT NULL PRIMARY KEY,  -- employee_managers, team_capacities, installer_awards
  last_success_at DATETIME(3) NULL,
  last_attempt_at DATETIME(3) NULL,
  row_count       INT UNSIGNED NULL,
  last_error      VARCHAR(500) NULL
) ENGINE = InnoDB;

-- ============================================================================
-- Números de negócio que um gestor edita pela tela (12/11/2026)
-- ============================================================================
-- A META DO MÊS era uma CONSTANTE no catálogo (`# META`, dax: "2865"), copiada à mão do
-- relatório vivo do Power BI toda vez que alguém notava que tinha mudado — e em 11/11/2026
-- o QA (D-20) achou o painel em 2.865 contra 2.583 no Power BI e no n8n. Não é cálculo: é
-- um número que a operação define. Aqui ele passa a ter dono, data e autor.
--
-- UMA LINHA POR CHAVE, e a meta do mês é a chave `meta_mes`: o valor vigente vale para
-- qualquer mês, exatamente como a constante do Power BI valia (decisão do Erick,
-- 12/11/2026). Trocar a meta muda também os meses fechados — é o comportamento do
-- relatório que serve de gabarito, e é o que mantém a paridade do QA válida.
-- Quem mudou e de quanto para quanto fica em `audit_logs` (action `meta_alterada`).
--
-- A chave existir aqui NÃO libera ninguém: a aba `metas` nasce sem lista (só admin) e é
-- liberada pessoa a pessoa na tela "Acessos", como qualquer outra.
CREATE TABLE IF NOT EXISTS DB_InstallationDashboard.business_goals (
  goal_id    VARCHAR(64) NOT NULL PRIMARY KEY,
  goal_value INT NOT NULL,
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  updated_by VARCHAR(254) NOT NULL
) ENGINE = InnoDB;

-- Semente: o valor que o Power BI e o n8n mostravam em 11/11/2026 (QA, D-20). `IGNORE`
-- para que rodar o schema de novo NÃO desfaça o que um gestor já tiver gravado.
INSERT IGNORE INTO DB_InstallationDashboard.business_goals (goal_id, goal_value, updated_by)
VALUES ('meta_mes', 2583, 'schema.sql');

-- Metas mensais por competência (07/12/2026 — sem apagar `business_goals`).
-- Evita que salvar a meta de um mês novo substitua o histórico dos meses passados.
-- `goal_value` em DECIMAL(12,4) para suportar também metas percentuais no futuro.
CREATE TABLE IF NOT EXISTS DB_InstallationDashboard.business_goals_monthly (
  goal_id     VARCHAR(64)   NOT NULL,
  month       CHAR(7)       NOT NULL,
  goal_value  DECIMAL(12,4) NOT NULL,
  updated_at  DATETIME(3)   NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  updated_by  VARCHAR(254)  NOT NULL,
  PRIMARY KEY (goal_id, month)
) ENGINE = InnoDB;

-- Carga inicial: meta vigente de novembro/2026 (2566). `IGNORE` preserva edições posteriores.
INSERT IGNORE INTO DB_InstallationDashboard.business_goals_monthly (goal_id, month, goal_value, updated_by)
VALUES ('meta_mes', '2026-11', 2566, 'schema.sql');

-- ============================================================================
-- Tipos de protocolo configuráveis (08/12/2026)
-- ============================================================================
-- Lista oficial de `incident_types.id` do Voalle gerenciada em Configurações ->
-- Tipos de protocolo. Consumida pelo refresh do dashboard e por scripts externos.
CREATE TABLE IF NOT EXISTS DB_InstallationDashboard.protocol_types (
  incident_type_id INT          NOT NULL PRIMARY KEY,
  title            VARCHAR(255) NOT NULL,
  active           TINYINT(1)   NOT NULL DEFAULT 1,
  updated_at       DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  updated_by       VARCHAR(254) NOT NULL,
  KEY by_active (active, title)
) ENGINE = InnoDB;

INSERT IGNORE INTO DB_InstallationDashboard.protocol_types (incident_type_id, title, active, updated_by)
VALUES
  (12,   'TEC - Instalação de Fibra',               1, 'schema.sql'),
  (15,   'TEC - Troca de Endereço',                 1, 'schema.sql'),
  (249,  'TEC - Instalação de Rádio',               1, 'schema.sql'),
  (268,  'TEC - Migração com troca de Equipamento', 1, 'schema.sql'),
  (279,  'TEC - Instalação de Roteador Adicional',  1, 'schema.sql'),
  (1014, 'TEC - Instalação de Fibra – CORPORATIVO', 1, 'schema.sql'),
  (1015, 'TEC - Instalação de Radio – CORPORATIVO', 1, 'schema.sql'),
  (1136, 'TEC - Instalação de Fibra - Cortesia',    1, 'schema.sql'),
  (1160, 'TEC - Suporte de Retorno Prioritário',    1, 'schema.sql'),
  (1254, '#HR - TEC - Instalação de Fibra',         1, 'schema.sql'),
  (1255, '#HR - TEC - Instalação de Fibra',         1, 'schema.sql'),
  (1256, '#HR - TEC - Troca de Endereço',           1, 'schema.sql'),
  (1297, 'TEC-CORP-ATIVACAO',                       1, 'schema.sql'),
  (1298, 'TEC-CORP-TROCA-ENDERECO',                 1, 'schema.sql');
