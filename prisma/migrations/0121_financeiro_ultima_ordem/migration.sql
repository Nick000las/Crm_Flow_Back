-- M7.1, revisão: a série guarda a maior ordem já criada. Sem isso, a purga da lixeira apagava a
-- última ocorrência excluída, o `max(ordem)` voltava um, e o job recriava a ocorrência excluída.
ALTER TABLE modulo_financeiro.fin_serie
  ADD COLUMN ultima_ordem INTEGER NOT NULL DEFAULT 0 CHECK (ultima_ordem >= 0);

UPDATE modulo_financeiro.fin_serie s
SET ultima_ordem = sub.maior
FROM (
  SELECT tenant_id, serie_id, max(ordem) AS maior
  FROM modulo_financeiro.fin_lancamento
  WHERE serie_id IS NOT NULL
  GROUP BY tenant_id, serie_id
) sub
WHERE s.tenant_id = sub.tenant_id AND s.id = sub.serie_id;

-- O saldo por conta e o fluxo com filtro de conta leem as baixas por conta.
CREATE INDEX fin_baixa_conta_idx
  ON modulo_financeiro.fin_baixa (tenant_id, conta_id)
  WHERE estornada_em IS NULL;
