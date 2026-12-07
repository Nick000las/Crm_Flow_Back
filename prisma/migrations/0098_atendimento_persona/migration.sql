-- S1-G04 (docs/bot/contratos.md, C11; RESP-01/02): tom e persona do assistente.
--
-- Decisões:
--   * A 0092 guarda só a chave ligado/desligado do bot; não tem onde guardar nome e tom,
--     por isso a tabela é nova (a reserva 0098 do contrato).
--   * Uma linha por tenant, com a PK em `tenant_id`. Sem linha = persona padrão
--     ("Assistente", tom neutro), lida na aplicação.
--   * `nome_assistente` é o nome na conversa (1 a 40 caracteres); o autor no CRM segue fixo.
--   * `tom` tem os valores fechados do C11: formal, neutro e descontraido.
--   * `atualizado_por` é do mesmo tenant (FK composta), e a FK zera se o usuário sair.

CREATE TABLE modulo_atendimento.persona (
  tenant_id UUID PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  nome_assistente VARCHAR(40) NOT NULL DEFAULT 'Assistente',
  tom VARCHAR(20) NOT NULL DEFAULT 'neutro',
  atualizado_em TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  atualizado_por UUID,

  CONSTRAINT chk_atendimento_persona_nome CHECK (length(btrim(nome_assistente)) BETWEEN 1 AND 40),
  CONSTRAINT chk_atendimento_persona_tom CHECK (tom IN ('formal', 'neutro', 'descontraido')),
  CONSTRAINT fk_atendimento_persona_usuario FOREIGN KEY (tenant_id, atualizado_por)
    REFERENCES public.usuarios (tenant_id, id) ON DELETE SET NULL (atualizado_por)
);

-- RLS e GRANT.
ALTER TABLE modulo_atendimento.persona ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_atendimento.persona
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON modulo_atendimento.persona TO app_tenant;
