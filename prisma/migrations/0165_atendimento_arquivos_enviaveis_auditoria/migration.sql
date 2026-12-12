-- S2-D01: auditoria da biblioteca de arquivos enviáveis (quem enviou, editou, arquivou, reativou
-- e removeu). Append-only (nem UPDATE nem DELETE para o `app_tenant`). Não tem FK para o item:
-- a trilha sobrevive à remoção dele, por isso guarda o nome. O nome é do negócio, não dado pessoal
-- do cliente (anonimização não se aplica).

CREATE TABLE modulo_atendimento.arquivos_enviaveis_auditoria (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  arquivo_enviavel_id UUID NOT NULL,
  nome VARCHAR(120) NOT NULL,
  acao VARCHAR(12) NOT NULL,
  -- Quem fez; vira nulo se o usuário for excluído.
  usuario_id UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  UNIQUE (tenant_id, id),
  CONSTRAINT chk_atendimento_arquivos_enviaveis_auditoria_acao
    CHECK (acao IN ('enviado', 'editado', 'arquivado', 'reativado', 'removido')),
  CONSTRAINT fk_atendimento_arquivos_enviaveis_auditoria_usuario FOREIGN KEY (tenant_id, usuario_id)
    REFERENCES public.usuarios (tenant_id, id) ON DELETE SET NULL (usuario_id)
);
CREATE INDEX idx_atendimento_arquivos_enviaveis_auditoria_item
  ON modulo_atendimento.arquivos_enviaveis_auditoria (tenant_id, arquivo_enviavel_id, created_at);

ALTER TABLE modulo_atendimento.arquivos_enviaveis_auditoria ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_atendimento.arquivos_enviaveis_auditoria
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
REVOKE UPDATE, DELETE ON modulo_atendimento.arquivos_enviaveis_auditoria FROM app_tenant;
GRANT SELECT, INSERT ON modulo_atendimento.arquivos_enviaveis_auditoria TO app_tenant;
-- A FK `ON DELETE SET NULL (usuario_id)` roda como o dono da tabela; o app_tenant não precisa de UPDATE.
