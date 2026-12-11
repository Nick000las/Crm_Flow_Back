-- S2-E05 (docs/sprint-2_1.md, CAN-06 e CAN-07): origem da pessoa e da oportunidade vinda do link
-- wa.me com código de origem (`[origem:site-botao]`) ou do anúncio Click-to-WhatsApp (objeto
-- `referral` da Meta).
--
-- `fonte_lead` ("Origem do lead") já existe, mas é uma chave da lista configurável do tenant
-- (`crm_option`): não comporta um código livre como `site-botao`. Por isso:
--   - `origem_codigo`: o código da origem (`site-botao`, `anuncio`), mesmo formato do marcador;
--   - `origem_detalhe`: texto curto de apoio (ex.: título do anúncio), não confiável (vem da Meta).
-- O back ainda preenche `fonte_lead` quando o tenant tem uma opção ativa com a chave equivalente.
-- A conversa guarda o que a entrada trouxe (`origem`: link ou anúncio, com os dados do `referral`
-- já validados e limitados), para o atendente e para auditoria.
--
-- Colunas novas em tabelas que já têm RLS: nada a mudar nas policies nem nos GRANTs.
ALTER TABLE modulo_crm.leads
  ADD COLUMN origem_codigo VARCHAR(60),
  ADD COLUMN origem_detalhe VARCHAR(300),
  ADD CONSTRAINT chk_leads_origem_codigo CHECK (origem_codigo IS NULL OR origem_codigo ~ '^[a-z0-9][a-z0-9_-]*$');

ALTER TABLE modulo_crm.crm_deal
  ADD COLUMN origem_codigo VARCHAR(60),
  ADD COLUMN origem_detalhe VARCHAR(300),
  ADD CONSTRAINT chk_crm_deal_origem_codigo CHECK (origem_codigo IS NULL OR origem_codigo ~ '^[a-z0-9][a-z0-9_-]*$');

ALTER TABLE modulo_atendimento.conversas
  ADD COLUMN origem JSONB,
  ADD CONSTRAINT chk_conversas_origem CHECK (origem IS NULL OR jsonb_typeof(origem) = 'object');
