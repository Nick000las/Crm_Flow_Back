-- M6.3 (revisão): a conferência olha só os envios recentes por `enviado_em`; o índice da 0118
-- (por `created_at` e só sem falha vista) nunca encolhia e não servia a essa consulta.
DROP INDEX modulo_crm.idx_crm_lembrete_envio_conferir;

CREATE INDEX idx_crm_lembrete_envio_conferir
  ON modulo_crm.crm_lembrete_envio (tenant_id, enviado_em)
  WHERE canal = 'whatsapp' AND estado = 'enviado';
