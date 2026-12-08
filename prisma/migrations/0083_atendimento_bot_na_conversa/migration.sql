-- S1-D07 (docs/bot/sprint-1.md, TRA-06, TRA-07 e TRA-13): devolver a conversa
-- ao bot, bot calado com humano na conversa e pausar o bot na conversa.
--
-- Decisões:
--   * Devolver ao bot é um corte no tempo: `bot_devolvido_em` (e quem
--     devolveu). O "humano na conversa" (TRA-07) só conta o que veio depois do
--     corte: saída humana (manual, ou template enviado por uma pessoa) e
--     transbordo da rodada. Devolver também zera `aguardando_humano_desde`
--     (0082) e encerra a pausa do anti-loop (0086, `retomarBotPausadoPorLoop`).
--   * Pausar o bot (TRA-13) usa o modo `desativado` da conversa (0070) com
--     prazo: `bot_pausado_ate`, quem pausou e o modo de antes
--     (`modo_ia_antes_da_pausa`), que volta quando o prazo vence ou quando
--     alguém devolve a conversa ao bot. Os três andam juntos (CHECK).
--   * Sem tabela nova: o estado é da conversa. RLS e GRANT da `conversas`
--     (0070) já cobrem as colunas.
--   * Os usuários são FK composta `(tenant_id, id)` com `ON DELETE SET NULL`
--     só da coluna: a marca fica quando o usuário sai, sem o nome.

ALTER TABLE modulo_atendimento.conversas
  ADD COLUMN bot_devolvido_em TIMESTAMP,
  ADD COLUMN bot_devolvido_por UUID,
  ADD COLUMN bot_pausado_ate TIMESTAMP,
  ADD COLUMN bot_pausado_por UUID,
  ADD COLUMN modo_ia_antes_da_pausa VARCHAR,
  ADD CONSTRAINT chk_atendimento_conversas_modo_antes_da_pausa
    CHECK (modo_ia_antes_da_pausa IS NULL OR modo_ia_antes_da_pausa IN ('shadow', 'autopilot')),
  ADD CONSTRAINT chk_atendimento_conversas_pausa_do_bot
    CHECK (
      (bot_pausado_ate IS NULL AND modo_ia_antes_da_pausa IS NULL AND bot_pausado_por IS NULL)
      OR (bot_pausado_ate IS NOT NULL AND modo_ia_antes_da_pausa IS NOT NULL AND modo_ia = 'desativado')
    ),
  ADD CONSTRAINT chk_atendimento_conversas_devolvido_por
    CHECK (bot_devolvido_por IS NULL OR bot_devolvido_em IS NOT NULL),
  ADD CONSTRAINT fk_atendimento_conversas_bot_devolvido_por FOREIGN KEY (tenant_id, bot_devolvido_por)
    REFERENCES public.usuarios (tenant_id, id) ON DELETE SET NULL (bot_devolvido_por),
  ADD CONSTRAINT fk_atendimento_conversas_bot_pausado_por FOREIGN KEY (tenant_id, bot_pausado_por)
    REFERENCES public.usuarios (tenant_id, id) ON DELETE SET NULL (bot_pausado_por);

-- Pausas com prazo (a retomada lê as vencidas).
CREATE INDEX idx_atendimento_conversas_bot_pausado ON modulo_atendimento.conversas
  (tenant_id, bot_pausado_ate) WHERE bot_pausado_ate IS NOT NULL;
