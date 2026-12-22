-- S3-H02: caso reprovado nunca publica, travado no banco.
--
-- A 0141 deixava `bot_publicacoes` aceitar `reprovados > 0` quando `confirmou_reprovados` era
-- verdadeiro (publicar "mesmo assim"). A regra de produto mudou: o service recusa publicar com
-- caso reprovado (CASOS_REPROVADOS) e grava `confirmou_reprovados` sempre falso. Esta migration
-- põe a mesma regra no banco, como segunda trava.
--
-- Decisões:
--   * `NOT VALID`: a regra vale para TODA linha inserida (ou alterada) daqui em diante, mas o
--     Postgres não varre nem rejeita as linhas que já existem. Publicações antigas com
--     `reprovados > 0` e `confirmou_reprovados = true` são auditoria do que aconteceu: ficam
--     intactas e legíveis (nenhum UPDATE, nenhum DELETE). Sem data de corte: uma data fixa
--     deixaria brecha para inserir linha nova com `created_at` antigo.
--   * A constraint antiga (`chk_atendimento_bot_publicacoes_confirmacao`) fica como está: a nova é
--     mais estrita e a antiga continua valendo para as linhas antigas.
--   * Não rodar `VALIDATE CONSTRAINT`: falharia de propósito se existir publicação antiga com
--     reprovado confirmado.
--   * Tabela, RLS e GRANTs da 0141 não mudam (app_tenant segue só com SELECT e INSERT).

ALTER TABLE modulo_atendimento.bot_publicacoes
  ADD CONSTRAINT chk_atendimento_bot_publicacoes_sem_reprovado
    CHECK (reprovados = 0) NOT VALID;

COMMENT ON CONSTRAINT chk_atendimento_bot_publicacoes_sem_reprovado
  ON modulo_atendimento.bot_publicacoes IS
  'Caso reprovado nunca publica. NOT VALID de propósito: publicações anteriores à 0203 que '
  'confirmaram reprovados são auditoria preservada e não são revalidadas.';
