-- S2-C05: auditoria da validade, do arquivamento e da categoria de cada documento da base de
-- conhecimento (quem mudou, o quê e de que para que). Append-only (nem UPDATE nem DELETE para o
-- `app_tenant`). Não tem FK para o documento: a trilha sobrevive à exclusão dele, por isso guarda
-- o nome. O nome é do negócio, não dado pessoal do cliente (anonimização não se aplica).

CREATE TABLE modulo_atendimento.documentos_conhecimento_auditoria (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  documento_id UUID NOT NULL,
  nome VARCHAR(255) NOT NULL,
  -- O que mudou: validade, arquivamento ou categoria.
  campo VARCHAR(12) NOT NULL,
  -- Valor antes e depois, já como texto curto (data ISO, 'arquivado'/'ativo' ou a categoria).
  antes VARCHAR(40),
  depois VARCHAR(40),
  -- Quem fez; vira nulo se o usuário for excluído.
  usuario_id UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  UNIQUE (tenant_id, id),
  CONSTRAINT chk_atendimento_documentos_conhecimento_auditoria_campo
    CHECK (campo IN ('validade', 'arquivamento', 'categoria')),
  CONSTRAINT fk_atendimento_documentos_conhecimento_auditoria_usuario
    FOREIGN KEY (tenant_id, usuario_id)
    REFERENCES public.usuarios (tenant_id, id) ON DELETE SET NULL (usuario_id)
);

CREATE INDEX idx_atendimento_documentos_conhecimento_auditoria_documento
  ON modulo_atendimento.documentos_conhecimento_auditoria (tenant_id, documento_id, created_at);

ALTER TABLE modulo_atendimento.documentos_conhecimento_auditoria ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_atendimento.documentos_conhecimento_auditoria
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
REVOKE UPDATE, DELETE ON modulo_atendimento.documentos_conhecimento_auditoria FROM app_tenant;
GRANT SELECT, INSERT ON modulo_atendimento.documentos_conhecimento_auditoria TO app_tenant;
