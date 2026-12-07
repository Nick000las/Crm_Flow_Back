-- S1-E03 (docs/bot/sprint-1.md, INB-08): atribuir e transferir conversa, com histórico.
--
-- Decisões:
--   * O dono da conversa continua em `conversas.usuario_atribuido_id` (0070). Esta
--     tabela só guarda o HISTÓRICO: cada atribuição e transferência vira uma linha
--     (quem fez, de quem, para quem, nota opcional). Só se insere; nada é editado.
--   * `tipo`: `atribuicao` (pegar para si ou o DONO atribuir) e `transferencia`
--     (passar a conversa, com nota opcional de até 500 caracteres).
--   * Os usuários são FK composta `(tenant_id, id)` com `ON DELETE SET NULL` da
--     coluna: o evento fica quando o usuário sai, só sem o nome.
--   * A conversa apagada leva o histórico (`ON DELETE CASCADE`).
--   * Índice pela conversa em ordem de acontecimento, que é como a tela lê.

CREATE TABLE modulo_atendimento.conversa_eventos (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  conversa_id UUID NOT NULL,
  tipo VARCHAR NOT NULL,
  autor_id UUID,
  de_usuario_id UUID,
  para_usuario_id UUID,
  nota VARCHAR(500),
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  UNIQUE (tenant_id, id),
  CONSTRAINT chk_atendimento_conversa_eventos_tipo CHECK (tipo IN ('atribuicao', 'transferencia')),
  CONSTRAINT fk_atendimento_conversa_eventos_conversa FOREIGN KEY (tenant_id, conversa_id)
    REFERENCES modulo_atendimento.conversas (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_atendimento_conversa_eventos_autor FOREIGN KEY (tenant_id, autor_id)
    REFERENCES public.usuarios (tenant_id, id) ON DELETE SET NULL (autor_id),
  CONSTRAINT fk_atendimento_conversa_eventos_de FOREIGN KEY (tenant_id, de_usuario_id)
    REFERENCES public.usuarios (tenant_id, id) ON DELETE SET NULL (de_usuario_id),
  CONSTRAINT fk_atendimento_conversa_eventos_para FOREIGN KEY (tenant_id, para_usuario_id)
    REFERENCES public.usuarios (tenant_id, id) ON DELETE SET NULL (para_usuario_id)
);
CREATE INDEX idx_atendimento_conversa_eventos_conversa ON modulo_atendimento.conversa_eventos
  (tenant_id, conversa_id, created_at, id);

-- RLS e GRANT.
ALTER TABLE modulo_atendimento.conversa_eventos ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_atendimento.conversa_eventos
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON modulo_atendimento.conversa_eventos TO app_tenant;
