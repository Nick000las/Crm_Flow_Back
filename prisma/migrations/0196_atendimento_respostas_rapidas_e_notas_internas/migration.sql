-- S2-G03 (INB-05, INB-06, INB-07): respostas rápidas com "/" no compositor do inbox, notas internas
-- e menção a colega.
--
-- Decisões:
--   * Resposta rápida é do TENANT (o dono cadastra; a equipe usa): atalho único por tenant, em
--     minúsculas (`/ola`), texto com variáveis `{{nome}}`, `{{primeiro_nome}}`, `{{telefone}}` e
--     `{{atendente}}` (a validação das variáveis é do service; o fallback vem no próprio texto,
--     `{{nome|cliente}}`).
--   * Nota interna NÃO é mensagem: mora em tabela PRÓPRIA, sem `canal_id`, sem `direcao` e sem
--     `external_id`. Nada do envio, do bot nem do webhook lê esta tabela; por isso uma nota nunca
--     chega ao cliente, nem por engano. A linha do tempo da tela a junta às mensagens no front.
--   * `mencoes`: ids dos colegas mencionados (o service confere, na gravação, que são do mesmo
--     tenant, ativos e que veem a conversa). A notificação (sino) é gerada no mesmo ato.
--   * RLS por `tenant_id` com WITH CHECK; FKs compostas com `tenant_id` (cobertura de FK).

CREATE TABLE modulo_atendimento.respostas_rapidas (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  atalho VARCHAR(30) NOT NULL,
  titulo VARCHAR(60) NOT NULL,
  texto TEXT NOT NULL,
  ativa BOOLEAN NOT NULL DEFAULT TRUE,
  criada_por UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT uq_atendimento_respostas_rapidas_atalho UNIQUE (tenant_id, atalho),
  CONSTRAINT chk_atendimento_respostas_rapidas_atalho CHECK (atalho ~ '^[a-z0-9_-]{1,30}$'),
  CONSTRAINT chk_atendimento_respostas_rapidas_titulo CHECK (char_length(btrim(titulo)) >= 1),
  CONSTRAINT chk_atendimento_respostas_rapidas_texto CHECK (
    char_length(btrim(texto)) >= 1 AND char_length(texto) <= 1000
  ),
  CONSTRAINT fk_atendimento_respostas_rapidas_criada_por FOREIGN KEY (tenant_id, criada_por)
    REFERENCES public.usuarios (tenant_id, id) ON DELETE SET NULL (criada_por)
);

ALTER TABLE modulo_atendimento.respostas_rapidas ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_atendimento.respostas_rapidas
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON modulo_atendimento.respostas_rapidas TO app_tenant;

CREATE INDEX idx_atendimento_respostas_rapidas_tenant_id
  ON modulo_atendimento.respostas_rapidas (tenant_id);
CREATE INDEX idx_atendimento_respostas_rapidas_criada_por
  ON modulo_atendimento.respostas_rapidas (tenant_id, criada_por)
  WHERE criada_por IS NOT NULL;

CREATE TABLE modulo_atendimento.notas_internas (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  conversa_id UUID NOT NULL,
  autor_id UUID,
  texto TEXT NOT NULL,
  mencoes UUID[] NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT uq_atendimento_notas_internas_id UNIQUE (tenant_id, id),
  CONSTRAINT chk_atendimento_notas_internas_texto CHECK (
    char_length(btrim(texto)) >= 1 AND char_length(texto) <= 2000
  ),
  CONSTRAINT chk_atendimento_notas_internas_mencoes CHECK (cardinality(mencoes) <= 10),
  CONSTRAINT fk_atendimento_notas_internas_conversa FOREIGN KEY (tenant_id, conversa_id)
    REFERENCES modulo_atendimento.conversas (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_atendimento_notas_internas_autor FOREIGN KEY (tenant_id, autor_id)
    REFERENCES public.usuarios (tenant_id, id) ON DELETE SET NULL (autor_id)
);

ALTER TABLE modulo_atendimento.notas_internas ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_atendimento.notas_internas
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON modulo_atendimento.notas_internas TO app_tenant;

CREATE INDEX idx_atendimento_notas_internas_conversa
  ON modulo_atendimento.notas_internas (tenant_id, conversa_id, created_at);
CREATE INDEX idx_atendimento_notas_internas_autor
  ON modulo_atendimento.notas_internas (tenant_id, autor_id)
  WHERE autor_id IS NOT NULL;
