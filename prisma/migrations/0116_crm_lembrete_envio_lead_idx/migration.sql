-- M6.2 (revisão): índice para purga da lixeira (ON DELETE CASCADE) e
-- anonimização LGPD por `(tenant_id, lead_id)` em `crm_lembrete_envio`.
CREATE INDEX idx_crm_lembrete_envio_lead
  ON modulo_crm.crm_lembrete_envio (tenant_id, lead_id);
