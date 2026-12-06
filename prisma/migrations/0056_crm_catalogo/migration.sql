-- S1-B12 (CAT-01, docs/bot/contratos.md, C3 v2): catálogo de produtos e
-- serviços do CRM. É o que o Assistente pode citar com preço (`listarCatalogo`,
-- S1-B13).
--
-- Decisões:
--   * `preco_centavos` em centavos inteiros (nunca ponto flutuante). Nulo =
--     "sob consulta": o bot não promete preço.
--   * `a_partir_de` só faz sentido com preço: o CHECK impede "a partir de"
--     sem valor.
--   * O nome é único por empresa, sem diferenciar maiúscula e minúscula e
--     contando item inativo também (reativar não cria duplicata).
--   * Desativar não apaga: `ativo = false` tira o item do que o bot lê, mas
--     mantém o cadastro. Excluir de vez é permitido (nenhuma tabela aponta
--     para o catálogo nesta migration).
--   * Sem FK além do tenant: o catálogo não aponta para outra tabela. Mesmo
--     assim ganha `UNIQUE (tenant_id, id)`, o alvo padrão das FKs compostas
--     que as próximas tabelas usarem.

CREATE TABLE modulo_crm.catalogo_item (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  nome VARCHAR(120) NOT NULL,
  descricao TEXT,
  preco_centavos INTEGER,
  a_partir_de BOOLEAN NOT NULL DEFAULT false,
  ativo BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  UNIQUE (tenant_id, id),
  CONSTRAINT chk_crm_catalogo_item_nome CHECK (length(btrim(nome)) > 0),
  CONSTRAINT chk_crm_catalogo_item_preco CHECK (preco_centavos IS NULL OR preco_centavos >= 0),
  CONSTRAINT chk_crm_catalogo_item_a_partir_de CHECK (NOT a_partir_de OR preco_centavos IS NOT NULL)
);
CREATE UNIQUE INDEX uq_crm_catalogo_item_nome
  ON modulo_crm.catalogo_item (tenant_id, lower(nome));
CREATE INDEX idx_crm_catalogo_item_ativo
  ON modulo_crm.catalogo_item (tenant_id, ativo, nome);

ALTER TABLE modulo_crm.catalogo_item ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_crm.catalogo_item
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON modulo_crm.catalogo_item TO app_tenant;
