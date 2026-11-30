-- B7 (docs/bot/sprint-0.md, S0-08; docs/bot/contratos.md, C6): medição do uso
-- de IA por empresa, teto mensal e controle dos avisos.
--
-- Decisões:
--   * `uso_ia` tem uma linha por chamada ao provedor de IA. Guarda só ids,
--     modelo, tokens e custo: nunca prompt, mensagem enviada ou resposta.
--   * O custo é em centavos de real com 4 casas (`NUMERIC(14,4)`, fração de
--     centavo): a soma do mês é exata e só a exibição arredonda.
--   * `versao_precos` diz com qual tabela de preços o custo foi calculado.
--   * A conversa é referência solta: excluí-la zera só `conversa_id` e o uso
--     continua (é cobrança, não histórico da conversa).
--   * `config_ia.teto_mensal_centavos` nulo = sem teto definido = IA bloqueada.
--     Quem grava é o MASTER; `atualizado_por` aponta para o usuário dele, que
--     é de outra empresa, então a FK é simples (e zera se o usuário sair).
--   * `aviso_ia` garante um aviso por empresa, mês (`AAAA-MM`, no fuso da
--     empresa) e nível (80 ou 100).

CREATE TABLE modulo_atendimento.uso_ia (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  modulo VARCHAR NOT NULL,
  conversa_id UUID,
  modelo VARCHAR NOT NULL,
  tokens_entrada INTEGER NOT NULL,
  tokens_saida INTEGER NOT NULL,
  -- Já incluídos em `tokens_entrada` (a OpenAI informa os dois).
  tokens_cache INTEGER NOT NULL DEFAULT 0,
  custo_centavos NUMERIC(14, 4) NOT NULL,
  versao_precos VARCHAR NOT NULL,
  em TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  UNIQUE (tenant_id, id),
  CONSTRAINT chk_atendimento_uso_ia_tokens
    CHECK (tokens_entrada >= 0 AND tokens_saida >= 0 AND tokens_cache >= 0),
  CONSTRAINT chk_atendimento_uso_ia_custo CHECK (custo_centavos >= 0),
  CONSTRAINT fk_atendimento_uso_ia_conversa FOREIGN KEY (tenant_id, conversa_id)
    REFERENCES modulo_atendimento.conversas (tenant_id, id) ON DELETE SET NULL (conversa_id)
);
CREATE INDEX idx_atendimento_uso_ia_tenant_em ON modulo_atendimento.uso_ia (tenant_id, em);

CREATE TABLE modulo_atendimento.config_ia (
  tenant_id UUID PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  -- Nulo: sem teto definido (IA bloqueada). Zero também bloqueia.
  teto_mensal_centavos INTEGER,
  atualizado_em TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  atualizado_por UUID REFERENCES public.usuarios(id) ON DELETE SET NULL,

  CONSTRAINT chk_atendimento_config_ia_teto
    CHECK (teto_mensal_centavos IS NULL OR teto_mensal_centavos >= 0)
);

CREATE TABLE modulo_atendimento.aviso_ia (
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  mes CHAR(7) NOT NULL,
  nivel SMALLINT NOT NULL,
  enviado_em TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  PRIMARY KEY (tenant_id, mes, nivel),
  CONSTRAINT chk_atendimento_aviso_ia_mes CHECK (mes ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  CONSTRAINT chk_atendimento_aviso_ia_nivel CHECK (nivel IN (80, 100))
);

-- RLS e GRANT.
ALTER TABLE modulo_atendimento.uso_ia ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_atendimento.uso_ia
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON modulo_atendimento.uso_ia TO app_tenant;

ALTER TABLE modulo_atendimento.config_ia ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_atendimento.config_ia
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON modulo_atendimento.config_ia TO app_tenant;

ALTER TABLE modulo_atendimento.aviso_ia ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_atendimento.aviso_ia
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON modulo_atendimento.aviso_ia TO app_tenant;
