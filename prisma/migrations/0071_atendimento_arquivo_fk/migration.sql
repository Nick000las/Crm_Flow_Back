-- B5 (docs/bot/contratos.md, C5): a mídia da mensagem aponta para a tabela de
-- arquivos do core (migration 0054). FK composta por tenant, como as outras do
-- atendimento. Se a linha do arquivo sair (só sai com o tenant), a mensagem
-- fica e perde só a referência (`ON DELETE SET NULL (arquivo_id)`, PG15+).
ALTER TABLE modulo_atendimento.mensagens
  ADD CONSTRAINT fk_atendimento_mensagens_arquivo FOREIGN KEY (tenant_id, arquivo_id)
    REFERENCES public.arquivos (tenant_id, id) ON DELETE SET NULL (arquivo_id);

-- A exclusão do arquivo (C4, retenção) acha a mensagem por ele.
CREATE INDEX idx_atendimento_mensagens_arquivo ON modulo_atendimento.mensagens (tenant_id, arquivo_id)
  WHERE arquivo_id IS NOT NULL;
