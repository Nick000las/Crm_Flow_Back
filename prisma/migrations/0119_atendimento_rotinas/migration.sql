-- S2-A02 (RESP-05): rotinas do bot em linguagem natural. O dono escreve uma rotina (título,
-- quando usar, passo a passo, quando termina e as ferramentas permitidas do C13) e o bot a segue
-- quando a conversa pede.
--
-- Decisões:
--   * `rotinas`: uma linha por rotina, editável só pelo DONO. Nasce desativada (nenhuma rotina,
--     de fechamento ou outra, vem ligada por padrão: AJ04/CFG-03). `versao` sobe a cada edição do
--     conteúdo (trava otimista do PUT); ativar e desativar não mudam a versão. Limites de tamanho
--     nos CHECKs (espelham `rotinas/constants.js`); o limite por tenant (30, até 10 ativas) é do
--     service, que conta sob trava do tenant.
--   * `ferramentas`: lista JSON `[{ nome, autonomia }]` (até 10). O nome é conferido contra o
--     catálogo do motor (C13) no service; a autonomia da rotina só restringe (`sombra` ou
--     `autonomo`): o que vale é a menor entre ela, a do tenant, o teto da ferramenta e o modo da
--     conversa.
--   * `rotinas_versoes`: histórico append-only (quem mudou o quê e quando): uma linha por
--     criação, edição, ativação e desativação, com o retrato do conteúdo. Apagar a rotina leva o
--     histórico (`CASCADE`).
--   * `rotinas_uso`: auditoria de qual rotina o bot usou em cada rodada (uma por rodada), com a
--     situação (entrou, seguindo, concluida, saiu, transbordou, limite_de_turnos: AJ07), as
--     chamadas à IA da rodada (1, ou 2 quando entrou na rotina e recarregou o detalhe) e o custo
--     somado (C6). Guarda o título e a versão da rotina na hora; apagar a rotina zera só o
--     `rotina_id`. Append-only. A conversa e a rodada apagadas (retenção) levam a linha.
--   * Nada aqui guarda texto do cliente nem prompt.

CREATE TABLE modulo_atendimento.rotinas (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  titulo VARCHAR(80) NOT NULL,
  quando_usar VARCHAR(300) NOT NULL,
  passos TEXT NOT NULL,
  quando_termina VARCHAR(300),
  ao_terminar VARCHAR(20) NOT NULL DEFAULT 'voltar_ao_fluxo',
  ferramentas JSONB NOT NULL DEFAULT '[]'::jsonb,
  ativa BOOLEAN NOT NULL DEFAULT false,
  versao INTEGER NOT NULL DEFAULT 1,
  criado_por UUID,
  atualizado_por UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  UNIQUE (tenant_id, id),
  CONSTRAINT chk_atendimento_rotinas_titulo CHECK (char_length(btrim(titulo)) BETWEEN 3 AND 80),
  CONSTRAINT chk_atendimento_rotinas_quando_usar
    CHECK (char_length(btrim(quando_usar)) BETWEEN 10 AND 300),
  CONSTRAINT chk_atendimento_rotinas_passos CHECK (char_length(btrim(passos)) BETWEEN 20 AND 4000),
  CONSTRAINT chk_atendimento_rotinas_quando_termina
    CHECK (quando_termina IS NULL OR char_length(quando_termina) <= 300),
  CONSTRAINT chk_atendimento_rotinas_ao_terminar
    CHECK (ao_terminar IN ('voltar_ao_fluxo', 'transbordar')),
  CONSTRAINT chk_atendimento_rotinas_ferramentas
    CHECK (jsonb_typeof(ferramentas) = 'array' AND jsonb_array_length(ferramentas) <= 10),
  CONSTRAINT chk_atendimento_rotinas_versao CHECK (versao >= 1),
  CONSTRAINT fk_atendimento_rotinas_criado_por FOREIGN KEY (tenant_id, criado_por)
    REFERENCES public.usuarios (tenant_id, id) ON DELETE SET NULL (criado_por),
  CONSTRAINT fk_atendimento_rotinas_atualizado_por FOREIGN KEY (tenant_id, atualizado_por)
    REFERENCES public.usuarios (tenant_id, id) ON DELETE SET NULL (atualizado_por)
);
-- Título único por tenant, sem diferenciar maiúsculas.
CREATE UNIQUE INDEX uq_atendimento_rotinas_titulo
  ON modulo_atendimento.rotinas (tenant_id, lower(btrim(titulo)));
CREATE INDEX idx_atendimento_rotinas_ativas
  ON modulo_atendimento.rotinas (tenant_id) WHERE ativa;

