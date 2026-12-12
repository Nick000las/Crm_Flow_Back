-- S2-D02 (VEN-05, docs/produto/crm-orcamentos.md, docs/bot/contratos.md C3 v3): orçamentos do
-- negócio. Um negócio (`crm_deal`) tem um ou mais orçamentos, numerados em versões (1, 2, 3...).
--
-- Decisões:
--   * Dinheiro em centavos inteiros (BIGINT nos totais) e percentual em centésimos de ponto
--     (10,25 % = 1025, de 0 a 10000). Nunca ponto flutuante. O total é calculado SEMPRE no back
--     (`orcamento-calculo.service.js`) e gravado aqui para listar sem recalcular; o banco só
--     confere a coerência (total = bruto − desconto, nada negativo).
--   * `situacao` gravada: rascunho, enviado, aceito, recusado. "Expirado" é calculado na
--     consulta (rascunho ou enviado com `validade` antes de hoje no fuso do tenant): sem job.
--   * `versao` é o controle de concorrência da edição (`versao` esperada no PUT).
--   * O orçamento referencia o negócio e não copia dado pessoal. `observacoes` é texto curto do
--     atendente: some na anonimização do titular (C4) e não entra no histórico.
--   * Item do catálogo aponta para `catalogo_item` (FK composta com o tenant); o nome e o preço
--     ficam copiados no item: excluir do catálogo não muda orçamento já feito (SET NULL).
--   * Histórico append-only (quem, quando, antes/depois): o `app_tenant` só lê e insere; o
--     gatilho recusa UPDATE, exceto zerar `orcamento_id` (orçamento rascunho excluído) e
--     `usuario_id` (usuário excluído), que as FKs fazem.
--   * `numero` é único por negócio; a trava do negócio (`FOR UPDATE`) serializa a numeração.

