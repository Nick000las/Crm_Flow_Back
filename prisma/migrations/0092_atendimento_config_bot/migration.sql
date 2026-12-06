-- S1-G01 (docs/bot/sprint-1.md, CFG-02): ligar e desligar o bot, geral e por canal.
--
-- Decisões:
--   * Duas tabelas próprias, sem mexer em `canais` (que é do cadastro de canais).
--   * `config_bot`: uma linha por tenant com a chave geral. Sem linha = bot
--     desligado: ninguém ganha bot sem o dono ligar.
--   * `config_bot_canal`: exceção por canal. Sem linha = o canal segue o canal
--     existente (ligado), ou seja, vale a chave geral. Desligar um canal não
--     mexe nos outros.
--   * O bot só responde se a geral E a do canal estiverem ligadas (regra no
--     service, lida do banco a cada chamada: desligar vale na hora).
--   * `atualizado_por` é do mesmo tenant (FK composta), por isso segue o padrão
--     das tabelas com dono; a FK zera se o usuário sair.

CREATE TABLE modulo_atendimento.config_bot (
  tenant_id UUID PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  ligado BOOLEAN NOT NULL DEFAULT FALSE,
  atualizado_em TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  atualizado_por UUID,

  CONSTRAINT fk_atendimento_config_bot_usuario FOREIGN KEY (tenant_id, atualizado_por)
    REFERENCES public.usuarios (tenant_id, id) ON DELETE SET NULL (atualizado_por)
);

CREATE TABLE modulo_atendimento.config_bot_canal (
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  canal_id UUID NOT NULL,
  ligado BOOLEAN NOT NULL,
  atualizado_em TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  atualizado_por UUID,

  PRIMARY KEY (tenant_id, canal_id),
  CONSTRAINT fk_atendimento_config_bot_canal_canal FOREIGN KEY (tenant_id, canal_id)
    REFERENCES modulo_atendimento.canais (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_atendimento_config_bot_canal_usuario FOREIGN KEY (tenant_id, atualizado_por)
    REFERENCES public.usuarios (tenant_id, id) ON DELETE SET NULL (atualizado_por)
);

-- RLS e GRANT.
ALTER TABLE modulo_atendimento.config_bot ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_atendimento.config_bot
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON modulo_atendimento.config_bot TO app_tenant;

ALTER TABLE modulo_atendimento.config_bot_canal ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_atendimento.config_bot_canal
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON modulo_atendimento.config_bot_canal TO app_tenant;
