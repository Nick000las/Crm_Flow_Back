-- S2-D04 (C13 sobre o C3 v3, docs/bot/contratos.md): o vínculo entre o orçamento do CRM que o bot
-- montou ou enviou e a conversa (e a rodada, a chamada de ferramenta e, no envio, a mensagem) em
-- que isso aconteceu.
--
-- Por que existe:
--   * `montar_orcamento` atualiza só o rascunho que o PRÓPRIO bot montou NESTA conversa (nunca o
--     rascunho de uma pessoa da equipe nem o de outra conversa); o CRM guarda só o negócio.
--   * Idempotência por chamada: a mesma chamada repetida (job repetido, aprovação dupla) acha o
--     vínculo e devolve o mesmo orçamento, sem montar nem enviar duas vezes.
--   * A bolha do inbox mostra "Orçamento nº X enviado" pela mensagem do envio (`mensagem_id`).
--
-- Decisões:
--   * Uma linha por chamada (`UNIQUE (tenant_id, chamada_id)`); uma mensagem só tem um envio de
--     orçamento (índice único parcial em `mensagem_id`).
--   * `orcamento_id` aponta para outro módulo (`modulo_crm.crm_orcamento`): só o id, sem FK, como
--     o `reserva_id` da 0153. Guarda número e total (em centavos) do momento, nunca nome de item,
--     observação ou dado da pessoa.
--   * Append-only: o `app_tenant` só lê e insere. A conversa, a rodada, a chamada ou a mensagem
--     apagadas (retenção, exclusão do tenant) levam o vínculo (`CASCADE`).

CREATE TABLE modulo_atendimento.orcamentos_do_bot (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  conversa_id UUID NOT NULL,
  rodada_id UUID,
  chamada_id UUID NOT NULL,
  orcamento_id UUID NOT NULL,
  acao VARCHAR(10) NOT NULL,
  numero INTEGER NOT NULL,
  total_centavos BIGINT NOT NULL,
  mensagem_id UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  UNIQUE (tenant_id, id),
  CONSTRAINT uq_atendimento_orcamentos_do_bot_chamada UNIQUE (tenant_id, chamada_id),
  CONSTRAINT chk_atendimento_orcamentos_do_bot_acao CHECK (acao IN ('montado', 'enviado')),
  CONSTRAINT chk_atendimento_orcamentos_do_bot_numero CHECK (numero > 0),
  CONSTRAINT chk_atendimento_orcamentos_do_bot_total CHECK (total_centavos >= 0),
  -- Só o envio tem mensagem, e todo envio tem a sua.
  CONSTRAINT chk_atendimento_orcamentos_do_bot_mensagem CHECK (
    (acao = 'enviado') = (mensagem_id IS NOT NULL)
  ),
  CONSTRAINT fk_atendimento_orcamentos_do_bot_conversa FOREIGN KEY (tenant_id, conversa_id)
    REFERENCES modulo_atendimento.conversas (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_atendimento_orcamentos_do_bot_rodada FOREIGN KEY (tenant_id, rodada_id)
    REFERENCES modulo_atendimento.rodadas_bot (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_atendimento_orcamentos_do_bot_chamada FOREIGN KEY (tenant_id, chamada_id)
    REFERENCES modulo_atendimento.ferramentas_chamadas (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_atendimento_orcamentos_do_bot_mensagem FOREIGN KEY (tenant_id, mensagem_id)
    REFERENCES modulo_atendimento.mensagens (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX idx_atendimento_orcamentos_do_bot_conversa
  ON modulo_atendimento.orcamentos_do_bot (tenant_id, conversa_id, created_at DESC);
CREATE UNIQUE INDEX uq_atendimento_orcamentos_do_bot_mensagem
  ON modulo_atendimento.orcamentos_do_bot (tenant_id, mensagem_id)
  WHERE mensagem_id IS NOT NULL;

ALTER TABLE modulo_atendimento.orcamentos_do_bot ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_atendimento.orcamentos_do_bot
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
-- Os privilégios padrão (0004, 0006) dariam UPDATE e DELETE: o vínculo só nasce.
REVOKE UPDATE, DELETE ON modulo_atendimento.orcamentos_do_bot FROM app_tenant;
GRANT SELECT, INSERT ON modulo_atendimento.orcamentos_do_bot TO app_tenant;
