-- S3-B01: o link PÚBLICO de autoagendamento (por empresa, unidade ou profissional). O cliente
-- abre a página sem login, escolhe serviço, dia e horário e reserva na MESMA
-- `modulo_agenda.reserva` (mesma trava contra duplo agendamento da 0143).
--
-- Aditiva: duas tabelas novas e a lista de origens da reserva ganha `link`. Nenhum dado muda.
--
-- Decisões:
--   * O token não fica no banco: só o SHA-256 (a rota pública busca por ele, sem saber o
--     tenant) e uma cópia cifrada com AES-256-GCM, para o dono copiar de novo. É o desenho do
--     link de formulário (0044).
--   * Desligado por padrão: o link nasce com `ligado = FALSE` e só o dono liga. Desligar guarda
--     o endereço; revogar mata o token para sempre (o próximo link é outro endereço).
--   * Um link vigente (não revogado) por empresa, por unidade e por profissional.
--   * `reserva_pelo_link` guarda o aceite do aviso de privacidade (versão e instante) de cada
--     reserva feita pela página, e conta as reservas futuras por pessoa (o limite por telefone).
--     Só ids: nome e telefone ficam no CRM. Sem IP.

ALTER TABLE modulo_agenda.reserva
  DROP CONSTRAINT chk_agenda_reserva_origem,
  ADD CONSTRAINT chk_agenda_reserva_origem CHECK (
    origem IN ('bot', 'equipe', 'automacao', 'link')
  );

CREATE TABLE modulo_agenda.link_de_agendamento (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  escopo VARCHAR(20) NOT NULL,
  recurso_id UUID,
  token_hash BYTEA NOT NULL,
  token_cifrado BYTEA NOT NULL,
  ligado BOOLEAN NOT NULL DEFAULT FALSE,
  revogado_em TIMESTAMPTZ,
  revogado_por_id UUID,
  criado_por_id UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  UNIQUE (tenant_id, id),
  CONSTRAINT chk_agenda_link_escopo CHECK (escopo IN ('empresa', 'unidade', 'profissional')),
  CONSTRAINT chk_agenda_link_recurso CHECK ((escopo = 'empresa') = (recurso_id IS NULL)),
  CONSTRAINT chk_agenda_link_revogado_desligado CHECK (revogado_em IS NULL OR NOT ligado),
  CONSTRAINT chk_agenda_link_hash CHECK (octet_length(token_hash) = 32),
  CONSTRAINT fk_agenda_link_recurso FOREIGN KEY (tenant_id, recurso_id)
    REFERENCES modulo_agenda.recurso (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_agenda_link_criado_por FOREIGN KEY (tenant_id, criado_por_id)
    REFERENCES public.usuarios (tenant_id, id) ON DELETE SET NULL (criado_por_id),
  CONSTRAINT fk_agenda_link_revogado_por FOREIGN KEY (tenant_id, revogado_por_id)
    REFERENCES public.usuarios (tenant_id, id) ON DELETE SET NULL (revogado_por_id)
);
-- A rota pública busca só pelo hash, sem saber o tenant.
CREATE UNIQUE INDEX uq_agenda_link_token ON modulo_agenda.link_de_agendamento (token_hash);
-- Dois cliques em "Ligar" ao mesmo tempo geram um link só.
CREATE UNIQUE INDEX uq_agenda_link_vigente
  ON modulo_agenda.link_de_agendamento (
    tenant_id,
    escopo,
    COALESCE(recurso_id, '00000000-0000-0000-0000-000000000000'::uuid)
  )
  WHERE revogado_em IS NULL;

ALTER TABLE modulo_agenda.link_de_agendamento ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_agenda.link_de_agendamento
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
-- Revogar é UPDATE: o link não se apaga pela aplicação (só com o recurso ou o tenant).
GRANT SELECT, INSERT, UPDATE ON modulo_agenda.link_de_agendamento TO app_tenant;
REVOKE DELETE ON modulo_agenda.link_de_agendamento FROM app_tenant;

CREATE TABLE modulo_agenda.reserva_pelo_link (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  link_id UUID NOT NULL,
  pessoa_id UUID NOT NULL,
  -- Nulo só enquanto a reserva está sendo feita (a vaga do limite por telefone fica presa).
  reserva_id UUID,
  aviso_versao SMALLINT NOT NULL,
  aceite_em TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  UNIQUE (tenant_id, id),
  CONSTRAINT chk_agenda_reserva_pelo_link_aviso CHECK (aviso_versao > 0),
  CONSTRAINT fk_agenda_reserva_pelo_link_link FOREIGN KEY (tenant_id, link_id)
    REFERENCES modulo_agenda.link_de_agendamento (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_agenda_reserva_pelo_link_reserva FOREIGN KEY (tenant_id, reserva_id)
    REFERENCES modulo_agenda.reserva (tenant_id, id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX uq_agenda_reserva_pelo_link_reserva
  ON modulo_agenda.reserva_pelo_link (tenant_id, reserva_id) WHERE reserva_id IS NOT NULL;
CREATE INDEX idx_agenda_reserva_pelo_link_pessoa
  ON modulo_agenda.reserva_pelo_link (tenant_id, pessoa_id, created_at);

ALTER TABLE modulo_agenda.reserva_pelo_link ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_agenda.reserva_pelo_link
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
-- DELETE só para soltar a vaga de uma reserva que não chegou a ser gravada.
GRANT SELECT, INSERT, UPDATE, DELETE ON modulo_agenda.reserva_pelo_link TO app_tenant;
