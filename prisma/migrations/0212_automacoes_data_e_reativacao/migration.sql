-- S3-D01 a S3-D03 (C15 v3, docs/bot/contratos.md): gatilhos por DATA de um campo do CRM
-- (`data_do_campo`) e reativação por dias sem interação (`sem_interacao`). Aditiva: só alarga o
-- CHECK de `quando` e cria dois índices parciais.
--
-- Decisões:
--   * Idempotência pela trava única da 0188, com `evento_id` próprio:
--     `dt:<pessoa>:<campo>:<AAAAMMDD>` (cabe em VARCHAR(80)) e `re:<última mensagem>`.
--   * `etapa` fica '' (vazia) quando o gatilho novo vale para o funil inteiro.
--   * Índice das pendentes por pessoa: a resposta do cliente descarta todas (agendadas e
--     aguardando aprovação) a cada varredura.
--   * Índice das reativações por pessoa: o intervalo mínimo entre duas.

ALTER TABLE modulo_automacoes.execucoes
  DROP CONSTRAINT chk_automacoes_execucoes_quando,
  ADD CONSTRAINT chk_automacoes_execucoes_quando CHECK (
    quando IN ('entrou_na_etapa', 'ganho', 'sem_resposta', 'data_do_campo', 'sem_interacao')
  );

CREATE INDEX idx_automacoes_execucoes_pendentes_da_pessoa
  ON modulo_automacoes.execucoes (tenant_id, pessoa_id, created_at)
  WHERE estado IN ('agendada', 'aguardando_aprovacao');
CREATE INDEX idx_automacoes_execucoes_reativacoes
  ON modulo_automacoes.execucoes (tenant_id, pessoa_id, created_at)
  WHERE quando = 'sem_interacao';
