-- S1-D01-back (docs/bot/sprint-1.md, SOM-01 e SOM-02): rascunho do bot no
-- modo sombra (`shadow`). A resposta do bot fica pendente; uma pessoa da
-- equipe aprova, edita (e envia) ou assume. Nada do bot sai sem aprovação.
--
-- Decisões:
--   * Um rascunho por rodada (`UNIQUE (tenant_id, rodada_id)`, 0077). O texto
--     redigido continua só em `rodadas_bot.resposta` (não é copiado); aqui fica
--     só o texto editado por quem aprovou (`texto_editado`), que a
--     anonimização do titular apaga junto com a resposta da rodada.
--   * `estado`: `pendente` (aguarda alguém), `enviando` (alguém aprovou e o
--     envio está em curso: é a posse, só quem a tomou envia, então clique
--     duplo ou duas pessoas ao mesmo tempo mandam uma vez só), `aprovado`
--     (saiu como o bot redigiu), `editado` (saiu com o texto editado),
--     `assumido` (a pessoa descartou e vai responder ela mesma) e `obsoleto`
--     (o cliente escreveu de novo ou a equipe respondeu à mão antes da
--     aprovação; `motivo` diz qual).
--   * No máximo um `pendente` por conversa (índice único parcial): o rascunho
--     novo torna obsoleto o anterior.
--   * `decidido_por` é quem aprovou, editou ou assumiu (auditoria, S1-D09);
--     `mensagem_id` é a mensagem de saída que o envio gravou. Usuário ou
--     mensagem apagados zeram só a coluna (`SET NULL`); a conversa e a rodada
--     apagadas levam o rascunho (`CASCADE`).

CREATE TABLE modulo_atendimento.rascunhos_bot (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  conversa_id UUID NOT NULL,
  rodada_id UUID NOT NULL,
  estado VARCHAR NOT NULL DEFAULT 'pendente',
  -- Texto enviado quando a pessoa editou; nulo = o texto da rodada.
  texto_editado TEXT,
  decidido_por UUID,
  decidido_em TIMESTAMP,
  mensagem_id UUID,
  -- Código fixo (obsoleto: `nova_mensagem`, `resposta_manual`, `substituido`).
  motivo VARCHAR,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,

  UNIQUE (tenant_id, id),
  CONSTRAINT uq_atendimento_rascunhos_bot_rodada UNIQUE (tenant_id, rodada_id),
  CONSTRAINT chk_atendimento_rascunhos_bot_estado
    CHECK (estado IN ('pendente', 'enviando', 'aprovado', 'editado', 'assumido', 'obsoleto')),
  CONSTRAINT chk_atendimento_rascunhos_bot_texto
    CHECK (texto_editado IS NULL OR char_length(texto_editado) BETWEEN 1 AND 4096),
  CONSTRAINT fk_atendimento_rascunhos_bot_conversa FOREIGN KEY (tenant_id, conversa_id)
    REFERENCES modulo_atendimento.conversas (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_atendimento_rascunhos_bot_rodada FOREIGN KEY (tenant_id, rodada_id)
    REFERENCES modulo_atendimento.rodadas_bot (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_atendimento_rascunhos_bot_decidido_por FOREIGN KEY (tenant_id, decidido_por)
    REFERENCES public.usuarios (tenant_id, id) ON DELETE SET NULL (decidido_por),
  CONSTRAINT fk_atendimento_rascunhos_bot_mensagem FOREIGN KEY (tenant_id, mensagem_id)
    REFERENCES modulo_atendimento.mensagens (tenant_id, id) ON DELETE SET NULL (mensagem_id)
);
CREATE UNIQUE INDEX uq_atendimento_rascunhos_bot_pendente ON modulo_atendimento.rascunhos_bot
  (tenant_id, conversa_id) WHERE estado = 'pendente';
CREATE INDEX idx_atendimento_rascunhos_bot_conversa ON modulo_atendimento.rascunhos_bot
  (tenant_id, conversa_id, created_at DESC);

CREATE TRIGGER trg_atendimento_rascunhos_bot_updated_at BEFORE UPDATE ON modulo_atendimento.rascunhos_bot
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

-- RLS e GRANT.
ALTER TABLE modulo_atendimento.rascunhos_bot ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_atendimento.rascunhos_bot
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON modulo_atendimento.rascunhos_bot TO app_tenant;
