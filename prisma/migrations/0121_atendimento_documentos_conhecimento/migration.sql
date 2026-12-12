-- S2-C01 (BC-03; docs/produto/atendimento-base-de-conhecimento.md): documentos da base de
-- conhecimento (PDF, DOCX e TXT) divididos em trechos com embedding (pgvector), para a busca por
-- similaridade do bot (S2-C02/C03).
--
-- ANTES DE APLICAR EM PRODUÇÃO (Neon), o dono confirma:
--   1. `SELECT extversion FROM pg_extension WHERE extname = 'vector';` devolve 0.8.0 ou mais. A
--      extensão já foi criada pela 0001; o `CREATE EXTENSION IF NOT EXISTS` abaixo é no-op se
--      ela existe, e o bloco seguinte recusa a migration se a versão for anterior à 0.8.0 (a
--      busca usa o `hnsw.iterative_scan`). Versão antiga: `ALTER EXTENSION vector UPDATE;` antes.
--   2. Que o papel que aplica as migrations (`neondb_owner`) pode criar a extensão, se ela
--      ainda não existir no banco.
--
-- Decisões:
--   * O arquivo original fica no C5 (`public.arquivos`, módulo `atendimento`); aqui ficam o nome
--     saneado, o tipo detectado pelo conteúdo, o tamanho, o SHA-256 (um mesmo arquivo não entra
--     duas vezes no tenant: UNIQUE) e o estado do processamento.
--   * Estado: `enviado` → `processando` → `pronto` | `erro` (com `motivo_erro`, lista fechada).
--     `versao` sobe a cada reprocessamento: o job leva a versão e só grava se ela ainda vale
--     (um job antigo vira obsoleto e não grava).
--   * Trechos: posição no documento, texto, página (PDF), tokens estimados e embedding de 1.536
--     dimensões (OpenAI `text-embedding-3-small`, D-S2-5). O job troca os trechos inteiros numa
--     transação (apaga e insere), então reprocessar não duplica. Excluir o documento leva os
--     trechos (CASCADE).
--   * Índice vetorial HNSW (distância de cosseno), e não IVFFlat: o HNSW não precisa de
--     treino (o IVFFlat criado com a tabela vazia fica com centróides ruins e precisa de
--     REINDEX quando os dados chegam), aceita inserção contínua sem perder qualidade e tem
--     melhor recall pelo mesmo tempo de busca. Custa mais memória e construção mais lenta, o
--     que importa pouco no volume esperado (dezenas de documentos por tenant). Como a busca
--     filtra o tenant, ela liga o `hnsw.iterative_scan` (pgvector 0.8.0+), que continua
--     varrendo o grafo até achar `k` trechos do tenant, em vez de devolver menos.
--   * O texto dos trechos é DADO do negócio, nunca instrução para o modelo (contrato no doc).

CREATE EXTENSION IF NOT EXISTS vector;

DO $$
DECLARE
  versao TEXT;
BEGIN
  SELECT extversion INTO versao FROM pg_extension WHERE extname = 'vector';

  IF string_to_array(split_part(versao, '-', 1), '.')::int[] < ARRAY[0, 8, 0] THEN
    RAISE EXCEPTION
      'pgvector % instalado; a base de conhecimento exige 0.8.0 ou mais (ALTER EXTENSION vector UPDATE)',
      versao;
  END IF;
END
$$;

