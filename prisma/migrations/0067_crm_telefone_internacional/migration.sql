-- Telefone internacional no CRM (C3 v2, S1-B03).
--
-- `modulo_crm.chave_telefone` passa a tratar o `+`: estrangeiro (`+` e DDI
-- diferente de 55) vira '+' || dígitos, sem a regra do 9º dígito; `+55` e
-- entrada sem `+` seguem a regra brasileira da 0020. Sem o `+`, `14155550123`
-- continua sendo DDD 14 (compatível com a ficha, a importação e a Sprint 0).
-- Espelho em JS: `chaveTelefone` em crm/services/tipos-campo.service.js.
--
-- `contatos_canal.chave_telefone` (0070, do atendimento) NÃO muda aqui: é
-- outra tabela e outro dono (decisão D-C3-6).

-- A coluna gerada depende da função e `CREATE OR REPLACE` não recalcula valor
-- já gravado: derruba a coluna (e o índice dela), troca a função e recria.
ALTER TABLE modulo_crm.leads DROP COLUMN dedup_telefone;

CREATE OR REPLACE FUNCTION modulo_crm.chave_telefone(telefone TEXT) RETURNS TEXT
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  WITH d AS (
    SELECT regexp_replace(telefone, '[^0-9]', '', 'g') AS v,
           btrim(telefone) LIKE '+%' AS internacional
  ),
  sem_ddi AS (
    SELECT internacional,
           v AS original,
           CASE WHEN length(v) IN (12, 13) AND left(v, 2) = '55' THEN substr(v, 3) ELSE v END AS v
    FROM d
  )
  SELECT NULLIF(
    CASE
      -- Estrangeiro: '+' e os dígitos, sem tratar o 9.
      WHEN internacional AND original <> '' AND left(original, 2) <> '55' THEN '+' || original
      WHEN length(v) = 11 AND substr(v, 3, 1) = '9' THEN left(v, 2) || substr(v, 4)
      ELSE v
    END,
    ''
  )
  FROM sem_ddi
$$;

ALTER TABLE modulo_crm.leads
  ADD COLUMN dedup_telefone TEXT GENERATED ALWAYS AS (modulo_crm.chave_telefone(telefone)) STORED;

CREATE INDEX idx_leads_dedup_telefone ON modulo_crm.leads (tenant_id, dedup_telefone) WHERE deleted_at IS NULL;
