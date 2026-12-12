-- S2-B05 (C13 sobre o C14, docs/bot/contratos.md): o vínculo entre a reserva que o bot fez na
-- agenda e a conversa (e a rodada e a chamada de ferramenta) em que ela nasceu.
--
-- Por que existe: `confirmar_agendamento` só confirma a reserva pendente criada NAQUELA conversa,
-- numa rodada anterior à do "sim" do cliente. A agenda (C14) guarda só a pessoa (`pessoa_id`);
-- a saída da chamada na auditoria é saneada (texto mascarado, pode cortar) e não serve de chave.
--
-- Decisões:
--   * Uma linha por reserva (`UNIQUE (tenant_id, reserva_id)`): a mesma chamada repetida (job
--     repetido, idempotência do C14) não duplica o vínculo.
--   * `reserva_id` aponta para outro módulo (`modulo_agenda.reserva`): só o id, sem FK, como o
--     `pessoa_id` da reserva e o `lead_id` das conversas. Nenhum dado pessoal aqui.
--   * Append-only: o `app_tenant` só lê e insere. A conversa, a rodada ou a chamada apagadas
--     (retenção, exclusão do tenant) levam o vínculo (`CASCADE`).

CREATE TABLE modulo_atendimento.agendamentos_do_bot (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  conversa_id UUID NOT NULL,
  rodada_id UUID,
  chamada_id UUID NOT NULL,
  reserva_id UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  UNIQUE (tenant_id, id),
  CONSTRAINT uq_atendimento_agendamentos_do_bot_reserva UNIQUE (tenant_id, reserva_id),
  CONSTRAINT fk_atendimento_agendamentos_do_bot_conversa FOREIGN KEY (tenant_id, conversa_id)
    REFERENCES modulo_atendimento.conversas (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_atendimento_agendamentos_do_bot_rodada FOREIGN KEY (tenant_id, rodada_id)
    REFERENCES modulo_atendimento.rodadas_bot (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_atendimento_agendamentos_do_bot_chamada FOREIGN KEY (tenant_id, chamada_id)
    REFERENCES modulo_atendimento.ferramentas_chamadas (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX idx_atendimento_agendamentos_do_bot_conversa
  ON modulo_atendimento.agendamentos_do_bot (tenant_id, conversa_id, created_at DESC);

ALTER TABLE modulo_atendimento.agendamentos_do_bot ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_atendimento.agendamentos_do_bot
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
-- Os privilégios padrão (0004, 0006) dariam UPDATE e DELETE: o vínculo só nasce.
REVOKE UPDATE, DELETE ON modulo_atendimento.agendamentos_do_bot FROM app_tenant;
GRANT SELECT, INSERT ON modulo_atendimento.agendamentos_do_bot TO app_tenant;
