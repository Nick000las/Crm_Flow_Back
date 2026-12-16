-- S2-G09 (RESP-15): o "ainda está aí?" do bot usa a marca contra repetição dos textos
-- automáticos (`avisos_automaticos`, 0085).
--
-- Decisões:
--   * Novo tipo `ainda_esta_ai`. Como o `inatividade`, não nasce de uma rodada (é o job do
--     worker), mas leva a rodada que entregou a última resposta quando há uma (a auditoria dela,
--     `rodadas_bot.fontes.aindaEstaAi`, aponta para a marca). A rodada continua opcional nele.
--   * Um por silêncio: índice único parcial (tenant, conversa, chave = a última mensagem antes do
--     silêncio), como o do `inatividade`. "Um por conversa em 24 h" é conferido na reserva, sob a
--     trava da conversa. O `UNIQUE (tenant_id, rodada_id, tipo)` da 0085 também vale: um por
--     rodada.
--   * A configuração (liga/desliga, minutos e texto) é a chave `atendimento.bot.comportamento` da
--     configuração por tenant (S2-A18): nenhuma coluna nova. Só ids e códigos aqui, nunca texto.

ALTER TABLE modulo_atendimento.avisos_automaticos
  DROP CONSTRAINT chk_atendimento_avisos_automaticos_tipo,
  ADD CONSTRAINT chk_atendimento_avisos_automaticos_tipo
    CHECK (tipo IN ('boas_vindas', 'fora_do_horario', 'inatividade', 'ainda_esta_ai')),
  DROP CONSTRAINT chk_atendimento_avisos_automaticos_rodada,
  ADD CONSTRAINT chk_atendimento_avisos_automaticos_rodada
    CHECK (tipo IN ('inatividade', 'ainda_esta_ai') OR rodada_id IS NOT NULL);

CREATE UNIQUE INDEX uq_atendimento_avisos_automaticos_ainda_esta_ai
  ON modulo_atendimento.avisos_automaticos (tenant_id, conversa_id, chave)
  WHERE tipo = 'ainda_esta_ai';
