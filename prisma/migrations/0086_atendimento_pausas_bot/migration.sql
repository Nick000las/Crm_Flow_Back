-- S1-C11 (docs/bot/sprint-1.md, SEG-15): limite anti-loop do bot. Quando o bot
-- responde demais numa conversa, ou o outro lado ecoa as respostas do bot ou
-- repete a mesma mensagem (outro bot, resposta automática), o bot é pausado na
-- conversa e chama um humano (transbordo).
--
-- Decisões:
--   * Uma linha por pausa. A pausa ativa é a que não foi retomada
--     (`retomada_em IS NULL`); só pode haver uma ativa por conversa (índice
--     único parcial), então gravar a pausa duas vezes não duplica.
--   * `motivo` é código fixo: `limite_de_respostas`, `eco` ou `repeticao`.
--     Nunca texto da conversa.
--   * `mensagem_id` é a mensagem recebida que disparou a pausa; se ela sumir, a
--     pausa fica (`SET NULL` só na coluna).
--   * Retomar é do Bloco D (S1-D07, devolver ao bot): grava `retomada_em` e quem
--     retomou (`retomada_por`, FK composta para `usuarios`, `SET NULL` se o
--     usuário sair). O histórico das pausas fica.
--   * A conversa apagada (retenção) leva as pausas (`CASCADE`).

CREATE TABLE modulo_atendimento.pausas_bot (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  conversa_id UUID NOT NULL,
  mensagem_id UUID,
  motivo VARCHAR NOT NULL,
  pausada_em TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  retomada_em TIMESTAMP,
  retomada_por UUID,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,

  UNIQUE (tenant_id, id),
  CONSTRAINT chk_atendimento_pausas_bot_motivo
    CHECK (motivo IN ('limite_de_respostas', 'eco', 'repeticao')),
  CONSTRAINT chk_atendimento_pausas_bot_retomada
    CHECK (retomada_por IS NULL OR retomada_em IS NOT NULL),
  CONSTRAINT fk_atendimento_pausas_bot_conversa FOREIGN KEY (tenant_id, conversa_id)
    REFERENCES modulo_atendimento.conversas (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_atendimento_pausas_bot_mensagem FOREIGN KEY (tenant_id, mensagem_id)
    REFERENCES modulo_atendimento.mensagens (tenant_id, id) ON DELETE SET NULL (mensagem_id),
  CONSTRAINT fk_atendimento_pausas_bot_retomada_por FOREIGN KEY (tenant_id, retomada_por)
    REFERENCES public.usuarios (tenant_id, id) ON DELETE SET NULL (retomada_por)
);
-- Uma pausa ativa por conversa (e a consulta "a conversa está pausada?").
CREATE UNIQUE INDEX uq_atendimento_pausas_bot_ativa ON modulo_atendimento.pausas_bot
  (tenant_id, conversa_id) WHERE retomada_em IS NULL;

CREATE TRIGGER trg_atendimento_pausas_bot_updated_at BEFORE UPDATE ON modulo_atendimento.pausas_bot
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

-- RLS e GRANT.
ALTER TABLE modulo_atendimento.pausas_bot ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_atendimento.pausas_bot
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON modulo_atendimento.pausas_bot TO app_tenant;
