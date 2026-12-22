-- S3-B02 (AG-05): lista de espera da agenda.
--
-- Só cria tabelas; nada do que existe muda.
--
--   * `modulo_agenda.lista_de_espera` (agenda): quem quer um horário que não havia. Guarda só ids,
--     o período pedido (`data_de` a `data_ate`, no calendário do negócio, e a parte do dia) e o
--     estado. `aguardando` é a única ativa; `atendida` (a pessoa agendou algo compatível),
--     `removida` (pela equipe) e `expirada` são finais e carimbam `encerrada_em`. A entrada expira
--     em `expira_em` (o fim do período ou a validade do dono, o que vier antes). Uma entrada ativa
--     por pessoa e pedido igual (índice único parcial); a chave de idempotência é única por
--     tenant (a mesma chamada do bot não cria duas). `pessoa_id` e `conversa_id` são referências
--     soltas (CRM e atendimento são outros módulos), como na reserva. Serviço, profissional ou
--     unidade excluído leva a entrada junto (com o alvo nulo ela passaria a aceitar qualquer um).
--   * `modulo_atendimento.lista_de_espera_config`: o que o dono escolhe (avisos ligados, quantos
--     interessados por vez, a janela de resposta, a validade da entrada e o template de utilidade
--     aprovado na Meta). Sem linha vale o padrão do código.
--   * `modulo_atendimento.lista_de_espera_vagas`: cada horário liberado por cancelamento ou
--     remarcação. `UNIQUE (tenant_id, reserva_id, inicio)` é a idempotência do evento. A rodada
--     pega a vaga com posse (`posse_ate`) e avisa um lote por vez, esperando a janela de resposta.
--   * `modulo_atendimento.lista_de_espera_avisos`: um aviso por vaga e entrada (e por vaga e
--     pessoa): ninguém é avisado duas vezes da mesma vaga. `pendente` marca o aviso cuja janela de
--     resposta ainda corre; o índice único parcial por pessoa impede que duas vagas avisem a mesma
--     pessoa ao mesmo tempo (duas instâncias do worker inclusive). Nenhum texto de mensagem aqui.

