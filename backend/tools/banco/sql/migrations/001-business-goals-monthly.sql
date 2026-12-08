-- Migration 001 — Metas mensais (`business_goals_monthly`, 07/12/2026)
--
-- Substitui o armazenamento em linha única (`business_goals`) por um histórico
-- por competência (`AAAA-MM`), mantendo a tabela `business_goals` intacta para
-- compatibilidade/histórico.
--
-- Idempotente: segura para executar múltiplas vezes no DBeaver ou via CLI.
-- Carga inicial: ('meta_mes', '2026-11', 2566), valor vigente de novembro/2026.

CREATE TABLE IF NOT EXISTS DB_InstallationDashboard.business_goals_monthly (
  goal_id     VARCHAR(64)   NOT NULL,   -- 'meta_mes' hoje; outras metas no futuro
  month       CHAR(7)       NOT NULL,   -- 'AAAA-MM'
  goal_value  DECIMAL(12,4) NOT NULL,   -- decimal, para aceitar metas em % no futuro
  updated_at  DATETIME(3)   NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  updated_by  VARCHAR(254)  NOT NULL,
  PRIMARY KEY (goal_id, month)
) ENGINE = InnoDB;

-- Carga inicial de novembro/2026. `IGNORE` garante que reexecutar a migration
-- nunca sobrescreva uma edição já feita pela equipe na página Metas.
INSERT IGNORE INTO DB_InstallationDashboard.business_goals_monthly (goal_id, month, goal_value, updated_by)
VALUES ('meta_mes', '2026-11', 2566, 'migration-001');

-- Permissões para os usuários de privilégio mínimo (executar com credencial que
-- possua GRANT OPTION, caso esses usuários já estejam ativos no servidor):
--   GRANT SELECT ON DB_InstallationDashboard.business_goals_monthly TO 'installation_reader'@'%';
--   GRANT SELECT, INSERT, UPDATE ON DB_InstallationDashboard.business_goals_monthly TO 'installation_access'@'%';
