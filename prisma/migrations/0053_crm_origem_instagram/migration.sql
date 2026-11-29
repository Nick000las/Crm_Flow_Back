-- B3 (docs/bot/contratos.md, C3 e C7): a pessoa criada pelo Assistente no
-- Instagram grava `origem_registro = 'instagram'`, como a do WhatsApp grava
-- `whatsapp`. Espelhado em `ORIGENS_REGISTRO` (constants/lgpd.js).
ALTER TABLE modulo_crm.leads DROP CONSTRAINT chk_leads_origem_registro;
ALTER TABLE modulo_crm.leads ADD CONSTRAINT chk_leads_origem_registro
  CHECK (origem_registro IN ('formulario', 'importacao', 'whatsapp', 'instagram', 'manual', 'api'));
