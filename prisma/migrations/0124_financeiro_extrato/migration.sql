-- M7.2: conciliação. Cada linha de extrato importado (OFX ou CSV) de uma conta vira uma
-- pendência até ser ligada a uma baixa, ou ignorada. O valor tem sinal (positivo = entrada).
-- A FK composta da linha para a baixa pede a unicidade (tenant_id, id).
ALTER TABLE modulo_financeiro.fin_baixa ADD CONSTRAINT fin_baixa_tenant_id_id_key UNIQUE (tenant_id, id);

CREATE TABLE modulo_financeiro.fin_extrato_linha (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  conta_id UUID NOT NULL,
  data DATE NOT NULL,
  descricao TEXT NOT NULL DEFAULT '' CHECK (char_length(descricao) <= 200),
  valor_centavos BIGINT NOT NULL CHECK (
    valor_centavos <> 0 AND abs(valor_centavos) <= 100000000000
  ),
  -- A chave do movimento no arquivo (FITID ou hash do conteúdo): reimportar não duplica.
  id_externo TEXT NOT NULL CHECK (char_length(id_externo) BETWEEN 1 AND 120),
  arquivo_nome TEXT CHECK (char_length(arquivo_nome) <= 255),
  baixa_id UUID,
  -- Conta as ligações já feitas: dá a chave de cada baixa criada pela conciliação e trava a corrida.
  tentativas INTEGER NOT NULL DEFAULT 0,
  ignorada_em TIMESTAMPTZ,
  ignorada_por UUID REFERENCES public.usuarios (id) ON DELETE SET NULL,
  criado_por UUID REFERENCES public.usuarios (id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, conta_id, id_externo),
  CHECK (baixa_id IS NULL OR ignorada_em IS NULL),
  FOREIGN KEY (tenant_id, conta_id)
    REFERENCES modulo_financeiro.fin_conta (tenant_id, id),
  FOREIGN KEY (tenant_id, baixa_id)
    REFERENCES modulo_financeiro.fin_baixa (tenant_id, id) ON DELETE SET NULL (baixa_id)
);

-- Uma baixa concilia com uma linha só.
CREATE UNIQUE INDEX fin_extrato_linha_baixa_idx
  ON modulo_financeiro.fin_extrato_linha (tenant_id, baixa_id)
  WHERE baixa_id IS NOT NULL;
CREATE INDEX fin_extrato_linha_conta_data_idx
  ON modulo_financeiro.fin_extrato_linha (tenant_id, conta_id, data, id);

ALTER TABLE modulo_financeiro.fin_extrato_linha ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_financeiro.fin_extrato_linha
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);

GRANT SELECT, INSERT, UPDATE ON modulo_financeiro.fin_extrato_linha TO app_tenant;
