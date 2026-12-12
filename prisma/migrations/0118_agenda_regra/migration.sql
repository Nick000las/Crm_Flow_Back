-- S2-B01, AG-06 (docs/produto/agenda.md): regras de agendamento.
--
-- Uma linha por escopo: `recurso_id` nulo é o padrão do tenant; com recurso é a exceção
-- daquele recurso, que substitui o padrão inteira (não campo a campo).
--   * `antecedencia_minima_minutos`: o cliente só agenda daqui a, no mínimo, isso.
--   * `antecedencia_maxima_dias`: só agenda dentro desse prazo; nulo = sem limite.
--   * `limite_por_dia`: máximo de agendamentos ativos por dia local; nulo = sem limite.
-- Sem nenhuma linha vale o padrão do código (`REGRA_PADRAO`).

CREATE TABLE modulo_agenda.regra (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  recurso_id UUID,
  antecedencia_minima_minutos INTEGER NOT NULL DEFAULT 0,
  antecedencia_maxima_dias INTEGER,
  limite_por_dia INTEGER,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  UNIQUE (tenant_id, id),
  CONSTRAINT chk_agenda_regra_minima CHECK (
    antecedencia_minima_minutos BETWEEN 0 AND 525600
  ),
  CONSTRAINT chk_agenda_regra_maxima CHECK (
    antecedencia_maxima_dias IS NULL OR antecedencia_maxima_dias BETWEEN 1 AND 730
  ),
  CONSTRAINT chk_agenda_regra_limite CHECK (
    limite_por_dia IS NULL OR limite_por_dia BETWEEN 1 AND 1000
  ),
  CONSTRAINT fk_agenda_regra_recurso FOREIGN KEY (tenant_id, recurso_id)
    REFERENCES modulo_agenda.recurso (tenant_id, id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX uq_agenda_regra_padrao
  ON modulo_agenda.regra (tenant_id) WHERE recurso_id IS NULL;
CREATE UNIQUE INDEX uq_agenda_regra_recurso
  ON modulo_agenda.regra (tenant_id, recurso_id) WHERE recurso_id IS NOT NULL;

ALTER TABLE modulo_agenda.regra ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_agenda.regra
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON modulo_agenda.regra TO app_tenant;
