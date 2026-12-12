-- S2-AJ02: auditoria das mudanças no catálogo estruturado (quem criou, editou, arquivou,
-- desarquivou ou importou cada item, em que versão e quais campos mudaram).
--
-- Decisões (mesmo desenho da 0165):
--   * Append-only: o `app_tenant` só lê e insere.
--   * Sem FK para o item: a trilha sobrevive à exclusão dele (rota antiga CAT-01), por isso
--     guarda o nome. Nome de produto é dado do negócio, não dado pessoal.
--   * `campos` guarda só os NOMES dos campos que mudaram, nunca valores.
--   * Idempotente (`IF NOT EXISTS`, policy recriada).

CREATE TABLE IF NOT EXISTS modulo_crm.catalogo_item_auditoria (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  catalogo_item_id UUID NOT NULL,
  nome VARCHAR(120) NOT NULL,
  acao VARCHAR(12) NOT NULL,
  versao INTEGER NOT NULL,
  campos TEXT[] NOT NULL DEFAULT '{}',
  -- Quem fez; vira nulo se o usuário for excluído.
  usuario_id UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  UNIQUE (tenant_id, id),
  CONSTRAINT chk_crm_catalogo_item_auditoria_acao
    CHECK (acao IN ('criado', 'editado', 'arquivado', 'desarquivado', 'importado')),
  CONSTRAINT chk_crm_catalogo_item_auditoria_campos CHECK (cardinality(campos) <= 40),
  CONSTRAINT fk_crm_catalogo_item_auditoria_usuario FOREIGN KEY (tenant_id, usuario_id)
    REFERENCES public.usuarios (tenant_id, id) ON DELETE SET NULL (usuario_id)
);
CREATE INDEX IF NOT EXISTS idx_crm_catalogo_item_auditoria_item
  ON modulo_crm.catalogo_item_auditoria (tenant_id, catalogo_item_id, created_at DESC);

ALTER TABLE modulo_crm.catalogo_item_auditoria ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON modulo_crm.catalogo_item_auditoria;
CREATE POLICY tenant_isolation ON modulo_crm.catalogo_item_auditoria
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
REVOKE UPDATE, DELETE ON modulo_crm.catalogo_item_auditoria FROM app_tenant;
GRANT SELECT, INSERT ON modulo_crm.catalogo_item_auditoria TO app_tenant;

-- Desfazer (manual): DROP TABLE IF EXISTS modulo_crm.catalogo_item_auditoria;
