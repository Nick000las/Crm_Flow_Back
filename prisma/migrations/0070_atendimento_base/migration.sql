-- S0-09 (docs/bot/sprint-0.md), B4: base do módulo `atendimento`. Troca as
-- três tabelas da 0001 (conversas, mensagens, templates_hsm), que nunca
-- tiveram uso, pelo desenho do canal WhatsApp com contato por canal.
--
-- Faixa de migrations do atendimento: 0070 a 0089.
--
-- A 0001 só é descartada se estiver vazia: se alguma tiver linha, a migration
-- para (não apaga dado de ninguém).
--
-- Decisões:
--   * Toda FK é composta por tenant, `(tenant_id, x_id)`, e toda tabela
--     referenciada tem `UNIQUE (tenant_id, id)`.
--   * A pessoa do CRM (`lead_id`) é referência solta: excluir o lead zera só
--     `lead_id` (`ON DELETE SET NULL (lead_id)`, PG15+) e a linha continua.
--   * Excluir um canal com contato ou conversa é recusado (`NO ACTION`): o
--     canal se desativa (`estado = 'inativo'`). A conversa leva as mensagens
--     junto (`CASCADE`). A exclusão do tenant leva tudo.
--   * `canais.phone_number_id` é único no banco inteiro: o webhook da Meta
--     chega sem tenant e o acha por ele (leitura pelo client admin, que
--     ignora a RLS).
--   * `modulo_ia.manipulation_flags` e `modulo_pagamento_inchat.cobrancas_inchat`
--     (0001) apontavam para `conversas(id)`. Ficam com a mesma regra de
--     exclusão, agora composta por tenant, `(tenant_id, conversa_id)`.
--   * `mensagens.arquivo_id` ainda não tem FK: a tabela de arquivos nasce no
--     B5, e o B5 põe a FK.

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM modulo_atendimento.conversas)
     OR EXISTS (SELECT 1 FROM modulo_atendimento.mensagens)
     OR EXISTS (SELECT 1 FROM modulo_atendimento.templates_hsm) THEN
    RAISE EXCEPTION '0070: as tabelas da 0001 do atendimento têm dados; esvazie ou migre antes de continuar';
  END IF;
END $$;

-- Duas tabelas de outros módulos apontam para `conversas(id)`. A FK velha
-- sai agora e volta composta, com o mesmo ON DELETE, no fim da migration.
ALTER TABLE modulo_ia.manipulation_flags DROP CONSTRAINT manipulation_flags_conversa_id_fkey;
ALTER TABLE modulo_pagamento_inchat.cobrancas_inchat DROP CONSTRAINT cobrancas_inchat_conversa_id_fkey;

-- Triggers, policies e índices saem junto com as tabelas.
DROP TABLE modulo_atendimento.mensagens;
DROP TABLE modulo_atendimento.conversas;
DROP TABLE modulo_atendimento.templates_hsm;

-- Canal: a conexão do tenant com um número de WhatsApp.
CREATE TABLE modulo_atendimento.canais (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  tipo VARCHAR NOT NULL,
  -- Rótulo dado pelo dono.
  nome VARCHAR NOT NULL,
  -- O telefone já formatado para mostrar.
  numero_exibicao VARCHAR,
  -- Id do número na Meta; o webhook acha o tenant por ele.
  phone_number_id VARCHAR NOT NULL,
  waba_id VARCHAR,
  -- Token de acesso da Meta, cifrado (a cifra vem no B6).
  token_cifrado TEXT,
  -- Segredo da verificação do webhook. Nullable e sem decisão de guarda
  -- (hash ou cifrado): o B6 decide.
  verify_token TEXT,
  estado VARCHAR NOT NULL DEFAULT 'inativo',
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,

  UNIQUE (tenant_id, id),
  CONSTRAINT uq_atendimento_canais_phone_number_id UNIQUE (phone_number_id),
  CONSTRAINT chk_atendimento_canais_tipo CHECK (tipo IN ('whatsapp')),
  CONSTRAINT chk_atendimento_canais_estado CHECK (estado IN ('ativo', 'inativo', 'erro'))
);

