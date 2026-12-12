-- S2-A07 (INB-20): vínculo conversa ↔ etiqueta (migration 0125 tem o catálogo).
--
-- Decisões:
--   * Uma linha por par: a chave primária `(tenant_id, conversa_id, etiqueta_id)` torna o
--     vínculo idempotente (`ON CONFLICT DO NOTHING`).
--   * FKs compostas com `tenant_id`: a conversa e a etiqueta têm de ser do mesmo tenant da
--     linha (etiqueta de outro tenant não entra). A conversa apagada (retenção, exclusão)
--     leva os vínculos (`CASCADE`).
--   * `origem` diz quem etiquetou (`pessoa` ou `bot`); `aplicada_por` é a pessoa (nulo no bot
--     ou depois que o usuário é excluído).
--   * O limite por conversa (10) é do service, sob lock da linha da conversa.
--   * O índice por etiqueta atende o filtro do inbox e a contagem por etiqueta.

CREATE TABLE modulo_atendimento.conversa_etiquetas (
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  conversa_id UUID NOT NULL,
  etiqueta_id UUID NOT NULL,
  origem VARCHAR(10) NOT NULL DEFAULT 'pessoa',
  aplicada_por UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  PRIMARY KEY (tenant_id, conversa_id, etiqueta_id),
  CONSTRAINT chk_atendimento_conversa_etiquetas_origem CHECK (origem IN ('pessoa', 'bot')),
  CONSTRAINT fk_atendimento_conversa_etiquetas_conversa FOREIGN KEY (tenant_id, conversa_id)
    REFERENCES modulo_atendimento.conversas (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_atendimento_conversa_etiquetas_etiqueta FOREIGN KEY (tenant_id, etiqueta_id)
    REFERENCES modulo_atendimento.etiquetas (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_atendimento_conversa_etiquetas_usuario FOREIGN KEY (tenant_id, aplicada_por)
    REFERENCES public.usuarios (tenant_id, id) ON DELETE SET NULL (aplicada_por)
);
CREATE INDEX idx_atendimento_conversa_etiquetas_etiqueta
  ON modulo_atendimento.conversa_etiquetas (tenant_id, etiqueta_id, conversa_id);

ALTER TABLE modulo_atendimento.conversa_etiquetas ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_atendimento.conversa_etiquetas
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
GRANT SELECT, INSERT, DELETE ON modulo_atendimento.conversa_etiquetas TO app_tenant;
REVOKE UPDATE ON modulo_atendimento.conversa_etiquetas FROM app_tenant;
