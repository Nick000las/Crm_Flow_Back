-- M8.2 da sprint de negócio (docs/negocio/plano-sprint-negocio.md): o assistente que transforma
-- o pedido em português na configuração que a tela já salva.

-- Pedido que o assistente ainda não configura: vira demanda para o roadmap (o MASTER lista).
-- É o único lugar em que o texto do cliente fica guardado sem ter virado configuração.
CREATE TABLE public.assistente_demanda (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  -- Onde o cliente pediu (`Module.alvosDoAssistente[].alvo`).
  alvo TEXT NOT NULL,
  pedido TEXT NOT NULL,
  criada_por UUID,
  criada_em TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT chk_assistente_demanda_alvo CHECK (char_length(alvo) BETWEEN 1 AND 80),
  CONSTRAINT chk_assistente_demanda_pedido CHECK (char_length(pedido) BETWEEN 1 AND 2000),
  CONSTRAINT fk_assistente_demanda_criada_por FOREIGN KEY (tenant_id, criada_por)
    REFERENCES public.usuarios (tenant_id, id) ON DELETE SET NULL (criada_por)
);

CREATE INDEX idx_assistente_demanda_tenant ON public.assistente_demanda (tenant_id);
CREATE INDEX idx_assistente_demanda_criada_em ON public.assistente_demanda (criada_em DESC);

ALTER TABLE public.assistente_demanda ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.assistente_demanda
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
GRANT SELECT, INSERT ON public.assistente_demanda TO app_tenant;

-- O lembrete guarda quem o criou (o dono no formulário ou o assistente) e o último texto em
-- português que o configurou. As regras que já existem nasceram no formulário.
ALTER TABLE modulo_crm.crm_lembrete_regra
  ADD COLUMN origem TEXT NOT NULL DEFAULT 'dono',
  ADD COLUMN texto_original TEXT,
  ADD CONSTRAINT chk_crm_lembrete_regra_origem CHECK (origem IN ('dono', 'assistente')),
  ADD CONSTRAINT chk_crm_lembrete_regra_texto_original
    CHECK (texto_original IS NULL OR char_length(texto_original) <= 2000);
