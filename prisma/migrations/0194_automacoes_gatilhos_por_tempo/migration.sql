-- S2-F02 e S2-F03 (C15 v2, docs/bot/contratos.md): gatilhos por TEMPO no módulo `automacoes`:
-- "ganho" (a ação sai X dias depois do ganho) e "sem resposta" (follow-up do lead que parou de
-- responder). Estende a 0188; nada de tabela nova.
--
-- Decisões:
--   * A regra continua na configuração por tenant (`automacoes.gatilhos`, esquema v2: `quando`,
--     `espera` e `maximoDeFollowUps` no gatilho). Aqui só o que a EXECUÇÃO precisa de novo.
--   * `agendada` (novo estado): o ganho já aconteceu, a ação espera `executar_em`. A linha nasce
--     no ganho (a trava única da 0188 já impede agendar o mesmo evento duas vezes) e o worker a
--     pega quando vence (`agendada` -> `processando`, atômico: dois workers não rodam a mesma).
--     Reabrir o negócio descarta as agendadas (`descartada`, motivo `reaberta`).
--   * `executar_em` também serve de "instante de verdade" das travas (limite diário por pessoa,
--     anti-laço, cascata) e do prazo de 72 h da aprovação: a ação conta a partir de quando
--     poderia rodar, não de quando foi agendada (um pós-venda de 30 dias não nasce vencido).
--   * `quando` guarda qual gatilho gerou a linha (a tela do histórico diz "ao ganhar", "sem
--     resposta há...") e `contexto` leva só ids do que o gatilho viu (conversa e última mensagem
--     do follow-up), para conferir antes de agir (o cliente respondeu no meio? a conversa andou?).
--   * Follow-up: o `evento_id` é `sr:<última mensagem da conversa>`. A mesma mensagem sem resposta
--     nunca gera duas rodadas; a próxima rodada só nasce quando houver outra mensagem nossa.
--     Índice para contar as rodadas da sequência (máximo de follow-ups por lead).

ALTER TABLE modulo_automacoes.execucoes
  ADD COLUMN quando VARCHAR(24) NOT NULL DEFAULT 'entrou_na_etapa',
  ADD COLUMN executar_em TIMESTAMPTZ,
  ADD COLUMN contexto JSONB NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE modulo_automacoes.execucoes
  DROP CONSTRAINT chk_automacoes_execucoes_estado,
  ADD CONSTRAINT chk_automacoes_execucoes_estado CHECK (
    estado IN (
      'processando', 'executada', 'pulada', 'falhou', 'aguardando_aprovacao', 'descartada',
      'agendada'
    )
  ),
  ADD CONSTRAINT chk_automacoes_execucoes_quando CHECK (
    quando IN ('entrou_na_etapa', 'ganho', 'sem_resposta')
  ),
  ADD CONSTRAINT chk_automacoes_execucoes_contexto_json CHECK (jsonb_typeof(contexto) = 'object'),
  ADD CONSTRAINT chk_automacoes_execucoes_agendada CHECK (
    estado <> 'agendada' OR executar_em IS NOT NULL
  );

CREATE INDEX idx_automacoes_execucoes_agendadas
  ON modulo_automacoes.execucoes (tenant_id, executar_em)
  WHERE estado = 'agendada';
CREATE INDEX idx_automacoes_execucoes_sequencia
  ON modulo_automacoes.execucoes (tenant_id, gatilho_id, pessoa_id, created_at)
  WHERE quando = 'sem_resposta';
