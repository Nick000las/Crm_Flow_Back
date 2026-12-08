-- S1-D02 (docs/bot/sprint-1.md, SOM-07): prazo de aprovação do rascunho do modo
-- sombra e o que fazer se ninguém aprovar.
--
-- Decisões:
--   * `config_prazo_aprovacao`: uma linha por tenant. Sem linha, ou com
--     `prazo_minutos` nulo, não há prazo: o rascunho espera a pessoa. `acao`:
--     `segurar` (padrão), `enviar` ou `avisar` (mensagem fixa ao cliente).
--     Enviar e avisar exigem prazo. O prazo vale só para rascunho criado depois
--     da última gravação da configuração (ligar o envio automático nunca
--     dispara o que já estava parado).
--   * Estado novo `vencido` no rascunho (0080): o prazo passou, nada do texto do
--     bot saiu e ele continua esperando uma pessoa (aprovar, editar, assumir).
--     `pendente` e `vencido` são os estados em aberto: no máximo um por conversa.
--   * Enviado pelo prazo: `aprovado` com `motivo = 'prazo'` e sem `decidido_por`.
--   * `prazo_vencido_em` marca que o prazo já foi tratado (não se trata duas
--     vezes); `cliente_avisado_em` limita o aviso a um por conversa no período.

ALTER TABLE modulo_atendimento.rascunhos_bot
  ADD COLUMN prazo_vencido_em TIMESTAMP,
  ADD COLUMN cliente_avisado_em TIMESTAMP,
  DROP CONSTRAINT chk_atendimento_rascunhos_bot_estado,
  ADD CONSTRAINT chk_atendimento_rascunhos_bot_estado
    CHECK (estado IN ('pendente', 'enviando', 'aprovado', 'editado', 'assumido', 'obsoleto', 'vencido'));

DROP INDEX modulo_atendimento.uq_atendimento_rascunhos_bot_pendente;
CREATE UNIQUE INDEX uq_atendimento_rascunhos_bot_pendente ON modulo_atendimento.rascunhos_bot
  (tenant_id, conversa_id) WHERE estado IN ('pendente', 'vencido');
-- A varredura do prazo (pendentes do tenant por idade).
CREATE INDEX idx_atendimento_rascunhos_bot_prazo ON modulo_atendimento.rascunhos_bot
  (tenant_id, created_at) WHERE estado = 'pendente';

CREATE TABLE modulo_atendimento.config_prazo_aprovacao (
  tenant_id UUID PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  prazo_minutos INTEGER,
  acao VARCHAR NOT NULL DEFAULT 'segurar',
  -- `TIMESTAMP` como `rascunhos_bot.created_at`, com quem é comparado.
  atualizado_em TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  atualizado_por UUID,

  CONSTRAINT chk_atendimento_config_prazo_minutos
    CHECK (prazo_minutos IS NULL OR prazo_minutos BETWEEN 5 AND 1440),
  CONSTRAINT chk_atendimento_config_prazo_acao CHECK (acao IN ('segurar', 'enviar', 'avisar')),
  CONSTRAINT chk_atendimento_config_prazo_exigido
    CHECK (acao = 'segurar' OR prazo_minutos IS NOT NULL),
  CONSTRAINT fk_atendimento_config_prazo_usuario FOREIGN KEY (tenant_id, atualizado_por)
    REFERENCES public.usuarios (tenant_id, id) ON DELETE SET NULL (atualizado_por)
);

-- RLS e GRANT.
ALTER TABLE modulo_atendimento.config_prazo_aprovacao ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_atendimento.config_prazo_aprovacao
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON modulo_atendimento.config_prazo_aprovacao TO app_tenant;
