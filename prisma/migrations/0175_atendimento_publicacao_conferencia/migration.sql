-- S2-AJ10: a conferência da configuração antes de publicar o bot. O resumo do resultado
-- (quantos bloqueios e avisos, quais regras e se o dono confirmou os avisos) fica na publicação já
-- existente (`bot_publicacoes`, append-only). Sem tabela nova: RLS e GRANTs da 0141 continuam
-- valendo. Publicações antigas ficam com `conferencia` nula (não havia conferência).

ALTER TABLE modulo_atendimento.bot_publicacoes
  ADD COLUMN conferencia JSONB,
  ADD COLUMN confirmou_avisos BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE modulo_atendimento.bot_publicacoes
  ADD CONSTRAINT chk_atendimento_bot_publicacoes_conferencia
    CHECK (conferencia IS NULL OR jsonb_typeof(conferencia) = 'object'),
  -- Bloqueio nunca publica; aviso só publica com a confirmação explícita registrada.
  ADD CONSTRAINT chk_atendimento_bot_publicacoes_sem_bloqueio
    CHECK (conferencia IS NULL OR COALESCE((conferencia ->> 'bloqueios')::INTEGER, 0) = 0),
  ADD CONSTRAINT chk_atendimento_bot_publicacoes_avisos_confirmados
    CHECK (
      conferencia IS NULL
      OR COALESCE((conferencia ->> 'avisos')::INTEGER, 0) = 0
      OR confirmou_avisos
    );
