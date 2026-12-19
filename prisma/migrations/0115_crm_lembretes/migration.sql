-- M6.2 da sprint de negócio (decisões do dono em 12/12 e 13/12):
-- opt-out de e-mail por contato (separado do opt-out de marketing),
-- e-mail para respostas (Reply-To) do tenant, regras de lembrete por tipo
-- de tarefa e histórico/idempotência dos envios.

ALTER TABLE modulo_crm.leads
  ADD COLUMN email_opt_out_at TIMESTAMPTZ;

-- Configuração de lembretes do tenant (caminho C: Reply-To do tenant).
CREATE TABLE modulo_crm.crm_lembrete_config (
  tenant_id UUID PRIMARY KEY REFERENCES public.tenants (id) ON DELETE CASCADE,
  email_resposta VARCHAR(255),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE modulo_crm.crm_lembrete_config ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_crm.crm_lembrete_config
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);

GRANT SELECT, INSERT, UPDATE ON modulo_crm.crm_lembrete_config TO app_tenant;

-- Regras de lembrete por tipo de tarefa (até 3 por tipo, validado no service
-- sob trava por tenant + tipo). O canal 'whatsapp' já fica aceito no CHECK
-- para o M6.3.
CREATE TABLE modulo_crm.crm_lembrete_regra (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  tipo_atividade VARCHAR(64) NOT NULL,
  canal VARCHAR(20) NOT NULL CHECK (canal IN ('email', 'whatsapp')),
  antecedencia_minutos INTEGER NOT NULL CHECK (antecedencia_minutos IN (15, 60, 120, 1440, 2880)),
  assunto VARCHAR(200),
  texto TEXT,
  ativo BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),

  CONSTRAINT chk_crm_lembrete_regra_email_conteudo CHECK (
    canal <> 'email'
    OR (
      assunto IS NOT NULL
      AND length(btrim(assunto)) > 0
      AND texto IS NOT NULL
      AND length(btrim(texto)) > 0
    )
  )
);

CREATE INDEX idx_crm_lembrete_regra_tipo
  ON modulo_crm.crm_lembrete_regra (tenant_id, tipo_atividade);
CREATE INDEX idx_crm_lembrete_regra_ativo
  ON modulo_crm.crm_lembrete_regra (tenant_id)
  WHERE ativo = true;

ALTER TABLE modulo_crm.crm_lembrete_regra ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_crm.crm_lembrete_regra
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON modulo_crm.crm_lembrete_regra TO app_tenant;

-- Histórico e trava de idempotência dos envios de lembrete por
-- (tenant_id, regra_id, atividade_id, agendada_para). Excluir a regra zera
-- `regra_id` sem perder o histórico; excluir a tarefa ou a pessoa apaga em
-- cascata.
CREATE TABLE modulo_crm.crm_lembrete_envio (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  atividade_id UUID NOT NULL REFERENCES modulo_crm.crm_activity (id) ON DELETE CASCADE,
  lead_id UUID NOT NULL REFERENCES modulo_crm.leads (id) ON DELETE CASCADE,
  regra_id UUID REFERENCES modulo_crm.crm_lembrete_regra (id) ON DELETE SET NULL,
  canal VARCHAR(20) NOT NULL CHECK (canal IN ('email', 'whatsapp')),
  antecedencia_minutos INTEGER NOT NULL,
  agendada_para TIMESTAMP NOT NULL,
  destinatario VARCHAR(255),
  estado VARCHAR(20) NOT NULL CHECK (estado IN ('enviando', 'enviado', 'falhou', 'ignorado')),
  motivo VARCHAR(64),
  erro TEXT,
  enviado_em TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX uq_crm_lembrete_envio_regra_atividade_data
  ON modulo_crm.crm_lembrete_envio (tenant_id, regra_id, atividade_id, agendada_para)
  WHERE regra_id IS NOT NULL;

CREATE INDEX idx_crm_lembrete_envio_atividade
  ON modulo_crm.crm_lembrete_envio (tenant_id, atividade_id, created_at DESC);

ALTER TABLE modulo_crm.crm_lembrete_envio ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_crm.crm_lembrete_envio
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);

GRANT SELECT, INSERT, UPDATE ON modulo_crm.crm_lembrete_envio TO app_tenant;
