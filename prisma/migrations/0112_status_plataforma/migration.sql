-- M4 da sprint de negócio: página de status pública da plataforma.
--
-- Decisões do dono (11/12/2026): feita por nós, com destino plugável
-- (`#core/status`); checagem automática a cada minuto, incidente e
-- manutenção publicados pelo MASTER (sobrepõem o automático), histórico de
-- 90 dias e inscrição para aviso (o envio fica para a M6).
--
-- Todas globais (rls-coverage.test.js, TABELAS_GLOBAIS): sem `tenant_id`, e o
-- `app_tenant` sem GRANT. Só o core escreve, pelo admin.

-- Uma linha por componente e minuto: duas instâncias do job gravam uma só.
CREATE TABLE public.status_checagens (
  componente VARCHAR(30) NOT NULL,
  minuto TIMESTAMPTZ NOT NULL,
  estado VARCHAR(12) NOT NULL,
  latencia_ms INTEGER,
  -- Falha (código curto) ou taxa da janela, nunca dado de cliente.
  detalhe VARCHAR(120),

  PRIMARY KEY (componente, minuto),
  CONSTRAINT chk_status_checagens_estado
    CHECK (estado IN ('operacional', 'degradado', 'parcial', 'fora', 'manutencao')),
  CONSTRAINT chk_status_checagens_minuto CHECK (minuto = date_trunc('minute', minuto))
);

CREATE INDEX idx_status_checagens_minuto ON public.status_checagens (minuto);

CREATE TABLE public.status_incidentes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tipo VARCHAR(12) NOT NULL,
  titulo VARCHAR(200) NOT NULL,
  -- Estado que o incidente impõe aos componentes enquanto está aberto.
  impacto VARCHAR(12) NOT NULL,
  estado VARCHAR(14) NOT NULL,
  componentes TEXT[] NOT NULL,
  -- Manutenção: a janela programada.
  inicio_previsto TIMESTAMPTZ,
  fim_previsto TIMESTAMPTZ,
  criado_por UUID,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  resolvido_em TIMESTAMPTZ,

  CONSTRAINT chk_status_incidentes_tipo CHECK (tipo IN ('incidente', 'manutencao')),
  CONSTRAINT chk_status_incidentes_impacto
    CHECK (impacto IN ('degradado', 'parcial', 'fora', 'manutencao')),
  CONSTRAINT chk_status_incidentes_estado CHECK (
    (tipo = 'incidente' AND estado IN ('investigando', 'identificado', 'monitorando', 'resolvido'))
    OR (tipo = 'manutencao' AND estado IN ('agendada', 'em_andamento', 'concluida'))
  ),
  CONSTRAINT chk_status_incidentes_componentes CHECK (cardinality(componentes) > 0),
  CONSTRAINT chk_status_incidentes_janela CHECK (
    tipo <> 'manutencao'
    OR (inicio_previsto IS NOT NULL AND fim_previsto IS NOT NULL AND fim_previsto > inicio_previsto)
  ),
  CONSTRAINT chk_status_incidentes_resolvido
    CHECK ((estado IN ('resolvido', 'concluida')) = (resolvido_em IS NOT NULL))
);

CREATE INDEX idx_status_incidentes_aberto ON public.status_incidentes (criado_em DESC)
  WHERE resolvido_em IS NULL;

-- Linha do tempo: só acrescenta.
CREATE TABLE public.status_atualizacoes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  incidente_id UUID NOT NULL REFERENCES public.status_incidentes(id) ON DELETE CASCADE,
  estado VARCHAR(14) NOT NULL,
  mensagem VARCHAR(2000) NOT NULL,
  criado_por UUID,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX idx_status_atualizacoes_incidente
  ON public.status_atualizacoes (incidente_id, criado_em);

CREATE TRIGGER trg_status_atualizacoes_append_only
  BEFORE UPDATE ON public.status_atualizacoes
  FOR EACH ROW EXECUTE FUNCTION public.bloquear_modificacao_append_only();

-- Inscrição para aviso. O token de cancelamento é guardado só em hash
-- (SHA-256); a confirmação por e-mail (double opt-in) entra com o envio, na M6.
CREATE TABLE public.status_inscricoes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email VARCHAR(255) NOT NULL,
  token_hash CHAR(64) NOT NULL UNIQUE,
  confirmado_em TIMESTAMPTZ,
  cancelado_em TIMESTAMPTZ,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT chk_status_inscricoes_email CHECK (email = lower(email))
);

CREATE UNIQUE INDEX uq_status_inscricoes_email_ativa
  ON public.status_inscricoes (email) WHERE cancelado_em IS NULL;
