-- S2-B01 (docs/produto/agenda.md): base do módulo `agenda` (núcleo). Schema próprio,
-- `modulo_agenda`, separado do `modulo_agendamento` da 0001 (esqueleto sem uso).
--
-- Faixa de migrations da agenda: 0116 a 0119.
--
-- Decisões:
--   * Recurso é o que se reserva: profissional, sala ou unidade. Um profissional ou sala
--     pode pertencer a uma unidade (`unidade_id`, que só o service garante ser do tipo
--     `unidade`) e pode apontar para um usuário do sistema (`usuario_id`).
--   * Serviço tem duração e intervalo depois do atendimento (limpeza, descanso), em minutos.
--   * `servico_recurso` diz quais recursos fazem cada serviço. Sem linha, o serviço não é
--     oferecido naquele recurso.
--   * Toda FK é composta por tenant, `(tenant_id, x_id)`, e toda tabela referenciada tem
--     `UNIQUE (tenant_id, id)`. Excluir o recurso ou o serviço leva o vínculo junto.
--   * O nome é único por tenant (sem diferenciar maiúscula), no recurso por tipo.
--   * Desativar não apaga: `ativo = false` tira da oferta e mantém o cadastro.

CREATE SCHEMA IF NOT EXISTS modulo_agenda;
GRANT USAGE ON SCHEMA modulo_agenda TO app_tenant;
ALTER DEFAULT PRIVILEGES FOR ROLE neondb_owner IN SCHEMA modulo_agenda
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO app_tenant;

CREATE TABLE modulo_agenda.recurso (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  tipo VARCHAR(20) NOT NULL,
  nome VARCHAR(120) NOT NULL,
  descricao TEXT,
  usuario_id UUID,
  unidade_id UUID,
  ativo BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  UNIQUE (tenant_id, id),
  CONSTRAINT chk_agenda_recurso_tipo CHECK (tipo IN ('profissional', 'sala', 'unidade')),
  CONSTRAINT chk_agenda_recurso_nome CHECK (length(btrim(nome)) > 0),
  CONSTRAINT chk_agenda_recurso_unidade CHECK (
    unidade_id IS NULL OR (tipo <> 'unidade' AND unidade_id <> id)
  ),
  CONSTRAINT chk_agenda_recurso_usuario CHECK (usuario_id IS NULL OR tipo = 'profissional'),
  CONSTRAINT fk_agenda_recurso_unidade FOREIGN KEY (tenant_id, unidade_id)
    REFERENCES modulo_agenda.recurso (tenant_id, id) ON DELETE SET NULL (unidade_id),
  CONSTRAINT fk_agenda_recurso_usuario FOREIGN KEY (tenant_id, usuario_id)
    REFERENCES public.usuarios (tenant_id, id) ON DELETE SET NULL (usuario_id)
);
CREATE UNIQUE INDEX uq_agenda_recurso_nome
  ON modulo_agenda.recurso (tenant_id, tipo, lower(nome));
CREATE INDEX idx_agenda_recurso_lista
  ON modulo_agenda.recurso (tenant_id, tipo, ativo, lower(nome));
CREATE INDEX idx_agenda_recurso_unidade
  ON modulo_agenda.recurso (tenant_id, unidade_id) WHERE unidade_id IS NOT NULL;
CREATE INDEX idx_agenda_recurso_usuario
  ON modulo_agenda.recurso (tenant_id, usuario_id) WHERE usuario_id IS NOT NULL;

CREATE TABLE modulo_agenda.servico (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  nome VARCHAR(120) NOT NULL,
  descricao TEXT,
  duracao_minutos INTEGER NOT NULL,
  intervalo_minutos INTEGER NOT NULL DEFAULT 0,
  ativo BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  UNIQUE (tenant_id, id),
  CONSTRAINT chk_agenda_servico_nome CHECK (length(btrim(nome)) > 0),
  CONSTRAINT chk_agenda_servico_duracao CHECK (duracao_minutos BETWEEN 5 AND 1440),
  CONSTRAINT chk_agenda_servico_intervalo CHECK (intervalo_minutos BETWEEN 0 AND 480)
);
CREATE UNIQUE INDEX uq_agenda_servico_nome
  ON modulo_agenda.servico (tenant_id, lower(nome));
CREATE INDEX idx_agenda_servico_lista
  ON modulo_agenda.servico (tenant_id, ativo, lower(nome));

CREATE TABLE modulo_agenda.servico_recurso (
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  servico_id UUID NOT NULL,
  recurso_id UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  PRIMARY KEY (tenant_id, servico_id, recurso_id),
  CONSTRAINT fk_agenda_servico_recurso_servico FOREIGN KEY (tenant_id, servico_id)
    REFERENCES modulo_agenda.servico (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_agenda_servico_recurso_recurso FOREIGN KEY (tenant_id, recurso_id)
    REFERENCES modulo_agenda.recurso (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX idx_agenda_servico_recurso_recurso
  ON modulo_agenda.servico_recurso (tenant_id, recurso_id);

ALTER TABLE modulo_agenda.recurso ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_agenda.recurso
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);

ALTER TABLE modulo_agenda.servico ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_agenda.servico
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);

ALTER TABLE modulo_agenda.servico_recurso ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_agenda.servico_recurso
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON
  modulo_agenda.recurso, modulo_agenda.servico, modulo_agenda.servico_recurso
  TO app_tenant;
