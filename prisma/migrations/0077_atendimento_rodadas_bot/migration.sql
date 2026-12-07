-- S1-C01 (docs/bot/sprint-1.md): orquestrador da resposta do bot. Uma rodada
-- por mensagem recebida, registrada e auditável.
--
-- Decisões:
--   * A chave da rodada é a mensagem recebida: `UNIQUE (tenant_id,
--     mensagem_id)`. Reprocessar o mesmo job não abre outra rodada e não manda
--     duas respostas (idempotência no banco, não só no `jobId` da fila).
--   * `estado`: `processando` (alguém detém a rodada; `tentativa_em` é a
--     posse, que vence depois de um prazo para outra execução retomar),
--     `enviando` (a resposta foi entregue ao envio: nunca repete, mesmo se o
--     processo cair), `concluida` e `falhou`. `tentativas` é o número da posse:
--     toda gravação confere o número, então quem perdeu a posse não grava.
--   * `decisao` vem do modelo (JSON validado): `responder`, `perguntar` ou
--     `transbordar`. Resposta inválida, IA indisponível ou barrada viram
--     `transbordar` com `motivo` (código fixo, nunca texto do modelo).
--   * `entrega`: `envio` (autopilot, pela fila de envio), `rascunho` (modo
--     `shadow`, para a aprovação do Bloco D, S1-D01) ou `nenhuma` (transbordo).
--   * `resposta` guarda o texto que o bot redigiu (o rascunho do modo sombra e
--     a auditoria do S1-D09). É dado da conversa: a anonimização do titular a
--     apaga e a retenção leva junto com a conversa (`CASCADE`). Prompt nunca é
--     gravado; `contexto_versao` é a versão da base (C11) usada na rodada.
--   * `resposta_mensagem_id` aponta a mensagem de saída criada pelo envio; se
--     ela sumir, a rodada fica (`SET NULL` só na coluna).
--   * Uso e custo de IA ficam em `uso_ia` (C6); aqui só o modelo e o custo da
--     rodada, para a auditoria.

CREATE TABLE modulo_atendimento.rodadas_bot (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  conversa_id UUID NOT NULL,
  -- A mensagem recebida que abriu a rodada (chave da idempotência).
  mensagem_id UUID NOT NULL,
  estado VARCHAR NOT NULL DEFAULT 'processando',
  tentativas INTEGER NOT NULL DEFAULT 1,
  tentativa_em TIMESTAMP,
  -- `conversas.modo_ia` lido na rodada.
  modo_ia VARCHAR,
  decisao VARCHAR,
  motivo VARCHAR,
  entrega VARCHAR,
  resposta TEXT,
  resposta_mensagem_id UUID,
  contexto_versao VARCHAR,
  modelo VARCHAR,
  custo_centavos NUMERIC(14, 4),
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,

  UNIQUE (tenant_id, id),
  CONSTRAINT uq_atendimento_rodadas_bot_mensagem UNIQUE (tenant_id, mensagem_id),
  CONSTRAINT chk_atendimento_rodadas_bot_estado
    CHECK (estado IN ('processando', 'enviando', 'concluida', 'falhou')),
  CONSTRAINT chk_atendimento_rodadas_bot_tentativas CHECK (tentativas >= 1),
  CONSTRAINT chk_atendimento_rodadas_bot_modo_ia
    CHECK (modo_ia IS NULL OR modo_ia IN ('shadow', 'autopilot', 'desativado')),
  CONSTRAINT chk_atendimento_rodadas_bot_decisao
    CHECK (decisao IS NULL OR decisao IN ('responder', 'perguntar', 'transbordar')),
  CONSTRAINT chk_atendimento_rodadas_bot_entrega
    CHECK (entrega IS NULL OR entrega IN ('envio', 'rascunho', 'nenhuma')),
  CONSTRAINT chk_atendimento_rodadas_bot_decidida
    CHECK (estado = 'processando' OR decisao IS NOT NULL OR estado = 'falhou'),
  CONSTRAINT chk_atendimento_rodadas_bot_custo CHECK (custo_centavos IS NULL OR custo_centavos >= 0),
  CONSTRAINT fk_atendimento_rodadas_bot_conversa FOREIGN KEY (tenant_id, conversa_id)
    REFERENCES modulo_atendimento.conversas (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_atendimento_rodadas_bot_mensagem FOREIGN KEY (tenant_id, mensagem_id)
    REFERENCES modulo_atendimento.mensagens (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_atendimento_rodadas_bot_resposta FOREIGN KEY (tenant_id, resposta_mensagem_id)
    REFERENCES modulo_atendimento.mensagens (tenant_id, id) ON DELETE SET NULL (resposta_mensagem_id)
);
-- A última rodada da conversa (o bot fica calado depois de um transbordo).
CREATE INDEX idx_atendimento_rodadas_bot_conversa ON modulo_atendimento.rodadas_bot
  (tenant_id, conversa_id, created_at DESC);
CREATE INDEX idx_atendimento_rodadas_bot_resposta ON modulo_atendimento.rodadas_bot
  (tenant_id, resposta_mensagem_id) WHERE resposta_mensagem_id IS NOT NULL;

CREATE TRIGGER trg_atendimento_rodadas_bot_updated_at BEFORE UPDATE ON modulo_atendimento.rodadas_bot
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

-- RLS e GRANT.
ALTER TABLE modulo_atendimento.rodadas_bot ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_atendimento.rodadas_bot
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON modulo_atendimento.rodadas_bot TO app_tenant;
