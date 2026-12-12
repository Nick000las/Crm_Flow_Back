-- S2-A16 (TST-02, TST-03): casos de teste do bot com resposta esperada, execução no simulador e
-- publicação com o resultado e a confirmação de quem publicou.
--
-- Decisões:
--   * `bot_casos_de_teste`: um caso por linha, editável só pelo DONO. `mensagens` é a conversa
--     curta de entrada (1 a 20 turnos, a última do cliente) e `esperado` o que a resposta deve ou
--     não conter, as ferramentas que o bot deve ou não pedir e se deve transbordar. O formato é
--     conferido pelo Zod do service; o banco garante só o tipo e o tamanho. O limite de 100 casos
--     por tenant é do service, que conta sob trava do tenant. Texto do caso é DADO: o simulador o
--     recebe como conversa do cliente e nunca como instrução.
--   * `bot_execucoes_de_teste`: uma linha por execução completa dos casos ativos (`manual` ou
--     `publicacao`), com o resultado por caso (`resultados`: aprovado, falhas com o esperado e o
--     obtido, trecho curto da resposta), os totais, as chamadas à IA e o custo medido no C6
--     (soma do `uso_ia` sem conversa durante a execução). O índice único parcial garante UMA
--     execução `executando` por tenant. Quem inicia grava a linha, quem termina a atualiza
--     (`concluida` ou `interrompida`); sem DELETE para o `app_tenant`.
--   * `bot_publicacoes`: auditoria append-only de quem publicou, em cima de qual execução, com o
--     resultado e se confirmou publicar com caso reprovado (o CHECK não deixa reprovado sem
--     confirmação). Nenhuma tabela guarda prompt.
--   * RLS por `tenant_id` com WITH CHECK; FKs compostas com `tenant_id` (cobertura de FK).

CREATE TABLE modulo_atendimento.bot_casos_de_teste (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  titulo VARCHAR(80) NOT NULL,
  mensagens JSONB NOT NULL,
  esperado JSONB NOT NULL,
  ativo BOOLEAN NOT NULL DEFAULT true,
  versao INTEGER NOT NULL DEFAULT 1,
  criado_por UUID,
  atualizado_por UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  UNIQUE (tenant_id, id),
  CONSTRAINT chk_atendimento_bot_casos_titulo CHECK (char_length(btrim(titulo)) BETWEEN 3 AND 80),
  CONSTRAINT chk_atendimento_bot_casos_mensagens
    CHECK (jsonb_typeof(mensagens) = 'array' AND jsonb_array_length(mensagens) BETWEEN 1 AND 20),
  CONSTRAINT chk_atendimento_bot_casos_esperado CHECK (jsonb_typeof(esperado) = 'object'),
  CONSTRAINT chk_atendimento_bot_casos_versao CHECK (versao >= 1),
  CONSTRAINT fk_atendimento_bot_casos_criado_por FOREIGN KEY (tenant_id, criado_por)
    REFERENCES public.usuarios (tenant_id, id) ON DELETE SET NULL (criado_por),
  CONSTRAINT fk_atendimento_bot_casos_atualizado_por FOREIGN KEY (tenant_id, atualizado_por)
    REFERENCES public.usuarios (tenant_id, id) ON DELETE SET NULL (atualizado_por)
);
CREATE UNIQUE INDEX uq_atendimento_bot_casos_titulo
  ON modulo_atendimento.bot_casos_de_teste (tenant_id, lower(btrim(titulo)));

CREATE TRIGGER trg_atendimento_bot_casos_updated_at
  BEFORE UPDATE ON modulo_atendimento.bot_casos_de_teste
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

