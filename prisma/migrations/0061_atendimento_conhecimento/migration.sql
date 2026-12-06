-- C11-back (docs/bot/contratos.md, C11): base de conhecimento do bot — FAQ e
-- dados fixos do negócio, lidos de uma vez por `obterContextoDoNegocio`.
--
-- Decisões:
--   * Persona, instruções, horário, feriados e textos de mensagens ficam em
--     tabelas de outras tarefas (S1-G04 `0063`, S1-G02, S1-G05 `0064`, S1-C09
--     `0085`): não são criadas aqui.
--   * Os limites de tamanho (pergunta 300, resposta 1.500, rótulo 60, valor 500)
--     são do CHECK como rede de segurança; o 400 com o campo sai do service que
--     grava. O limite de itens (100 FAQ, 30 dados fixos) e o de 48 KB do
--     contexto inteiro são regras do service, não do banco.
--   * FAQ inativa não entra no contexto; dado fixo só existe ativo (apague para
--     tirar).
--   * `ordem` define a ordem no contexto; empate cai para a criação.

CREATE TABLE modulo_atendimento.faq (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  pergunta VARCHAR(300) NOT NULL,
  resposta VARCHAR(1500) NOT NULL,
  ativo BOOLEAN NOT NULL DEFAULT TRUE,
  ordem INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,

  UNIQUE (tenant_id, id),
  CONSTRAINT chk_atendimento_faq_pergunta CHECK (length(btrim(pergunta)) > 0),
  CONSTRAINT chk_atendimento_faq_resposta CHECK (length(btrim(resposta)) > 0)
);
CREATE INDEX idx_atendimento_faq_tenant_ativo ON modulo_atendimento.faq (tenant_id, ativo, ordem, created_at);

CREATE TABLE modulo_atendimento.dados_fixos (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  rotulo VARCHAR(60) NOT NULL,
  valor VARCHAR(500) NOT NULL,
  ordem INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,

  UNIQUE (tenant_id, id),
  CONSTRAINT chk_atendimento_dados_fixos_rotulo CHECK (length(btrim(rotulo)) > 0),
  CONSTRAINT chk_atendimento_dados_fixos_valor CHECK (length(btrim(valor)) > 0)
);
CREATE INDEX idx_atendimento_dados_fixos_tenant ON modulo_atendimento.dados_fixos (tenant_id, ordem, created_at);

CREATE TRIGGER trg_atendimento_faq_updated_at BEFORE UPDATE ON modulo_atendimento.faq
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
CREATE TRIGGER trg_atendimento_dados_fixos_updated_at BEFORE UPDATE ON modulo_atendimento.dados_fixos
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

-- RLS e GRANT.
ALTER TABLE modulo_atendimento.faq ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_atendimento.faq
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON modulo_atendimento.faq TO app_tenant;

ALTER TABLE modulo_atendimento.dados_fixos ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_atendimento.dados_fixos
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON modulo_atendimento.dados_fixos TO app_tenant;
