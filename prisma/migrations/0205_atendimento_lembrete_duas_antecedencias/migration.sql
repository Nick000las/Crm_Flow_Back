-- S3-A04 (AG-04): o dono pode ligar as duas antecedências do lembrete (24 h e 2 h).
--
-- Só alarga duas listas fechadas da 0171; nenhum dado muda e quem já configurou `24h`, `2h` ou
-- `desligado` continua igual:
--   * `lembretes_config.lembrete_antecedencia` passa a aceitar `24h_2h`;
--   * `lembretes_enviados.tipo` passa a aceitar `lembrete_2h`, o segundo lembrete quando as duas
--     estão ligadas. Com tipo próprio, a chave única (reserva, tipo, horário) dá a cada um a sua
--     idempotência. Com `2h` sozinho, o tipo continua `lembrete`, como antes.

ALTER TABLE modulo_atendimento.lembretes_config
  DROP CONSTRAINT chk_atendimento_lembretes_config_antecedencia,
  ADD CONSTRAINT chk_atendimento_lembretes_config_antecedencia CHECK (
    lembrete_antecedencia IN ('24h', '2h', '24h_2h', 'desligado')
  );

ALTER TABLE modulo_atendimento.lembretes_enviados
  DROP CONSTRAINT chk_atendimento_lembretes_tipo,
  ADD CONSTRAINT chk_atendimento_lembretes_tipo CHECK (
    tipo IN ('confirmacao', 'lembrete', 'lembrete_2h', 'anamnese')
  );
