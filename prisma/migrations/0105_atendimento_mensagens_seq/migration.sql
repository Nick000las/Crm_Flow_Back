-- R-28 (docs/bot/revalidacao-sprint-1.md): mensagens recebidas no mesmo segundo
-- ficavam fora de ordem. O `created_at` da mensagem recebida é o `timestamp` da
-- Meta, em segundos, e o desempate era o `id` (uuid aleatório, `gen_random_uuid()`).
--
-- Decisões:
--   * `seq BIGINT GENERATED ALWAYS AS IDENTITY`: número crescente por inserção,
--     global à tabela (não por tenant; só a ordem importa, não a contagem). A
--     ordem da conversa passa a ser `(created_at, seq)`: o instante continua
--     mandando (a hora da Meta), e o `seq` só desempata o mesmo instante, na
--     ordem em que o webhook gravou.
--   * Identity, e não BIGSERIAL: o INSERT do `app_tenant` não precisa de GRANT
--     na sequência (a identity pertence à coluna). Nenhum código grava `seq`.
--   * As linhas que já existem recebem `seq` na ordem que a tela mostrava até
--     aqui, `(created_at, id)`, e a identity continua depois do maior valor:
--     a ordem atual não muda, só a das próximas linhas do mesmo segundo.
--   * O índice da conversa `(tenant_id, conversa_id, created_at)` vira
--     `(tenant_id, conversa_id, created_at, seq)`: serve à listagem, ao cursor e
--     a quem filtra só pelo instante.
--   * Coluna nova em tabela que já tem RLS e GRANT (0070): herda os dois. Sem
--     FK nova.

ALTER TABLE modulo_atendimento.mensagens ADD COLUMN seq BIGINT;

UPDATE modulo_atendimento.mensagens m
SET seq = o.posicao
FROM (
  SELECT id, row_number() OVER (ORDER BY created_at, id) AS posicao
  FROM modulo_atendimento.mensagens
) o
WHERE m.id = o.id;

ALTER TABLE modulo_atendimento.mensagens ALTER COLUMN seq SET NOT NULL;
ALTER TABLE modulo_atendimento.mensagens ALTER COLUMN seq ADD GENERATED ALWAYS AS IDENTITY;

SELECT setval(
  pg_get_serial_sequence('modulo_atendimento.mensagens', 'seq'),
  COALESCE((SELECT max(seq) FROM modulo_atendimento.mensagens), 0) + 1,
  false
);

CREATE INDEX idx_atendimento_mensagens_conversa_seq ON modulo_atendimento.mensagens
  (tenant_id, conversa_id, created_at, seq);
-- Substituído pelo de cima (mesmo prefixo).
DROP INDEX modulo_atendimento.idx_atendimento_mensagens_conversa;
