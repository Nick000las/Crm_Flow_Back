-- S1-D09 (docs/bot/sprint-1.md, SEG-05): auditoria das respostas do bot. A
-- rodada (0077) já guarda o que o bot redigiu, a decisão, a versão da base, o
-- modelo e a mensagem de saída; o rascunho (0080) guarda quem aprovou. Falta o
-- "com base em quê".
--
-- Decisões:
--   * `fontes`: o que foi oferecido ao modelo na rodada: ids e títulos da base
--     do negócio (FAQ, dados fixos, catálogo com preço), chaves dos campos da
--     pessoa (nunca os valores) e ids das mensagens do histórico (nunca o
--     texto). Sem prompt e sem texto do cliente: a anonimização não tem o que
--     apagar aqui (o texto fica em `mensagens`, `resposta` e `texto_editado`,
--     que ela já apaga).
--   * Nulo quando a rodada não consultou a IA (gatilho de transbordo, anti-loop,
--     IA fora) e nas rodadas anteriores a esta migration.

ALTER TABLE modulo_atendimento.rodadas_bot
  ADD COLUMN fontes JSONB,
  ADD CONSTRAINT chk_atendimento_rodadas_bot_fontes
    CHECK (fontes IS NULL OR jsonb_typeof(fontes) = 'object');
