-- S3-D05 (CRM-09): texto público da etapa do funil, que o bot responde quando o cliente pergunta
-- o status do pedido ou serviço.
--
-- Só acrescenta. Nasce VAZIO (NULL): sem texto escrito pelo dono, o bot não informa status e passa
-- a conversa para a equipe. Só etapa (`kind = 'status'`) tem texto. A tabela já tem RLS e os
-- GRANTs valem para a coluna nova.

ALTER TABLE modulo_crm.crm_option
  ADD COLUMN public_status_text VARCHAR(500);

ALTER TABLE modulo_crm.crm_option
  ADD CONSTRAINT chk_crm_option_texto_publico CHECK (
    public_status_text IS NULL OR kind = 'status'
  );
