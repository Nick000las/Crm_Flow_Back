-- M6.2 (revisão): o ON DELETE SET NULL da regra procura os envios por `regra_id`;
-- o índice único começa em `tenant_id` e não ajuda nessa busca.
CREATE INDEX idx_crm_lembrete_envio_regra
  ON modulo_crm.crm_lembrete_envio (regra_id)
  WHERE regra_id IS NOT NULL;
