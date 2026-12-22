-- S3-C04 (EQP-05) e S3-C05 (TRA-11): prazo de primeira resposta e reencaminhamento sem resposta.
--
-- Só acrescenta. Nasce DESLIGADO: sem linha em `sla_config` (ou com `prazo_minutos` nulo) não há
-- selo, aviso nem reencaminhamento.
--
--   * `sla_config`: o prazo em minutos DENTRO do horário de atendimento (`NULL` = desligado), a
--     chave do reencaminhamento e o máximo por espera. `ativo_desde` e `reencaminhar_desde` marcam
--     quando cada um foi ligado: ligar não dispara avisos nem trocas pelo que já estava parado.
--   * `conversa_eventos.tipo` aceita `reencaminhamento` (a conversa voltou para a fila sem autor).

CREATE TABLE modulo_atendimento.sla_config (
  tenant_id UUID PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  prazo_minutos SMALLINT,
  reencaminhar BOOLEAN NOT NULL DEFAULT FALSE,
  max_reencaminhamentos SMALLINT NOT NULL DEFAULT 1,
  ativo_desde TIMESTAMPTZ,
  reencaminhar_desde TIMESTAMPTZ,
  atualizado_por_id UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT chk_atendimento_sla_prazo CHECK (
    prazo_minutos IS NULL OR prazo_minutos BETWEEN 5 AND 10080
  ),
  CONSTRAINT chk_atendimento_sla_max CHECK (max_reencaminhamentos BETWEEN 1 AND 5),
  CONSTRAINT chk_atendimento_sla_reencaminhar CHECK (NOT reencaminhar OR prazo_minutos IS NOT NULL),
  CONSTRAINT fk_atendimento_sla_usuario FOREIGN KEY (tenant_id, atualizado_por_id)
    REFERENCES public.usuarios (tenant_id, id) ON DELETE SET NULL (atualizado_por_id)
);

ALTER TABLE modulo_atendimento.sla_config ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_atendimento.sla_config
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
GRANT SELECT, INSERT, UPDATE ON modulo_atendimento.sla_config TO app_tenant;
REVOKE DELETE ON modulo_atendimento.sla_config FROM app_tenant;

ALTER TABLE modulo_atendimento.conversa_eventos
  DROP CONSTRAINT chk_atendimento_conversa_eventos_tipo;
ALTER TABLE modulo_atendimento.conversa_eventos
  ADD CONSTRAINT chk_atendimento_conversa_eventos_tipo CHECK (
    tipo IN ('atribuicao', 'transferencia', 'roteamento', 'reencaminhamento')
  );