-- Contato do canal: quem fala pelo canal (wa_id), com a pessoa do CRM quando
-- já foi identificada.
CREATE TABLE modulo_atendimento.contatos_canal (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  canal_id UUID NOT NULL,
  -- O wa_id.
  identificador_externo VARCHAR NOT NULL,
  -- Mesma regra de `modulo_crm.chave_telefone`, gravada pelo B6.
  chave_telefone TEXT,
  nome_perfil VARCHAR,
  lead_id UUID,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,

  UNIQUE (tenant_id, id),
  CONSTRAINT uq_atendimento_contatos_canal_externo UNIQUE (tenant_id, canal_id, identificador_externo),
  CONSTRAINT fk_atendimento_contatos_canal FOREIGN KEY (tenant_id, canal_id)
    REFERENCES modulo_atendimento.canais (tenant_id, id),
  CONSTRAINT fk_atendimento_contatos_lead FOREIGN KEY (tenant_id, lead_id)
    REFERENCES modulo_crm.leads (tenant_id, id) ON DELETE SET NULL (lead_id)
);
CREATE INDEX idx_atendimento_contatos_lead ON modulo_atendimento.contatos_canal (tenant_id, lead_id)
  WHERE lead_id IS NOT NULL;
CREATE INDEX idx_atendimento_contatos_telefone ON modulo_atendimento.contatos_canal (tenant_id, chave_telefone)
  WHERE chave_telefone IS NOT NULL;

CREATE TABLE modulo_atendimento.conversas (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  canal_id UUID NOT NULL,
  contato_id UUID NOT NULL,
  lead_id UUID,
  usuario_atribuido_id UUID,
  status VARCHAR NOT NULL DEFAULT 'aberta',
  modo_ia VARCHAR NOT NULL DEFAULT 'shadow',
  -- Fim da janela de serviço de 24h da Meta.
  janela_24h_expira_em TIMESTAMP,
  ultima_mensagem_em TIMESTAMP,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,

  UNIQUE (tenant_id, id),
  CONSTRAINT chk_atendimento_conversas_status CHECK (status IN ('aberta', 'pausada', 'resolvida')),
  CONSTRAINT chk_atendimento_conversas_modo_ia CHECK (modo_ia IN ('shadow', 'autopilot', 'desativado')),
  CONSTRAINT fk_atendimento_conversas_canal FOREIGN KEY (tenant_id, canal_id)
    REFERENCES modulo_atendimento.canais (tenant_id, id),
  CONSTRAINT fk_atendimento_conversas_contato FOREIGN KEY (tenant_id, contato_id)
    REFERENCES modulo_atendimento.contatos_canal (tenant_id, id),
  CONSTRAINT fk_atendimento_conversas_lead FOREIGN KEY (tenant_id, lead_id)
    REFERENCES modulo_crm.leads (tenant_id, id) ON DELETE SET NULL (lead_id),
  CONSTRAINT fk_atendimento_conversas_usuario FOREIGN KEY (tenant_id, usuario_atribuido_id)
    REFERENCES public.usuarios (tenant_id, id) ON DELETE SET NULL (usuario_atribuido_id)
);
CREATE INDEX idx_atendimento_conversas_fila ON modulo_atendimento.conversas
  (tenant_id, status, ultima_mensagem_em DESC);
CREATE INDEX idx_atendimento_conversas_atribuido ON modulo_atendimento.conversas
  (tenant_id, usuario_atribuido_id) WHERE usuario_atribuido_id IS NOT NULL;
CREATE INDEX idx_atendimento_conversas_contato ON modulo_atendimento.conversas (tenant_id, contato_id);
CREATE INDEX idx_atendimento_conversas_lead ON modulo_atendimento.conversas (tenant_id, lead_id)
  WHERE lead_id IS NOT NULL;

