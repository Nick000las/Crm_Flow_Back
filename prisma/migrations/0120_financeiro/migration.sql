-- M7.1 da sprint de negócio: o núcleo do financeiro do tenant (módulo
-- `financeiro`, que exige o CRM). Contas a pagar e a receber em centavos
-- inteiros, categorias, contas com saldo inicial, séries (parcelamento e
-- recorrência), baixas (parcial, juros, desconto, comprovante, estorno) e
-- transferência entre contas. Só o DONO usa (papel conferido na rota).
--
-- Datas de negócio (vencimento, data da baixa, da transferência) são DATE:
-- dia civil no fuso do tenant, calculado no código. Instantes (criação,
-- exclusão, estorno) são TIMESTAMPTZ.

CREATE SCHEMA IF NOT EXISTS modulo_financeiro;
GRANT USAGE ON SCHEMA modulo_financeiro TO app_tenant;

-- Categoria de lançamento. Receita casa com "a receber"; despesa, com "a
-- pagar". O padrão é semeado pelo reconcile (`chave_padrao`), e o tenant
-- cria, renomeia e arquiva.
CREATE TABLE modulo_financeiro.fin_categoria (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  tipo TEXT NOT NULL CHECK (tipo IN ('receita', 'despesa')),
  nome TEXT NOT NULL CHECK (char_length(btrim(nome)) BETWEEN 1 AND 80),
  chave_padrao TEXT,
  arquivada_em TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);

CREATE UNIQUE INDEX fin_categoria_nome_uniq
  ON modulo_financeiro.fin_categoria (tenant_id, tipo, lower(btrim(nome)));
CREATE UNIQUE INDEX fin_categoria_chave_padrao_uniq
  ON modulo_financeiro.fin_categoria (tenant_id, chave_padrao)
  WHERE chave_padrao IS NOT NULL;

-- Conta (banco, caixa). Saldo atual = saldo inicial + baixas + transferências.
CREATE TABLE modulo_financeiro.fin_conta (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  nome TEXT NOT NULL CHECK (char_length(btrim(nome)) BETWEEN 1 AND 80),
  saldo_inicial_centavos BIGINT NOT NULL DEFAULT 0,
  arquivada_em TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);

CREATE UNIQUE INDEX fin_conta_nome_uniq
  ON modulo_financeiro.fin_conta (tenant_id, lower(btrim(nome)));

