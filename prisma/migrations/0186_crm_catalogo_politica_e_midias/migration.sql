-- S2-AJ02 (fecha as pendências da 0183): política de exibição de preço por item e mídias
-- (arquivos da biblioteca enviável, S2-D01) anexadas ao item.
--
-- Só colunas novas em `modulo_crm.catalogo_item` (a RLS e os GRANTs da tabela valem; não há
-- tabela nova). Idempotente e reversível (o desfazer está no fim, em comentário).
--
-- Decisões:
--   * `politica_preco`: 'mostrar' (padrão: o bot diz o preço), 'apos_diagnostico' (o bot só diz
--     depois de entender o que o cliente precisa) ou 'ocultar' (o bot nunca diz e passa ao
--     vendedor). Vale para o bot; o orçamento da equipe continua usando o preço do item.
--   * `midias`: ids de `modulo_atendimento.arquivos_enviaveis` (até 5). Sem FK de array: o bot só
--     envia o que a ferramenta `enviar_arquivo` oferece (ativo, do tenant), então id velho ou
--     removido é inofensivo; a tela só deixa escolher arquivo da biblioteca. O trigger de versão
--     da 0183 já cobre as colunas novas (compara a linha inteira).

ALTER TABLE modulo_crm.catalogo_item
  ADD COLUMN IF NOT EXISTS politica_preco VARCHAR(20) NOT NULL DEFAULT 'mostrar',
  ADD COLUMN IF NOT EXISTS midias UUID[] NOT NULL DEFAULT '{}';

ALTER TABLE modulo_crm.catalogo_item
  DROP CONSTRAINT IF EXISTS chk_crm_catalogo_item_politica_preco,
  DROP CONSTRAINT IF EXISTS chk_crm_catalogo_item_midias;

ALTER TABLE modulo_crm.catalogo_item
  ADD CONSTRAINT chk_crm_catalogo_item_politica_preco
    CHECK (politica_preco IN ('mostrar', 'apos_diagnostico', 'ocultar')),
  ADD CONSTRAINT chk_crm_catalogo_item_midias CHECK (cardinality(midias) <= 5);

-- Desfazer (manual, fora do `migrate deploy`; perde só o que foi preenchido nas colunas novas):
--   ALTER TABLE modulo_crm.catalogo_item
--     DROP CONSTRAINT IF EXISTS chk_crm_catalogo_item_midias,
--     DROP CONSTRAINT IF EXISTS chk_crm_catalogo_item_politica_preco,
--     DROP COLUMN IF EXISTS midias,
--     DROP COLUMN IF EXISTS politica_preco;