CREATE TABLE modulo_atendimento.documentos_conhecimento (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  -- Nome saneado (sem caminho nem caractere de controle), só para exibição.
  nome VARCHAR(200) NOT NULL,
  -- Detectado pelo conteúdo, não pela extensão.
  tipo VARCHAR(10) NOT NULL,
  tamanho_bytes INTEGER NOT NULL,
  hash_sha256 CHAR(64) NOT NULL,
  -- Original no C5; a linha do arquivo nunca é apagada (só marcada), mas a FK zera se sair.
  arquivo_id UUID,
  estado VARCHAR(20) NOT NULL DEFAULT 'enviado',
  motivo_erro VARCHAR(40),
  versao INTEGER NOT NULL DEFAULT 1,
  paginas INTEGER,
  total_trechos INTEGER NOT NULL DEFAULT 0,
  total_tokens INTEGER NOT NULL DEFAULT 0,
  enviado_por UUID,
  processado_em TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  UNIQUE (tenant_id, id),
  CONSTRAINT uq_atendimento_documentos_conhecimento_hash UNIQUE (tenant_id, hash_sha256),
  CONSTRAINT chk_atendimento_documentos_conhecimento_nome CHECK (length(btrim(nome)) > 0),
  CONSTRAINT chk_atendimento_documentos_conhecimento_tipo CHECK (tipo IN ('pdf', 'docx', 'txt')),
  CONSTRAINT chk_atendimento_documentos_conhecimento_tamanho CHECK (tamanho_bytes > 0),
  CONSTRAINT chk_atendimento_documentos_conhecimento_hash CHECK (hash_sha256 ~ '^[0-9a-f]{64}$'),
  CONSTRAINT chk_atendimento_documentos_conhecimento_estado
    CHECK (estado IN ('enviado', 'processando', 'pronto', 'erro')),
  -- Erro sempre diz o porquê; os outros estados nunca têm motivo.
  CONSTRAINT chk_atendimento_documentos_conhecimento_motivo
    CHECK ((estado = 'erro') = (motivo_erro IS NOT NULL)),
  CONSTRAINT chk_atendimento_documentos_conhecimento_versao CHECK (versao >= 1),
  CONSTRAINT chk_atendimento_documentos_conhecimento_totais
    CHECK (total_trechos >= 0 AND total_tokens >= 0 AND (paginas IS NULL OR paginas >= 0)),
  CONSTRAINT fk_atendimento_documentos_conhecimento_arquivo FOREIGN KEY (tenant_id, arquivo_id)
    REFERENCES public.arquivos (tenant_id, id) ON DELETE SET NULL (arquivo_id),
  CONSTRAINT fk_atendimento_documentos_conhecimento_usuario FOREIGN KEY (tenant_id, enviado_por)
    REFERENCES public.usuarios (tenant_id, id) ON DELETE SET NULL (enviado_por)
);
CREATE INDEX idx_atendimento_documentos_conhecimento_tenant
  ON modulo_atendimento.documentos_conhecimento (tenant_id, created_at DESC);

CREATE TRIGGER trg_atendimento_documentos_conhecimento_updated_at
  BEFORE UPDATE ON modulo_atendimento.documentos_conhecimento
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

CREATE TABLE modulo_atendimento.trechos_conhecimento (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  documento_id UUID NOT NULL,
  -- 0, 1, 2...: a ordem no documento.
  posicao INTEGER NOT NULL,
  texto TEXT NOT NULL,
  -- Página onde o trecho começa (só PDF).
  pagina INTEGER,
  -- Estimativa usada para dividir; o custo real vem do `usage` do provedor (C6).
  tokens INTEGER NOT NULL,
  embedding vector(1536) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  UNIQUE (tenant_id, id),
  CONSTRAINT uq_atendimento_trechos_conhecimento_posicao UNIQUE (tenant_id, documento_id, posicao),
  CONSTRAINT chk_atendimento_trechos_conhecimento_posicao CHECK (posicao >= 0),
  CONSTRAINT chk_atendimento_trechos_conhecimento_texto CHECK (length(btrim(texto)) > 0),
  CONSTRAINT chk_atendimento_trechos_conhecimento_pagina CHECK (pagina IS NULL OR pagina >= 1),
  CONSTRAINT chk_atendimento_trechos_conhecimento_tokens CHECK (tokens > 0),
  CONSTRAINT fk_atendimento_trechos_conhecimento_documento FOREIGN KEY (tenant_id, documento_id)
    REFERENCES modulo_atendimento.documentos_conhecimento (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX idx_atendimento_trechos_conhecimento_embedding
  ON modulo_atendimento.trechos_conhecimento USING hnsw (embedding vector_cosine_ops);

-- RLS e GRANT (o schema já dá os privilégios padrão; o GRANT explícito documenta o acesso).
ALTER TABLE modulo_atendimento.documentos_conhecimento ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_atendimento.documentos_conhecimento
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON modulo_atendimento.documentos_conhecimento TO app_tenant;

ALTER TABLE modulo_atendimento.trechos_conhecimento ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_atendimento.trechos_conhecimento
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON modulo_atendimento.trechos_conhecimento TO app_tenant;
