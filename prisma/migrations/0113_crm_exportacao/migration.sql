-- M5 da sprint de negócio (decisão do dono em 12/12): o DONO concede a
-- exportação por usuário a cada OPERADOR. Linha = pode exportar; revogar
-- apaga a linha. DONO e MASTER exportam sempre (regra do código), então só
-- o OPERADOR tem linha. O registro de cada exportação vai para o
-- `audit_log` do tenant (core), sem tabela nova.
CREATE TABLE modulo_crm.crm_exportacao_permissao (
  tenant_id UUID NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  usuario_id UUID NOT NULL,
  concedido_por UUID,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now(),

  PRIMARY KEY (tenant_id, usuario_id),
  CONSTRAINT fk_crm_exportacao_permissao_usuario FOREIGN KEY (tenant_id, usuario_id)
    REFERENCES public.usuarios (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_crm_exportacao_permissao_concedente FOREIGN KEY (tenant_id, concedido_por)
    REFERENCES public.usuarios (tenant_id, id) ON DELETE SET NULL (concedido_por)
);

ALTER TABLE modulo_crm.crm_exportacao_permissao ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_crm.crm_exportacao_permissao
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);

-- Conceder é INSERT (idempotente por `ON CONFLICT`), revogar é DELETE.
GRANT SELECT, INSERT, DELETE ON modulo_crm.crm_exportacao_permissao TO app_tenant;

