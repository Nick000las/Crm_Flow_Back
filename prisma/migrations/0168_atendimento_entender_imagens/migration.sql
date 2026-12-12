-- S2-D05 (ENT-04): chave por tenant do recurso "entender imagens".
--
-- Decisões:
--   * Coluna em `config_bot` (0092), como a espera (0103): `entender_imagens`, padrão FALSE. O recurso
--     custa (tokens de imagem no C6) e manda a foto do cliente a um provedor de IA: só o DONO liga, e
--     nasce DESLIGADO. Sem linha em `config_bot` = desligado. Gravar a chave cria a linha com
--     `ligado = FALSE` (não liga o bot). GRANT e RLS de `config_bot` já existem; a coluna herda os dois.

ALTER TABLE modulo_atendimento.config_bot
  ADD COLUMN entender_imagens BOOLEAN NOT NULL DEFAULT FALSE;
