-- S2-B02 (C14, docs/bot/contratos.md; docs/produto/agenda.md): a reserva de um horário de um
-- recurso, com a trava contra duplo agendamento NO BANCO (teste 8 da Sprint 2).
--
-- Decisões:
--   * A trava é uma restrição de exclusão (`EXCLUDE USING gist`) por tenant e recurso sobre o
--     intervalo ocupado `[inicio, ocupado_ate)`, só entre reservas ativas (pendente ou
--     confirmada). Duas transações que tentam o mesmo horário: a segunda espera a primeira e,
--     se ela confirmou, recebe `23P01` (exclusion_violation). Vale para qualquer caminho de
--     escrita, inclusive um que esqueça a checagem do service.
--   * `btree_gist` já existe desde a 0001 (como o `EXCLUDE` do expediente, 0117). A migration
--     não cria extensão: no Neon ela foi criada pelo dono do banco, sem superusuário.
--   * `ocupado_ate` = `fim` + o intervalo do serviço (limpeza, descanso) no momento da reserva:
--     o intervalo ocupa o recurso, mas não é do cliente. Fica gravado para a trava não depender
--     do serviço (que pode mudar ou ser excluído depois).
--   * Estados: `pendente_confirmacao` (segura o horário até `expira_em`), `confirmada` e
--     `cancelada`. A expiração não muda sozinha a linha (o banco não tem relógio numa
--     restrição): quem reserva expira, na mesma transação e sob a trava do recurso, as
--     pendentes vencidas daquele recurso antes de inserir (cancelada com motivo `expirada`).
--   * Idempotência: `chave_idempotencia` única por tenant. A mesma chave devolve a mesma
--     reserva (o service compara o pedido).
--   * `pessoa_id` é a pessoa do CRM: só o id, sem FK (o CRM é outro módulo; mesma decisão das
--     conversas do atendimento). Nenhum dado pessoal aqui.
--   * Excluir o recurso com reserva é recusado (`NO ACTION`, conferido no fim do comando, para
--     a exclusão do tenant em cascata levar os dois juntos): a agenda desativa, não apaga
--     histórico. O serviço excluído só zera o vínculo.

CREATE TABLE modulo_agenda.reserva (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  recurso_id UUID NOT NULL,
  servico_id UUID,
  pessoa_id UUID,
  inicio TIMESTAMPTZ NOT NULL,
  fim TIMESTAMPTZ NOT NULL,
  ocupado_ate TIMESTAMPTZ NOT NULL,
  estado VARCHAR(30) NOT NULL,
  expira_em TIMESTAMPTZ,
  origem VARCHAR(20) NOT NULL,
  chave_idempotencia VARCHAR(200) NOT NULL,
  criado_por_id UUID,
  confirmada_em TIMESTAMPTZ,
  cancelada_em TIMESTAMPTZ,
  cancelada_por_id UUID,
  motivo_cancelamento VARCHAR(20),
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  UNIQUE (tenant_id, id),
  CONSTRAINT chk_agenda_reserva_estado CHECK (
    estado IN ('pendente_confirmacao', 'confirmada', 'cancelada')
  ),
  CONSTRAINT chk_agenda_reserva_origem CHECK (origem IN ('bot', 'equipe', 'automacao')),
  CONSTRAINT chk_agenda_reserva_intervalo CHECK (inicio < fim AND fim <= ocupado_ate),
  CONSTRAINT chk_agenda_reserva_chave CHECK (length(btrim(chave_idempotencia)) > 0),
  CONSTRAINT chk_agenda_reserva_expira CHECK (
    estado <> 'pendente_confirmacao' OR expira_em IS NOT NULL
  ),
  CONSTRAINT chk_agenda_reserva_cancelada CHECK (
    (estado = 'cancelada') = (cancelada_em IS NOT NULL AND motivo_cancelamento IS NOT NULL)
  ),
  CONSTRAINT chk_agenda_reserva_motivo CHECK (
    motivo_cancelamento IS NULL OR motivo_cancelamento IN ('cliente', 'equipe', 'expirada')
  ),
  CONSTRAINT fk_agenda_reserva_recurso FOREIGN KEY (tenant_id, recurso_id)
    REFERENCES modulo_agenda.recurso (tenant_id, id) ON DELETE NO ACTION,
  CONSTRAINT fk_agenda_reserva_servico FOREIGN KEY (tenant_id, servico_id)
    REFERENCES modulo_agenda.servico (tenant_id, id) ON DELETE SET NULL (servico_id),
  CONSTRAINT fk_agenda_reserva_criado_por FOREIGN KEY (tenant_id, criado_por_id)
    REFERENCES public.usuarios (tenant_id, id) ON DELETE SET NULL (criado_por_id),
  CONSTRAINT fk_agenda_reserva_cancelada_por FOREIGN KEY (tenant_id, cancelada_por_id)
    REFERENCES public.usuarios (tenant_id, id) ON DELETE SET NULL (cancelada_por_id),
  -- A trava contra duplo agendamento (teste 8).
  CONSTRAINT ex_agenda_reserva_sobreposicao EXCLUDE USING gist (
    tenant_id WITH =,
    recurso_id WITH =,
    tstzrange(inicio, ocupado_ate, '[)') WITH &&
  ) WHERE (estado IN ('pendente_confirmacao', 'confirmada'))
);
CREATE UNIQUE INDEX uq_agenda_reserva_chave
  ON modulo_agenda.reserva (tenant_id, chave_idempotencia);
CREATE INDEX idx_agenda_reserva_recurso_inicio
  ON modulo_agenda.reserva (tenant_id, recurso_id, inicio)
  WHERE estado IN ('pendente_confirmacao', 'confirmada');
CREATE INDEX idx_agenda_reserva_pessoa
  ON modulo_agenda.reserva (tenant_id, pessoa_id, inicio) WHERE pessoa_id IS NOT NULL;
CREATE INDEX idx_agenda_reserva_pendente
  ON modulo_agenda.reserva (tenant_id, expira_em) WHERE estado = 'pendente_confirmacao';
CREATE INDEX idx_agenda_reserva_servico
  ON modulo_agenda.reserva (tenant_id, servico_id) WHERE servico_id IS NOT NULL;

ALTER TABLE modulo_agenda.reserva ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_agenda.reserva
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);

-- Reserva não se apaga pela aplicação: cancela. O DELETE fica só com o dono (tenant excluído).
GRANT SELECT, INSERT, UPDATE ON modulo_agenda.reserva TO app_tenant;
REVOKE DELETE ON modulo_agenda.reserva FROM app_tenant;
