-- S2-A01 (C13, docs/bot/contratos.md): motor de ferramentas do bot. O modelo pede uma
-- ferramenta; o motor valida, confere módulo, flag, liberação do tenant, permissão do BOT (C2)
-- e autonomia, e executa, vira sugestão para uma pessoa aprovar ou recusa. Toda chamada fica
-- auditada.
--
-- Decisões:
--   * `ferramentas_config`: a liberação por tenant. Sem linha = `desligado` (default-deny, como
--     as ações do BOT no C2). O dono escolhe `sombra` (pede aprovação) ou `autonomo`.
--   * `ferramentas_chamadas`: um pedido por linha, imutável. `chave_idempotencia` única por
--     tenant: o mesmo pedido da mesma rodada (job repetido) não vira duas chamadas.
--   * `ferramentas_auditoria`: o que aconteceu com a chamada, uma linha por passo (sugerida,
--     recusada, aprovada, rejeitada, executada, falhou). Append-only. A situação da chamada é a
--     última linha. Índices únicos parciais garantem uma decisão humana e um desfecho por
--     chamada: duas aprovações ao mesmo tempo executam uma vez só.
--   * Append-only com uma exceção: a anonimização do titular (C4) apaga `entrada` e `saida`
--     (podem citar o cliente) e o usuário excluído zera `usuario_id`. Um gatilho recusa
--     qualquer outra mudança; o `app_tenant` só recebe UPDATE nessas colunas e não recebe DELETE.
--   * A conversa e a rodada apagadas (retenção, exclusão) levam as chamadas (`CASCADE`), como
--     os rascunhos (0080).
--   * Nada aqui guarda prompt: `entrada` é a entrada validada e saneada (dados sensíveis
--     mascarados, textos cortados), `saida` é a saída validada pelo schema da ferramenta.

CREATE TABLE modulo_atendimento.ferramentas_config (
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  ferramenta VARCHAR(60) NOT NULL,
  autonomia VARCHAR(20) NOT NULL,
  atualizado_por UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  PRIMARY KEY (tenant_id, ferramenta),
  CONSTRAINT chk_atendimento_ferramentas_config_autonomia
    CHECK (autonomia IN ('desligado', 'sombra', 'autonomo')),
  CONSTRAINT chk_atendimento_ferramentas_config_nome
    CHECK (ferramenta ~ '^[a-z][a-z0-9_]{1,59}$'),
  CONSTRAINT fk_atendimento_ferramentas_config_usuario FOREIGN KEY (tenant_id, atualizado_por)
    REFERENCES public.usuarios (tenant_id, id) ON DELETE SET NULL (atualizado_por)
);

CREATE TRIGGER trg_atendimento_ferramentas_config_updated_at
  BEFORE UPDATE ON modulo_atendimento.ferramentas_config
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