CREATE TRIGGER trg_atendimento_rotinas_updated_at
  BEFORE UPDATE ON modulo_atendimento.rotinas
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

CREATE TABLE modulo_atendimento.rotinas_versoes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  rotina_id UUID NOT NULL,
  versao INTEGER NOT NULL,
  acao VARCHAR(20) NOT NULL,
  titulo VARCHAR(80) NOT NULL,
  quando_usar VARCHAR(300) NOT NULL,
  passos TEXT NOT NULL,
  quando_termina VARCHAR(300),
  ao_terminar VARCHAR(20) NOT NULL,
  ferramentas JSONB NOT NULL,
  ativa BOOLEAN NOT NULL,
  usuario_id UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  UNIQUE (tenant_id, id),
  CONSTRAINT chk_atendimento_rotinas_versoes_acao
    CHECK (acao IN ('criada', 'editada', 'ativada', 'desativada')),
  CONSTRAINT chk_atendimento_rotinas_versoes_versao CHECK (versao >= 1),
  CONSTRAINT fk_atendimento_rotinas_versoes_rotina FOREIGN KEY (tenant_id, rotina_id)
    REFERENCES modulo_atendimento.rotinas (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_atendimento_rotinas_versoes_usuario FOREIGN KEY (tenant_id, usuario_id)
    REFERENCES public.usuarios (tenant_id, id) ON DELETE SET NULL (usuario_id)
);
CREATE INDEX idx_atendimento_rotinas_versoes_rotina
  ON modulo_atendimento.rotinas_versoes (tenant_id, rotina_id, created_at DESC);

CREATE TABLE modulo_atendimento.rotinas_uso (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  conversa_id UUID NOT NULL,
  rodada_id UUID NOT NULL,
  rotina_id UUID,
  rotina_versao INTEGER NOT NULL,
  rotina_titulo VARCHAR(80) NOT NULL,
  situacao VARCHAR(20) NOT NULL,
  chamadas_ia SMALLINT NOT NULL DEFAULT 1,
  custo_centavos NUMERIC(14, 4),
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  UNIQUE (tenant_id, id),
  CONSTRAINT uq_atendimento_rotinas_uso_rodada UNIQUE (tenant_id, rodada_id),
  CONSTRAINT chk_atendimento_rotinas_uso_situacao CHECK (
    situacao IN ('entrou', 'seguindo', 'concluida', 'saiu', 'transbordou', 'limite_de_turnos')
  ),
  CONSTRAINT chk_atendimento_rotinas_uso_chamadas CHECK (chamadas_ia BETWEEN 1 AND 2),
  CONSTRAINT chk_atendimento_rotinas_uso_custo CHECK (custo_centavos IS NULL OR custo_centavos >= 0),
  CONSTRAINT fk_atendimento_rotinas_uso_conversa FOREIGN KEY (tenant_id, conversa_id)
    REFERENCES modulo_atendimento.conversas (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_atendimento_rotinas_uso_rodada FOREIGN KEY (tenant_id, rodada_id)
    REFERENCES modulo_atendimento.rodadas_bot (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_atendimento_rotinas_uso_rotina FOREIGN KEY (tenant_id, rotina_id)
    REFERENCES modulo_atendimento.rotinas (tenant_id, id) ON DELETE SET NULL (rotina_id)
);
-- A rotina em andamento na conversa é a última linha dela.
CREATE INDEX idx_atendimento_rotinas_uso_conversa
  ON modulo_atendimento.rotinas_uso (tenant_id, conversa_id, created_at DESC);
CREATE INDEX idx_atendimento_rotinas_uso_rotina
  ON modulo_atendimento.rotinas_uso (tenant_id, rotina_id);

-- RLS e GRANT.
ALTER TABLE modulo_atendimento.rotinas ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_atendimento.rotinas
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON modulo_atendimento.rotinas TO app_tenant;

-- Histórico e uso: append-only para o `app_tenant` (só lê e insere). O `rotina_id` do uso vira
-- nulo pela FK quando a rotina é apagada (ação referencial, não UPDATE do app).
ALTER TABLE modulo_atendimento.rotinas_versoes ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_atendimento.rotinas_versoes
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
REVOKE UPDATE, DELETE ON modulo_atendimento.rotinas_versoes FROM app_tenant;
GRANT SELECT, INSERT ON modulo_atendimento.rotinas_versoes TO app_tenant;

ALTER TABLE modulo_atendimento.rotinas_uso ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_atendimento.rotinas_uso
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
REVOKE UPDATE, DELETE ON modulo_atendimento.rotinas_uso FROM app_tenant;
GRANT SELECT, INSERT ON modulo_atendimento.rotinas_uso TO app_tenant;
