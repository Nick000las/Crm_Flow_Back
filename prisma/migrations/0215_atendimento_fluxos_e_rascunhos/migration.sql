-- S3-E01 (CFG-08) e S3-E04 (TST-03): o fluxo visual da rotina e os rascunhos de rotina e de
-- gatilhos de etapa.
--
-- Só acrescenta. Nada muda no que o bot executa: ele continua lendo o texto da rotina.
--
--   * `rotinas.grafo` e `rotinas_versoes.grafo`: o fluxo (nós e arestas, esquema 1) de onde o texto
--     foi gerado. Nulo = rotina escrita só em texto. O CHECK confere que é objeto; o formato e as
--     referências são do validador (`rotinas/fluxo/validador.js`).
--   * `rotinas_versoes.acao` aceita `publicada` (o rascunho virou a versão em vigor).
--   * `rotinas_rascunhos`: no máximo um rascunho por rotina. `versao_base` é a versão da rotina de
--     onde ele partiu; `revisao` é a trava otimista das gravações do rascunho. Apagar a rotina leva
--     o rascunho (`CASCADE`).
--   * `gatilhos_rascunhos`: um rascunho por tenant com a lista de etapas do C15 v0. `versao_base` é
--     a versão da configuração (0 = nunca gravada).
--   * Nada aqui guarda texto do cliente.

ALTER TABLE modulo_atendimento.rotinas
  ADD COLUMN grafo JSONB,
  ADD CONSTRAINT chk_atendimento_rotinas_grafo
    CHECK (grafo IS NULL OR jsonb_typeof(grafo) = 'object');

ALTER TABLE modulo_atendimento.rotinas_versoes
  ADD COLUMN grafo JSONB,
  ADD CONSTRAINT chk_atendimento_rotinas_versoes_grafo
    CHECK (grafo IS NULL OR jsonb_typeof(grafo) = 'object');

ALTER TABLE modulo_atendimento.rotinas_versoes
  DROP CONSTRAINT chk_atendimento_rotinas_versoes_acao;
ALTER TABLE modulo_atendimento.rotinas_versoes
  ADD CONSTRAINT chk_atendimento_rotinas_versoes_acao
    CHECK (acao IN ('criada', 'editada', 'ativada', 'desativada', 'publicada'));

CREATE TABLE modulo_atendimento.rotinas_rascunhos (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  rotina_id UUID NOT NULL,
  conteudo JSONB NOT NULL,
  grafo JSONB,
  versao_base INTEGER NOT NULL,
  revisao INTEGER NOT NULL DEFAULT 1,
  atualizado_por UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  UNIQUE (tenant_id, id),
  CONSTRAINT uq_atendimento_rotinas_rascunhos_rotina UNIQUE (tenant_id, rotina_id),
  CONSTRAINT chk_atendimento_rotinas_rascunhos_conteudo CHECK (jsonb_typeof(conteudo) = 'object'),
  CONSTRAINT chk_atendimento_rotinas_rascunhos_grafo
    CHECK (grafo IS NULL OR jsonb_typeof(grafo) = 'object'),
  CONSTRAINT chk_atendimento_rotinas_rascunhos_versao_base CHECK (versao_base >= 1),
  CONSTRAINT chk_atendimento_rotinas_rascunhos_revisao CHECK (revisao >= 1),
  CONSTRAINT fk_atendimento_rotinas_rascunhos_rotina FOREIGN KEY (tenant_id, rotina_id)
    REFERENCES modulo_atendimento.rotinas (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_atendimento_rotinas_rascunhos_usuario FOREIGN KEY (tenant_id, atualizado_por)
    REFERENCES public.usuarios (tenant_id, id) ON DELETE SET NULL (atualizado_por)
);

CREATE TRIGGER trg_atendimento_rotinas_rascunhos_updated_at
  BEFORE UPDATE ON modulo_atendimento.rotinas_rascunhos
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

CREATE TABLE modulo_atendimento.gatilhos_rascunhos (
  tenant_id UUID PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  etapas JSONB NOT NULL DEFAULT '[]'::jsonb,
  versao_base INTEGER NOT NULL DEFAULT 0,
  revisao INTEGER NOT NULL DEFAULT 1,
  atualizado_por UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT chk_atendimento_gatilhos_rascunhos_etapas CHECK (jsonb_typeof(etapas) = 'array'),
  CONSTRAINT chk_atendimento_gatilhos_rascunhos_versao_base CHECK (versao_base >= 0),
  CONSTRAINT chk_atendimento_gatilhos_rascunhos_revisao CHECK (revisao >= 1),
  CONSTRAINT fk_atendimento_gatilhos_rascunhos_usuario FOREIGN KEY (tenant_id, atualizado_por)
    REFERENCES public.usuarios (tenant_id, id) ON DELETE SET NULL (atualizado_por)
);

CREATE TRIGGER trg_atendimento_gatilhos_rascunhos_updated_at
  BEFORE UPDATE ON modulo_atendimento.gatilhos_rascunhos
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

-- RLS e GRANT.
ALTER TABLE modulo_atendimento.rotinas_rascunhos ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_atendimento.rotinas_rascunhos
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON modulo_atendimento.rotinas_rascunhos TO app_tenant;

ALTER TABLE modulo_atendimento.gatilhos_rascunhos ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_atendimento.gatilhos_rascunhos
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON modulo_atendimento.gatilhos_rascunhos TO app_tenant;
