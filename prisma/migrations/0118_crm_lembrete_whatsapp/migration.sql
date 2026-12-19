-- M6.3 da sprint de negócio: lembrete de tarefa por WhatsApp (template aprovado do atendimento).
-- Sem FK para as tabelas do atendimento: os módulos só se falam pela API pública; o template e a
-- mensagem são conferidos lá, na hora de criar a regra e de enviar.

ALTER TABLE modulo_crm.crm_lembrete_regra
  ADD COLUMN template_id UUID,
  -- Posição da variável do template -> 'nome' | 'data' | 'hora' | 'empresa_tenant'.
  ADD COLUMN variaveis_template JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD CONSTRAINT chk_crm_lembrete_regra_whatsapp_template CHECK (
    canal <> 'whatsapp' OR template_id IS NOT NULL
  ),
  ADD CONSTRAINT chk_crm_lembrete_regra_variaveis_objeto CHECK (
    jsonb_typeof(variaveis_template) = 'object'
  );

ALTER TABLE modulo_crm.crm_lembrete_envio
  -- A mensagem de saída do atendimento (sem FK: outro módulo).
  ADD COLUMN mensagem_id UUID,
  -- A Meta pode recusar depois do envio: o job confere o estado da mensagem uma vez e marca aqui.
  ADD COLUMN entrega_conferida_em TIMESTAMPTZ;

CREATE INDEX idx_crm_lembrete_envio_conferir
  ON modulo_crm.crm_lembrete_envio (tenant_id, created_at)
  WHERE canal = 'whatsapp' AND estado = 'enviado' AND entrega_conferida_em IS NULL;
