-- S2-G11 (Onda 20): exportação das conversas de um titular (LGPD, direito de acesso e portabilidade).
-- Número 0202 reservado para esta entrega.
--
-- Decisões:
--   * Uma linha por pedido. Quem pediu, quando, estado (pendente, pronta, falhou), o arquivo
--     privado gerado e as contagens. A auditoria também vai para `audit_log` (ação
--     `exportacao_titular`), na mesma transação do pedido.
--   * Limite de um pedido por titular por hora: conferido na transação do pedido, com trava
--     consultiva por pessoa, e não por Redis (um pedido concluído ou falho também conta).
--   * O arquivo fica em `public.arquivos` (armazenamento privado do core), com o módulo
--     `atendimento`; quem lê é só quem pediu, conferido no gancho `autorizarArquivo`.
--   * RLS por `tenant_id` com WITH CHECK; o app não apaga linhas (sem DELETE).
--   * FKs compostas com `tenant_id` e índices nas FKs.

CREATE TABLE modulo_atendimento.exportacoes_do_titular (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  pessoa_id UUID NOT NULL,
  solicitado_por UUID,
  status VARCHAR(20) NOT NULL DEFAULT 'pendente',
  arquivo_id UUID,
  contagens JSONB,
  erro_codigo VARCHAR(60),
  criada_em TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  concluida_em TIMESTAMPTZ,

  UNIQUE (tenant_id, id),
  CONSTRAINT chk_atendimento_exportacoes_titular_status
    CHECK (status IN ('pendente', 'pronta', 'falhou')),
  CONSTRAINT chk_atendimento_exportacoes_titular_conclusao
    CHECK ((status = 'pendente') = (concluida_em IS NULL)),
  CONSTRAINT fk_atendimento_exportacoes_titular_pessoa FOREIGN KEY (tenant_id, pessoa_id)
    REFERENCES modulo_crm.leads (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_atendimento_exportacoes_titular_usuario FOREIGN KEY (tenant_id, solicitado_por)
    REFERENCES public.usuarios (tenant_id, id) ON DELETE SET NULL (solicitado_por),
  CONSTRAINT fk_atendimento_exportacoes_titular_arquivo FOREIGN KEY (tenant_id, arquivo_id)
    REFERENCES public.arquivos (tenant_id, id) ON DELETE SET NULL (arquivo_id)
);

CREATE INDEX idx_atendimento_exportacoes_titular_pessoa
  ON modulo_atendimento.exportacoes_do_titular (tenant_id, pessoa_id, criada_em DESC);
CREATE INDEX idx_atendimento_exportacoes_titular_usuario
  ON modulo_atendimento.exportacoes_do_titular (tenant_id, solicitado_por)
  WHERE solicitado_por IS NOT NULL;
CREATE INDEX idx_atendimento_exportacoes_titular_arquivo
  ON modulo_atendimento.exportacoes_do_titular (tenant_id, arquivo_id)
  WHERE arquivo_id IS NOT NULL;

ALTER TABLE modulo_atendimento.exportacoes_do_titular ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_atendimento.exportacoes_do_titular
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);

-- As DEFAULT PRIVILEGES dão ALL ao app_tenant em tabela nova: o REVOKE tira o DELETE e o TRUNCATE.
REVOKE ALL ON modulo_atendimento.exportacoes_do_titular FROM app_tenant;
GRANT SELECT, INSERT, UPDATE ON modulo_atendimento.exportacoes_do_titular TO app_tenant;
