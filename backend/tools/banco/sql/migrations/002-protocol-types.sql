-- Migration 002 — Tipos de protocolo configuráveis (`protocol_types`, 08/12/2026)
--
-- Substitui a lista fixa de 14 `incident_type_id` do Voalle por uma tabela
-- gerenciável em Configurações -> Tipos de protocolo, consumida tanto pelo
-- refresh do dashboard quanto por scripts externos no MariaDB centralizado.
--
-- Idempotente: segura para executar múltiplas vezes no DBeaver ou via CLI.
-- Carga inicial: os 14 tipos oficiais de instalação/troca vigentes em 08/12/2026.

CREATE TABLE IF NOT EXISTS DB_InstallationDashboard.protocol_types (
  incident_type_id INT           NOT NULL PRIMARY KEY,
  title            VARCHAR(255)  NOT NULL,
  active           TINYINT(1)    NOT NULL DEFAULT 1,
  updated_at       DATETIME(3)   NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  updated_by       VARCHAR(254)  NOT NULL,
  KEY by_active (active, title)
) ENGINE = InnoDB;

-- Carga inicial dos 14 tipos oficiais do Voalle. `IGNORE` garante que reexecutar a
-- migration nunca desfaça inclusões/desativações feitas pela equipe em Configurações.
INSERT IGNORE INTO DB_InstallationDashboard.protocol_types (incident_type_id, title, active, updated_by)
VALUES
  (12,   'TEC - Instalação de Fibra',               1, 'migration-002'),
  (15,   'TEC - Troca de Endereço',                 1, 'migration-002'),
  (249,  'TEC - Instalação de Rádio',               1, 'migration-002'),
  (268,  'TEC - Migração com troca de Equipamento', 1, 'migration-002'),
  (279,  'TEC - Instalação de Roteador Adicional',  1, 'migration-002'),
  (1014, 'TEC - Instalação de Fibra – CORPORATIVO', 1, 'migration-002'),
  (1015, 'TEC - Instalação de Radio – CORPORATIVO', 1, 'migration-002'),
  (1136, 'TEC - Instalação de Fibra - Cortesia',    1, 'migration-002'),
  (1160, 'TEC - Suporte de Retorno Prioritário',    1, 'migration-002'),
  (1254, '#HR - TEC - Instalação de Fibra',         1, 'migration-002'),
  (1255, '#HR - TEC - Instalação de Fibra',         1, 'migration-002'),
  (1256, '#HR - TEC - Troca de Endereço',           1, 'migration-002'),
  (1297, 'TEC-CORP-ATIVACAO',                       1, 'migration-002'),
  (1298, 'TEC-CORP-TROCA-ENDERECO',                 1, 'migration-002');

-- Permissões para os usuários de privilégio mínimo:
--   GRANT SELECT ON DB_InstallationDashboard.protocol_types TO 'installation_reader'@'%';
--   GRANT SELECT, INSERT, UPDATE, DELETE ON DB_InstallationDashboard.protocol_types TO 'installation_access'@'%';
