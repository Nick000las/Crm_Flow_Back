-- S2-B06 (C14 v1.3, docs/produto/agenda.md): o cliente confirmou a presença pelo botão do lembrete.
--
-- Decisões:
--   * `confirmada_pelo_cliente_em` é SÓ um carimbo: não muda `estado` (a reserva já está
--     `confirmada` pela equipe ou pelo "sim" do bot) e não mexe na etapa do negócio nem no estado do
--     bot (decisão 7). Remarcar zera o carimbo (a presença confirmada era para o horário antigo).
--   * O índice atende a varredura do worker de lembretes: reservas CONFIRMADAS que começam numa
--     janela curta, de todos os tenants (cliente administrativo), sem varrer a tabela. O índice
--     parcial só carrega as confirmadas.

ALTER TABLE modulo_agenda.reserva
  ADD COLUMN confirmada_pelo_cliente_em TIMESTAMPTZ;

CREATE INDEX idx_agenda_reserva_confirmada_por_inicio
  ON modulo_agenda.reserva (inicio, tenant_id)
  WHERE estado = 'confirmada';
