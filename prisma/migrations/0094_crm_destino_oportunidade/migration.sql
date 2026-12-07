-- S1-B07 (CRM-03, docs/bot/contratos.md, C3 v2 "Segunda venda e destino da
-- oportunidade"): o pipeline e a etapa em que o Assistente cria a oportunidade,
-- escolhidos pelo dono por ação do bot (padrão HubSpot). Lida por
-- `obterDestinoOportunidade` e `registrarOportunidadeDaAcao`; gravada em
-- CRM → Configurações → Assistente (S1-B08), só pela gestão.
--
-- Decisões:
--   * Uma linha por `(tenant_id, acao)`. Sem linha = o dono não configurou:
--     o bot não cria oportunidade (409 `destino_nao_configurado`).
--   * `acao` é uma chave fixa do código (`ACOES_COM_DESTINO`, D-C3-5). O
--     banco só confere o formato: ação nova entra por PR, sem migration.
--   * FK composta para o pipeline do mesmo tenant. Pipeline apagado leva a
--     linha junto (ON DELETE CASCADE): volta a ser "não configurado".
--   * A etapa é a `key` do status (`crm_option`, kind `status`) do mesmo
--     pipeline, com FK composta para `uq_crm_option_chave` (0038). Para isso a
--     linha guarda `tipo_opcao`, sempre `'status'`. Status apagado leva a
--     linha junto, como o pipeline.
--   * Pipeline ou etapa desativados não apagam a linha: o service devolve
--     `null` enquanto estiverem inativos, e o destino volta a valer se o dono
--     os reativar.
--   * `atualizado_por` é do mesmo tenant (FK composta) e zera se o usuário sair.

CREATE TABLE modulo_crm.crm_destino_oportunidade (
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  acao VARCHAR(60) NOT NULL,
  pipeline_id UUID NOT NULL,
  tipo_opcao VARCHAR NOT NULL DEFAULT 'status',
  status_key VARCHAR NOT NULL,
  atualizado_em TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  atualizado_por UUID,

  PRIMARY KEY (tenant_id, acao),
  CONSTRAINT chk_crm_destino_oportunidade_acao CHECK (acao ~ '^[a-z][a-z0-9_]*$'),
  CONSTRAINT chk_crm_destino_oportunidade_tipo CHECK (tipo_opcao = 'status'),
  CONSTRAINT fk_crm_destino_oportunidade_pipeline FOREIGN KEY (tenant_id, pipeline_id)
    REFERENCES modulo_crm.crm_pipeline (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_crm_destino_oportunidade_status
    FOREIGN KEY (tenant_id, tipo_opcao, pipeline_id, status_key)
    REFERENCES modulo_crm.crm_option (tenant_id, kind, pipeline_id, key) ON DELETE CASCADE,
  CONSTRAINT fk_crm_destino_oportunidade_usuario FOREIGN KEY (tenant_id, atualizado_por)
    REFERENCES public.usuarios (tenant_id, id) ON DELETE SET NULL (atualizado_por)
);
-- As FKs em cascata partem do pipeline e do status: índice para o DELETE deles.
CREATE INDEX idx_crm_destino_oportunidade_pipeline
  ON modulo_crm.crm_destino_oportunidade (tenant_id, pipeline_id, status_key);

-- RLS e GRANT.
ALTER TABLE modulo_crm.crm_destino_oportunidade ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_crm.crm_destino_oportunidade
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON modulo_crm.crm_destino_oportunidade TO app_tenant;
