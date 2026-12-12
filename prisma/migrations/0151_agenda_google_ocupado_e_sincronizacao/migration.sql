-- S2-B04 (D-S2-4): o cache de ocupado lido do Google e o estado da sincronização de escrita de
-- cada reserva com o Google Calendar.
--
-- Decisões:
--   * `google_ocupado` guarda SÓ o intervalo e o id do evento do Google (nunca título,
--     descrição ou convidados). É cache: a leitura nova de um vínculo troca as linhas dele
--     inteiras. Se o Google falhar, a disponibilidade usa estas linhas (último cache válido) e
--     marca `google_indisponivel`; a reserva nunca trava por isso.
--   * `google_sincronizacao` é o outbox da escrita, uma linha por reserva (`UNIQUE`): o
--     consumidor `agenda_google` do C1 marca `pendente` a cada mudança da reserva e o worker
--     reconcilia com o Google (só reservas CONFIRMADAS viram evento; cancelada ou pendente
--     remove). `evento_externo_id` e `calendario_id` dizem onde o evento está (idempotência:
--     o id do evento é derivado do id da reserva). Falha: espera crescente em
--     `proxima_tentativa_em`; na última tentativa, `falhou` até alguém reprocessar.
--   * `conexao_id` é a conexão que criou o evento (para remover/atualizar mesmo se o vínculo
--     mudar). Desconectar zera (`SET NULL`): o evento fica no Google.

CREATE TABLE modulo_agenda.google_ocupado (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  vinculo_id UUID NOT NULL,
  evento_id VARCHAR(1024) NOT NULL,
  inicio TIMESTAMPTZ NOT NULL,
  fim TIMESTAMPTZ NOT NULL,

  UNIQUE (tenant_id, id),
  CONSTRAINT chk_agenda_google_ocupado_intervalo CHECK (inicio < fim),
  CONSTRAINT fk_agenda_google_ocupado_vinculo FOREIGN KEY (tenant_id, vinculo_id)
    REFERENCES modulo_agenda.google_vinculo (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX idx_agenda_google_ocupado_vinculo
  ON modulo_agenda.google_ocupado (tenant_id, vinculo_id, inicio);

ALTER TABLE modulo_agenda.google_ocupado ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_agenda.google_ocupado
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
GRANT SELECT, INSERT, DELETE ON modulo_agenda.google_ocupado TO app_tenant;
REVOKE UPDATE ON modulo_agenda.google_ocupado FROM app_tenant;

CREATE TABLE modulo_agenda.google_sincronizacao (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  reserva_id UUID NOT NULL,
  conexao_id UUID,
  calendario_id VARCHAR(1024),
  evento_externo_id VARCHAR(1024),
  estado VARCHAR(20) NOT NULL DEFAULT 'pendente',
  tentativas INTEGER NOT NULL DEFAULT 0,
  proxima_tentativa_em TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  ultimo_erro_codigo VARCHAR(60),
  sincronizada_em TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, reserva_id),
  CONSTRAINT chk_agenda_google_sinc_estado CHECK (
    estado IN ('pendente', 'sincronizada', 'falhou')
  ),
  CONSTRAINT chk_agenda_google_sinc_tentativas CHECK (tentativas >= 0),
  CONSTRAINT chk_agenda_google_sinc_evento CHECK (
    evento_externo_id IS NULL OR calendario_id IS NOT NULL
  ),
  CONSTRAINT fk_agenda_google_sinc_reserva FOREIGN KEY (tenant_id, reserva_id)
    REFERENCES modulo_agenda.reserva (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_agenda_google_sinc_conexao FOREIGN KEY (tenant_id, conexao_id)
    REFERENCES modulo_agenda.google_conexao (tenant_id, id) ON DELETE SET NULL (conexao_id)
);
-- A varredura do worker (todos os tenants, cliente administrativo): pendentes vencidas.
CREATE INDEX idx_agenda_google_sinc_pendente
  ON modulo_agenda.google_sincronizacao (proxima_tentativa_em, tenant_id)
  WHERE estado = 'pendente';
CREATE INDEX idx_agenda_google_sinc_conexao
  ON modulo_agenda.google_sincronizacao (tenant_id, conexao_id) WHERE conexao_id IS NOT NULL;

ALTER TABLE modulo_agenda.google_sincronizacao ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_agenda.google_sincronizacao
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
GRANT SELECT, INSERT, UPDATE ON modulo_agenda.google_sincronizacao TO app_tenant;
REVOKE DELETE ON modulo_agenda.google_sincronizacao FROM app_tenant;
