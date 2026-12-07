-- S1-G05 (docs/bot/contratos.md, C11; CFG-05): horário de atendimento e feriados
-- da empresa, lidos por `obterContextoDoNegocio` e por `haHumanoDisponivel`.
--
-- Decisões:
--   * Sem coluna de fuso: vale o fuso da empresa (`tenants.fuso_horario`, IANA,
--     padrão America/Sao_Paulo), o mesmo do C6 (D-C11-5).
--   * `horario_atendimento`: uma linha por intervalo (vários por dia). `dia` é
--     0 = domingo a 6 = sábado. `fim < inicio` cruza a meia-noite (22:00 a
--     02:00); `fim = 24:00` vale até o fim do dia; `fim = inicio` é recusado.
--     Sem nenhuma linha = sem horário cadastrado (o bot trata como "sempre
--     há humano"). Sobreposição entre intervalos e o limite de intervalos por
--     dia são regras do service.
--   * `feriados`: data + nome; `repetir` = todo ano (mês e dia; 29/02 só em ano
--     bissexto). Uma linha por data. O limite de 60 é regra do service.
--   * Sem FK para outras tabelas do tenant além de `tenants`.

CREATE TABLE modulo_atendimento.horario_atendimento (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  dia SMALLINT NOT NULL,
  inicio TIME NOT NULL,
  fim TIME NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,

  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, dia, inicio),
  CONSTRAINT chk_atendimento_horario_dia CHECK (dia BETWEEN 0 AND 6),
  CONSTRAINT chk_atendimento_horario_intervalo CHECK (inicio <> fim)
);
CREATE INDEX idx_atendimento_horario_tenant ON modulo_atendimento.horario_atendimento (tenant_id, dia, inicio);

CREATE TABLE modulo_atendimento.feriados (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  data DATE NOT NULL,
  nome VARCHAR(80) NOT NULL,
  repetir BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,

  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, data),
  CONSTRAINT chk_atendimento_feriados_nome CHECK (length(btrim(nome)) > 0)
);
CREATE INDEX idx_atendimento_feriados_tenant ON modulo_atendimento.feriados (tenant_id, data);

CREATE TRIGGER trg_atendimento_horario_updated_at BEFORE UPDATE ON modulo_atendimento.horario_atendimento
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
CREATE TRIGGER trg_atendimento_feriados_updated_at BEFORE UPDATE ON modulo_atendimento.feriados
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

-- RLS e GRANT.
ALTER TABLE modulo_atendimento.horario_atendimento ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_atendimento.horario_atendimento
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON modulo_atendimento.horario_atendimento TO app_tenant;

ALTER TABLE modulo_atendimento.feriados ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_atendimento.feriados
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON modulo_atendimento.feriados TO app_tenant;
