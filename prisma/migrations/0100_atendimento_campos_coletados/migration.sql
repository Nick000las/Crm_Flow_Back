-- S1-G03 (docs/bot/sprint-1.md, CFG-05): campos do CRM que o bot coleta, cada um
-- obrigatório ou opcional.
--
-- Decisões:
--   * Tabela própria, uma linha por campo escolhido. Sem linha = o bot não coleta
--     nada. Gravar a tela substitui a lista inteira do tenant.
--   * `chave` é a chave estável do campo no CRM (nativo ou personalizado). Sem FK:
--     o atendimento não lê nem aponta para tabela de outro módulo. O que o bot
--     pode coletar é decidido na leitura, pela API pública do CRM (C2): campo
--     revogado ou apagado deixa de valer sem precisar mexer aqui.
--   * Sem coluna de ordem: a ordem é a dos campos no CRM.
--   * `atualizado_por` é do mesmo tenant (FK composta); zera se o usuário sair.

CREATE TABLE modulo_atendimento.campos_coletados (
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  chave VARCHAR NOT NULL,
  obrigatorio BOOLEAN NOT NULL DEFAULT FALSE,
  atualizado_em TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  atualizado_por UUID,

  PRIMARY KEY (tenant_id, chave),
  CONSTRAINT chk_atendimento_campos_coletados_chave CHECK (chave <> ''),
  CONSTRAINT fk_atendimento_campos_coletados_usuario FOREIGN KEY (tenant_id, atualizado_por)
    REFERENCES public.usuarios (tenant_id, id) ON DELETE SET NULL (atualizado_por)
);

-- RLS e GRANT.
ALTER TABLE modulo_atendimento.campos_coletados ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_atendimento.campos_coletados
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON modulo_atendimento.campos_coletados TO app_tenant;
