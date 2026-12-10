-- S2-008 (docs/sprint-2_1.md): o funil de fábrica "Atendimento" (tipo 'service') passa a se
-- chamar "Pós-venda". Tenants novos já nascem com o nome novo pelo código
-- (PIPELINES.NOME_ATENDIMENTO); aqui ajustamos os existentes.
--
-- Decisão do dono: renomeia em todos os tenants onde o nome ainda é exatamente 'Atendimento'
-- (não há como distinguir "nunca mexeu" de "manteve de propósito"). Igualdade exata: quem
-- escreveu 'atendimento' ou 'Atendimento 2' mantém o nome. Tenant que já tem um funil chamado
-- 'Pós-venda' é pulado, para não ficar com dois funis de mesmo nome (a tabela não tem unicidade
-- de nome, mas a tela ficaria ambígua). Idempotente: depois da primeira execução nenhuma linha
-- casa. Não mexe em chave, tipo, etapas, automação, oportunidades nem `updated_at`: não é uma
-- edição do dono, e o trigger trg_crm_pipeline_updated_at (0036) carimba qualquer UPDATE, então
-- ele fica desligado só durante este UPDATE (a migration roda numa transação).
ALTER TABLE modulo_crm.crm_pipeline DISABLE TRIGGER trg_crm_pipeline_updated_at;

UPDATE modulo_crm.crm_pipeline AS p
SET name = 'Pós-venda'
WHERE p.type = 'service'
  AND p.name = 'Atendimento'
  AND NOT EXISTS (
    SELECT 1
    FROM modulo_crm.crm_pipeline AS o
    WHERE o.tenant_id = p.tenant_id
      AND o.id <> p.id
      AND o.name = 'Pós-venda'
  );

ALTER TABLE modulo_crm.crm_pipeline ENABLE TRIGGER trg_crm_pipeline_updated_at;
