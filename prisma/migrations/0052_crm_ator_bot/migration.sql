-- B2 (docs/bot/contratos.md, C2): o ator BOT e as permissões por ação.
--
-- 1. `usuarios.role` passa a aceitar `BOT`: o usuário técnico do Assistente,
--    um por tenant, sem senha e sem login (`#core/tenant/usuario-bot.js`).
--    Nenhum JWT de BOT é válido: o login recusa o papel como "não encontrado".
--    `crm_field_permission.role` não tem CHECK (0012): a linha do BOT já cabe.
-- 2. Um bot por tenant, garantido pelo índice único parcial: a criação
--    concorrente cai no ON CONFLICT e devolve o mesmo usuário.
-- 3. `crm_acao_permissao`: o que o dono liberou para o BOT, por ação. Sem
--    linha = negado (default-deny). Só o BOT por ora: os papéis humanos seguem
--    a regra do código (`crm/services/acoes.service.js`).
ALTER TABLE usuarios DROP CONSTRAINT usuarios_role_check;
ALTER TABLE usuarios ADD CONSTRAINT usuarios_role_check
  CHECK (role IN ('MASTER','DONO','OPERADOR','BOT'));

CREATE UNIQUE INDEX uq_usuarios_bot_por_tenant ON usuarios (tenant_id) WHERE role = 'BOT';

CREATE TABLE modulo_crm.crm_acao_permissao (
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  papel VARCHAR NOT NULL,
  acao VARCHAR NOT NULL,
  permitido BOOLEAN NOT NULL,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,

  PRIMARY KEY (tenant_id, papel, acao),
  CONSTRAINT chk_crm_acao_permissao_papel CHECK (papel IN ('BOT'))
);

ALTER TABLE modulo_crm.crm_acao_permissao ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_crm.crm_acao_permissao
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON modulo_crm.crm_acao_permissao TO app_tenant;
