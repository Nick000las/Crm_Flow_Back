-- C6V2-back (docs/bot/contratos.md, C6 v2): o uso de IA passa a ter unidade.
-- A transcrição de áudio é cobrada por minuto; a conversa, por token.
--
-- Decisões:
--   * `unidade` ('tokens' | 'minutos') e `quantidade` (tokens de entrada + saída,
--     ou minutos de áudio, até 4 casas) entram em `uso_ia`. O teto continua um
--     só, em centavos: tokens e minutos somam no mesmo `SUM(custo_centavos)`.
--   * As linhas existentes são todas de tokens: `quantidade` = entrada + saída.
--     `custo_centavos` e `versao_precos` delas não mudam.
--   * Linha em minutos não carrega tokens (CHECK de coerência).
--   * O DEFAULT 'tokens' cobre a janela em que o código antigo ainda grava (a
--     migration vai antes do código). O código antigo ignora as colunas novas.
--   * Sem tabela nova: a RLS e os GRANTs da `0073` já cobrem as colunas.

ALTER TABLE modulo_atendimento.uso_ia
  ADD COLUMN unidade VARCHAR NOT NULL DEFAULT 'tokens',
  ADD COLUMN quantidade NUMERIC(14, 4) NOT NULL DEFAULT 0;

UPDATE modulo_atendimento.uso_ia
SET quantidade = tokens_entrada + tokens_saida;

ALTER TABLE modulo_atendimento.uso_ia
  ADD CONSTRAINT chk_atendimento_uso_ia_unidade CHECK (unidade IN ('tokens', 'minutos')),
  ADD CONSTRAINT chk_atendimento_uso_ia_quantidade CHECK (quantidade >= 0),
  ADD CONSTRAINT chk_atendimento_uso_ia_unidade_tokens CHECK (
    unidade = 'tokens'
    OR (tokens_entrada = 0 AND tokens_saida = 0 AND tokens_cache = 0)
  );
