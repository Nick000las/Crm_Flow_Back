-- S1-G02 (docs/bot/sprint-1.md, CFG-04): instruções em linguagem natural do dono.
--
-- Decisões:
--   * Reserva da onda 1 do Dev A (0102), decidida pelo coordenador: as instruções
--     ficam como coluna de `config_bot` (0092), e não em tabela própria nem na
--     `persona` (0098, da S1-G04, que roda em paralelo e não é alterada aqui).
--   * `VARCHAR(4000)` = o limite do C11 (LIMITES_DO_CONTEXTO.INSTRUCOES). O banco
--     conta caracteres, como o service. Sem texto = '' (o contexto sai com '').
--   * Sem linha em `config_bot` = bot desligado e instruções vazias; gravar as
--     instruções cria a linha com `ligado = FALSE`, ou seja, não liga o bot.
--   * GRANT e RLS já existem para a tabela (0092); a coluna herda os dois.

ALTER TABLE modulo_atendimento.config_bot
  ADD COLUMN instrucoes VARCHAR(4000) NOT NULL DEFAULT '';
