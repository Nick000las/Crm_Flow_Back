-- S2-G05 (INB-15): conversa pendente e adiada, além da resolvida que já existia.
--
-- Decisões:
--   * `resolvida` continua sendo `conversas.status` (bot, pesquisa de satisfação, resumo e
--     anonimização leem esse campo). Resolver à mão grava o mesmo `conversa.resolvida` do C1 que a
--     inatividade grava, com origem `pessoa` (o CHECK de origem do payload é do código).
--   * `situacao` é a marcação da equipe por cima de `aberta` e `pausada`: `nenhuma` (padrão),
--     `pendente` (a equipe precisa agir) ou `adiada` (sai do foco até `adiada_ate`; o worker a
--     devolve na data). Não muda o status: bot, follow-up e pós-venda seguem a conversa aberta.
--   * `adiada_ate` só existe com `situacao = 'adiada'` (CHECK); a entrada de uma mensagem do cliente
--     devolve a conversa adiada antes da data (`situacao = 'nenhuma'`, `adiada_ate` nulo).
--   * Sem coluna nova de RLS nem FK: a tabela já tem RLS por `tenant_id` e os grants do app.

ALTER TABLE modulo_atendimento.conversas
  ADD COLUMN situacao VARCHAR NOT NULL DEFAULT 'nenhuma',
  ADD COLUMN adiada_ate TIMESTAMPTZ;

ALTER TABLE modulo_atendimento.conversas
  ADD CONSTRAINT chk_atendimento_conversas_situacao
    CHECK (situacao IN ('nenhuma', 'pendente', 'adiada')),
  ADD CONSTRAINT chk_atendimento_conversas_adiada_ate
    CHECK ((situacao = 'adiada') = (adiada_ate IS NOT NULL));

-- A varredura do worker acha as adiadas vencidas por tenant, sem varrer as demais conversas.
CREATE INDEX idx_atendimento_conversas_adiadas
  ON modulo_atendimento.conversas (tenant_id, adiada_ate)
  WHERE situacao = 'adiada';
