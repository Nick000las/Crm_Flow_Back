-- S2-E01 (CRM-12, docs/bot/contratos.md C1): eventos da conversa no outbox. Automações e
-- métricas leem a conversa pelos consumidores de `#core/eventos`, como já leem o CRM.
--
-- Decisões:
--   * Tabela própria do atendimento, no mesmo desenho do `modulo_crm.crm_event` (0037, 0050,
--     0051): o core não lê `modulo_atendimento`; lê pela `fonteDeEventos` do módulo.
--   * Gravada SEMPRE na transação da mudança (evento e mudança entram juntos ou nenhum dos
--     dois). `txid` vem do DEFAULT `pg_current_xact_id()` e `seq` de uma identity: a posição
--     do cursor é `(txid, seq)`, como no CRM.
--   * `payload` leva só ids, chaves fixas e a versão do evento: nunca texto da mensagem, nome
--     ou telefone.
--   * `chave_idempotencia`: quando a mudança tem identidade natural (a mensagem, a conversa
--     aberta, a linha do histórico), o mesmo evento não entra duas vezes
--     (`ON CONFLICT DO NOTHING`). Nula quando a própria mudança já é condicional (o UPDATE só
--     acontece uma vez); quem consome deduplica pelo `id`.
--   * `criado_em` com fuso (TIMESTAMPTZ): a limpeza compara direto com o horário do core.
--   * Append-only: nenhuma coluna muda depois de gravada. O `app_tenant` só lê e insere; a
--     limpeza (`#core/eventos`, cliente administrativo) apaga.
--   * Sem FK para a conversa: o evento é histórico e não segura a exclusão dela (retenção).
--     A FK de tenant leva os eventos junto com o tenant.

CREATE TABLE modulo_atendimento.atendimento_event (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  tipo VARCHAR(60) NOT NULL,
  entidade VARCHAR(30) NOT NULL,
  entidade_id UUID NOT NULL,
  payload JSONB NOT NULL,
  chave_idempotencia VARCHAR(200),
  criado_em TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  txid xid8 NOT NULL DEFAULT pg_current_xact_id(),
  seq BIGINT GENERATED ALWAYS AS IDENTITY,

  UNIQUE (tenant_id, id)
);

-- Leitura do consumidor: os eventos de um tenant depois da posição dele.
CREATE INDEX idx_atendimento_event_tenant_txid_seq ON modulo_atendimento.atendimento_event
  (tenant_id, txid, seq);
-- Descoberta dos tenants com evento novo, entre todos os tenants.
CREATE INDEX idx_atendimento_event_txid ON modulo_atendimento.atendimento_event (txid, tenant_id);
-- Idempotência de quem grava.
CREATE UNIQUE INDEX uq_atendimento_event_chave ON modulo_atendimento.atendimento_event
  (tenant_id, chave_idempotencia) WHERE chave_idempotencia IS NOT NULL;

CREATE FUNCTION modulo_atendimento.bloquear_edicao_atendimento_event() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'atendimento_event é append-only';
END $$;
CREATE TRIGGER trg_atendimento_event_append_only BEFORE UPDATE ON modulo_atendimento.atendimento_event
  FOR EACH ROW EXECUTE FUNCTION modulo_atendimento.bloquear_edicao_atendimento_event();

-- RLS e GRANT.
ALTER TABLE modulo_atendimento.atendimento_event ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_atendimento.atendimento_event
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
GRANT SELECT, INSERT ON modulo_atendimento.atendimento_event TO app_tenant;
-- Os privilégios padrão (0004, 0006) dariam UPDATE e DELETE: tira os dois.
REVOKE UPDATE, DELETE ON modulo_atendimento.atendimento_event FROM app_tenant;