-- Série: o que gera as ocorrências. O vencimento da ocorrência N é
-- `ancora + (N - ancora_ordem)` períodos (mês curto cai no último dia); a
-- âncora muda quando o DONO edita o vencimento de "esta e as próximas". Na
-- recorrência, o modelo (descrição, valor...) gera as próximas, e o job
-- mantém as próximas 12; `encerrada_apos_ordem` para a geração.
CREATE TABLE modulo_financeiro.fin_serie (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  tipo TEXT NOT NULL CHECK (tipo IN ('parcelamento', 'recorrencia')),
  frequencia TEXT NOT NULL CHECK (frequencia IN ('semanal', 'quinzenal', 'mensal', 'anual')),
  ancora DATE NOT NULL,
  ancora_ordem INTEGER NOT NULL DEFAULT 1 CHECK (ancora_ordem >= 1),
  total_parcelas INTEGER CHECK (total_parcelas >= 2),
  termino DATE,
  encerrada_apos_ordem INTEGER CHECK (encerrada_apos_ordem >= 0),
  natureza TEXT NOT NULL CHECK (natureza IN ('receber', 'pagar')),
  descricao TEXT NOT NULL,
  valor_centavos BIGINT NOT NULL CHECK (valor_centavos > 0),
  categoria_id UUID,
  pessoa_id UUID,
  contraparte TEXT,
  observacao TEXT,
  criado_por UUID REFERENCES public.usuarios (id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  CHECK ((tipo = 'parcelamento') = (total_parcelas IS NOT NULL)),
  CHECK (tipo = 'recorrencia' OR termino IS NULL),
  FOREIGN KEY (tenant_id, categoria_id)
    REFERENCES modulo_financeiro.fin_categoria (tenant_id, id) ON DELETE SET NULL (categoria_id),
  FOREIGN KEY (tenant_id, pessoa_id)
    REFERENCES modulo_crm.leads (tenant_id, id) ON DELETE SET NULL (pessoa_id)
);

-- Lançamento a pagar ou a receber. Status (aberto, parcial, quitado,
-- atrasado) é calculado das baixas ativas, nunca gravado. Na lixeira,
-- `excluido_em`; o job apaga de vez depois de 30 dias.
CREATE TABLE modulo_financeiro.fin_lancamento (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  natureza TEXT NOT NULL CHECK (natureza IN ('receber', 'pagar')),
  descricao TEXT NOT NULL CHECK (char_length(btrim(descricao)) BETWEEN 1 AND 200),
  valor_centavos BIGINT NOT NULL CHECK (valor_centavos > 0),
  vencimento DATE NOT NULL,
  categoria_id UUID,
  pessoa_id UUID,
  contraparte TEXT CHECK (char_length(contraparte) <= 120),
  observacao TEXT CHECK (char_length(observacao) <= 1000),
  serie_id UUID,
  ordem INTEGER CHECK (ordem >= 1),
  excluido_em TIMESTAMPTZ,
  excluido_por UUID REFERENCES public.usuarios (id) ON DELETE SET NULL,
  criado_por UUID REFERENCES public.usuarios (id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, serie_id, ordem),
  CHECK ((serie_id IS NULL) = (ordem IS NULL)),
  FOREIGN KEY (tenant_id, categoria_id)
    REFERENCES modulo_financeiro.fin_categoria (tenant_id, id) ON DELETE SET NULL (categoria_id),
  FOREIGN KEY (tenant_id, pessoa_id)
    REFERENCES modulo_crm.leads (tenant_id, id) ON DELETE SET NULL (pessoa_id),
  FOREIGN KEY (tenant_id, serie_id)
    REFERENCES modulo_financeiro.fin_serie (tenant_id, id) ON DELETE CASCADE
);

CREATE INDEX fin_lancamento_vencimento_idx
  ON modulo_financeiro.fin_lancamento (tenant_id, vencimento)
  WHERE excluido_em IS NULL;
CREATE INDEX fin_lancamento_lixeira_idx
  ON modulo_financeiro.fin_lancamento (tenant_id, excluido_em)
  WHERE excluido_em IS NOT NULL;
CREATE INDEX fin_lancamento_pessoa_idx
  ON modulo_financeiro.fin_lancamento (tenant_id, pessoa_id)
  WHERE pessoa_id IS NOT NULL;

-- Baixa: o dinheiro que entrou ou saiu. `valor` abate o saldo; `juros` é a
-- mais (não abate); `desconto` abate sem mover dinheiro. `chave` torna a
-- baixa idempotente (o mesmo pedido repetido devolve a mesma baixa). O
-- estorno nunca apaga: marca `estornada_em`, com motivo e autor.
CREATE TABLE modulo_financeiro.fin_baixa (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  lancamento_id UUID NOT NULL,
  conta_id UUID NOT NULL,
  chave UUID NOT NULL,
  forma TEXT NOT NULL CHECK (forma IN (
    'pix', 'boleto', 'transferencia', 'cartao_credito', 'cartao_debito', 'dinheiro', 'outro'
  )),
  valor_centavos BIGINT NOT NULL CHECK (valor_centavos >= 0),
  juros_centavos BIGINT NOT NULL DEFAULT 0 CHECK (juros_centavos >= 0),
  desconto_centavos BIGINT NOT NULL DEFAULT 0 CHECK (desconto_centavos >= 0),
  data DATE NOT NULL,
  comprovante_arquivo_id UUID,
  estornada_em TIMESTAMPTZ,
  estornada_por UUID REFERENCES public.usuarios (id) ON DELETE SET NULL,
  motivo_estorno TEXT CHECK (char_length(motivo_estorno) <= 500),
  criado_por UUID REFERENCES public.usuarios (id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, chave),
  CHECK (valor_centavos + desconto_centavos > 0),
  CHECK ((estornada_em IS NULL) = (motivo_estorno IS NULL)),
  FOREIGN KEY (tenant_id, lancamento_id)
    REFERENCES modulo_financeiro.fin_lancamento (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, conta_id)
    REFERENCES modulo_financeiro.fin_conta (tenant_id, id)
);

CREATE INDEX fin_baixa_lancamento_idx
  ON modulo_financeiro.fin_baixa (tenant_id, lancamento_id);
CREATE INDEX fin_baixa_data_idx
  ON modulo_financeiro.fin_baixa (tenant_id, data)
  WHERE estornada_em IS NULL;

-- Transferência entre contas: não é receita nem despesa.
CREATE TABLE modulo_financeiro.fin_transferencia (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  chave UUID NOT NULL,
  conta_origem_id UUID NOT NULL,
  conta_destino_id UUID NOT NULL,
  valor_centavos BIGINT NOT NULL CHECK (valor_centavos > 0),
  data DATE NOT NULL,
  descricao TEXT CHECK (char_length(descricao) <= 200),
  estornada_em TIMESTAMPTZ,
  estornada_por UUID REFERENCES public.usuarios (id) ON DELETE SET NULL,
  motivo_estorno TEXT CHECK (char_length(motivo_estorno) <= 500),
  criado_por UUID REFERENCES public.usuarios (id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, chave),
  CHECK (conta_origem_id <> conta_destino_id),
  CHECK ((estornada_em IS NULL) = (motivo_estorno IS NULL)),
  FOREIGN KEY (tenant_id, conta_origem_id)
    REFERENCES modulo_financeiro.fin_conta (tenant_id, id),
  FOREIGN KEY (tenant_id, conta_destino_id)
    REFERENCES modulo_financeiro.fin_conta (tenant_id, id)
);

CREATE INDEX fin_transferencia_data_idx
  ON modulo_financeiro.fin_transferencia (tenant_id, data)
  WHERE estornada_em IS NULL;

-- RLS em todas, com USING e WITH CHECK.
DO $$
DECLARE
  tabela TEXT;
BEGIN
  FOREACH tabela IN ARRAY ARRAY[
    'fin_categoria', 'fin_conta', 'fin_serie', 'fin_lancamento', 'fin_baixa', 'fin_transferencia'
  ] LOOP
    EXECUTE format('ALTER TABLE modulo_financeiro.%I ENABLE ROW LEVEL SECURITY', tabela);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON modulo_financeiro.%I '
      'USING (tenant_id = current_setting(''app.current_tenant'', true)::uuid) '
      'WITH CHECK (tenant_id = current_setting(''app.current_tenant'', true)::uuid)',
      tabela
    );
  END LOOP;
END $$;

-- Sem DELETE, a não ser no lançamento (a purga da lixeira; baixas e séries
-- saem em cascata). Baixa e transferência nunca são apagadas pelo app.
GRANT SELECT, INSERT, UPDATE ON
  modulo_financeiro.fin_categoria,
  modulo_financeiro.fin_conta,
  modulo_financeiro.fin_serie,
  modulo_financeiro.fin_baixa,
  modulo_financeiro.fin_transferencia
  TO app_tenant;
GRANT SELECT, INSERT, UPDATE, DELETE ON modulo_financeiro.fin_lancamento TO app_tenant;
