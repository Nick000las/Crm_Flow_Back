-- S2-E06 (VEN-02, docs/bot/contratos.md C3 v3): pontuação do lead pela conversa (0 a 100).
--
-- Decisões:
--   * A pontuação é INFORMAÇÃO para a equipe priorizar quem atender: nunca move etapa, nunca
--     atribui, nunca silencia o bot e nunca vai ao cliente. Não é o "Lead score" manual do M14
--     (`leads.lead_score`, regras sobre campos): são coisas separadas, com tabelas separadas.
--   * Uma linha por pessoa (`leads`). O negócio mostra a nota da pessoa dele. O cálculo é
--     determinístico em código (`atendimento/pontuacao`), sem IA: aqui só se guarda o resultado.
--   * `sinais` é o retrato dos fatos objetivos de que a nota saiu (verdadeiro/falso e números;
--     nenhum texto da conversa, nenhum valor de campo). Com ele, mudar os pesos ou o tempo sem
--     resposta recalcula a nota sem reler a conversa.
--   * `explicacao`: os sinais que mais pesaram, em português, com os pontos (ex.: "Pediu
--     orçamento", +25). `historico`: os últimos valores (`{ score, em }`), limitado pelo código.
--   * Dado pessoal derivado: a linha some na anonimização da pessoa (C4, feito na mesma
--     transação da anonimização) e na exclusão definitiva (FK em cascata).
--   * `app_tenant` recebe acesso pelos default privileges de `modulo_crm` (migration 0004).

CREATE TABLE modulo_crm.lead_pontuacao_conversa (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  lead_id UUID NOT NULL,
  score SMALLINT NOT NULL,
  sinais JSONB NOT NULL DEFAULT '{}'::jsonb,
  explicacao JSONB NOT NULL DEFAULT '[]'::jsonb,
  historico JSONB NOT NULL DEFAULT '[]'::jsonb,
  calculado_em TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  UNIQUE (tenant_id, id),
  CONSTRAINT uq_crm_lead_pontuacao_conversa_lead UNIQUE (tenant_id, lead_id),
  CONSTRAINT chk_crm_lead_pontuacao_conversa_score CHECK (score BETWEEN 0 AND 100),
  CONSTRAINT chk_crm_lead_pontuacao_conversa_explicacao CHECK (jsonb_typeof(explicacao) = 'array'),
  CONSTRAINT chk_crm_lead_pontuacao_conversa_historico CHECK (jsonb_typeof(historico) = 'array'),
  CONSTRAINT fk_crm_lead_pontuacao_conversa_lead FOREIGN KEY (tenant_id, lead_id)
    REFERENCES modulo_crm.leads (tenant_id, id) ON DELETE CASCADE
);

-- Filtro por faixa e ordenação da lista de Negócios.
CREATE INDEX idx_crm_lead_pontuacao_conversa_score
  ON modulo_crm.lead_pontuacao_conversa (tenant_id, score);

CREATE TRIGGER trg_crm_lead_pontuacao_conversa_updated_at
  BEFORE UPDATE ON modulo_crm.lead_pontuacao_conversa
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

ALTER TABLE modulo_crm.lead_pontuacao_conversa ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_crm.lead_pontuacao_conversa
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
