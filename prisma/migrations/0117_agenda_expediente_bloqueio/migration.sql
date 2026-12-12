-- S2-B01: expediente semanal e bloqueios da agenda (docs/produto/agenda.md).
--
-- Decisões:
--   * Expediente por recurso, em minutos desde a meia-noite local do tenant
--     (`tenants.fuso_horario`), de 0 a 1440. Vários intervalos no mesmo dia são
--     permitidos (almoço = dois intervalos); a exclusão por intervalo impede sobreposição.
--     Madrugada que passa da meia-noite se escreve em dois dias (18:00-24:00 e 00:00-02:00).
--   * `dia_semana` de 0 (domingo) a 6 (sábado), como `Date#getDay`.
--   * Bloqueio é um intervalo de instantes (TIMESTAMPTZ), então vale em qualquer fuso.
--     `recurso_id` nulo = bloqueia o tenant inteiro (feriado). Bloqueio de unidade vale
--     também para os recursos dela (a regra é do service). `motivo` é texto livre da
--     equipe: nunca nome de cliente.
--   * `btree_gist` já existe desde a 0001.

CREATE TABLE modulo_agenda.expediente (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  recurso_id UUID NOT NULL,
  dia_semana SMALLINT NOT NULL,
  inicio_minutos SMALLINT NOT NULL,
  fim_minutos SMALLINT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  UNIQUE (tenant_id, id),
  CONSTRAINT chk_agenda_expediente_dia CHECK (dia_semana BETWEEN 0 AND 6),
  CONSTRAINT chk_agenda_expediente_intervalo CHECK (
    inicio_minutos >= 0 AND fim_minutos <= 1440 AND inicio_minutos < fim_minutos
  ),
  CONSTRAINT fk_agenda_expediente_recurso FOREIGN KEY (tenant_id, recurso_id)
    REFERENCES modulo_agenda.recurso (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT ex_agenda_expediente_sobreposicao EXCLUDE USING gist (
    tenant_id WITH =,
    recurso_id WITH =,
    dia_semana WITH =,
    int4range(inicio_minutos, fim_minutos) WITH &&
  )
);
CREATE INDEX idx_agenda_expediente_recurso
  ON modulo_agenda.expediente (tenant_id, recurso_id, dia_semana, inicio_minutos);

CREATE TABLE modulo_agenda.bloqueio (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  recurso_id UUID,
  tipo VARCHAR(20) NOT NULL,
  motivo VARCHAR(200),
  inicio TIMESTAMPTZ NOT NULL,
  fim TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  UNIQUE (tenant_id, id),
  CONSTRAINT chk_agenda_bloqueio_tipo CHECK (tipo IN ('ferias', 'feriado', 'pontual')),
  CONSTRAINT chk_agenda_bloqueio_intervalo CHECK (inicio < fim),
  CONSTRAINT fk_agenda_bloqueio_recurso FOREIGN KEY (tenant_id, recurso_id)
    REFERENCES modulo_agenda.recurso (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX idx_agenda_bloqueio_periodo
  ON modulo_agenda.bloqueio (tenant_id, inicio, fim);
CREATE INDEX idx_agenda_bloqueio_recurso
  ON modulo_agenda.bloqueio (tenant_id, recurso_id, inicio) WHERE recurso_id IS NOT NULL;

ALTER TABLE modulo_agenda.expediente ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_agenda.expediente
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);

ALTER TABLE modulo_agenda.bloqueio ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_agenda.bloqueio
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON
  modulo_agenda.expediente, modulo_agenda.bloqueio
  TO app_tenant;
