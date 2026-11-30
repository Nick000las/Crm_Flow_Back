-- B6 (docs/bot/sprint-0.md, S0-10; docs/bot/contratos.md, C8): o webhook do
-- WhatsApp grava as mensagens que chegam.
--
-- Decisões:
--   * `mensagens.tipo` ganha `video` e `outro`. `outro` é o que o atendimento
--     ainda não trata (figurinha, localização, contato, reação, botões...):
--     grava sem conteúdo, com o tipo da Meta em `tipo_externo`.
--   * Uma conversa não resolvida (aberta ou pausada) por contato, garantida no
--     banco: o webhook cria a conversa com `ON CONFLICT` nesse índice, sem
--     corrida entre mensagens do mesmo contato processadas juntas.
--   * A busca do status de entrega (`statuses[]` da Meta) usa a UNIQUE
--     `(tenant_id, canal_id, external_id)` da 0070.

ALTER TABLE modulo_atendimento.mensagens DROP CONSTRAINT chk_atendimento_mensagens_tipo;
ALTER TABLE modulo_atendimento.mensagens ADD CONSTRAINT chk_atendimento_mensagens_tipo
  CHECK (tipo IN ('texto', 'imagem', 'audio', 'video', 'documento', 'template', 'outro'));

-- O tipo como veio da Meta (`messages[].type`), para o que vira `outro`.
ALTER TABLE modulo_atendimento.mensagens ADD COLUMN tipo_externo VARCHAR;

CREATE UNIQUE INDEX uq_atendimento_conversas_nao_resolvida ON modulo_atendimento.conversas
  (tenant_id, contato_id) WHERE status <> 'resolvida';
