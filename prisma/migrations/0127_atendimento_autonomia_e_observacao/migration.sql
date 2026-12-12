-- S2-A08 (SOM-04, SOM-09) e S2-A10 (VEN-08): autonomia por ação com histórico e modo observação.
--
-- Decisões:
--   * `ferramentas_config_historico`: quem mudou o nível de uma ação e quando, uma linha por
--     troca (de → para). Append-only: o `app_tenant` só lê e insere; um gatilho recusa UPDATE,
--     exceto zerar `usuario_id` quando o usuário é excluído (FK `SET NULL`). A linha atual
--     continua em `ferramentas_config` (0113).
--   * O modo observação e o teto de desconto NÃO ganham tabela: são chaves da configuração por
--     tenant (S2-A18, migration 0106: `atendimento.bot.modo_observacao` e
--     `atendimento.vendas.teto_desconto`), que já guarda as versões, o autor e a data.
--   * `rodadas_bot.entrega` ganha `observacao`: a rodada do modo observação. O bot pensou a
--     resposta (ela fica gravada para a auditoria), mas nada saiu nem foi feito. Essas rodadas
--     não contam como "o bot já falou" nem como transbordo pendente (filtro no código).
--   * `ferramentas_auditoria.tipo` ganha `observada`: o pedido de ferramenta que o bot FARIA no
--     modo observação. É um desfecho (não aceita aprovação: nada executa).

CREATE TABLE modulo_atendimento.ferramentas_config_historico (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  ferramenta VARCHAR(60) NOT NULL,
  -- `null` = a ação nunca tinha sido configurada (valia o padrão `desligado`).
  autonomia_anterior VARCHAR(20),
  autonomia VARCHAR(20) NOT NULL,
  usuario_id UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  UNIQUE (tenant_id, id),
  CONSTRAINT chk_atendimento_ferramentas_config_historico_nome
    CHECK (ferramenta ~ '^[a-z][a-z0-9_]{1,59}$'),
  CONSTRAINT chk_atendimento_ferramentas_config_historico_anterior
    CHECK (autonomia_anterior IS NULL OR autonomia_anterior IN ('desligado', 'sombra', 'autonomo')),
  CONSTRAINT chk_atendimento_ferramentas_config_historico_autonomia
    CHECK (autonomia IN ('desligado', 'sombra', 'autonomo')),
  CONSTRAINT fk_atendimento_ferramentas_config_historico_usuario FOREIGN KEY (tenant_id, usuario_id)
    REFERENCES public.usuarios (tenant_id, id) ON DELETE SET NULL (usuario_id)
);
CREATE INDEX idx_atendimento_ferramentas_config_historico_tenant
  ON modulo_atendimento.ferramentas_config_historico (tenant_id, created_at DESC, id DESC);

CREATE TRIGGER trg_atendimento_ferramentas_config_historico_append_only
  BEFORE UPDATE ON modulo_atendimento.ferramentas_config_historico
  FOR EACH ROW EXECUTE FUNCTION modulo_atendimento.ferramentas_so_apaga_conteudo('usuario_id');

ALTER TABLE modulo_atendimento.ferramentas_config_historico ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_atendimento.ferramentas_config_historico
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
REVOKE UPDATE, DELETE ON modulo_atendimento.ferramentas_config_historico FROM app_tenant;
GRANT SELECT, INSERT ON modulo_atendimento.ferramentas_config_historico TO app_tenant;
GRANT UPDATE (usuario_id) ON modulo_atendimento.ferramentas_config_historico TO app_tenant;

-- Modo observação na rodada.
ALTER TABLE modulo_atendimento.rodadas_bot
  DROP CONSTRAINT chk_atendimento_rodadas_bot_entrega;
ALTER TABLE modulo_atendimento.rodadas_bot
  ADD CONSTRAINT chk_atendimento_rodadas_bot_entrega
    CHECK (entrega IS NULL OR entrega IN ('envio', 'rascunho', 'nenhuma', 'observacao'));

-- Modo observação na auditoria das ferramentas.
ALTER TABLE modulo_atendimento.ferramentas_auditoria
  DROP CONSTRAINT chk_atendimento_ferramentas_auditoria_tipo;
ALTER TABLE modulo_atendimento.ferramentas_auditoria
  ADD CONSTRAINT chk_atendimento_ferramentas_auditoria_tipo
    CHECK (tipo IN (
      'sugerida', 'recusada', 'aprovada', 'rejeitada', 'executada', 'falhou', 'observada'
    ));
DROP INDEX modulo_atendimento.uq_atendimento_ferramentas_auditoria_desfecho;
CREATE UNIQUE INDEX uq_atendimento_ferramentas_auditoria_desfecho
  ON modulo_atendimento.ferramentas_auditoria (tenant_id, chamada_id)
  WHERE tipo IN ('recusada', 'executada', 'falhou', 'observada');