CREATE TABLE modulo_atendimento.ferramentas_chamadas (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  conversa_id UUID NOT NULL,
  rodada_id UUID,
  ferramenta VARCHAR(60) NOT NULL,
  -- A autonomia que valeu na hora do pedido (a do tenant limitada pelo modo da conversa e pela
  -- ferramenta) e o modo da conversa.
  autonomia VARCHAR(20) NOT NULL,
  modo_ia VARCHAR(20),
  entrada JSONB,
  chave_idempotencia VARCHAR(200) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  UNIQUE (tenant_id, id),
  CONSTRAINT uq_atendimento_ferramentas_chamadas_chave UNIQUE (tenant_id, chave_idempotencia),
  CONSTRAINT chk_atendimento_ferramentas_chamadas_autonomia
    CHECK (autonomia IN ('desligado', 'sombra', 'autonomo')),
  CONSTRAINT chk_atendimento_ferramentas_chamadas_nome
    CHECK (char_length(ferramenta) BETWEEN 1 AND 60),
  CONSTRAINT fk_atendimento_ferramentas_chamadas_conversa FOREIGN KEY (tenant_id, conversa_id)
    REFERENCES modulo_atendimento.conversas (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_atendimento_ferramentas_chamadas_rodada FOREIGN KEY (tenant_id, rodada_id)
    REFERENCES modulo_atendimento.rodadas_bot (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX idx_atendimento_ferramentas_chamadas_conversa
  ON modulo_atendimento.ferramentas_chamadas (tenant_id, conversa_id, created_at DESC);
CREATE INDEX idx_atendimento_ferramentas_chamadas_rodada
  ON modulo_atendimento.ferramentas_chamadas (tenant_id, rodada_id);

CREATE TABLE modulo_atendimento.ferramentas_auditoria (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  chamada_id UUID NOT NULL,
  tipo VARCHAR(20) NOT NULL,
  -- Quem decidiu (aprovou ou rejeitou); nulo = o bot ou o motor.
  usuario_id UUID,
  -- Código fixo do motivo (recusa, falha); nunca texto do modelo ou do cliente.
  codigo VARCHAR(60),
  saida JSONB,
  custo_centavos NUMERIC(12, 4),
  duracao_ms INTEGER,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  UNIQUE (tenant_id, id),
  CONSTRAINT chk_atendimento_ferramentas_auditoria_tipo
    CHECK (tipo IN ('sugerida', 'recusada', 'aprovada', 'rejeitada', 'executada', 'falhou')),
  CONSTRAINT chk_atendimento_ferramentas_auditoria_codigo
    CHECK (codigo IS NULL OR codigo ~ '^[a-z][a-z0-9_]{0,59}$'),
  CONSTRAINT chk_atendimento_ferramentas_auditoria_custo
    CHECK (custo_centavos IS NULL OR custo_centavos >= 0),
  CONSTRAINT chk_atendimento_ferramentas_auditoria_duracao
    CHECK (duracao_ms IS NULL OR duracao_ms >= 0),
  CONSTRAINT fk_atendimento_ferramentas_auditoria_chamada FOREIGN KEY (tenant_id, chamada_id)
    REFERENCES modulo_atendimento.ferramentas_chamadas (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_atendimento_ferramentas_auditoria_usuario FOREIGN KEY (tenant_id, usuario_id)
    REFERENCES public.usuarios (tenant_id, id) ON DELETE SET NULL (usuario_id)
);
CREATE INDEX idx_atendimento_ferramentas_auditoria_chamada
  ON modulo_atendimento.ferramentas_auditoria (tenant_id, chamada_id, created_at);
-- Uma sugestão, uma decisão humana e um desfecho por chamada.
CREATE UNIQUE INDEX uq_atendimento_ferramentas_auditoria_sugerida
  ON modulo_atendimento.ferramentas_auditoria (tenant_id, chamada_id) WHERE tipo = 'sugerida';
CREATE UNIQUE INDEX uq_atendimento_ferramentas_auditoria_decisao
  ON modulo_atendimento.ferramentas_auditoria (tenant_id, chamada_id)
  WHERE tipo IN ('aprovada', 'rejeitada');
CREATE UNIQUE INDEX uq_atendimento_ferramentas_auditoria_desfecho
  ON modulo_atendimento.ferramentas_auditoria (tenant_id, chamada_id)
  WHERE tipo IN ('recusada', 'executada', 'falhou');

-- Append-only: só apagar o conteúdo (C4) ou o usuário excluído passa.
CREATE FUNCTION modulo_atendimento.ferramentas_so_apaga_conteudo() RETURNS trigger
  LANGUAGE plpgsql AS $$
DECLARE
  apagaveis TEXT[] := TG_ARGV;
  coluna TEXT;
BEGIN
  IF (to_jsonb(NEW) - apagaveis) IS DISTINCT FROM (to_jsonb(OLD) - apagaveis) THEN
    RAISE EXCEPTION '% é append-only', TG_TABLE_NAME;
  END IF;

  FOREACH coluna IN ARRAY apagaveis LOOP
    IF (to_jsonb(NEW) -> coluna) IS DISTINCT FROM (to_jsonb(OLD) -> coluna)
       AND jsonb_typeof(to_jsonb(NEW) -> coluna) <> 'null' THEN
      RAISE EXCEPTION '% é append-only: % só pode ser apagado', TG_TABLE_NAME, coluna;
    END IF;
  END LOOP;

  RETURN NEW;
END $$;

CREATE TRIGGER trg_atendimento_ferramentas_chamadas_append_only
  BEFORE UPDATE ON modulo_atendimento.ferramentas_chamadas
  FOR EACH ROW EXECUTE FUNCTION modulo_atendimento.ferramentas_so_apaga_conteudo('entrada');
CREATE TRIGGER trg_atendimento_ferramentas_auditoria_append_only
  BEFORE UPDATE ON modulo_atendimento.ferramentas_auditoria
  FOR EACH ROW EXECUTE FUNCTION
    modulo_atendimento.ferramentas_so_apaga_conteudo('saida', 'usuario_id');

-- RLS e GRANT.
ALTER TABLE modulo_atendimento.ferramentas_config ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_atendimento.ferramentas_config
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON modulo_atendimento.ferramentas_config TO app_tenant;

ALTER TABLE modulo_atendimento.ferramentas_chamadas ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_atendimento.ferramentas_chamadas
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
-- Os privilégios padrão (0004, 0006) dariam UPDATE e DELETE em todas as colunas: tira e devolve
-- só o UPDATE da coluna que a anonimização apaga.
REVOKE UPDATE, DELETE ON modulo_atendimento.ferramentas_chamadas FROM app_tenant;
GRANT SELECT, INSERT ON modulo_atendimento.ferramentas_chamadas TO app_tenant;
GRANT UPDATE (entrada) ON modulo_atendimento.ferramentas_chamadas TO app_tenant;

ALTER TABLE modulo_atendimento.ferramentas_auditoria ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_atendimento.ferramentas_auditoria
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
REVOKE UPDATE, DELETE ON modulo_atendimento.ferramentas_auditoria FROM app_tenant;
GRANT SELECT, INSERT ON modulo_atendimento.ferramentas_auditoria TO app_tenant;
GRANT UPDATE (saida, usuario_id) ON modulo_atendimento.ferramentas_auditoria TO app_tenant;
