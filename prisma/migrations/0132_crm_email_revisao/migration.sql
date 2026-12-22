-- M6.4, revisão. O endereço sobrevive à exclusão da empresa: apagá-lo o liberaria para outra, que
-- passaria a receber as respostas dos clientes da primeira. Sem dono, só reserva o nome.
ALTER TABLE modulo_crm.crm_email_endereco ALTER COLUMN tenant_id DROP NOT NULL;
ALTER TABLE modulo_crm.crm_email_endereco DROP CONSTRAINT crm_email_endereco_tenant_id_fkey;
ALTER TABLE modulo_crm.crm_email_endereco
  ADD CONSTRAINT crm_email_endereco_tenant_id_fkey
    FOREIGN KEY (tenant_id) REFERENCES public.tenants (id) ON DELETE SET NULL;

-- Descartado ou anonimizado: a linha fica vazia, só com o id do provedor, para a nova tentativa
-- do mesmo aviso não gravar o conteúdo de novo.
ALTER TABLE modulo_crm.crm_email ADD COLUMN apagado_em TIMESTAMPTZ;