CREATE TABLE modulo_crm.crm_orcamento (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  deal_id UUID NOT NULL,
  numero INTEGER NOT NULL,
  situacao VARCHAR(20) NOT NULL DEFAULT 'rascunho',
  validade DATE NOT NULL,
  observacoes VARCHAR(500),
  moeda CHAR(3) NOT NULL DEFAULT 'BRL',
  desconto_geral_centesimos INTEGER NOT NULL DEFAULT 0,
  subtotal_centavos BIGINT NOT NULL DEFAULT 0,
  desconto_itens_centavos BIGINT NOT NULL DEFAULT 0,
  desconto_geral_centavos BIGINT NOT NULL DEFAULT 0,
  total_centavos BIGINT NOT NULL DEFAULT 0,
  excecao_teto_por UUID,
  excecao_teto_em TIMESTAMPTZ,
  versao INTEGER NOT NULL DEFAULT 1,
  criado_por UUID,
  atualizado_por UUID,
  enviado_em TIMESTAMPTZ,
  decidido_em TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  UNIQUE (tenant_id, id),
  CONSTRAINT uq_crm_orcamento_numero UNIQUE (tenant_id, deal_id, numero),
  CONSTRAINT chk_crm_orcamento_numero CHECK (numero > 0),
  CONSTRAINT chk_crm_orcamento_situacao CHECK (
    situacao IN ('rascunho', 'enviado', 'aceito', 'recusado')
  ),
  CONSTRAINT chk_crm_orcamento_moeda CHECK (moeda = 'BRL'),
  CONSTRAINT chk_crm_orcamento_desconto_geral CHECK (
    desconto_geral_centesimos BETWEEN 0 AND 10000
  ),
  CONSTRAINT chk_crm_orcamento_valores CHECK (
    subtotal_centavos >= 0
    AND desconto_itens_centavos >= 0
    AND desconto_geral_centavos >= 0
    AND total_centavos >= 0
    AND total_centavos = subtotal_centavos - desconto_itens_centavos - desconto_geral_centavos
  ),
  CONSTRAINT chk_crm_orcamento_versao CHECK (versao > 0),
  CONSTRAINT chk_crm_orcamento_excecao CHECK (excecao_teto_por IS NULL OR excecao_teto_em IS NOT NULL),
  CONSTRAINT fk_crm_orcamento_deal FOREIGN KEY (tenant_id, deal_id)
    REFERENCES modulo_crm.crm_deal (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_crm_orcamento_criado_por FOREIGN KEY (tenant_id, criado_por)
    REFERENCES public.usuarios (tenant_id, id) ON DELETE SET NULL (criado_por),
  CONSTRAINT fk_crm_orcamento_atualizado_por FOREIGN KEY (tenant_id, atualizado_por)
    REFERENCES public.usuarios (tenant_id, id) ON DELETE SET NULL (atualizado_por),
  CONSTRAINT fk_crm_orcamento_excecao_por FOREIGN KEY (tenant_id, excecao_teto_por)
    REFERENCES public.usuarios (tenant_id, id) ON DELETE SET NULL (excecao_teto_por)
);
CREATE INDEX idx_crm_orcamento_deal
  ON modulo_crm.crm_orcamento (tenant_id, deal_id, numero DESC);

CREATE TRIGGER trg_crm_orcamento_updated_at BEFORE UPDATE ON modulo_crm.crm_orcamento
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

CREATE TABLE modulo_crm.crm_orcamento_item (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  orcamento_id UUID NOT NULL,
  posicao SMALLINT NOT NULL,
  catalogo_item_id UUID,
  nome VARCHAR(120) NOT NULL,
  quantidade INTEGER NOT NULL,
  preco_unitario_centavos BIGINT NOT NULL,
  desconto_centesimos INTEGER NOT NULL DEFAULT 0,
  bruto_centavos BIGINT NOT NULL,
  desconto_centavos BIGINT NOT NULL,
  total_centavos BIGINT NOT NULL,

  UNIQUE (tenant_id, id),
  CONSTRAINT uq_crm_orcamento_item_posicao UNIQUE (tenant_id, orcamento_id, posicao),
  CONSTRAINT chk_crm_orcamento_item_nome CHECK (length(btrim(nome)) > 0),
  CONSTRAINT chk_crm_orcamento_item_posicao CHECK (posicao >= 0),
  CONSTRAINT chk_crm_orcamento_item_quantidade CHECK (quantidade BETWEEN 1 AND 9999),
  CONSTRAINT chk_crm_orcamento_item_preco CHECK (preco_unitario_centavos >= 0),
  CONSTRAINT chk_crm_orcamento_item_desconto CHECK (desconto_centesimos BETWEEN 0 AND 10000),
  CONSTRAINT chk_crm_orcamento_item_valores CHECK (
    bruto_centavos = quantidade * preco_unitario_centavos
    AND desconto_centavos BETWEEN 0 AND bruto_centavos
    AND total_centavos = bruto_centavos - desconto_centavos
  ),
  CONSTRAINT fk_crm_orcamento_item_orcamento FOREIGN KEY (tenant_id, orcamento_id)
    REFERENCES modulo_crm.crm_orcamento (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_crm_orcamento_item_catalogo FOREIGN KEY (tenant_id, catalogo_item_id)
    REFERENCES modulo_crm.catalogo_item (tenant_id, id) ON DELETE SET NULL (catalogo_item_id)
);
CREATE INDEX idx_crm_orcamento_item_catalogo
  ON modulo_crm.crm_orcamento_item (tenant_id, catalogo_item_id)
  WHERE catalogo_item_id IS NOT NULL;

CREATE TABLE modulo_crm.crm_orcamento_historico (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  deal_id UUID NOT NULL,
  orcamento_id UUID,
  numero INTEGER NOT NULL,
  acao VARCHAR(20) NOT NULL,
  usuario_id UUID,
  antes JSONB,
  depois JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  UNIQUE (tenant_id, id),
  CONSTRAINT chk_crm_orcamento_historico_acao CHECK (
    acao IN ('criado', 'editado', 'enviado', 'aceito', 'recusado', 'excluido', 'excecao_teto')
  ),
  CONSTRAINT fk_crm_orcamento_historico_deal FOREIGN KEY (tenant_id, deal_id)
    REFERENCES modulo_crm.crm_deal (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_crm_orcamento_historico_orcamento FOREIGN KEY (tenant_id, orcamento_id)
    REFERENCES modulo_crm.crm_orcamento (tenant_id, id) ON DELETE SET NULL (orcamento_id),
  CONSTRAINT fk_crm_orcamento_historico_usuario FOREIGN KEY (tenant_id, usuario_id)
    REFERENCES public.usuarios (tenant_id, id) ON DELETE SET NULL (usuario_id)
);
CREATE INDEX idx_crm_orcamento_historico_orcamento
  ON modulo_crm.crm_orcamento_historico (tenant_id, orcamento_id, created_at DESC, id DESC);
CREATE INDEX idx_crm_orcamento_historico_deal
  ON modulo_crm.crm_orcamento_historico (tenant_id, deal_id, created_at DESC);

-- Append-only: só as FKs com SET NULL mudam uma linha (orçamento rascunho excluído, usuário
-- excluído). Qualquer outra coluna alterada é recusada.
CREATE FUNCTION modulo_crm.crm_orcamento_historico_append_only() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF (to_jsonb(NEW) - 'orcamento_id' - 'usuario_id')
     IS DISTINCT FROM (to_jsonb(OLD) - 'orcamento_id' - 'usuario_id') THEN
    RAISE EXCEPTION 'crm_orcamento_historico é append-only';
  END IF;

  IF (NEW.orcamento_id IS DISTINCT FROM OLD.orcamento_id AND NEW.orcamento_id IS NOT NULL)
     OR (NEW.usuario_id IS DISTINCT FROM OLD.usuario_id AND NEW.usuario_id IS NOT NULL) THEN
    RAISE EXCEPTION 'crm_orcamento_historico é append-only: as referências só podem ser apagadas';
  END IF;

  RETURN NEW;
END $$;

CREATE TRIGGER trg_crm_orcamento_historico_append_only
  BEFORE UPDATE ON modulo_crm.crm_orcamento_historico
  FOR EACH ROW EXECUTE FUNCTION modulo_crm.crm_orcamento_historico_append_only();

-- RLS e GRANT.
ALTER TABLE modulo_crm.crm_orcamento ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_crm.crm_orcamento
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON modulo_crm.crm_orcamento TO app_tenant;

ALTER TABLE modulo_crm.crm_orcamento_item ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_crm.crm_orcamento_item
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON modulo_crm.crm_orcamento_item TO app_tenant;

ALTER TABLE modulo_crm.crm_orcamento_historico ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_crm.crm_orcamento_historico
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
-- Os privilégios padrão (0004, 0006) dariam UPDATE e DELETE: o histórico só lê e insere. O
-- UPDATE das duas referências é o das FKs com SET NULL (feito pelo dono da tabela).
REVOKE UPDATE, DELETE ON modulo_crm.crm_orcamento_historico FROM app_tenant;
GRANT SELECT, INSERT ON modulo_crm.crm_orcamento_historico TO app_tenant;
GRANT UPDATE (orcamento_id, usuario_id) ON modulo_crm.crm_orcamento_historico TO app_tenant;
