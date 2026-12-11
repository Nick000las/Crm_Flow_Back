-- S2-016 (docs/sprint-2_1.md): etapa Entrada opcional por funil. Quando ligada, o funil tem uma
-- etapa aberta "Entrada", sempre a primeira, onde nascem as oportunidades vindas do bot, do
-- WhatsApp e da API pública, para o time aceitar ou descartar. A coluna `entrada_status_key`
-- guarda a chave da etapa Entrada (criada ao ligar pela primeira vez; ao desligar a etapa é só
-- desativada e a chave continua aqui, para religar reaproveitar a mesma etapa). Colunas novas em
-- tabela que já tem RLS: nada a mudar na policy nem nos GRANTs. Todo funil existente nasce sem
-- Entrada: nada muda até o dono ligar.
ALTER TABLE modulo_crm.crm_pipeline
  ADD COLUMN entrada_ativa BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN entrada_status_key VARCHAR(80);

-- Entrada ligada exige a chave da etapa.
ALTER TABLE modulo_crm.crm_pipeline
  ADD CONSTRAINT chk_crm_pipeline_entrada
  CHECK (NOT entrada_ativa OR entrada_status_key IS NOT NULL);
