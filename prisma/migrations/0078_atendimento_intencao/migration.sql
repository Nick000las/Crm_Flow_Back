-- S1-C03 (docs/bot/sprint-1.md, ENT-08): a intenção do cliente na conversa.
--
-- Decisões:
--   * Uma coluna na conversa, com a intenção da última rodada do bot que a
--     classificou. Sem rodada (ou só rodadas sem resposta da IA): `NULL`.
--   * Lista fechada, garantida no banco: o modelo devolve o valor em JSON e o
--     serviço troca o que for desconhecido por `outro`. Nunca é texto livre,
--     então não é conteúdo da conversa (a anonimização do titular a mantém).
--   * RLS e GRANT da tabela (0070) já cobrem a coluna.

ALTER TABLE modulo_atendimento.conversas ADD COLUMN intencao VARCHAR;

ALTER TABLE modulo_atendimento.conversas ADD CONSTRAINT chk_atendimento_conversas_intencao
  CHECK (intencao IS NULL OR intencao IN (
    'saudacao', 'duvida', 'orcamento', 'agendamento', 'compra', 'suporte',
    'reclamacao', 'cancelamento', 'falar_com_pessoa', 'agradecimento', 'outro'
  ));
