-- M2 da sprint de negócio (docs/negocio/plano-sprint-negocio.md): documentos
-- legais versionados e o aceite de cada versão.
--
-- Decisões do dono (11/12/2026):
--   * Tipos: termos de uso, privacidade, DPA (com a lista de subprocessadores
--     como anexo) e termos de IA.
--   * O MASTER publica o texto (Markdown) no banco; a versão publicada nunca
--     muda nem some. A publicação escolhe a data de vigência (agora ou
--     futura); vale a versão mais recente já vigente de cada tipo.
--   * A privacidade cada usuário aceita por si; os contratos (termos, DPA,
--     termos de IA) um DONO aceita pelo tenant.
--   * O aceite guarda IP e user-agent e sobrevive à exclusão do tenant (prova):
--     sem FK para tenant e usuário, com cópia do nome do tenant e do e-mail.
--   * As duas tabelas são de plataforma: só o core escreve e lê, pelo admin;
--     o `app_tenant` não recebe GRANT (rls-coverage.test.js, TABELAS_GLOBAIS).

-- ── Versões dos documentos ──────────────────────────────────────────────────
CREATE TABLE public.documentos_legais (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tipo VARCHAR(20) NOT NULL,
  versao INTEGER NOT NULL,
  conteudo TEXT NOT NULL,
  -- SHA-256 do texto publicado, em hexadecimal: prova do que foi aceito.
  conteudo_sha256 CHAR(64) NOT NULL,
  vigente_desde TIMESTAMPTZ NOT NULL,
  -- Sem FK: o MASTER pode ser removido e a publicação fica; o e-mail é a cópia
  -- do momento.
  publicado_por UUID,
  publicado_por_email VARCHAR(255),
  criado_em TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT chk_documentos_legais_tipo
    CHECK (tipo IN ('termos_uso', 'privacidade', 'dpa', 'termos_ia')),
  CONSTRAINT chk_documentos_legais_versao CHECK (versao > 0),
  CONSTRAINT chk_documentos_legais_conteudo CHECK (char_length(btrim(conteudo)) > 0),
  CONSTRAINT uq_documentos_legais_tipo_versao UNIQUE (tipo, versao),
  -- Alvo da FK composta do aceite (o tipo do aceite é o do documento).
  CONSTRAINT uq_documentos_legais_id_tipo UNIQUE (id, tipo)
);

CREATE TRIGGER trg_documentos_legais_append_only
  BEFORE UPDATE OR DELETE ON public.documentos_legais
  FOR EACH ROW EXECUTE FUNCTION public.bloquear_modificacao_append_only();

-- ── Aceites ─────────────────────────────────────────────────────────────────
CREATE TABLE public.aceites_legais (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  documento_id UUID NOT NULL,
  -- Cópia do tipo do documento (garantida pela FK composta), para os índices
  -- únicos parciais abaixo.
  tipo VARCHAR(20) NOT NULL,
  -- Sem FK de propósito: a prova fica depois que o tenant ou o usuário somem.
  alvo_tenant_id UUID NOT NULL,
  tenant_nome VARCHAR(255) NOT NULL,
  usuario_id UUID NOT NULL,
  usuario_email VARCHAR(255) NOT NULL,
  papel VARCHAR(20) NOT NULL,
  ip VARCHAR(64),
  user_agent VARCHAR(512),
  aceito_em TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT fk_aceites_legais_documento
    FOREIGN KEY (documento_id, tipo) REFERENCES public.documentos_legais (id, tipo),
  CONSTRAINT chk_aceites_legais_papel CHECK (papel IN ('DONO', 'OPERADOR'))
);

-- Um aceite por versão: do tenant para os contratos, do usuário para a
-- privacidade. O aceite repetido (clique duplo) cai aqui e não duplica.
CREATE UNIQUE INDEX uq_aceites_legais_contrato
  ON public.aceites_legais (alvo_tenant_id, documento_id)
  WHERE tipo <> 'privacidade';

CREATE UNIQUE INDEX uq_aceites_legais_privacidade
  ON public.aceites_legais (usuario_id, documento_id)
  WHERE tipo = 'privacidade';

CREATE INDEX idx_aceites_legais_alvo ON public.aceites_legais (alvo_tenant_id, aceito_em DESC);

CREATE TRIGGER trg_aceites_legais_append_only
  BEFORE UPDATE OR DELETE ON public.aceites_legais
  FOR EACH ROW EXECUTE FUNCTION public.bloquear_modificacao_append_only();
