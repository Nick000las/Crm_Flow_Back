-- S2-B02 (C14 e C1, docs/bot/contratos.md): eventos da agenda no outbox. Terceira fonte do
-- C1, no mesmo desenho do `modulo_atendimento.atendimento_event` (0111) e do
-- `modulo_crm.crm_event` (0037, 0050, 0051): o core lê pela `fonteDeEventos` do módulo.
--
-- Decisões:
--   * Gravada SEMPRE na transação da mudança da reserva. `txid` vem de
--     `pg_current_xact_id()` e `seq` de uma identity: a posição do cursor é `(txid, seq)`.
--   * `payload` leva só ids, códigos fixos, instantes e a versão do evento: nunca nome,
--     telefone ou texto livre.
--   * `chave_idempotencia` única por tenant (`<tipo>:<reservaId>` e, na remarcação, com o
--     instante novo): o mesmo evento não entra duas vezes.
--   * Append-only: o `app_tenant` só lê e insere; a limpeza (`#core/eventos`, cliente
--     administrativo) apaga. Sem FK para a reserva: o evento é histórico.

CREATE TABLE modulo_agenda.agenda_event (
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

CREATE INDEX idx_agenda_event_tenant_txid_seq ON modulo_agenda.agenda_event
  (tenant_id, txid, seq);
CREATE INDEX idx_agenda_event_txid ON modulo_agenda.agenda_event (txid, tenant_id);
CREATE UNIQUE INDEX uq_agenda_event_chave ON modulo_agenda.agenda_event
  (tenant_id, chave_idempotencia) WHERE chave_idempotencia IS NOT NULL;

CREATE FUNCTION modulo_agenda.bloquear_edicao_agenda_event() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'agenda_event é append-only';
END $$;
CREATE TRIGGER trg_agenda_event_append_only BEFORE UPDATE ON modulo_agenda.agenda_event
  FOR EACH ROW EXECUTE FUNCTION modulo_agenda.bloquear_edicao_agenda_event();

ALTER TABLE modulo_agenda.agenda_event ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_agenda.agenda_event
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
GRANT SELECT, INSERT ON modulo_agenda.agenda_event TO app_tenant;
-- Os privilégios padrão da 0116 dariam UPDATE e DELETE: tira os dois.
REVOKE UPDATE, DELETE ON modulo_agenda.agenda_event FROM app_tenant;
