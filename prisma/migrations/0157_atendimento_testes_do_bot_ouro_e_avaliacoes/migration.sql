-- S2-AJ11 (casos de ouro de regressão) e S2-A17 (👍/👎 por resposta do bot).
--
-- Decisões:
--   * Os casos de ouro vivem no CÓDIGO (`testes-do-bot/casos-de-ouro.js`), não aqui. Esta tabela
--     guarda só o que o TENANT muda: um caso de ouro desligado para o tenant (`ativo = false`).
--     Sem linha = ligado. Não há DELETE para o `app_tenant`: religar é um UPDATE.
--   * `bot_avaliacoes_de_resposta`: o dono marca cada resposta do bot como boa ou ruim, com um
--     comentário curto e opcional (saneado no service, até 200 caracteres). Guarda só o trecho da
--     resposta (até 500 caracteres), nunca a conversa inteira. Origem `simulador` ou `caso` (um
--     resultado dos casos); na origem `caso` a referência do caso (id do caso ou `ouro-N`).
--   * O limite de resultados por execução sobe de 100 para 200: são até 100 casos do tenant mais os
--     casos de ouro (hoje 6). O limite de 100 CASOS do tenant continua sendo do service.
--   * RLS por `tenant_id` com WITH CHECK; FKs compostas com `tenant_id` (cobertura de FK).

-- Casos de ouro desligados ou religados por tenant.
CREATE TABLE modulo_atendimento.bot_casos_de_ouro_do_tenant (
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  caso_id VARCHAR(40) NOT NULL,
  ativo BOOLEAN NOT NULL,
  atualizado_por UUID,
  atualizado_em TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  PRIMARY KEY (tenant_id, caso_id),
  CONSTRAINT chk_atendimento_bot_ouro_caso_id CHECK (caso_id LIKE 'ouro-%'),
  CONSTRAINT fk_atendimento_bot_ouro_atualizado_por FOREIGN KEY (tenant_id, atualizado_por)
    REFERENCES public.usuarios (tenant_id, id) ON DELETE SET NULL (atualizado_por)
);

-- Avaliação por resposta (👍/👎) do dono.
CREATE TABLE modulo_atendimento.bot_avaliacoes_de_resposta (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  origem VARCHAR(20) NOT NULL,
  avaliacao VARCHAR(10) NOT NULL,
  comentario VARCHAR(200),
  trecho_da_resposta VARCHAR(500) NOT NULL,
  caso_referencia VARCHAR(40),
  execucao_id UUID,
  avaliado_por UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  UNIQUE (tenant_id, id),
  CONSTRAINT chk_atendimento_bot_avaliacoes_origem CHECK (origem IN ('simulador', 'caso')),
  CONSTRAINT chk_atendimento_bot_avaliacoes_avaliacao CHECK (avaliacao IN ('boa', 'ruim')),
  CONSTRAINT chk_atendimento_bot_avaliacoes_trecho
    CHECK (char_length(btrim(trecho_da_resposta)) BETWEEN 1 AND 500),
  CONSTRAINT chk_atendimento_bot_avaliacoes_origem_caso
    CHECK (origem = 'caso' OR (caso_referencia IS NULL AND execucao_id IS NULL)),
  CONSTRAINT fk_atendimento_bot_avaliacoes_execucao FOREIGN KEY (tenant_id, execucao_id)
    REFERENCES modulo_atendimento.bot_execucoes_de_teste (tenant_id, id) ON DELETE SET NULL (execucao_id),
  CONSTRAINT fk_atendimento_bot_avaliacoes_avaliado_por FOREIGN KEY (tenant_id, avaliado_por)
    REFERENCES public.usuarios (tenant_id, id) ON DELETE SET NULL (avaliado_por)
);
CREATE INDEX idx_atendimento_bot_avaliacoes_recentes
  ON modulo_atendimento.bot_avaliacoes_de_resposta (tenant_id, created_at DESC);

-- Limite de resultados por execução: até 100 casos do tenant mais os casos de ouro.
ALTER TABLE modulo_atendimento.bot_execucoes_de_teste
  DROP CONSTRAINT chk_atendimento_bot_execucoes_resultados;
ALTER TABLE modulo_atendimento.bot_execucoes_de_teste
  ADD CONSTRAINT chk_atendimento_bot_execucoes_resultados
    CHECK (jsonb_typeof(resultados) = 'array' AND jsonb_array_length(resultados) <= 200);

-- RLS e GRANT.
ALTER TABLE modulo_atendimento.bot_casos_de_ouro_do_tenant ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_atendimento.bot_casos_de_ouro_do_tenant
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
REVOKE DELETE ON modulo_atendimento.bot_casos_de_ouro_do_tenant FROM app_tenant;
GRANT SELECT, INSERT, UPDATE ON modulo_atendimento.bot_casos_de_ouro_do_tenant TO app_tenant;

ALTER TABLE modulo_atendimento.bot_avaliacoes_de_resposta ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_atendimento.bot_avaliacoes_de_resposta
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
REVOKE UPDATE, DELETE ON modulo_atendimento.bot_avaliacoes_de_resposta FROM app_tenant;
GRANT SELECT, INSERT ON modulo_atendimento.bot_avaliacoes_de_resposta TO app_tenant;