CREATE TABLE modulo_agenda.lista_de_espera (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  pessoa_id UUID NOT NULL,
  conversa_id UUID,
  servico_id UUID,
  recurso_id UUID,
  unidade_id UUID,
  data_de DATE NOT NULL,
  data_ate DATE NOT NULL,
  periodo VARCHAR(10) NOT NULL DEFAULT 'qualquer',
  estado VARCHAR(12) NOT NULL DEFAULT 'aguardando',
  origem VARCHAR(10) NOT NULL,
  expira_em TIMESTAMPTZ NOT NULL,
  chave_idempotencia VARCHAR(200) NOT NULL,
  criado_por_id UUID,
  avisos INTEGER NOT NULL DEFAULT 0,
  ultimo_aviso_em TIMESTAMPTZ,
  encerrada_em TIMESTAMPTZ,
  encerrada_por_id UUID,
  reserva_id UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  UNIQUE (tenant_id, id),
  CONSTRAINT chk_agenda_espera_periodo CHECK (periodo IN ('manha', 'tarde', 'noite', 'qualquer')),
  CONSTRAINT chk_agenda_espera_estado CHECK (
    estado IN ('aguardando', 'atendida', 'removida', 'expirada')
  ),
  CONSTRAINT chk_agenda_espera_origem CHECK (origem IN ('bot', 'equipe', 'link')),
  CONSTRAINT chk_agenda_espera_datas CHECK (data_de <= data_ate),
  CONSTRAINT chk_agenda_espera_chave CHECK (length(btrim(chave_idempotencia)) > 0),
  CONSTRAINT chk_agenda_espera_encerrada CHECK ((estado = 'aguardando') = (encerrada_em IS NULL)),
  CONSTRAINT chk_agenda_espera_avisos CHECK (avisos >= 0),
  CONSTRAINT fk_agenda_espera_servico FOREIGN KEY (tenant_id, servico_id)
    REFERENCES modulo_agenda.servico (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_agenda_espera_recurso FOREIGN KEY (tenant_id, recurso_id)
    REFERENCES modulo_agenda.recurso (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_agenda_espera_unidade FOREIGN KEY (tenant_id, unidade_id)
    REFERENCES modulo_agenda.recurso (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_agenda_espera_criado_por FOREIGN KEY (tenant_id, criado_por_id)
    REFERENCES public.usuarios (tenant_id, id) ON DELETE SET NULL (criado_por_id),
  CONSTRAINT fk_agenda_espera_encerrada_por FOREIGN KEY (tenant_id, encerrada_por_id)
    REFERENCES public.usuarios (tenant_id, id) ON DELETE SET NULL (encerrada_por_id),
  CONSTRAINT fk_agenda_espera_reserva FOREIGN KEY (tenant_id, reserva_id)
    REFERENCES modulo_agenda.reserva (tenant_id, id) ON DELETE SET NULL (reserva_id)
);
CREATE UNIQUE INDEX uq_agenda_espera_chave
  ON modulo_agenda.lista_de_espera (tenant_id, chave_idempotencia);
CREATE UNIQUE INDEX uq_agenda_espera_pedido_ativo
  ON modulo_agenda.lista_de_espera (
    tenant_id,
    pessoa_id,
    COALESCE(servico_id, '00000000-0000-0000-0000-000000000000'::uuid),
    COALESCE(recurso_id, '00000000-0000-0000-0000-000000000000'::uuid),
    COALESCE(unidade_id, '00000000-0000-0000-0000-000000000000'::uuid),
    data_de,
    data_ate,
    periodo
  ) WHERE estado = 'aguardando';
CREATE INDEX idx_agenda_espera_fila
  ON modulo_agenda.lista_de_espera (tenant_id, created_at, id) WHERE estado = 'aguardando';
CREATE INDEX idx_agenda_espera_pessoa
  ON modulo_agenda.lista_de_espera (tenant_id, pessoa_id) WHERE estado = 'aguardando';
CREATE INDEX idx_agenda_espera_expira
  ON modulo_agenda.lista_de_espera (tenant_id, expira_em) WHERE estado = 'aguardando';
CREATE INDEX idx_agenda_espera_lista
  ON modulo_agenda.lista_de_espera (tenant_id, estado, created_at DESC, id);

ALTER TABLE modulo_agenda.lista_de_espera ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_agenda.lista_de_espera
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);

-- A entrada não se apaga pela aplicação: é removida (estado). DELETE só com o dono do banco.
GRANT SELECT, INSERT, UPDATE ON modulo_agenda.lista_de_espera TO app_tenant;
REVOKE DELETE ON modulo_agenda.lista_de_espera FROM app_tenant;

CREATE TABLE modulo_atendimento.lista_de_espera_config (
  tenant_id UUID PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  avisos_ativos BOOLEAN NOT NULL DEFAULT TRUE,
  lote SMALLINT NOT NULL DEFAULT 1,
  janela_resposta_minutos INTEGER NOT NULL DEFAULT 60,
  validade_dias INTEGER NOT NULL DEFAULT 30,
  template JSONB,
  configurado_por_id UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT chk_atendimento_espera_config_lote CHECK (lote BETWEEN 1 AND 5),
  CONSTRAINT chk_atendimento_espera_config_janela CHECK (
    janela_resposta_minutos BETWEEN 15 AND 1440
  ),
  CONSTRAINT chk_atendimento_espera_config_validade CHECK (validade_dias BETWEEN 1 AND 90),
  CONSTRAINT chk_atendimento_espera_config_template CHECK (
    template IS NULL OR jsonb_typeof(template) = 'object'
  ),
  CONSTRAINT fk_atendimento_espera_config_usuario FOREIGN KEY (tenant_id, configurado_por_id)
    REFERENCES public.usuarios (tenant_id, id) ON DELETE SET NULL (configurado_por_id)
);

ALTER TABLE modulo_atendimento.lista_de_espera_config ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_atendimento.lista_de_espera_config
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
GRANT SELECT, INSERT, UPDATE ON modulo_atendimento.lista_de_espera_config TO app_tenant;
REVOKE DELETE ON modulo_atendimento.lista_de_espera_config FROM app_tenant;

CREATE TABLE modulo_atendimento.lista_de_espera_vagas (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  reserva_id UUID NOT NULL,
  recurso_id UUID NOT NULL,
  servico_id UUID,
  pessoa_id UUID,
  inicio TIMESTAMPTZ NOT NULL,
  fim TIMESTAMPTZ NOT NULL,
  estado VARCHAR(12) NOT NULL DEFAULT 'aberta',
  motivo VARCHAR(30),
  rodadas INTEGER NOT NULL DEFAULT 0,
  proxima_rodada_em TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  posse_ate TIMESTAMPTZ,
  encerrada_em TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, reserva_id, inicio),
  CONSTRAINT chk_atendimento_espera_vaga_estado CHECK (estado IN ('aberta', 'encerrada')),
  CONSTRAINT chk_atendimento_espera_vaga_encerrada CHECK (
    (estado = 'encerrada') = (encerrada_em IS NOT NULL AND motivo IS NOT NULL)
  ),
  CONSTRAINT chk_atendimento_espera_vaga_intervalo CHECK (inicio < fim),
  CONSTRAINT chk_atendimento_espera_vaga_rodadas CHECK (rodadas >= 0)
);
CREATE INDEX idx_atendimento_espera_vaga_aberta
  ON modulo_atendimento.lista_de_espera_vagas (tenant_id, proxima_rodada_em) WHERE estado = 'aberta';
CREATE INDEX idx_atendimento_espera_vaga_aberta_global
  ON modulo_atendimento.lista_de_espera_vagas (proxima_rodada_em) WHERE estado = 'aberta';

ALTER TABLE modulo_atendimento.lista_de_espera_vagas ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_atendimento.lista_de_espera_vagas
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
GRANT SELECT, INSERT, UPDATE ON modulo_atendimento.lista_de_espera_vagas TO app_tenant;
REVOKE DELETE ON modulo_atendimento.lista_de_espera_vagas FROM app_tenant;

CREATE TABLE modulo_atendimento.lista_de_espera_avisos (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  vaga_id UUID NOT NULL,
  entrada_id UUID NOT NULL,
  pessoa_id UUID NOT NULL,
  rodada INTEGER NOT NULL,
  estado VARCHAR(12) NOT NULL DEFAULT 'tentando',
  motivo VARCHAR(40),
  forma VARCHAR(12),
  pendente BOOLEAN NOT NULL DEFAULT TRUE,
  conversa_id UUID,
  mensagem_id UUID,
  responder_ate TIMESTAMPTZ,
  enviado_em TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, vaga_id, entrada_id),
  UNIQUE (tenant_id, vaga_id, pessoa_id),
  CONSTRAINT chk_atendimento_espera_aviso_estado CHECK (
    estado IN ('tentando', 'enviado', 'nao_enviado', 'falhou')
  ),
  CONSTRAINT chk_atendimento_espera_aviso_forma CHECK (
    forma IS NULL OR forma IN ('texto', 'template')
  ),
  CONSTRAINT chk_atendimento_espera_aviso_enviado CHECK (
    (estado = 'enviado') = (enviado_em IS NOT NULL)
  ),
  CONSTRAINT chk_atendimento_espera_aviso_rodada CHECK (rodada >= 1),
  CONSTRAINT fk_atendimento_espera_aviso_vaga FOREIGN KEY (tenant_id, vaga_id)
    REFERENCES modulo_atendimento.lista_de_espera_vagas (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_atendimento_espera_aviso_conversa FOREIGN KEY (tenant_id, conversa_id)
    REFERENCES modulo_atendimento.conversas (tenant_id, id) ON DELETE SET NULL (conversa_id),
  CONSTRAINT fk_atendimento_espera_aviso_mensagem FOREIGN KEY (tenant_id, mensagem_id)
    REFERENCES modulo_atendimento.mensagens (tenant_id, id) ON DELETE SET NULL (mensagem_id)
);
-- Uma pessoa espera a resposta de uma vaga por vez (vale entre instâncias do worker).
CREATE UNIQUE INDEX uq_atendimento_espera_aviso_pendente
  ON modulo_atendimento.lista_de_espera_avisos (tenant_id, pessoa_id) WHERE pendente;
CREATE INDEX idx_atendimento_espera_aviso_entrada
  ON modulo_atendimento.lista_de_espera_avisos (tenant_id, entrada_id);

ALTER TABLE modulo_atendimento.lista_de_espera_avisos ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_atendimento.lista_de_espera_avisos
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
GRANT SELECT, INSERT, UPDATE ON modulo_atendimento.lista_de_espera_avisos TO app_tenant;
REVOKE DELETE ON modulo_atendimento.lista_de_espera_avisos FROM app_tenant;
