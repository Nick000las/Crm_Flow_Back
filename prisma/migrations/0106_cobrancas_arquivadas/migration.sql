-- Ajuste do M1 da sprint de negócio (docs/negocio/plano-sprint-negocio.md).
--
-- Decisão do dono (10/12/2026): os pagamentos do tenant ficam depois que ele é
-- excluído, para análise futura. `cobrancas` sai em cascata com o tenant (e
-- assim continua: o RLS e a cobertura de FK dependem disso); antes do delete,
-- um trigger copia as cobranças para este arquivo de plataforma, com o nome
-- do tenant no momento. Vale para qualquer caminho de exclusão (rota, script).
--
-- Tabela global como `tenant_alteracoes` (0105): sem `tenant_id` nem FK, sem
-- GRANT ao `app_tenant` (só o admin lê), append-only.

CREATE TABLE public.cobrancas_arquivadas (
  -- O id da cobrança original.
  id UUID PRIMARY KEY,
  alvo_tenant_id UUID NOT NULL,
  tenant_nome VARCHAR NOT NULL,
  valor_centavos INTEGER NOT NULL,
  status VARCHAR NOT NULL,
  origem VARCHAR(20) NOT NULL,
  forma VARCHAR(20),
  gateway_charge_id VARCHAR,
  vencimento DATE NOT NULL,
  pago_em TIMESTAMP,
  observacao VARCHAR(1000),
  -- Sem FK: o autor pode ser removido e o registro fica.
  registrado_por UUID,
  criado_em TIMESTAMP,
  arquivado_em TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX idx_cobrancas_arquivadas_alvo ON public.cobrancas_arquivadas (alvo_tenant_id);

CREATE TRIGGER trg_cobrancas_arquivadas_append_only
  BEFORE UPDATE OR DELETE ON public.cobrancas_arquivadas
  FOR EACH ROW EXECUTE FUNCTION public.bloquear_modificacao_append_only();

CREATE FUNCTION public.arquivar_cobrancas_do_tenant()
RETURNS TRIGGER AS $$
BEGIN
  INSERT INTO public.cobrancas_arquivadas (
    id, alvo_tenant_id, tenant_nome, valor_centavos, status, origem, forma,
    gateway_charge_id, vencimento, pago_em, observacao, registrado_por, criado_em
  )
  SELECT
    c.id, OLD.id, OLD.nome, c.valor_centavos, c.status, c.origem, c.forma,
    c.gateway_charge_id, c.vencimento, c.pago_em, c.observacao, c.registrado_por, c.created_at
  FROM public.cobrancas c
  WHERE c.tenant_id = OLD.id;

  RETURN OLD;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_tenants_arquivar_cobrancas
  BEFORE DELETE ON public.tenants
  FOR EACH ROW EXECUTE FUNCTION public.arquivar_cobrancas_do_tenant();
