-- M3 da sprint de negócio (docs/negocio/plano-sprint-negocio.md): guia de
-- configuração do tenant. Os itens são calculados a partir dos dados reais
-- (`src/core/onboarding/`); esta tabela guarda só o que não se recalcula.
--
-- Decisões do dono (11/12):
--   * a conclusão é gravada uma única vez, na primeira destas duas: o score
--     chega a 100 (`score_100`) ou o DONO dispensa o guia (`dispensa`);
--   * guarda a data, o score daquele momento e o motivo;
--   * a dispensa esconde o guia.
--
-- Sem linha = guia aberto e não concluído. A conclusão e a dispensa, uma vez
-- gravadas, não mudam: o trigger recusa até UPDATE direto no SQL.
CREATE TABLE public.onboarding_tenant (
  tenant_id UUID PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  concluido_em TIMESTAMPTZ,
  score_conclusao SMALLINT,
  motivo_conclusao VARCHAR(20),
  dispensado_em TIMESTAMPTZ,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT chk_onboarding_tenant_score CHECK (score_conclusao BETWEEN 0 AND 100),
  CONSTRAINT chk_onboarding_tenant_motivo CHECK (motivo_conclusao IN ('score_100', 'dispensa')),
  -- Conclusão é tudo ou nada: data, score e motivo juntos.
  CONSTRAINT chk_onboarding_tenant_conclusao_completa CHECK (
    (concluido_em IS NULL) = (score_conclusao IS NULL)
    AND (concluido_em IS NULL) = (motivo_conclusao IS NULL)
  ),
  CONSTRAINT chk_onboarding_tenant_score_100 CHECK (
    motivo_conclusao IS DISTINCT FROM 'score_100' OR score_conclusao = 100
  ),
  CONSTRAINT chk_onboarding_tenant_dispensa CHECK (
    motivo_conclusao IS DISTINCT FROM 'dispensa' OR dispensado_em IS NOT NULL
  )
);

CREATE FUNCTION public.onboarding_tenant_gravado_uma_vez() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.concluido_em IS NOT NULL AND (
    NEW.concluido_em IS DISTINCT FROM OLD.concluido_em
    OR NEW.score_conclusao IS DISTINCT FROM OLD.score_conclusao
    OR NEW.motivo_conclusao IS DISTINCT FROM OLD.motivo_conclusao
  ) THEN
    RAISE EXCEPTION 'onboarding_tenant: a conclusão já foi gravada e não muda';
  END IF;

  IF OLD.dispensado_em IS NOT NULL AND NEW.dispensado_em IS DISTINCT FROM OLD.dispensado_em THEN
    RAISE EXCEPTION 'onboarding_tenant: a dispensa já foi gravada e não muda';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_onboarding_tenant_gravado_uma_vez BEFORE UPDATE ON public.onboarding_tenant
  FOR EACH ROW EXECUTE FUNCTION public.onboarding_tenant_gravado_uma_vez();

-- RLS e GRANT. Sem DELETE: nenhuma rota apaga, e apagar desfaria a
-- conclusão; a linha sai só com o tenant (CASCADE).
ALTER TABLE public.onboarding_tenant ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.onboarding_tenant
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
GRANT SELECT, INSERT, UPDATE ON public.onboarding_tenant TO app_tenant;
