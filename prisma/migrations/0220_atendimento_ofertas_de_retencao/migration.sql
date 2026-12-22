-- S3-F05 (VEN-12, D3-11): roteiro de retenção no cancelamento de uma reserva.
--
-- Só cria uma tabela; nada do que existe muda.
--
--   * `ofertas_de_retencao`: em qual conversa o bot já ofereceu remarcar no lugar de cancelar, e
--     qual reserva. `UNIQUE (tenant_id, conversa_id, reserva_id)`: uma oferta por conversa e
--     reserva, nunca duas (duas rodadas ao mesmo tempo inclusive).
--   * `rodada_id`: a rodada da oferta. A mesma rodada repetida (job repetido) continua sendo o
--     primeiro pedido; qualquer outra é o cliente insistindo. Rodada apagada: fica nulo, a oferta
--     continua valendo.
--   * `reserva_id` aponta para outro módulo (`modulo_agenda.reserva`): só o id, sem FK, como em
--     `agendamentos_do_bot` (0153). Nenhum dado pessoal aqui.
--   * Append-only: o `app_tenant` só lê e insere. A conversa apagada leva a oferta (`CASCADE`).

CREATE TABLE modulo_atendimento.ofertas_de_retencao (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  conversa_id UUID NOT NULL,
  reserva_id UUID NOT NULL,
  rodada_id UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  UNIQUE (tenant_id, id),
  CONSTRAINT uq_atendimento_ofertas_de_retencao UNIQUE (tenant_id, conversa_id, reserva_id),
  CONSTRAINT fk_atendimento_ofertas_de_retencao_conversa FOREIGN KEY (tenant_id, conversa_id)
    REFERENCES modulo_atendimento.conversas (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_atendimento_ofertas_de_retencao_rodada FOREIGN KEY (tenant_id, rodada_id)
    REFERENCES modulo_atendimento.rodadas_bot (tenant_id, id) ON DELETE SET NULL (rodada_id)
);
CREATE INDEX idx_atendimento_ofertas_de_retencao_rodada
  ON modulo_atendimento.ofertas_de_retencao (tenant_id, rodada_id) WHERE rodada_id IS NOT NULL;

ALTER TABLE modulo_atendimento.ofertas_de_retencao ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_atendimento.ofertas_de_retencao
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
-- Os privilégios padrão (0004, 0006) dariam UPDATE e DELETE: a oferta só nasce.
REVOKE UPDATE, DELETE ON modulo_atendimento.ofertas_de_retencao FROM app_tenant;
GRANT SELECT, INSERT ON modulo_atendimento.ofertas_de_retencao TO app_tenant;
