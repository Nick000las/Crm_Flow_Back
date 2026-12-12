-- S2-C02 (BC-02; docs/produto/atendimento-base-de-conhecimento.md): importar uma página do site
-- por URL para a base de conhecimento.
--
-- Decisões:
--   * A página importada vira um DOCUMENTO da base (mesmo pipeline de trechos e embeddings do
--     S2-C01): o texto extraído é guardado como TXT no C5 e o job de sempre o processa. O
--     documento ganha a origem (`arquivo` ou `url`), a URL pedida (chave da reimportação: uma
--     URL por tenant, então reimportar troca o conteúdo do mesmo documento e não duplica), a
--     URL canônica declarada pela página e a data da importação.
--   * `importacoes_url_conhecimento` é o registro de cada tentativa: quem pediu, qual URL, o
--     resultado e o motivo. Serve de auditoria e de contador dos limites por tenant (10 por
--     hora; uma por vez = no máximo uma linha `em_andamento` recente por tenant).
--   * Nada disso altera o que o C01 já gravou: documentos antigos ficam `origem = 'arquivo'`.

ALTER TABLE modulo_atendimento.documentos_conhecimento
  ADD COLUMN origem VARCHAR(10) NOT NULL DEFAULT 'arquivo',
  ADD COLUMN url VARCHAR(2048),
  ADD COLUMN url_canonica VARCHAR(2048),
  ADD COLUMN importado_em TIMESTAMPTZ,
  ADD CONSTRAINT chk_atendimento_documentos_conhecimento_origem
    CHECK (origem IN ('arquivo', 'url')),
  -- Só (e sempre) o documento importado tem URL e data da importação.
  ADD CONSTRAINT chk_atendimento_documentos_conhecimento_url
    CHECK ((origem = 'url') = (url IS NOT NULL) AND (origem = 'url') = (importado_em IS NOT NULL));

CREATE UNIQUE INDEX uq_atendimento_documentos_conhecimento_url
  ON modulo_atendimento.documentos_conhecimento (tenant_id, url)
  WHERE url IS NOT NULL;

CREATE TABLE modulo_atendimento.importacoes_url_conhecimento (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  -- Quem pediu; some se o usuário sair, o registro fica.
  usuario_id UUID,
  documento_id UUID,
  -- A URL como foi pedida (sem credenciais: URL com credencial é recusada antes de gravar).
  url VARCHAR(2048) NOT NULL,
  resultado VARCHAR(20) NOT NULL DEFAULT 'em_andamento',
  -- Lista fechada de motivos (ver `MOTIVOS_DA_IMPORTACAO` no código); só quando não deu certo.
  motivo VARCHAR(40),
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  concluido_em TIMESTAMPTZ,

  UNIQUE (tenant_id, id),
  CONSTRAINT chk_atendimento_importacoes_url_resultado
    CHECK (resultado IN ('em_andamento', 'ok', 'recusada', 'falha')),
  CONSTRAINT chk_atendimento_importacoes_url_motivo
    CHECK ((resultado IN ('recusada', 'falha')) = (motivo IS NOT NULL)),
  CONSTRAINT fk_atendimento_importacoes_url_documento FOREIGN KEY (tenant_id, documento_id)
    REFERENCES modulo_atendimento.documentos_conhecimento (tenant_id, id)
    ON DELETE SET NULL (documento_id),
  CONSTRAINT fk_atendimento_importacoes_url_usuario FOREIGN KEY (tenant_id, usuario_id)
    REFERENCES public.usuarios (tenant_id, id) ON DELETE SET NULL (usuario_id)
);
CREATE INDEX idx_atendimento_importacoes_url_tenant
  ON modulo_atendimento.importacoes_url_conhecimento (tenant_id, created_at DESC);

ALTER TABLE modulo_atendimento.importacoes_url_conhecimento ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_atendimento.importacoes_url_conhecimento
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON modulo_atendimento.importacoes_url_conhecimento TO app_tenant;
