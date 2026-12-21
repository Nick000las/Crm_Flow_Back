-- M7.1b (decisão do dono, 20/12/2026): a categoria do lançamento é obrigatória. A lista continua
-- editável pelo tenant; "Outras receitas" e "Outras despesas" (`chave_padrao` `outras_receitas`
-- e `outras_despesas`) são o "Outro": não são arquivadas, e escolhê-las exige o texto livre
-- `categoria_detalhe`, que fica no lançamento e no modelo da série. A regra do texto (só com o
-- "Outro") é do service: o CHECK não enxerga a categoria.

-- Uma categoria que o tenant criou com o nome do "Outro" (sem chave) é adotada: senão o índice
-- de nome barra o "Outro" e o NOT NULL abaixo falha (revisão do M7.1b).
UPDATE modulo_financeiro.fin_categoria c
SET chave_padrao = outro.chave, updated_at = now()
FROM (
  VALUES
    ('receita', 'Outras receitas', 'outras_receitas'),
    ('despesa', 'Outras despesas', 'outras_despesas')
) AS outro (tipo, nome, chave)
WHERE c.chave_padrao IS NULL
  AND c.tipo = outro.tipo
  AND lower(btrim(c.nome)) = lower(outro.nome)
  AND NOT EXISTS (
    SELECT 1 FROM modulo_financeiro.fin_categoria ja
    WHERE ja.tenant_id = c.tenant_id AND ja.chave_padrao = outro.chave
  );

-- Quem já tem lançamento ou série sem categoria ganha o "Outro" (o reconcile semeia, mas o
-- tenant pode nunca ter sido reconciliado).
INSERT INTO modulo_financeiro.fin_categoria (tenant_id, tipo, nome, chave_padrao)
SELECT DISTINCT sem.tenant_id, outro.tipo, outro.nome, outro.chave
FROM (
  SELECT tenant_id FROM modulo_financeiro.fin_lancamento WHERE categoria_id IS NULL
  UNION
  SELECT tenant_id FROM modulo_financeiro.fin_serie WHERE categoria_id IS NULL
) sem
CROSS JOIN (
  VALUES
    ('receita', 'Outras receitas', 'outras_receitas'),
    ('despesa', 'Outras despesas', 'outras_despesas')
) AS outro (tipo, nome, chave)
ON CONFLICT DO NOTHING;

-- O "Outro" nunca fica arquivado.
UPDATE modulo_financeiro.fin_categoria
SET arquivada_em = NULL, updated_at = now()
WHERE chave_padrao IN ('outras_receitas', 'outras_despesas') AND arquivada_em IS NOT NULL;

ALTER TABLE modulo_financeiro.fin_lancamento
  ADD COLUMN categoria_detalhe TEXT CHECK (char_length(btrim(categoria_detalhe)) BETWEEN 1 AND 120);
ALTER TABLE modulo_financeiro.fin_serie
  ADD COLUMN categoria_detalhe TEXT CHECK (char_length(btrim(categoria_detalhe)) BETWEEN 1 AND 120);

-- O que estava sem categoria vai para o "Outro" da natureza, com o texto "Sem categoria".
UPDATE modulo_financeiro.fin_lancamento l
SET categoria_id = c.id, categoria_detalhe = 'Sem categoria'
FROM modulo_financeiro.fin_categoria c
WHERE l.categoria_id IS NULL
  AND c.tenant_id = l.tenant_id
  AND c.chave_padrao = CASE l.natureza WHEN 'receber' THEN 'outras_receitas' ELSE 'outras_despesas' END;

UPDATE modulo_financeiro.fin_serie s
SET categoria_id = c.id, categoria_detalhe = 'Sem categoria'
FROM modulo_financeiro.fin_categoria c
WHERE s.categoria_id IS NULL
  AND c.tenant_id = s.tenant_id
  AND c.chave_padrao = CASE s.natureza WHEN 'receber' THEN 'outras_receitas' ELSE 'outras_despesas' END;

ALTER TABLE modulo_financeiro.fin_lancamento ALTER COLUMN categoria_id SET NOT NULL;
ALTER TABLE modulo_financeiro.fin_serie ALTER COLUMN categoria_id SET NOT NULL;

-- A categoria não é apagada (o tenant só arquiva; o tenant apagado leva tudo em cascata): a FK
-- deixa de ter SET NULL, que agora violaria o NOT NULL.
ALTER TABLE modulo_financeiro.fin_lancamento
  DROP CONSTRAINT fin_lancamento_tenant_id_categoria_id_fkey,
  ADD CONSTRAINT fin_lancamento_tenant_id_categoria_id_fkey FOREIGN KEY (tenant_id, categoria_id)
    REFERENCES modulo_financeiro.fin_categoria (tenant_id, id);
ALTER TABLE modulo_financeiro.fin_serie
  DROP CONSTRAINT fin_serie_tenant_id_categoria_id_fkey,
  ADD CONSTRAINT fin_serie_tenant_id_categoria_id_fkey FOREIGN KEY (tenant_id, categoria_id)
    REFERENCES modulo_financeiro.fin_categoria (tenant_id, id);
