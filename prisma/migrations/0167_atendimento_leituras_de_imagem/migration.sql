-- S2-D05 (ENT-04): o bot entende as imagens que o cliente manda.
--
-- Decisões:
--   * Uma leitura por mensagem de imagem (UNIQUE tenant + mensagem). A leitura é o que um modelo de
--     visão disse da foto: tipo (comprovante de pagamento, print de tela, foto de produto, documento,
--     outro), um resumo curto, o texto lido (OCR, até 600 caracteres), valor e data quando é
--     comprovante e o que é visível. TUDO já mascarado (CPF, CNPJ, cartão, RG e senha, os mesmos
--     marcadores do C11) ANTES de gravar: o dado sensível nunca chega à tabela.
--   * `texto_do_bot` é o trecho que entra na rodada como DADO do cliente (o prompt o delimita); `nota`
--     é a frase que o atendente lê abaixo da imagem, com o selo "lido por IA, confira".
--   * A leitura NUNCA move etapa nem confirma pagamento: é só texto.
--   * A imagem em si não é guardada aqui (fica no armazenamento do C5) e nunca vai ao log.
--   * `estado`: `lida` (a leitura existe e custou) ou `nao_lida` (o bot segue sem a imagem; `motivo`
--     diz por quê: recurso sem IA, imagem grande demais, limite da conversa ou do dia, falha do
--     provedor). A linha `nao_lida` também encerra a espera da rodada do bot (ela não fica 60 s
--     esperando uma leitura que não vem) e não conta nos limites, porque não custou.
--   * `modelo` e `tokens_*` espelham o que foi medido no `uso_ia` (C6): a contagem de imagens por hora e
--     por dia sai desta tabela (`created_at`), uma linha por leitura feita (que custou).
--   * A anonimização do titular apaga as leituras das mensagens limpas (a imagem some e a
--     descrição também); a exclusão da conversa leva junto (FK com CASCADE).
--   * RLS por `tenant_id` com WITH CHECK; FK composta com `tenant_id`.

CREATE TABLE modulo_atendimento.leituras_de_imagem (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  conversa_id UUID NOT NULL,
  mensagem_id UUID NOT NULL,
  estado VARCHAR(10) NOT NULL DEFAULT 'lida',
  motivo VARCHAR(40),
  tipo VARCHAR(30),
  resumo VARCHAR(300),
  texto_lido VARCHAR(600),
  valor_centavos BIGINT,
  data_do_comprovante VARCHAR(30),
  visivel VARCHAR(300),
  texto_do_bot VARCHAR(1500),
  nota VARCHAR(400),
  modelo VARCHAR(100),
  tokens_entrada INTEGER NOT NULL DEFAULT 0,
  tokens_saida INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  UNIQUE (tenant_id, id),
  CONSTRAINT uq_atendimento_leituras_de_imagem_mensagem UNIQUE (tenant_id, mensagem_id),
  CONSTRAINT chk_atendimento_leituras_de_imagem_estado CHECK (estado IN ('lida', 'nao_lida')),
  CONSTRAINT chk_atendimento_leituras_de_imagem_completa
    CHECK (
      (estado = 'lida' AND tipo IS NOT NULL AND texto_do_bot IS NOT NULL AND nota IS NOT NULL AND modelo IS NOT NULL AND motivo IS NULL)
      OR (estado = 'nao_lida' AND motivo IS NOT NULL AND texto_do_bot IS NULL AND nota IS NULL)
    ),
  CONSTRAINT chk_atendimento_leituras_de_imagem_tipo
    CHECK (tipo IS NULL OR tipo IN ('comprovante_de_pagamento', 'print_de_tela', 'foto_de_produto', 'documento', 'outro')),
  CONSTRAINT chk_atendimento_leituras_de_imagem_valor CHECK (valor_centavos IS NULL OR valor_centavos >= 0),
  CONSTRAINT fk_atendimento_leituras_de_imagem_mensagem FOREIGN KEY (tenant_id, mensagem_id)
    REFERENCES modulo_atendimento.mensagens (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_atendimento_leituras_de_imagem_conversa FOREIGN KEY (tenant_id, conversa_id)
    REFERENCES modulo_atendimento.conversas (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX idx_atendimento_leituras_de_imagem_conversa
  ON modulo_atendimento.leituras_de_imagem (tenant_id, conversa_id, created_at DESC);
CREATE INDEX idx_atendimento_leituras_de_imagem_dia
  ON modulo_atendimento.leituras_de_imagem (tenant_id, created_at DESC);

-- RLS e GRANT.
ALTER TABLE modulo_atendimento.leituras_de_imagem ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_atendimento.leituras_de_imagem
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
GRANT SELECT, INSERT, DELETE ON modulo_atendimento.leituras_de_imagem TO app_tenant;
