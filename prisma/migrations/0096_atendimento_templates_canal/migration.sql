-- S1-F01 (docs/bot/sprint-1.md, PRO-01): templates do WhatsApp por canal, cadastro e envio à Meta.
--
-- Decisões:
--   * Tabela nova `templates_canal`. A `templates_hsm` da 0070 nunca teve código (sem cadastro,
--     sem envio, sem status) e o `canal_id` dela é opcional; aqui o template pertence a um
--     canal (FK composta, como `config_bot_canal`). A `templates_hsm` fica como está.
--   * Nome no padrão da Meta (minúsculas, números e `_`) e único por canal e idioma. A Meta
--     mede a unicidade por WABA: a D-C10-4 (WABA única por tenant) fecha essa diferença.
--   * `estado`: rascunho -> em_aprovacao -> aprovado | rejeitado | pausado | desativado. O
--     webhook `message_template_status_update` (S1-F02) é quem leva o estado adiante.
--   * `motivo_rejeicao` é texto nosso, em português (nunca o texto cru da Meta); o código do C9
--     do último erro fica em `erro_codigo` e o código cru da Meta em `erro_externo`.
--   * `variaveis`: [{ posicao, exemplo, campo? }]. `campo` é o mapa para o CRM (S1-F03).
--   * `botoes`: [{ tipo: 'resposta_rapida'|'url'|'telefone', texto, url?, telefone?, exemplo? }].
--   * `evento_meta_em`: data do último evento da Meta aplicado (para a S1-F02 não regredir).

CREATE TABLE modulo_atendimento.templates_canal (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  canal_id UUID NOT NULL,
  nome VARCHAR(512) NOT NULL,
  idioma VARCHAR(10) NOT NULL DEFAULT 'pt_BR',
  categoria VARCHAR NOT NULL,
  cabecalho TEXT,
  corpo TEXT NOT NULL,
  rodape TEXT,
  variaveis JSONB NOT NULL DEFAULT '[]'::jsonb,
  botoes JSONB NOT NULL DEFAULT '[]'::jsonb,
  estado VARCHAR NOT NULL DEFAULT 'rascunho',
  motivo_rejeicao TEXT,
  erro_codigo VARCHAR,
  erro_externo VARCHAR,
  meta_template_id VARCHAR,
  enviado_em TIMESTAMPTZ,
  evento_meta_em TIMESTAMPTZ,
  criado_por UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  UNIQUE (tenant_id, id),
  CONSTRAINT uq_atendimento_templates_canal_nome_idioma UNIQUE (tenant_id, canal_id, nome, idioma),
  CONSTRAINT fk_atendimento_templates_canal_canal FOREIGN KEY (tenant_id, canal_id)
    REFERENCES modulo_atendimento.canais (tenant_id, id),
  CONSTRAINT fk_atendimento_templates_canal_usuario FOREIGN KEY (tenant_id, criado_por)
    REFERENCES public.usuarios (tenant_id, id) ON DELETE SET NULL (criado_por),
  CONSTRAINT ck_atendimento_templates_canal_nome CHECK (nome ~ '^[a-z0-9_]+$'),
  CONSTRAINT ck_atendimento_templates_canal_idioma CHECK (idioma ~ '^[a-z]{2,3}(_[A-Z]{2})?$'),
  CONSTRAINT ck_atendimento_templates_canal_categoria
    CHECK (categoria IN ('marketing', 'utility', 'authentication')),
  CONSTRAINT ck_atendimento_templates_canal_estado
    CHECK (estado IN ('rascunho', 'em_aprovacao', 'aprovado', 'rejeitado', 'pausado', 'desativado')),
  CONSTRAINT ck_atendimento_templates_canal_corpo CHECK (char_length(corpo) <= 1024),
  CONSTRAINT ck_atendimento_templates_canal_variaveis CHECK (jsonb_typeof(variaveis) = 'array'),
  CONSTRAINT ck_atendimento_templates_canal_botoes CHECK (jsonb_typeof(botoes) = 'array')
);

CREATE INDEX idx_atendimento_templates_canal_estado ON modulo_atendimento.templates_canal
  (tenant_id, canal_id, estado);
-- O webhook de status (S1-F02) acha o template pelo id da Meta.
CREATE UNIQUE INDEX uq_atendimento_templates_canal_meta_id ON modulo_atendimento.templates_canal
  (tenant_id, meta_template_id) WHERE meta_template_id IS NOT NULL;

CREATE TRIGGER trg_atendimento_templates_canal_updated_at BEFORE UPDATE ON modulo_atendimento.templates_canal
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

-- RLS e GRANT.
ALTER TABLE modulo_atendimento.templates_canal ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_atendimento.templates_canal
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON modulo_atendimento.templates_canal TO app_tenant;