CREATE TABLE modulo_atendimento.bot_execucoes_de_teste (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  tipo VARCHAR(20) NOT NULL,
  situacao VARCHAR(20) NOT NULL DEFAULT 'executando',
  motivo_interrompida VARCHAR(40),
  total INTEGER NOT NULL DEFAULT 0,
  aprovados INTEGER NOT NULL DEFAULT 0,
  reprovados INTEGER NOT NULL DEFAULT 0,
  chamadas_ia INTEGER NOT NULL DEFAULT 0,
  custo_centavos NUMERIC(14, 4),
  resultados JSONB NOT NULL DEFAULT '[]'::jsonb,
  iniciada_por UUID,
  iniciada_em TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  concluida_em TIMESTAMPTZ,

  UNIQUE (tenant_id, id),
  CONSTRAINT chk_atendimento_bot_execucoes_tipo CHECK (tipo IN ('manual', 'publicacao')),
  CONSTRAINT chk_atendimento_bot_execucoes_situacao
    CHECK (situacao IN ('executando', 'concluida', 'interrompida')),
  CONSTRAINT chk_atendimento_bot_execucoes_totais
    CHECK (total >= 0 AND aprovados >= 0 AND reprovados >= 0 AND aprovados + reprovados <= total),
  CONSTRAINT chk_atendimento_bot_execucoes_chamadas CHECK (chamadas_ia >= 0),
  CONSTRAINT chk_atendimento_bot_execucoes_custo CHECK (custo_centavos IS NULL OR custo_centavos >= 0),
  CONSTRAINT chk_atendimento_bot_execucoes_resultados
    CHECK (jsonb_typeof(resultados) = 'array' AND jsonb_array_length(resultados) <= 100),
  CONSTRAINT fk_atendimento_bot_execucoes_iniciada_por FOREIGN KEY (tenant_id, iniciada_por)
    REFERENCES public.usuarios (tenant_id, id) ON DELETE SET NULL (iniciada_por)
);
-- Uma execução por vez por tenant.
CREATE UNIQUE INDEX uq_atendimento_bot_execucoes_executando
  ON modulo_atendimento.bot_execucoes_de_teste (tenant_id) WHERE situacao = 'executando';
CREATE INDEX idx_atendimento_bot_execucoes_recentes
  ON modulo_atendimento.bot_execucoes_de_teste (tenant_id, iniciada_em DESC);

CREATE TABLE modulo_atendimento.bot_publicacoes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  execucao_id UUID NOT NULL,
  total INTEGER NOT NULL,
  aprovados INTEGER NOT NULL,
  reprovados INTEGER NOT NULL,
  confirmou_reprovados BOOLEAN NOT NULL DEFAULT false,
  observacao VARCHAR(300),
  publicado_por UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  UNIQUE (tenant_id, id),
  CONSTRAINT chk_atendimento_bot_publicacoes_totais
    CHECK (total >= 0 AND aprovados >= 0 AND reprovados >= 0),
  -- Reprovado só publica com a confirmação explícita registrada.
  CONSTRAINT chk_atendimento_bot_publicacoes_confirmacao
    CHECK (reprovados = 0 OR confirmou_reprovados),
  CONSTRAINT fk_atendimento_bot_publicacoes_execucao FOREIGN KEY (tenant_id, execucao_id)
    REFERENCES modulo_atendimento.bot_execucoes_de_teste (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_atendimento_bot_publicacoes_publicado_por FOREIGN KEY (tenant_id, publicado_por)
    REFERENCES public.usuarios (tenant_id, id) ON DELETE SET NULL (publicado_por)
);
CREATE INDEX idx_atendimento_bot_publicacoes_recentes
  ON modulo_atendimento.bot_publicacoes (tenant_id, created_at DESC);

-- RLS e GRANT.
ALTER TABLE modulo_atendimento.bot_casos_de_teste ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_atendimento.bot_casos_de_teste
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON modulo_atendimento.bot_casos_de_teste TO app_tenant;

ALTER TABLE modulo_atendimento.bot_execucoes_de_teste ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_atendimento.bot_execucoes_de_teste
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
REVOKE DELETE ON modulo_atendimento.bot_execucoes_de_teste FROM app_tenant;
GRANT SELECT, INSERT, UPDATE ON modulo_atendimento.bot_execucoes_de_teste TO app_tenant;

ALTER TABLE modulo_atendimento.bot_publicacoes ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_atendimento.bot_publicacoes
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
REVOKE UPDATE, DELETE ON modulo_atendimento.bot_publicacoes FROM app_tenant;
GRANT SELECT, INSERT ON modulo_atendimento.bot_publicacoes TO app_tenant;
