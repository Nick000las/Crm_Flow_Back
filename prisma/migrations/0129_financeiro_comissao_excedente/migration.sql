-- M7.4 da sprint de negócio (docs/negocio/plano-sprint-negocio.md), decisão do dono: quando o
-- desconto que quita a conta deixa a comissão já gerada maior que a devida, a diferença vira uma
-- pendência. É uma linha própria (`excedente`), da baixa com o desconto, sem conta a pagar: a da
-- comissão original não muda.
ALTER TABLE modulo_financeiro.fin_comissao
  ADD COLUMN excedente BOOLEAN NOT NULL DEFAULT false,
  ADD CONSTRAINT fin_comissao_excedente_chk
    CHECK (NOT excedente OR (lancamento_id IS NULL AND estado <> 'gerada'));
