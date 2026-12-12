-- S2-B04 (D-S2-4; docs/produto/agenda.md, docs/bot/contratos.md C14): a conexão de cada
-- USUÁRIO com o Google Calendar e o vínculo de um calendário do Google a um recurso da agenda.
--
-- Decisões:
--   * Uma conexão por usuário e tenant (OAuth 2.0 por usuário). Os tokens ficam CIFRADOS
--     (AES-256-GCM, chave `GOOGLE_TOKEN_KEY`, base64 de `iv | tag | cifrado`) com a versão da
--     chave em `chave_versao` para a rotação. Nunca em log, nunca devolvidos pela API (teste 12
--     da Sprint 2 lê a coluna crua e prova que não é o token).
--   * `estado`: `conectada` ou `reautorizar` (o Google recusou o token: senha trocada, acesso
--     revogado). Token inválido vira `reautorizar`, nunca erro 500.
--   * `conta_google` é o id do calendário principal do próprio usuário (o e-mail dele), só
--     para a tela mostrar "conectado como". Nenhum dado de terceiro.
--   * O vínculo liga UM calendário a um recurso (`UNIQUE (tenant_id, recurso_id)`), pela
--     conexão de quem vinculou. Desconectar apaga os vínculos (CASCADE). Excluir o recurso
--     apaga o vínculo.
--   * `ocupado_*` e `leitura_*` são o estado do cache de ocupado (tabela da 0151): a janela
--     lida, quando foi lida e se a última leitura falhou (`google_indisponivel`).

CREATE TABLE modulo_agenda.google_conexao (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  usuario_id UUID NOT NULL,
  conta_google VARCHAR(320),
  refresh_token_cifrado TEXT NOT NULL,
  access_token_cifrado TEXT,
  access_expira_em TIMESTAMPTZ,
  chave_versao SMALLINT NOT NULL,
  escopos TEXT NOT NULL DEFAULT '',
  estado VARCHAR(20) NOT NULL DEFAULT 'conectada',
  ultimo_erro_codigo VARCHAR(60),
  conectada_em TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, usuario_id),
  CONSTRAINT chk_agenda_google_conexao_estado CHECK (estado IN ('conectada', 'reautorizar')),
  CONSTRAINT chk_agenda_google_conexao_versao CHECK (chave_versao > 0),
  CONSTRAINT chk_agenda_google_conexao_refresh CHECK (length(refresh_token_cifrado) > 0),
  CONSTRAINT chk_agenda_google_conexao_access CHECK (
    (access_token_cifrado IS NULL) = (access_expira_em IS NULL)
  ),
  CONSTRAINT fk_agenda_google_conexao_usuario FOREIGN KEY (tenant_id, usuario_id)
    REFERENCES public.usuarios (tenant_id, id) ON DELETE CASCADE
);

ALTER TABLE modulo_agenda.google_conexao ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_agenda.google_conexao
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON modulo_agenda.google_conexao TO app_tenant;

CREATE TABLE modulo_agenda.google_vinculo (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  recurso_id UUID NOT NULL,
  conexao_id UUID NOT NULL,
  calendario_id VARCHAR(1024) NOT NULL,
  calendario_nome VARCHAR(255) NOT NULL,
  criado_por_id UUID,
  ocupado_de TIMESTAMPTZ,
  ocupado_ate TIMESTAMPTZ,
  ocupado_lido_em TIMESTAMPTZ,
  leitura_estado VARCHAR(30),
  leitura_erro_codigo VARCHAR(60),
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, recurso_id),
  CONSTRAINT chk_agenda_google_vinculo_calendario CHECK (length(btrim(calendario_id)) > 0),
  CONSTRAINT chk_agenda_google_vinculo_janela CHECK (
    (ocupado_de IS NULL AND ocupado_ate IS NULL) OR ocupado_de < ocupado_ate
  ),
  CONSTRAINT chk_agenda_google_vinculo_leitura CHECK (
    leitura_estado IS NULL OR leitura_estado IN ('ok', 'google_indisponivel')
  ),
  CONSTRAINT fk_agenda_google_vinculo_recurso FOREIGN KEY (tenant_id, recurso_id)
    REFERENCES modulo_agenda.recurso (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_agenda_google_vinculo_conexao FOREIGN KEY (tenant_id, conexao_id)
    REFERENCES modulo_agenda.google_conexao (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_agenda_google_vinculo_criado_por FOREIGN KEY (tenant_id, criado_por_id)
    REFERENCES public.usuarios (tenant_id, id) ON DELETE SET NULL (criado_por_id)
);
CREATE INDEX idx_agenda_google_vinculo_conexao
  ON modulo_agenda.google_vinculo (tenant_id, conexao_id);

ALTER TABLE modulo_agenda.google_vinculo ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_agenda.google_vinculo
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON modulo_agenda.google_vinculo TO app_tenant;
