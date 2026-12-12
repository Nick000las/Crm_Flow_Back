-- M4 da sprint de negócio (docs/negocio/plano-sprint-negocio.md): impersonação
-- do suporte, pedida pelo MASTER e aprovada pelo DONO.
--
-- Decisões do dono (11/12/2026):
--   * Só o MASTER pede, com motivo, modo (`leitura` ou `acao`) e duração (até
--     24 h). O DONO aprova, podendo reduzir o modo e a duração (nunca
--     aumentar), ou recusa. O pedido sem resposta expira em 24 h; a sessão
--     aprovada expira sozinha e o DONO revoga quando quiser.
--   * No modo `acao` o suporte age como o usuário técnico "Suporte Matiz",
--     um por tenant (como o do bot, 0052). Ele nasce e fica inativo
--     (`chk_usuarios_suporte_inativo`): toda lista, seletor e destinatário,
--     que já filtram `ativo`, o deixa de fora, e o login o recusa.
--   * O DONO vê a trilha do que o suporte fez (`impersonacao_acoes`), que
--     só recebe linhas: UPDATE é recusado. Sai junto com o tenant (CASCADE).
--
-- O estado `expirada` não é gravado: vem de `expira_em` (regras.js).

ALTER TABLE usuarios DROP CONSTRAINT usuarios_role_check;
ALTER TABLE usuarios ADD CONSTRAINT usuarios_role_check
  CHECK (role IN ('MASTER','DONO','OPERADOR','BOT','SUPORTE'));
ALTER TABLE usuarios ADD CONSTRAINT chk_usuarios_suporte_inativo
  CHECK (role <> 'SUPORTE' OR ativo = FALSE);

CREATE UNIQUE INDEX uq_usuarios_suporte_por_tenant ON usuarios (tenant_id) WHERE role = 'SUPORTE';

CREATE TABLE public.impersonacoes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  -- O MASTER que pediu. Sem FK: o MASTER pode ser removido e a trilha fica;
  -- o e-mail é a cópia do momento.
  solicitante_usuario_id UUID NOT NULL,
  solicitante_email VARCHAR(255) NOT NULL,
  motivo VARCHAR(500) NOT NULL,
  modo_pedido VARCHAR(10) NOT NULL,
  duracao_pedida_minutos INTEGER NOT NULL,
  estado VARCHAR(12) NOT NULL DEFAULT 'pendente',
  -- O que o DONO aprovou (igual ou menor que o pedido).
  modo VARCHAR(10),
  duracao_minutos INTEGER,
  respondido_por UUID,
  respondido_em TIMESTAMPTZ,
  -- Pendente: fim do prazo de resposta. Aprovada: fim da sessão.
  expira_em TIMESTAMPTZ NOT NULL,
  encerrado_em TIMESTAMPTZ,
  encerrado_por UUID,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  UNIQUE (tenant_id, id),
  CONSTRAINT chk_impersonacoes_motivo CHECK (char_length(btrim(motivo)) BETWEEN 10 AND 500),
  CONSTRAINT chk_impersonacoes_modo_pedido CHECK (modo_pedido IN ('leitura', 'acao')),
  CONSTRAINT chk_impersonacoes_modo CHECK (modo IS NULL OR modo IN ('leitura', 'acao')),
  CONSTRAINT chk_impersonacoes_estado
    CHECK (estado IN ('pendente', 'aprovada', 'recusada', 'cancelada', 'revogada', 'encerrada')),
  CONSTRAINT chk_impersonacoes_duracao_pedida CHECK (duracao_pedida_minutos BETWEEN 15 AND 1440),
  -- O DONO só reduz: modo `acao` só se foi pedido, duração até a pedida.
  CONSTRAINT chk_impersonacoes_reduz_modo CHECK (modo IS NULL OR modo = 'leitura' OR modo_pedido = 'acao'),
  CONSTRAINT chk_impersonacoes_reduz_duracao
    CHECK (duracao_minutos IS NULL OR duracao_minutos BETWEEN 15 AND duracao_pedida_minutos),
  -- Aprovada (e o que vem dela) sempre diz o que foi aprovado e por quem.
  CONSTRAINT chk_impersonacoes_aprovada CHECK (
    estado NOT IN ('aprovada', 'revogada', 'encerrada')
    OR (modo IS NOT NULL AND duracao_minutos IS NOT NULL AND respondido_em IS NOT NULL)
  )
);

CREATE INDEX idx_impersonacoes_tenant_criado ON public.impersonacoes (tenant_id, criado_em DESC);

ALTER TABLE public.impersonacoes ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.impersonacoes
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
-- Sem DELETE: a trilha não se apaga (sai só com o tenant).
GRANT SELECT, INSERT, UPDATE ON public.impersonacoes TO app_tenant;

CREATE TABLE public.impersonacao_acoes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  impersonacao_id UUID NOT NULL,
  metodo VARCHAR(10) NOT NULL,
  -- O padrão da rota (`/crm/leads/:id`), mais os parâmetros (ids). Nunca a
  -- query string nem o corpo, que podem ter dado pessoal.
  rota VARCHAR(300) NOT NULL,
  parametros JSONB NOT NULL DEFAULT '{}'::jsonb,
  status_code SMALLINT NOT NULL,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT fk_impersonacao_acoes_impersonacao FOREIGN KEY (tenant_id, impersonacao_id)
    REFERENCES public.impersonacoes (tenant_id, id) ON DELETE CASCADE
);

CREATE INDEX idx_impersonacao_acoes_impersonacao
  ON public.impersonacao_acoes (tenant_id, impersonacao_id, criado_em DESC);

-- Só UPDATE é recusado: o DELETE em cascata da exclusão do tenant precisa passar.
CREATE TRIGGER trg_impersonacao_acoes_append_only
  BEFORE UPDATE ON public.impersonacao_acoes
  FOR EACH ROW EXECUTE FUNCTION public.bloquear_modificacao_append_only();

ALTER TABLE public.impersonacao_acoes ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.impersonacao_acoes
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
GRANT SELECT, INSERT ON public.impersonacao_acoes TO app_tenant;
