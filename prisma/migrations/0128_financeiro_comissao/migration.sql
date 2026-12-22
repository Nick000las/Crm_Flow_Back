-- M7.4 da sprint de negócio (docs/negocio/plano-sprint-negocio.md): comissão e repasse.
-- A conta a receber diz quem recebe; a baixa dela gera uma conta a pagar por pessoa, pela regra
-- ativa do tenant (`regra_tenant`, tipo `financeiro.comissao`). Só o DONO usa.

-- Especialidade (do profissional) e convênio (da conta): listas do tenant que limitam a regra.
-- Nunca são apagadas, só arquivadas: a regra e a conta guardam o id.
CREATE TABLE modulo_financeiro.fin_classificacao (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  tipo TEXT NOT NULL CHECK (tipo IN ('especialidade', 'convenio')),
  nome TEXT NOT NULL CHECK (char_length(btrim(nome)) BETWEEN 1 AND 80),
  arquivada_em TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);

CREATE UNIQUE INDEX fin_classificacao_nome_uniq
  ON modulo_financeiro.fin_classificacao (tenant_id, tipo, lower(btrim(nome)));

-- Quem recebe comissão: com login (`usuario_id`) ou sem. Também só arquivado, nunca apagado.
CREATE TABLE modulo_financeiro.fin_profissional (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  nome TEXT NOT NULL CHECK (char_length(btrim(nome)) BETWEEN 1 AND 80),
  usuario_id UUID,
  especialidade_id UUID,
  arquivado_em TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, usuario_id),
  FOREIGN KEY (tenant_id, usuario_id)
    REFERENCES public.usuarios (tenant_id, id) ON DELETE SET NULL (usuario_id),
  FOREIGN KEY (tenant_id, especialidade_id)
    REFERENCES modulo_financeiro.fin_classificacao (tenant_id, id)
);

CREATE UNIQUE INDEX fin_profissional_nome_uniq
  ON modulo_financeiro.fin_profissional (tenant_id, lower(btrim(nome)));

-- Na conta e no modelo da série (a recorrência copia): { profissionais: [{ id, parte }],
-- custoCentavos, convenioId }. Os ids são conferidos no código e nunca são apagados.
ALTER TABLE modulo_financeiro.fin_serie ADD COLUMN comissao JSONB,
  ADD CONSTRAINT fin_serie_comissao_chk
    CHECK (comissao IS NULL OR (jsonb_typeof(comissao) = 'object' AND natureza = 'receber'));
ALTER TABLE modulo_financeiro.fin_lancamento ADD COLUMN comissao JSONB,
  ADD CONSTRAINT fin_lancamento_comissao_chk
    CHECK (comissao IS NULL OR (jsonb_typeof(comissao) = 'object' AND natureza = 'receber'));

-- A comissão gerada por uma baixa: qual regra (e versão), com que números, e a conta a pagar.
-- `pendente`: a baixa foi estornada depois de a comissão ser paga; o DONO resolve. A purga da
-- lixeira apaga a baixa ou a conta, mas a comissão fica (SET NULL).
CREATE TABLE modulo_financeiro.fin_comissao (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  baixa_id UUID,
  lancamento_id UUID,
  profissional_id UUID NOT NULL,
  regra_versao_id UUID NOT NULL,
  valor_centavos BIGINT NOT NULL CHECK (valor_centavos > 0),
  -- O que entrou na conta: conta, custo, parte, baixa e as anteriores.
  calculo JSONB NOT NULL,
  estado TEXT NOT NULL DEFAULT 'gerada'
    CHECK (estado IN ('gerada', 'cancelada', 'pendente', 'resolvida')),
  observacao TEXT CHECK (char_length(observacao) <= 1000),
  resolvida_em TIMESTAMPTZ,
  resolvida_por UUID REFERENCES public.usuarios (id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, baixa_id, profissional_id),
  FOREIGN KEY (tenant_id, baixa_id)
    REFERENCES modulo_financeiro.fin_baixa (tenant_id, id) ON DELETE SET NULL (baixa_id),
  FOREIGN KEY (tenant_id, lancamento_id)
    REFERENCES modulo_financeiro.fin_lancamento (tenant_id, id) ON DELETE SET NULL (lancamento_id),
  FOREIGN KEY (tenant_id, profissional_id)
    REFERENCES modulo_financeiro.fin_profissional (tenant_id, id),
  FOREIGN KEY (tenant_id, regra_versao_id)
    REFERENCES public.regra_tenant_versao (tenant_id, id)
);

CREATE INDEX fin_comissao_lancamento_idx
  ON modulo_financeiro.fin_comissao (tenant_id, lancamento_id);
CREATE INDEX fin_comissao_lista_idx
  ON modulo_financeiro.fin_comissao (tenant_id, estado, created_at DESC);

DO $$
DECLARE
  tabela TEXT;
BEGIN
  FOREACH tabela IN ARRAY ARRAY['fin_classificacao', 'fin_profissional', 'fin_comissao'] LOOP
    EXECUTE format('ALTER TABLE modulo_financeiro.%I ENABLE ROW LEVEL SECURITY', tabela);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON modulo_financeiro.%I '
      'USING (tenant_id = current_setting(''app.current_tenant'', true)::uuid) '
      'WITH CHECK (tenant_id = current_setting(''app.current_tenant'', true)::uuid)',
      tabela
    );
  END LOOP;
END $$;

-- Sem DELETE: cadastros são arquivados e a comissão é histórico.
GRANT SELECT, INSERT, UPDATE ON
  modulo_financeiro.fin_classificacao,
  modulo_financeiro.fin_profissional,
  modulo_financeiro.fin_comissao
  TO app_tenant;
