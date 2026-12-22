-- S3-F04 (ENT-05): o bot lê o PDF que o cliente manda.
--
-- Decisões:
--   * `config_bot.entender_documentos`: nasce DESLIGADO; só o DONO liga (como `entender_imagens`).
--   * A leitura mora em `leituras_de_imagem` (uma por mensagem; anonimização, RLS e cascata iguais).
--     `origem` diz de onde veio: `imagem` (modelo de visão) ou `documento` (texto extraído do PDF
--     aqui mesmo, sem IA). Por isso `modelo` só é obrigatório na imagem.
--   * `texto_do_bot` cresce para caber o texto do PDF, já mascarado e cortado pelo service.
--   * Senha, arquivo corrompido, PDF só de imagem e PDF acima dos tetos: `nao_lida` com o motivo.

ALTER TABLE modulo_atendimento.config_bot
  ADD COLUMN entender_documentos BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE modulo_atendimento.leituras_de_imagem
  ADD COLUMN origem VARCHAR(10) NOT NULL DEFAULT 'imagem',
  ALTER COLUMN texto_do_bot TYPE VARCHAR(2000),
  ADD CONSTRAINT chk_atendimento_leituras_de_imagem_origem CHECK (origem IN ('imagem', 'documento')),
  DROP CONSTRAINT chk_atendimento_leituras_de_imagem_completa,
  ADD CONSTRAINT chk_atendimento_leituras_de_imagem_completa
    CHECK (
      (
        estado = 'lida' AND tipo IS NOT NULL AND texto_do_bot IS NOT NULL AND nota IS NOT NULL
        AND motivo IS NULL AND (modelo IS NOT NULL OR origem = 'documento')
      )
      OR (estado = 'nao_lida' AND motivo IS NOT NULL AND texto_do_bot IS NULL AND nota IS NULL)
    );
