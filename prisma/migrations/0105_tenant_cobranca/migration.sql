-- M1 da sprint de negócio (docs/negocio/plano-sprint-negocio.md): status do
-- tenant com histórico, origem da cobrança e pagamento manual.
--
-- Decisões do dono (10/12/2026):
--   * Os nomes de status seguem os da 0001 (`active`, `past_due`); nada muda
--     no CHECK de `tenants.status`.
--   * Toda troca de status ou de origem da cobrança exige motivo (10 a 500
--     caracteres) e fica num histórico de plataforma: só o MASTER lê, e ele
--     sobrevive à exclusão do tenant. Por isso `alvo_tenant_id` não tem FK e o
--     `app_tenant` não recebe GRANT (tabela global; ver rls-coverage.test.js).
--   * O pagamento manual é uma linha de `cobrancas` (`origem = 'manual'`,
--     `status = 'paga'`), com forma de uma lista fixa, vencimento próprio e
--     observação interna. O tenant LÊ as próprias cobranças, sem a observação
--     nem o autor (GRANT por coluna), e não escreve nelas.

-- ── Tenant ──────────────────────────────────────────────────────────────────
ALTER TABLE public.tenants
  ADD COLUMN origem_cobranca VARCHAR(20) NOT NULL DEFAULT 'manual',
  ADD COLUMN status_alterado_em TIMESTAMPTZ,
  ADD CONSTRAINT chk_tenants_origem_cobranca CHECK (origem_cobranca IN ('manual', 'asaas'));

-- `cancelado_em` passa a acompanhar o status (a troca preenche e limpa). O
-- tenant que já estava `cancelado` sem a data ganha a de agora, para os jobs
-- (que filtram por `cancelado_em`) pararem também nele.
UPDATE public.tenants
SET cancelado_em = CURRENT_TIMESTAMP
WHERE status = 'cancelado' AND cancelado_em IS NULL;

-- ── Histórico de alterações (plataforma) ────────────────────────────────────
CREATE TABLE public.tenant_alteracoes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  -- Sem FK de propósito: a linha fica depois que o tenant é excluído.
  alvo_tenant_id UUID NOT NULL,
  campo VARCHAR(30) NOT NULL,
  de VARCHAR(30) NOT NULL,
  para VARCHAR(30) NOT NULL,
  motivo VARCHAR(500) NOT NULL,
  -- Quem trocou. Sem FK: o MASTER pode ser removido e a trilha fica; o e-mail
  -- é a cópia do momento. Nulo só para troca automática (régua do M1.2).
  autor_usuario_id UUID,
  autor_email VARCHAR(255),
  criado_em TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT chk_tenant_alteracoes_campo CHECK (campo IN ('status', 'origem_cobranca')),
  CONSTRAINT chk_tenant_alteracoes_motivo CHECK (char_length(btrim(motivo)) BETWEEN 10 AND 500)
);

CREATE INDEX idx_tenant_alteracoes_alvo ON public.tenant_alteracoes (alvo_tenant_id, criado_em DESC);

CREATE FUNCTION public.bloquear_modificacao_append_only()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION '% é append-only: UPDATE/DELETE não permitido', TG_TABLE_NAME;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_tenant_alteracoes_append_only
  BEFORE UPDATE OR DELETE ON public.tenant_alteracoes
  FOR EACH ROW EXECUTE FUNCTION public.bloquear_modificacao_append_only();

-- ── Cobranças: pagamento manual ─────────────────────────────────────────────
ALTER TABLE public.cobrancas
  ADD COLUMN origem VARCHAR(20) NOT NULL DEFAULT 'manual',
  ADD COLUMN forma VARCHAR(20),
  ADD COLUMN observacao VARCHAR(1000),
  ADD COLUMN registrado_por UUID REFERENCES public.usuarios(id) ON DELETE SET NULL,
  ADD CONSTRAINT chk_cobrancas_origem CHECK (origem IN ('manual', 'asaas')),
  ADD CONSTRAINT chk_cobrancas_forma
    CHECK (forma IS NULL OR forma IN ('pix', 'boleto', 'transferencia', 'cartao', 'outro')),
  -- O pagamento manual sempre diz a forma.
  ADD CONSTRAINT chk_cobrancas_manual_forma CHECK (origem <> 'manual' OR forma IS NOT NULL),
  ADD CONSTRAINT chk_cobrancas_valor CHECK (valor_centavos > 0);

CREATE INDEX idx_cobrancas_tenant_vencimento ON public.cobrancas (tenant_id, vencimento DESC);

-- O tenant só lê as próprias cobranças (RLS da 0001), sem a observação interna
-- nem o autor; escrever é só pelo admin. `assinaturas` também vira só leitura:
-- quem cria assinatura é a plataforma (M1.2).
REVOKE ALL ON public.cobrancas FROM app_tenant;
GRANT SELECT (
  id, tenant_id, assinatura_id, valor_centavos, status, origem, forma,
  gateway_charge_id, vencimento, pago_em, created_at, updated_at
) ON public.cobrancas TO app_tenant;

REVOKE INSERT, UPDATE, DELETE ON public.assinaturas FROM app_tenant;
