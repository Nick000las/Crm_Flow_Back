-- M3 da sprint de negócio: o item "funil configurado" do guia precisa saber
-- se o usuário mexeu no funil. O pipeline padrão nasce sozinho (reconcile) e
-- `updated_at` não distingue quem mudou.
--
-- Decisão do dono (11/12): uma marca própria, gravada pelo service quando o
-- usuário cria ou edita um pipeline, ou cria, edita, reordena ou exclui um
-- status dele. O reconcile nunca grava. Tenants que já existem começam sem
-- marca (contam como "não editado").
ALTER TABLE modulo_crm.crm_pipeline ADD COLUMN edited_at TIMESTAMPTZ;
