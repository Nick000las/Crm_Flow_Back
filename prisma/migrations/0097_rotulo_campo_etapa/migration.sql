-- S2-007 (docs/sprint-2_1.md): na tela, "status" da etapa do funil passa a se chamar "Etapa".
-- O campo de sistema `status` (crm_field.system_key = 'status') nasceu com o rótulo 'Status'
-- (migration 0014 e CAMPOS_SISTEMA). Tenants novos já nascem com 'Etapa' pelo código; aqui
-- ajustamos os existentes.
--
-- Só troca o rótulo que ainda é exatamente 'Status': quem já renomeou o campo mantém o nome
-- dele. Idempotente (depois da primeira execução nenhuma linha casa). Não mexe em chave,
-- tipo, ordem nem `updated_at`: não é uma edição do dono.
UPDATE modulo_crm.crm_field
SET label = 'Etapa'
WHERE system_key = 'status'
  AND label = 'Status';
