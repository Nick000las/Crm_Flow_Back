-- S1-B10 (CRM-06, CRM-11): resumo da conversa na ficha da pessoa, ao encerrar a
-- conversa ou ao fim de um ciclo (janela de 24 h vencida sem o cliente voltar).
--
-- Decisões:
--   * `resumo_ate` marca até onde a conversa já foi resumida: o instante da última
--     mensagem coberta pelo último resumo. Nulo = nunca resumida. O próximo resumo
--     cobre só o que veio depois, e o `periodo` gravado no CRM é este instante,
--     então repetir o mesmo trecho não duplica a atividade (idempotência no CRM).
--   * A marca é reservada antes de chamar a IA, por um UPDATE condicional (só
--     avança, nunca volta): duas execuções ao mesmo tempo não resumem o mesmo
--     trecho. Falha inesperada ao gravar no CRM solta a marca para o próximo ciclo.
--   * TIMESTAMP sem fuso, como `ultima_mensagem_em` e `mensagens.created_at`.
--   * Coluna nova em tabela que já tem RLS e GRANT (0070): herda os dois.

ALTER TABLE modulo_atendimento.conversas
  ADD COLUMN resumo_ate TIMESTAMP;
