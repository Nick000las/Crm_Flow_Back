-- S2-H01 e S2-H02 (docs/sprint-2-etapas.md, onda 17): números do atendimento por período.
--
-- Decisões:
--   * Só índices, nenhuma tabela nem coluna nova: as métricas leem `conversas`, `mensagens`,
--     `transbordos` e o CRM. Sem tabela nova, não há RLS nem GRANT a acrescentar.
--   * `conversas (tenant_id, created_at)`: o painel parte das conversas abertas no período.
--   * `mensagens (tenant_id, created_at)` só das de entrada: o volume por dia e por hora conta o
--     que o cliente escreveu, e a parcial mantém o índice pequeno.
--   * Os instantes são `TIMESTAMP` sem fuso (UTC por convenção); o painel converte para o fuso da
--     empresa só na saída, então a faixa do período continua usando o índice.

CREATE INDEX idx_atendimento_conversas_periodo
  ON modulo_atendimento.conversas (tenant_id, created_at);

CREATE INDEX idx_atendimento_mensagens_entrada_periodo
  ON modulo_atendimento.mensagens (tenant_id, created_at)
  WHERE direcao = 'entrada';
