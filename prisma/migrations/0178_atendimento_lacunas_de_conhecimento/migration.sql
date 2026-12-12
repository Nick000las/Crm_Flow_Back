-- S2-C06 (BC-07, MET-11): perguntas que o bot não soube responder por falta de conteúdo, agrupadas
-- por semelhança, viram sugestão de conteúdo para a base de conhecimento.
--
-- Decisões:
--   * `lacunas_de_conhecimento`: um GRUPO por assunto. Guarda só o texto MASCARADO e curto da
--     primeira pergunta (a representativa), os `termos` normalizados que servem à comparação
--     (coeficiente de Jaccard, feito em código; sem IA), o total de vezes e a situação (`aberta`,
--     `ignorada` ou `resolvida`, decidida só pelo DONO). NUNCA guarda pessoa, telefone, conversa
--     nem mensagem: LGPD, por isso a anonimização do titular não tem o que apagar aqui.
--   * `lacunas_de_conhecimento_ocorrencias`: uma linha por rodada do bot (para as janelas de 7 e 30
--     dias). `rodada_id` é a chave de idempotência (UNIQUE por tenant): reprocessar a rodada não
--     conta duas vezes. A FK composta para `rodadas_bot` é `SET NULL`: quando a retenção apaga a
--     conversa (e as rodadas), o último elo com ela se desfaz e a linha segue anônima.
--   * Limites de armazenamento (aplicados pelo service, sob trava do tenant): até 300 grupos e 200
--     ocorrências por grupo. Retenção de 90 dias sem nova ocorrência (job do worker de atendimento).
--   * RLS por `tenant_id` com WITH CHECK; FKs compostas com `tenant_id` (cobertura de FK).

CREATE TABLE modulo_atendimento.lacunas_de_conhecimento (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  pergunta VARCHAR(200) NOT NULL,
  termos TEXT[] NOT NULL,
  total INTEGER NOT NULL DEFAULT 1,
  primeira_em TIMESTAMPTZ NOT NULL,
  ultima_em TIMESTAMPTZ NOT NULL,
  situacao VARCHAR(12) NOT NULL DEFAULT 'aberta',
  decidida_por UUID,
  decidida_em TIMESTAMPTZ,
  reaberta_em TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  UNIQUE (tenant_id, id),
  CONSTRAINT chk_atendimento_lacunas_pergunta CHECK (char_length(btrim(pergunta)) >= 1),
  CONSTRAINT chk_atendimento_lacunas_termos
    CHECK (cardinality(termos) BETWEEN 1 AND 12),
  CONSTRAINT chk_atendimento_lacunas_total CHECK (total >= 1),
  CONSTRAINT chk_atendimento_lacunas_situacao
    CHECK (situacao IN ('aberta', 'ignorada', 'resolvida')),
  CONSTRAINT chk_atendimento_lacunas_decidida
    CHECK (situacao = 'aberta' OR decidida_em IS NOT NULL),
  CONSTRAINT fk_atendimento_lacunas_decidida_por FOREIGN KEY (tenant_id, decidida_por)
    REFERENCES public.usuarios (tenant_id, id) ON DELETE SET NULL (decidida_por)
);
-- A lista do dono (abertas, mais frequentes e mais recentes primeiro) e a retenção.
CREATE INDEX idx_atendimento_lacunas_situacao
  ON modulo_atendimento.lacunas_de_conhecimento (tenant_id, situacao, ultima_em DESC);
CREATE INDEX idx_atendimento_lacunas_ultima
  ON modulo_atendimento.lacunas_de_conhecimento (tenant_id, ultima_em);

CREATE TRIGGER trg_atendimento_lacunas_updated_at
  BEFORE UPDATE ON modulo_atendimento.lacunas_de_conhecimento
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

CREATE TABLE modulo_atendimento.lacunas_de_conhecimento_ocorrencias (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  lacuna_id UUID NOT NULL,
  rodada_id UUID,
  sinal VARCHAR(20) NOT NULL,
  ocorreu_em TIMESTAMPTZ NOT NULL,

  UNIQUE (tenant_id, id),
  -- Idempotência: uma ocorrência por rodada (NULL, de rodada já apagada, não conflita).
  CONSTRAINT uq_atendimento_lacunas_ocorrencias_rodada UNIQUE (tenant_id, rodada_id),
  CONSTRAINT chk_atendimento_lacunas_ocorrencias_sinal
    CHECK (sinal IN ('sem_informacao', 'sem_conteudo')),
  CONSTRAINT fk_atendimento_lacunas_ocorrencias_lacuna FOREIGN KEY (tenant_id, lacuna_id)
    REFERENCES modulo_atendimento.lacunas_de_conhecimento (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_atendimento_lacunas_ocorrencias_rodada FOREIGN KEY (tenant_id, rodada_id)
    REFERENCES modulo_atendimento.rodadas_bot (tenant_id, id) ON DELETE SET NULL (rodada_id)
);
CREATE INDEX idx_atendimento_lacunas_ocorrencias_lacuna
  ON modulo_atendimento.lacunas_de_conhecimento_ocorrencias (tenant_id, lacuna_id, ocorreu_em DESC);
CREATE INDEX idx_atendimento_lacunas_ocorrencias_data
  ON modulo_atendimento.lacunas_de_conhecimento_ocorrencias (tenant_id, ocorreu_em);

-- RLS e GRANT.
ALTER TABLE modulo_atendimento.lacunas_de_conhecimento ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_atendimento.lacunas_de_conhecimento
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON modulo_atendimento.lacunas_de_conhecimento TO app_tenant;

ALTER TABLE modulo_atendimento.lacunas_de_conhecimento_ocorrencias ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_atendimento.lacunas_de_conhecimento_ocorrencias
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON modulo_atendimento.lacunas_de_conhecimento_ocorrencias TO app_tenant;
