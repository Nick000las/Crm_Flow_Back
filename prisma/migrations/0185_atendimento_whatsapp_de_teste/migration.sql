-- S2-A17 (testar no próprio WhatsApp): o dono cadastra o número do WhatsApp dele; as mensagens que
-- chegam desse número são respondidas pelo bot como as de qualquer cliente, mas NÃO criam pessoa
-- nem negócio no CRM (a conversa fica sem pessoa ligada), e as respostas do bot aparecem na tela
-- dos testes para o 👍/👎.
--
-- Decisões:
--   * Um número de teste por empresa (`PRIMARY KEY (tenant_id)`): trocar o número é um UPDATE;
--     remover é um DELETE. Só dígitos com DDI 55 (celular de 13 ou fixo de 12 dígitos).
--   * A conversa de teste não ganha coluna nova: é a do contato do canal cujo identificador é o
--     número cadastrado (o service confere também a variante com e sem o 9º dígito).
--   * A avaliação 👍/👎 ganha a origem `whatsapp` e, opcional, a `mensagem_id` da resposta
--     avaliada (a tela mostra a nota já dada). A mensagem apagada (retenção) zera a referência.
--   * RLS por `tenant_id` com WITH CHECK; FKs compostas com `tenant_id` (cobertura de FK).

CREATE TABLE modulo_atendimento.bot_whatsapp_de_teste (
  tenant_id UUID PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  numero VARCHAR(13) NOT NULL,
  cadastrado_por UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT chk_atendimento_bot_whatsapp_de_teste_numero CHECK (numero ~ '^55[0-9]{10,11}$'),
  CONSTRAINT fk_atendimento_bot_whatsapp_de_teste_por FOREIGN KEY (tenant_id, cadastrado_por)
    REFERENCES public.usuarios (tenant_id, id) ON DELETE SET NULL (cadastrado_por)
);

ALTER TABLE modulo_atendimento.bot_whatsapp_de_teste ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_atendimento.bot_whatsapp_de_teste
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON modulo_atendimento.bot_whatsapp_de_teste TO app_tenant;

-- Avaliação: origem `whatsapp` e a mensagem avaliada.
ALTER TABLE modulo_atendimento.bot_avaliacoes_de_resposta
  ADD COLUMN mensagem_id UUID;
ALTER TABLE modulo_atendimento.bot_avaliacoes_de_resposta
  DROP CONSTRAINT chk_atendimento_bot_avaliacoes_origem;
ALTER TABLE modulo_atendimento.bot_avaliacoes_de_resposta
  ADD CONSTRAINT chk_atendimento_bot_avaliacoes_origem
    CHECK (origem IN ('simulador', 'caso', 'whatsapp'));
-- Só o WhatsApp de teste aponta para uma mensagem; o caso é o que já tem execução e referência.
ALTER TABLE modulo_atendimento.bot_avaliacoes_de_resposta
  DROP CONSTRAINT chk_atendimento_bot_avaliacoes_origem_caso;
ALTER TABLE modulo_atendimento.bot_avaliacoes_de_resposta
  ADD CONSTRAINT chk_atendimento_bot_avaliacoes_origem_caso CHECK (
    (origem = 'caso' OR (caso_referencia IS NULL AND execucao_id IS NULL))
    AND (origem = 'whatsapp' OR mensagem_id IS NULL)
  );
ALTER TABLE modulo_atendimento.bot_avaliacoes_de_resposta
  ADD CONSTRAINT fk_atendimento_bot_avaliacoes_mensagem FOREIGN KEY (tenant_id, mensagem_id)
    REFERENCES modulo_atendimento.mensagens (tenant_id, id) ON DELETE SET NULL (mensagem_id);
CREATE INDEX idx_atendimento_bot_avaliacoes_mensagem
  ON modulo_atendimento.bot_avaliacoes_de_resposta (tenant_id, mensagem_id)
  WHERE mensagem_id IS NOT NULL;
