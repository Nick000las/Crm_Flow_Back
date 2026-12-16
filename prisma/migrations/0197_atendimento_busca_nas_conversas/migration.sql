-- S2-G04 (INB-16): busca nas conversas por texto de mensagem, nome/telefone do contato e pessoa.
--
-- Decisões:
--   * Índice GIN POR EXPRESSÃO sobre o texto da mensagem (conteúdo + transcrição do áudio), com o
--     mesmo tratamento da busca híbrida do conhecimento (migration 0160): minúsculas, acentos
--     tirados com `translate` (imutável, sem a extensão `unaccent`) e `to_tsvector('portuguese')`.
--     Índice por expressão (e não coluna GERADA) para NÃO reescrever a tabela `mensagens`, que é a
--     maior do módulo. A consulta do repository usa a MESMA expressão (`TEXTO_DA_MENSAGEM_NORMALIZADO`
--     em `inbox.repository.js`); mudar uma sem a outra faz o índice deixar de ser usado.
--   * Nome do perfil e telefone do contato: a lista já é recortada por tenant, responsável e status;
--     a comparação por `position(...)` roda sobre as conversas visíveis ao leitor (sem LIKE, então
--     sem curinga a escapar). Sem índice novo: não há ganho com o volume por tenant.
--   * Nada de tenant novo: `mensagens` já tem RLS e GRANT (0070/0121).

CREATE INDEX idx_atendimento_mensagens_busca
  ON modulo_atendimento.mensagens USING gin (
    to_tsvector(
      'portuguese'::regconfig,
      translate(
        lower(coalesce(conteudo, '') || ' ' || coalesce(transcricao, '')),
        'áàâãäåéèêëíìîïóòôõöúùûüçñ',
        'aaaaaaeeeeiiiiooooouuuucn'
      )
    )
  );
