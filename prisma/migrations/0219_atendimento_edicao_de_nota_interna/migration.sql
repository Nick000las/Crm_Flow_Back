-- S3-F08: a nota interna é editável pelo autor, com as versões anteriores visíveis à equipe.
--
--   * `editada_em`: nulo = nunca editada; é também a trava de concorrência da edição.
--   * `notas_internas_versoes`: o texto e as menções de ANTES de cada edição. Append-only para o
--     `app_tenant`; sai junto com a nota (`CASCADE`, inclusive na anonimização).

ALTER TABLE modulo_atendimento.notas_internas
  ADD COLUMN editada_em TIMESTAMPTZ;

CREATE TABLE modulo_atendimento.notas_internas_versoes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  nota_id UUID NOT NULL,
  texto TEXT NOT NULL,
  mencoes UUID[] NOT NULL DEFAULT '{}',
  escrita_em TIMESTAMPTZ NOT NULL,
  substituida_em TIMESTAMPTZ NOT NULL,

  CONSTRAINT uq_atendimento_notas_internas_versoes_id UNIQUE (tenant_id, id),
  CONSTRAINT fk_atendimento_notas_internas_versoes_nota FOREIGN KEY (tenant_id, nota_id)
    REFERENCES modulo_atendimento.notas_internas (tenant_id, id) ON DELETE CASCADE
);

CREATE INDEX idx_atendimento_notas_internas_versoes_nota
  ON modulo_atendimento.notas_internas_versoes (tenant_id, nota_id, substituida_em);

ALTER TABLE modulo_atendimento.notas_internas_versoes ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_atendimento.notas_internas_versoes
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
REVOKE UPDATE, DELETE ON modulo_atendimento.notas_internas_versoes FROM app_tenant;
GRANT SELECT, INSERT ON modulo_atendimento.notas_internas_versoes TO app_tenant;