CREATE TABLE modulo_atendimento.mensagens (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  conversa_id UUID NOT NULL,
  canal_id UUID NOT NULL,
  -- Nulo: a mensagem é do cliente ou da IA.
  usuario_id UUID,
  direcao VARCHAR NOT NULL,
  tipo VARCHAR NOT NULL DEFAULT 'texto',
  tipo_envio VARCHAR,
  conteudo TEXT,
  -- Áudio transcrito.
  transcricao TEXT,
  status_entrega VARCHAR NOT NULL DEFAULT 'enviado',
  -- Id da mensagem na Meta: deduplica o webhook.
  external_id VARCHAR,
  -- A mídia vive na tabela de arquivos (B5), que põe a FK.
  arquivo_id UUID,
  erro_codigo VARCHAR,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,

  UNIQUE (tenant_id, id),
  CONSTRAINT uq_atendimento_mensagens_externo UNIQUE (tenant_id, canal_id, external_id),
  CONSTRAINT chk_atendimento_mensagens_direcao CHECK (direcao IN ('entrada', 'saida')),
  CONSTRAINT chk_atendimento_mensagens_tipo
    CHECK (tipo IN ('texto', 'imagem', 'audio', 'documento', 'template')),
  CONSTRAINT chk_atendimento_mensagens_tipo_envio
    CHECK (tipo_envio IN ('manual', 'ia', 'automacao', 'template_hsm')),
  CONSTRAINT chk_atendimento_mensagens_status_entrega
    CHECK (status_entrega IN ('enviado', 'entregue', 'lido', 'falhou')),
  CONSTRAINT fk_atendimento_mensagens_conversa FOREIGN KEY (tenant_id, conversa_id)
    REFERENCES modulo_atendimento.conversas (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_atendimento_mensagens_canal FOREIGN KEY (tenant_id, canal_id)
    REFERENCES modulo_atendimento.canais (tenant_id, id),
  CONSTRAINT fk_atendimento_mensagens_usuario FOREIGN KEY (tenant_id, usuario_id)
    REFERENCES public.usuarios (tenant_id, id) ON DELETE SET NULL (usuario_id)
);
CREATE INDEX idx_atendimento_mensagens_conversa ON modulo_atendimento.mensagens
  (tenant_id, conversa_id, created_at);

CREATE TABLE modulo_atendimento.templates_hsm (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  canal_id UUID,
  nome VARCHAR NOT NULL,
  -- 'marketing', 'utility' ou 'authentication' (categorias da Meta).
  categoria VARCHAR,
  idioma VARCHAR NOT NULL DEFAULT 'pt_BR',
  corpo TEXT NOT NULL,
  -- Aprovação na Meta.
  status_meta VARCHAR NOT NULL DEFAULT 'pendente',
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,

  UNIQUE (tenant_id, id),
  CONSTRAINT uq_atendimento_templates_nome_idioma UNIQUE (tenant_id, nome, idioma),
  CONSTRAINT fk_atendimento_templates_canal FOREIGN KEY (tenant_id, canal_id)
    REFERENCES modulo_atendimento.canais (tenant_id, id) ON DELETE SET NULL (canal_id)
);

-- updated_at onde há edição (mensagens só tem created_at).
CREATE TRIGGER trg_atendimento_canais_updated_at BEFORE UPDATE ON modulo_atendimento.canais
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
CREATE TRIGGER trg_atendimento_contatos_canal_updated_at BEFORE UPDATE ON modulo_atendimento.contatos_canal
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
CREATE TRIGGER trg_atendimento_conversas_updated_at BEFORE UPDATE ON modulo_atendimento.conversas
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
CREATE TRIGGER trg_atendimento_templates_updated_at BEFORE UPDATE ON modulo_atendimento.templates_hsm
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

-- RLS e GRANT.
ALTER TABLE modulo_atendimento.canais ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_atendimento.canais
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON modulo_atendimento.canais TO app_tenant;

ALTER TABLE modulo_atendimento.contatos_canal ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_atendimento.contatos_canal
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON modulo_atendimento.contatos_canal TO app_tenant;

ALTER TABLE modulo_atendimento.conversas ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_atendimento.conversas
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON modulo_atendimento.conversas TO app_tenant;

ALTER TABLE modulo_atendimento.mensagens ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_atendimento.mensagens
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON modulo_atendimento.mensagens TO app_tenant;

ALTER TABLE modulo_atendimento.templates_hsm ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_atendimento.templates_hsm
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON modulo_atendimento.templates_hsm TO app_tenant;

-- FKs de outros módulos para a conversa, no padrão composto (mesmo ON DELETE da 0001).
ALTER TABLE modulo_ia.manipulation_flags
  ADD CONSTRAINT fk_manipulation_flags_conversa FOREIGN KEY (tenant_id, conversa_id)
    REFERENCES modulo_atendimento.conversas (tenant_id, id) ON DELETE CASCADE;
ALTER TABLE modulo_pagamento_inchat.cobrancas_inchat
  ADD CONSTRAINT fk_cobrancas_inchat_conversa FOREIGN KEY (tenant_id, conversa_id)
    REFERENCES modulo_atendimento.conversas (tenant_id, id) ON DELETE SET NULL (conversa_id);
