-- S2-G08 (INB-08, INB-09, INB-10): nome do atendente na mensagem, bloqueio de contato e marca de
-- conteúdo ofensivo. Número 0200 reservado para esta entrega.
--
-- Decisões:
--   * Bloqueio é do CONTATO (`contatos_canal`, o número no canal), não do lead: o lead segue com o
--     opt-out de marketing que já existe (0028, `marketing_opt_out_at`). Bloqueado não dispara o
--     bot, nem automação, nem follow-up (tudo que envia sem ser a pessoa da equipe). A mensagem
--     recebida continua registrada. Desbloquear reverte. Quem e quando ficam na auditoria.
--   * Auditoria do bloqueio é APPEND-ONLY para o app: o role `app_tenant` só recebe SELECT e INSERT.
--   * Mensagem ofensiva é uma MARCA, nunca apaga nada: só mensagem recebida (`direcao = 'entrada'`)
--     pode ser marcada.
--   * Assinatura "*Nome:*" é configuração do tenant (`config_assinatura_atendente`) com sobrescrita
--     por usuário (`assinatura_do_atendente`). Sem linha por usuário, vale a do tenant.
--   * RLS por `tenant_id` com WITH CHECK; FKs compostas com `tenant_id` e índices nas FKs.

-- 1) Bloqueio do contato.
ALTER TABLE modulo_atendimento.contatos_canal
  ADD COLUMN bloqueado_em TIMESTAMPTZ,
  ADD COLUMN bloqueado_por UUID,
  ADD CONSTRAINT chk_atendimento_contatos_canal_bloqueio CHECK (
    bloqueado_por IS NULL OR bloqueado_em IS NOT NULL
  ),
  ADD CONSTRAINT fk_atendimento_contatos_canal_bloqueado_por FOREIGN KEY (tenant_id, bloqueado_por)
    REFERENCES public.usuarios (tenant_id, id) ON DELETE SET NULL (bloqueado_por);

CREATE INDEX idx_atendimento_contatos_canal_bloqueado ON modulo_atendimento.contatos_canal
  (tenant_id) WHERE bloqueado_em IS NOT NULL;
CREATE INDEX idx_atendimento_contatos_canal_bloqueado_por ON modulo_atendimento.contatos_canal
  (tenant_id, bloqueado_por) WHERE bloqueado_por IS NOT NULL;

CREATE TABLE modulo_atendimento.contatos_bloqueio_auditoria (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  contato_id UUID NOT NULL,
  acao VARCHAR NOT NULL,
  usuario_id UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  UNIQUE (tenant_id, id),
  CONSTRAINT chk_atendimento_contatos_bloqueio_auditoria_acao CHECK (acao IN ('bloqueio', 'desbloqueio')),
  CONSTRAINT fk_atendimento_contatos_bloqueio_auditoria_contato FOREIGN KEY (tenant_id, contato_id)
    REFERENCES modulo_atendimento.contatos_canal (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_atendimento_contatos_bloqueio_auditoria_usuario FOREIGN KEY (tenant_id, usuario_id)
    REFERENCES public.usuarios (tenant_id, id) ON DELETE SET NULL (usuario_id)
);

CREATE INDEX idx_atendimento_contatos_bloqueio_auditoria_contato
  ON modulo_atendimento.contatos_bloqueio_auditoria (tenant_id, contato_id, created_at);
CREATE INDEX idx_atendimento_contatos_bloqueio_auditoria_usuario
  ON modulo_atendimento.contatos_bloqueio_auditoria (tenant_id, usuario_id)
  WHERE usuario_id IS NOT NULL;

ALTER TABLE modulo_atendimento.contatos_bloqueio_auditoria ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_atendimento.contatos_bloqueio_auditoria
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
-- As DEFAULT PRIVILEGES (0004, 0006) dão ALL ao app_tenant em tabela nova: o REVOKE tira o
-- UPDATE, o DELETE e o TRUNCATE. O GRANT fica só com o que o app precisa.
REVOKE ALL ON modulo_atendimento.contatos_bloqueio_auditoria FROM app_tenant;
GRANT SELECT, INSERT ON modulo_atendimento.contatos_bloqueio_auditoria TO app_tenant;

-- 2) Marca de conteúdo ofensivo na mensagem recebida.
ALTER TABLE modulo_atendimento.mensagens
  ADD COLUMN ofensiva_em TIMESTAMPTZ,
  ADD COLUMN ofensiva_marcada_por UUID,
  ADD CONSTRAINT chk_atendimento_mensagens_ofensiva CHECK (
    ofensiva_em IS NULL OR direcao = 'entrada'
  ),
  ADD CONSTRAINT fk_atendimento_mensagens_ofensiva_por FOREIGN KEY (tenant_id, ofensiva_marcada_por)
    REFERENCES public.usuarios (tenant_id, id) ON DELETE SET NULL (ofensiva_marcada_por);

CREATE INDEX idx_atendimento_mensagens_ofensiva ON modulo_atendimento.mensagens
  (tenant_id, conversa_id, created_at) WHERE ofensiva_em IS NOT NULL;
CREATE INDEX idx_atendimento_mensagens_ofensiva_por ON modulo_atendimento.mensagens
  (tenant_id, ofensiva_marcada_por) WHERE ofensiva_marcada_por IS NOT NULL;

-- 3) Assinatura do atendente: padrão do tenant e sobrescrita por usuário.
CREATE TABLE modulo_atendimento.config_assinatura_atendente (
  tenant_id UUID PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  ativa BOOLEAN NOT NULL DEFAULT FALSE,
  atualizado_em TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  atualizado_por UUID,

  CONSTRAINT fk_atendimento_config_assinatura_usuario FOREIGN KEY (tenant_id, atualizado_por)
    REFERENCES public.usuarios (tenant_id, id) ON DELETE SET NULL (atualizado_por)
);
CREATE INDEX idx_atendimento_config_assinatura_usuario
  ON modulo_atendimento.config_assinatura_atendente (tenant_id, atualizado_por)
  WHERE atualizado_por IS NOT NULL;

ALTER TABLE modulo_atendimento.config_assinatura_atendente ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_atendimento.config_assinatura_atendente
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON modulo_atendimento.config_assinatura_atendente TO app_tenant;

-- Sem linha por usuário = segue o tenant. Com linha, vale o `ativa` dela.
CREATE TABLE modulo_atendimento.assinatura_do_atendente (
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  usuario_id UUID NOT NULL,
  ativa BOOLEAN NOT NULL,
  atualizado_em TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  PRIMARY KEY (tenant_id, usuario_id),
  CONSTRAINT fk_atendimento_assinatura_do_atendente_usuario FOREIGN KEY (tenant_id, usuario_id)
    REFERENCES public.usuarios (tenant_id, id) ON DELETE CASCADE
);

ALTER TABLE modulo_atendimento.assinatura_do_atendente ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_atendimento.assinatura_do_atendente
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON modulo_atendimento.assinatura_do_atendente TO app_tenant;
