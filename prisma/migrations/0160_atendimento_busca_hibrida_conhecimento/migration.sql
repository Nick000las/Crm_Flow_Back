-- S2-C03 (C11 v2; docs/bot/contratos.md, seção "C11 v2"): busca HÍBRIDA (vetor + texto) nos
-- trechos da base de conhecimento, usada pelo orquestrador do bot.
--
-- Decisões:
--   * Busca textual do Postgres em português: coluna GERADA `busca` (tsvector) em
--     `trechos_conhecimento`, com índice GIN. Gerada (e não trigger) porque é só função do
--     `texto`, não esquece de atualizar e o job do S2-C01 não muda. Os acentos saem com
--     `translate` (imutável) antes do `to_tsvector('portuguese', ...)`: o cliente escreve
--     "preco" e "horario"; a consulta tira os acentos do mesmo jeito. Sem a extensão `unaccent`
--     (ela não é imutável e seria mais uma extensão a confirmar no Neon).
--   * ADD COLUMN ... STORED reescreve a tabela de trechos uma vez (volume pequeno: dezenas de
--     documentos por tenant).
--   * Documento ATIVO para a busca: não arquivado (`arquivado_em IS NULL`), dentro da validade
--     (`valido_ate` nula ou no futuro), sem erro. A validade e o arquivamento ficam PREVISTOS
--     aqui (colunas opcionais, nulas em tudo que já existe) e a consulta já os respeita; a tela
--     e as regras de edição são do S2-C05 (BC-10). Trecho também tem `valido_ate` opcional (um
--     trecho de promoção vence antes do documento).
--   * `categoria` do documento (`faq`, `politica` ou `geral`; nula = geral): a busca PREFERE
--     FAQ e política (decisão 1 dos ajustes: preço e composição vêm do catálogo estruturado, o
--     RAG fica para FAQ e política). Nula em tudo que já existe; quem classifica é tela futura.
--   * RLS e GRANT já valem para as duas tabelas (migration 0121); nada novo de tenant.

ALTER TABLE modulo_atendimento.documentos_conhecimento
  ADD COLUMN arquivado_em TIMESTAMPTZ,
  ADD COLUMN valido_ate TIMESTAMPTZ,
  ADD COLUMN categoria VARCHAR(20),
  ADD CONSTRAINT chk_atendimento_documentos_conhecimento_categoria
    CHECK (categoria IS NULL OR categoria IN ('faq', 'politica', 'geral'));

ALTER TABLE modulo_atendimento.trechos_conhecimento
  ADD COLUMN valido_ate TIMESTAMPTZ,
  ADD COLUMN busca tsvector GENERATED ALWAYS AS (
    to_tsvector(
      'portuguese'::regconfig,
      translate(
        lower(texto),
        'áàâãäåéèêëíìîïóòôõöúùûüçñ',
        'aaaaaaeeeeiiiiooooouuuucn'
      )
    )
  ) STORED;

CREATE INDEX idx_atendimento_trechos_conhecimento_busca
  ON modulo_atendimento.trechos_conhecimento USING gin (busca);

-- "O tenant tem documento ativo?" (pular a busca sem ir ao provedor) e o filtro da busca.
CREATE INDEX idx_atendimento_documentos_conhecimento_ativos
  ON modulo_atendimento.documentos_conhecimento (tenant_id)
  WHERE arquivado_em IS NULL AND estado <> 'erro';
