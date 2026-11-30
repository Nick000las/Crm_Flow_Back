-- B8 (docs/bot/contratos.md, C4; S0-06): anonimização do titular em todos os
-- módulos. O CRM anonimiza a pessoa e, na mesma transação, grava aqui uma
-- pendência por pessoa e por módulo com o gancho `anonimizarTitular`. O job do
-- core (worker do CRM) chama o gancho de cada módulo até dar certo.
--
-- Decisões:
--   * A pendência é o "evento" `titular.anonimizado` do C4: gravada na mesma
--     transação da anonimização do CRM, não se perde e não existe sem ela.
--   * Uma linha por (tenant, pessoa, módulo): anonimizar de novo não duplica.
--     A concluída fica (`concluida_em`), como registro de que o módulo limpou.
--   * Só ids, contagem e código de erro: nunca dado pessoal nem mensagem de
--     erro.
--   * Espera crescente depois de cada falha; na 5ª, a gestão do tenant é
--     avisada uma vez (`avisada_em`) e o job segue tentando a cada 6 h.
--   * `reservada_ate`: a vez de uma instância do job. Outra só pega a mesma
--     pendência depois desse prazo (se o processo caiu no meio).
--   * O job acha as pendentes de todos os tenants com o admin e processa cada
--     uma pela RLS do tenant. A gestão lê pela RLS
--     (`GET /anonimizacoes/pendentes`). A exclusão do tenant leva as linhas.

CREATE TABLE public.anonimizacao_pendente (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  -- A pessoa do CRM (`modulo_crm.leads.id`). Referência solta: o core não
  -- conhece a tabela do módulo, e a pendência sobrevive à purga do lead.
  pessoa_id UUID NOT NULL,
  -- `key` do módulo dono do gancho (ex.: `atendimento`).
  modulo VARCHAR(64) NOT NULL,
  -- Falhas seguidas até agora.
  tentativas INTEGER NOT NULL DEFAULT 0,
  -- Só o código do último erro, nunca a mensagem.
  ultimo_erro VARCHAR(100),
  proxima_tentativa_em TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  reservada_ate TIMESTAMPTZ,
  avisada_em TIMESTAMPTZ,
  concluida_em TIMESTAMPTZ,
  criada_em TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  UNIQUE (tenant_id, id),
  CONSTRAINT uq_anonimizacao_pendente UNIQUE (tenant_id, pessoa_id, modulo),
  CONSTRAINT chk_anonimizacao_pendente_tentativas CHECK (tentativas >= 0)
);
-- O job: as não concluídas, pela próxima tentativa.
CREATE INDEX idx_anonimizacao_pendente_proxima ON public.anonimizacao_pendente (proxima_tentativa_em)
  WHERE concluida_em IS NULL;
-- A rota da gestão: as não concluídas do tenant.
CREATE INDEX idx_anonimizacao_pendente_tenant ON public.anonimizacao_pendente (tenant_id, criada_em)
  WHERE concluida_em IS NULL;

ALTER TABLE public.anonimizacao_pendente ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.anonimizacao_pendente
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
-- `public` não tem default privileges pro app_tenant (migration 0004). O CRM
-- grava (INSERT) na transação dele, o job atualiza e a gestão lê, sempre pela
-- RLS. Sem DELETE: a linha só sai com o tenant.
GRANT SELECT, INSERT, UPDATE ON public.anonimizacao_pendente TO app_tenant;
