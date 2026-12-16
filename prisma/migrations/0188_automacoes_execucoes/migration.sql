-- S2-F01 (C15 v1, docs/bot/contratos.md): módulo `automacoes` (núcleo). Gatilhos por etapa do
-- funil: "quando o negócio entrar na etapa X, faça: criar tarefa, enviar template".
--
-- Decisões:
--   * A REGRA (gatilhos e ações) fica na configuração por tenant (S2-A18, chave
--     `automacoes.gatilhos`): versão, autor, data e restauração prontos, como o C15 v0. Aqui fica
--     só a EXECUÇÃO: o registro de cada ação de cada gatilho para cada evento do CRM (C1).
--   * `execucoes` é a trava de idempotência (teste 10): UMA linha por evento do C1, gatilho e
--     ação (`UNIQUE (tenant_id, evento_id, gatilho_id, acao_indice)`). O mesmo evento entregue de
--     novo (at-least-once) não dispara nada outra vez. A linha nasce `processando` ANTES da ação:
--     se o processo cair no meio, a ação não se repete (no máximo uma vez, nunca duas).
--   * É também a auditoria: quem disparou (o evento e o autor do movimento), o que a ação fez
--     (`resultado`: só ids), por que não fez (`motivo`: código) e quem aprovou ou descartou.
--     `acao` é a cópia da ação no momento do evento (título da tarefa, id do template): a
--     aprovação executa o que estava configurado quando o negócio entrou na etapa.
--   * Nada de dado pessoal: `pessoa_id` e `oportunidade_id` são referências soltas ao CRM (outro
--     módulo, como `conversas.lead_id`), sem FK. A anonimização da pessoa não precisa apagar nada.
--   * Estados: `processando`, `executada`, `pulada` (trava de segurança ou recusa do outro
--     módulo, com `motivo`), `falhou` (erro inesperado, com o código), `aguardando_aprovacao`
--     ("Pede minha aprovação"), `descartada` (o dono recusou ou a aprovação venceu).
--   * Índices para as travas: mensagens automáticas da pessoa nas últimas 24 h (limite diário),
--     execuções do mesmo gatilho no mesmo negócio (anti-laço) e do negócio na última hora
--     (cascata), e a fila de aprovação.

CREATE SCHEMA IF NOT EXISTS modulo_automacoes;
GRANT USAGE ON SCHEMA modulo_automacoes TO app_tenant;
ALTER DEFAULT PRIVILEGES FOR ROLE neondb_owner IN SCHEMA modulo_automacoes
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO app_tenant;

CREATE TABLE modulo_automacoes.execucoes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  evento_id VARCHAR(80) NOT NULL,
  gatilho_id UUID NOT NULL,
  acao_indice SMALLINT NOT NULL,
  acao_tipo VARCHAR(30) NOT NULL,
  acao JSONB NOT NULL DEFAULT '{}'::jsonb,
  pipeline_id UUID NOT NULL,
  etapa VARCHAR(120) NOT NULL,
  oportunidade_id UUID,
  pessoa_id UUID,
  autor_do_movimento_id UUID,
  estado VARCHAR(24) NOT NULL DEFAULT 'processando',
  motivo VARCHAR(60),
  resultado JSONB NOT NULL DEFAULT '{}'::jsonb,
  decidido_por_id UUID,
  decidido_em TIMESTAMPTZ,
  concluida_em TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  UNIQUE (tenant_id, id),
  CONSTRAINT uq_automacoes_execucoes_evento UNIQUE (tenant_id, evento_id, gatilho_id, acao_indice),
  CONSTRAINT chk_automacoes_execucoes_estado CHECK (
    estado IN (
      'processando', 'executada', 'pulada', 'falhou', 'aguardando_aprovacao', 'descartada'
    )
  ),
  CONSTRAINT chk_automacoes_execucoes_acao_tipo CHECK (
    acao_tipo IN ('criar_tarefa', 'enviar_template')
  ),
  CONSTRAINT chk_automacoes_execucoes_acao_indice CHECK (acao_indice BETWEEN 0 AND 20),
  CONSTRAINT chk_automacoes_execucoes_json CHECK (
    jsonb_typeof(acao) = 'object' AND jsonb_typeof(resultado) = 'object'
  ),
  CONSTRAINT fk_automacoes_execucoes_decidido_por FOREIGN KEY (tenant_id, decidido_por_id)
    REFERENCES public.usuarios (tenant_id, id) ON DELETE SET NULL (decidido_por_id)
);

ALTER TABLE modulo_automacoes.execucoes ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_automacoes.execucoes
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
-- Registro de auditoria: o app não apaga (some com o tenant, pelo CASCADE).
GRANT SELECT, INSERT, UPDATE ON modulo_automacoes.execucoes TO app_tenant;
REVOKE DELETE ON modulo_automacoes.execucoes FROM app_tenant;

CREATE INDEX idx_automacoes_execucoes_tenant_id
  ON modulo_automacoes.execucoes (tenant_id);
CREATE INDEX idx_automacoes_execucoes_lista
  ON modulo_automacoes.execucoes (tenant_id, created_at DESC, id);
CREATE INDEX idx_automacoes_execucoes_pipeline
  ON modulo_automacoes.execucoes (tenant_id, pipeline_id, created_at DESC);
CREATE INDEX idx_automacoes_execucoes_mensagens_da_pessoa
  ON modulo_automacoes.execucoes (tenant_id, pessoa_id, created_at)
  WHERE acao_tipo = 'enviar_template' AND estado IN ('processando', 'executada');
CREATE INDEX idx_automacoes_execucoes_negocio
  ON modulo_automacoes.execucoes (tenant_id, oportunidade_id, created_at)
  WHERE oportunidade_id IS NOT NULL;
CREATE INDEX idx_automacoes_execucoes_aguardando
  ON modulo_automacoes.execucoes (tenant_id, created_at)
  WHERE estado = 'aguardando_aprovacao';
