-- S2-D01 (RESP-12; docs/produto/atendimento-arquivos-enviaveis.md): biblioteca de arquivos que o
-- dono marca como enviáveis ao cliente (cardápio, tabela, catálogo em PDF, fotos de produto), para
-- a equipe mandar da conversa e para a ferramenta `enviar_arquivo` do bot. NÃO é a base de
-- conhecimento (S2-C01), que guarda documentos para o bot LER.
--
-- Decisões:
--   * Os bytes ficam no C5 (`public.arquivos`, módulo `atendimento`, bucket privado, leitura só por
--     URL assinada curta); aqui ficam o nome de exibição, o QUANDO enviar, o tipo, as tags e o
--     estado. O MIME, o tamanho e a assinatura (magic bytes) já foram conferidos pelo C5.
--   * `tipo` é o do envio do C9 (documento, imagem, audio): vídeo fica fora (a Cloud API aceita,
--     mas o produto não o oferece nesta entrega).
--   * `estado`: `ativo` (a equipe e o bot enxergam) ou `arquivado` (some das listas de envio, o
--     arquivo continua no armazenamento e volta a ativo quando o dono quiser). Remover apaga a
--     linha (e o arquivo no C5, se nenhuma mensagem o usou).
--   * `hash_sha256`: o mesmo conteúdo não entra duas vezes no tenant (UNIQUE).
--   * `tags`: livres e opcionais, até 10 de 30 caracteres (validado no serviço; o CHECK só limita
--     a quantidade). Filtro da lista, nunca instrução ao modelo.
--   * Limites de quantidade e de espaço por tenant (50 arquivos, 200 MB) ficam no serviço
--     (`LIMITES_DOS_ARQUIVOS_ENVIAVEIS`), não no banco: mudam sem migration.

CREATE TABLE modulo_atendimento.arquivos_enviaveis (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  -- O arquivo no C5. A linha do C5 nunca é apagada (só marcada excluída): a FK só cai com o tenant.
  arquivo_id UUID NOT NULL,
  -- Nome de exibição (saneado, sem caminho nem caractere de controle).
  nome VARCHAR(120) NOT NULL,
  -- QUANDO enviar, em uma frase ("cardápio completo, quando pedirem os pratos e preços").
  quando_enviar VARCHAR(300) NOT NULL,
  tipo VARCHAR(10) NOT NULL,
  mime VARCHAR(100) NOT NULL,
  tamanho_bytes INTEGER NOT NULL,
  hash_sha256 CHAR(64) NOT NULL,
  tags TEXT[] NOT NULL DEFAULT '{}',
  estado VARCHAR(10) NOT NULL DEFAULT 'ativo',
  criado_por UUID,
  arquivado_em TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  UNIQUE (tenant_id, id),
  CONSTRAINT uq_atendimento_arquivos_enviaveis_hash UNIQUE (tenant_id, hash_sha256),
  CONSTRAINT uq_atendimento_arquivos_enviaveis_arquivo UNIQUE (tenant_id, arquivo_id),
  CONSTRAINT chk_atendimento_arquivos_enviaveis_nome CHECK (length(btrim(nome)) > 0),
  CONSTRAINT chk_atendimento_arquivos_enviaveis_quando CHECK (length(btrim(quando_enviar)) > 0),
  CONSTRAINT chk_atendimento_arquivos_enviaveis_tipo
    CHECK (tipo IN ('documento', 'imagem', 'audio')),
  CONSTRAINT chk_atendimento_arquivos_enviaveis_estado CHECK (estado IN ('ativo', 'arquivado')),
  CONSTRAINT chk_atendimento_arquivos_enviaveis_tamanho CHECK (tamanho_bytes > 0),
  CONSTRAINT chk_atendimento_arquivos_enviaveis_hash CHECK (hash_sha256 ~ '^[0-9a-f]{64}$'),
  CONSTRAINT chk_atendimento_arquivos_enviaveis_tags CHECK (cardinality(tags) <= 10),
  CONSTRAINT chk_atendimento_arquivos_enviaveis_arquivado
    CHECK ((estado = 'arquivado') = (arquivado_em IS NOT NULL)),
  CONSTRAINT fk_atendimento_arquivos_enviaveis_arquivo FOREIGN KEY (tenant_id, arquivo_id)
    REFERENCES public.arquivos (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_atendimento_arquivos_enviaveis_usuario FOREIGN KEY (tenant_id, criado_por)
    REFERENCES public.usuarios (tenant_id, id) ON DELETE SET NULL (criado_por)
);
CREATE INDEX idx_atendimento_arquivos_enviaveis_tenant
  ON modulo_atendimento.arquivos_enviaveis (tenant_id, estado, created_at DESC);

CREATE TRIGGER trg_atendimento_arquivos_enviaveis_updated_at
  BEFORE UPDATE ON modulo_atendimento.arquivos_enviaveis
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

-- RLS e GRANT.
ALTER TABLE modulo_atendimento.arquivos_enviaveis ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_atendimento.arquivos_enviaveis
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON modulo_atendimento.arquivos_enviaveis TO app_tenant;
