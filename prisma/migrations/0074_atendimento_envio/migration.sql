-- S1-A02 (docs/bot/contratos.md, C9; CAN-01 e ENT-06 do sprint 1): envio de
-- mensagens pelo canal (texto, botões, lista e mídia).
--
-- Decisões:
--   * A mensagem de saída é gravada ANTES de ir à Meta (regra de idempotência
--     do C9): o id da linha é a `referencia` do envio, que vai à Meta em
--     `biz_opaque_callback_data` e volta nos `statuses[]` do webhook.
--   * O estado do envio é uma coluna própria, `envio_estado` (decisão 8 do C9),
--     separada do `status_entrega` (o que a Meta informa depois):
--       - `pendente`: gravada, ainda não foi à Meta (ou voltou para repetir);
--       - `enviando`: um processo tomou posse (UPDATE condicional) e chamou o
--         adaptador; `envio_iniciado_em` guarda o instante;
--       - `enviado`: a Meta devolveu o id (`external_id`, na mesma gravação);
--       - `falhou`: falha definitiva, com o código do C9 em `erro_codigo`.
--     Mensagem recebida não tem estado de envio (CHECK). As mensagens de
--     saída anteriores a esta migration (não havia envio) ficam com nulo.
--   * `erro_codigo` passa a guardar o código do contrato C9 também quando a
--     falha chega pelo webhook. O código cru (ex.: `meta:131026`) vai para
--     `erro_externo` (decisão 4 do C9). Só código, nunca texto da Meta.
--   * `conteudo_saida` (JSONB) guarda a mensagem de saída como foi pedida
--     (formato do C9, só os campos do contrato), para a fila de envio
--     (S1-A03) repetir sem depender de quem pediu. `conteudo` continua com o
--     texto legível (texto, corpo dos botões e da lista ou legenda). A
--     anonimização (C4) apaga as duas.
--   * `mensagens.tipo` ganha `interativo` (botões e lista).
--   * Índice parcial dos envios em aberto, para a fila (S1-A03) achar o que
--     ficou `pendente` ou `enviando`.
--   * Sem tabela nova: a RLS (`tenant_isolation`) e os GRANTs ao `app_tenant`
--     da 0070 já cobrem as colunas novas.

ALTER TABLE modulo_atendimento.mensagens DROP CONSTRAINT chk_atendimento_mensagens_tipo;
ALTER TABLE modulo_atendimento.mensagens ADD CONSTRAINT chk_atendimento_mensagens_tipo
  CHECK (tipo IN ('texto', 'imagem', 'audio', 'video', 'documento', 'template', 'interativo', 'outro'));

ALTER TABLE modulo_atendimento.mensagens
  ADD COLUMN envio_estado VARCHAR,
  ADD COLUMN envio_iniciado_em TIMESTAMPTZ,
  ADD COLUMN conteudo_saida JSONB,
  ADD COLUMN erro_externo VARCHAR;

ALTER TABLE modulo_atendimento.mensagens
  ADD CONSTRAINT chk_atendimento_mensagens_envio_estado
    CHECK (envio_estado IS NULL OR envio_estado IN ('pendente', 'enviando', 'enviado', 'falhou')),
  ADD CONSTRAINT chk_atendimento_mensagens_envio_direcao
    CHECK (envio_estado IS NULL OR direcao = 'saida');

CREATE INDEX idx_atendimento_mensagens_envio_aberto ON modulo_atendimento.mensagens
  (tenant_id, envio_estado, envio_iniciado_em)
  WHERE envio_estado IN ('pendente', 'enviando');
