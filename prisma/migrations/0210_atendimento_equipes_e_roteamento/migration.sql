-- S3-C01 a S3-C03 (TRA-08, EQP-04): filas de atendimento, presença do atendente, limite de chats
-- simultâneos e o roteamento por carteira.
--
-- Só acrescenta; nada do que existe muda de comportamento. O roteamento nasce DESLIGADO: sem linha
-- em `roteamento_config` (ou com `ativo = FALSE`) nenhuma conversa é atribuída sozinha.
--
--   * `roteamento_config`: a chave do dono (ligar o roteamento) e o limite padrão de conversas
--     abertas por atendente (`NULL` = sem limite).
--   * `filas`: fila de atendimento. Uma `padrao` por tenant (índice único parcial); o nome é único
--     no tenant sem diferenciar maiúsculas. A fila é apagada de verdade: as conversas e os canais
--     que apontavam para ela ficam sem fila (FK com `SET NULL` da coluna).
--   * `fila_membros`: quem recebe conversa da fila. Sai junto com a fila ou com o usuário.
--   * `atendentes`: presença manual (disponível ou ausente) e o limite próprio do atendente
--     (`NULL` = vale o padrão). Sem linha, o atendente está disponível e segue o padrão. A coluna
--     `ultima_atribuicao_em` é o desempate da distribuição justa.
--   * `conversas.fila_id`: a fila da conversa (posta pelo roteamento). Visibilidade não muda: a
--     conversa sem dono continua visível a todo OPERADOR.
--   * `canais.fila_id`: a fila do número (S3-C06 cadastra; hoje sem rota). Sem ela vale a padrão.
--   * `conversa_eventos.tipo` aceita `roteamento` (a atribuição feita pelo sistema, sem autor).

CREATE TABLE modulo_atendimento.roteamento_config (
  tenant_id UUID PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  ativo BOOLEAN NOT NULL DEFAULT FALSE,
  limite_padrao SMALLINT,
  atualizado_por_id UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT chk_atendimento_roteamento_limite CHECK (
    limite_padrao IS NULL OR limite_padrao BETWEEN 1 AND 200
  ),
  CONSTRAINT fk_atendimento_roteamento_usuario FOREIGN KEY (tenant_id, atualizado_por_id)
    REFERENCES public.usuarios (tenant_id, id) ON DELETE SET NULL (atualizado_por_id)
);

ALTER TABLE modulo_atendimento.roteamento_config ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_atendimento.roteamento_config
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
GRANT SELECT, INSERT, UPDATE ON modulo_atendimento.roteamento_config TO app_tenant;
REVOKE DELETE ON modulo_atendimento.roteamento_config FROM app_tenant;

CREATE TABLE modulo_atendimento.filas (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  nome VARCHAR(60) NOT NULL,
  padrao BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  UNIQUE (tenant_id, id),
  CONSTRAINT chk_atendimento_filas_nome CHECK (length(btrim(nome)) > 0)
);
CREATE UNIQUE INDEX uq_atendimento_filas_nome ON modulo_atendimento.filas (tenant_id, lower(nome));
CREATE UNIQUE INDEX uq_atendimento_filas_padrao ON modulo_atendimento.filas (tenant_id) WHERE padrao;

ALTER TABLE modulo_atendimento.filas ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_atendimento.filas
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON modulo_atendimento.filas TO app_tenant;

CREATE TABLE modulo_atendimento.fila_membros (
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  fila_id UUID NOT NULL,
  usuario_id UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  PRIMARY KEY (tenant_id, fila_id, usuario_id),
  CONSTRAINT fk_atendimento_fila_membros_fila FOREIGN KEY (tenant_id, fila_id)
    REFERENCES modulo_atendimento.filas (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_atendimento_fila_membros_usuario FOREIGN KEY (tenant_id, usuario_id)
    REFERENCES public.usuarios (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX idx_atendimento_fila_membros_usuario
  ON modulo_atendimento.fila_membros (tenant_id, usuario_id);

ALTER TABLE modulo_atendimento.fila_membros ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_atendimento.fila_membros
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON modulo_atendimento.fila_membros TO app_tenant;

CREATE TABLE modulo_atendimento.atendentes (
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  usuario_id UUID NOT NULL,
  disponivel BOOLEAN NOT NULL DEFAULT TRUE,
  presenca_em TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  limite_simultaneo SMALLINT,
  ultima_atribuicao_em TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  PRIMARY KEY (tenant_id, usuario_id),
  CONSTRAINT chk_atendimento_atendentes_limite CHECK (
    limite_simultaneo IS NULL OR limite_simultaneo BETWEEN 1 AND 200
  ),
  CONSTRAINT fk_atendimento_atendentes_usuario FOREIGN KEY (tenant_id, usuario_id)
    REFERENCES public.usuarios (tenant_id, id) ON DELETE CASCADE
);

ALTER TABLE modulo_atendimento.atendentes ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_atendimento.atendentes
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
GRANT SELECT, INSERT, UPDATE ON modulo_atendimento.atendentes TO app_tenant;
REVOKE DELETE ON modulo_atendimento.atendentes FROM app_tenant;

ALTER TABLE modulo_atendimento.conversas ADD COLUMN fila_id UUID;
ALTER TABLE modulo_atendimento.conversas
  ADD CONSTRAINT fk_atendimento_conversas_fila FOREIGN KEY (tenant_id, fila_id)
    REFERENCES modulo_atendimento.filas (tenant_id, id) ON DELETE SET NULL (fila_id);
CREATE INDEX idx_atendimento_conversas_fila_de_atendimento
  ON modulo_atendimento.conversas (tenant_id, fila_id) WHERE fila_id IS NOT NULL;

ALTER TABLE modulo_atendimento.canais ADD COLUMN fila_id UUID;
ALTER TABLE modulo_atendimento.canais
  ADD CONSTRAINT fk_atendimento_canais_fila FOREIGN KEY (tenant_id, fila_id)
    REFERENCES modulo_atendimento.filas (tenant_id, id) ON DELETE SET NULL (fila_id);

ALTER TABLE modulo_atendimento.conversa_eventos
  DROP CONSTRAINT chk_atendimento_conversa_eventos_tipo;
ALTER TABLE modulo_atendimento.conversa_eventos
  ADD CONSTRAINT chk_atendimento_conversa_eventos_tipo CHECK (
    tipo IN ('atribuicao', 'transferencia', 'roteamento')
  );
