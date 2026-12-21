-- M7.3: o pagamento de um cliente vira lançamento no tenant da plataforma. O lançamento guarda de
-- onde veio (`cobranca:<id>`), para importar uma vez só; a conta de destino é achada pela chave,
-- então o DONO pode renomeá-la.
ALTER TABLE modulo_financeiro.fin_conta
  ADD COLUMN chave TEXT CHECK (chave IS NULL OR char_length(chave) BETWEEN 1 AND 60);
CREATE UNIQUE INDEX fin_conta_chave_uniq
  ON modulo_financeiro.fin_conta (tenant_id, chave)
  WHERE chave IS NOT NULL;

ALTER TABLE modulo_financeiro.fin_lancamento
  ADD COLUMN origem_externa TEXT CHECK (char_length(origem_externa) BETWEEN 1 AND 120);
ALTER TABLE modulo_financeiro.fin_lancamento
  ADD CONSTRAINT fin_lancamento_origem_externa_key UNIQUE (tenant_id, origem_externa);
