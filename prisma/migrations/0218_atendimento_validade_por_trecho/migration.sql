-- S3-F07: validade por trecho e leitura da auditoria dos documentos.
--
--   * `trecho_id` diz que a linha da auditoria é da validade de UM trecho (nulo = do documento).
--     Sem FK: reprocessar recria os trechos, e a trilha precisa sobreviver.
--   * Índice da tela de auditoria (do mais novo ao mais antigo, paginada por cursor).

ALTER TABLE modulo_atendimento.documentos_conhecimento_auditoria
  ADD COLUMN trecho_id UUID;

CREATE INDEX idx_atendimento_documentos_conhecimento_auditoria_recentes
  ON modulo_atendimento.documentos_conhecimento_auditoria (tenant_id, created_at DESC, id DESC);
