-- M6.4 da sprint de negócio (docs/negocio/plano-sprint-negocio.md): e-mail do lead, recebido num
-- endereço da empresa e enviado pela plataforma.

-- Avisos do provedor de recebimento ainda por processar. Da plataforma: a empresa só é conhecida
-- depois de buscar o e-mail. Guarda só o id de lá, nenhum dado pessoal; sem GRANT ao app_tenant.
CREATE TABLE public.emails_entrada (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  provedor_id TEXT NOT NULL UNIQUE CHECK (char_length(provedor_id) BETWEEN 1 AND 200),
  estado TEXT NOT NULL DEFAULT 'pendente' CHECK (estado IN ('pendente', 'processado', 'falhou')),
  tentativas INTEGER NOT NULL DEFAULT 0,
  proxima_tentativa_em TIMESTAMPTZ NOT NULL DEFAULT now(),
  erro TEXT,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_emails_entrada_pendentes ON public.emails_entrada (proxima_tentativa_em)
  WHERE estado = 'pendente';

-- Limite diário de e-mails escritos à mão; o MASTER muda, com motivo e histórico.
ALTER TABLE public.tenants
  ADD COLUMN limite_emails_dia INTEGER NOT NULL DEFAULT 200
    CONSTRAINT chk_tenants_limite_emails_dia CHECK (limite_emails_dia BETWEEN 0 AND 100000);

ALTER TABLE public.tenant_alteracoes DROP CONSTRAINT chk_tenant_alteracoes_campo;
ALTER TABLE public.tenant_alteracoes
  ADD CONSTRAINT chk_tenant_alteracoes_campo
    CHECK (campo IN ('status', 'origem_cobranca', 'trial_ate', 'limite_emails_dia'));

-- A parte do endereço antes do @. Único na plataforma. Trocado, o antigo continua da empresa e
-- continua recebendo: nunca passa para outra.
CREATE TABLE modulo_crm.crm_email_endereco (
  endereco TEXT PRIMARY KEY CHECK (endereco ~ '^[a-z0-9][a-z0-9-]{1,28}[a-z0-9]$'),
  tenant_id UUID NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  principal BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX uq_crm_email_endereco_principal
  ON modulo_crm.crm_email_endereco (tenant_id) WHERE principal;
CREATE INDEX idx_crm_email_endereco_tenant ON modulo_crm.crm_email_endereco (tenant_id);

-- Um e-mail recebido ou enviado. Sem `lead_id`, está na triagem. O id do enviado é o código que
-- vai no endereço de resposta. Anonimizar deixa os textos e endereços nulos.
CREATE TABLE modulo_crm.crm_email (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  lead_id UUID REFERENCES modulo_crm.leads (id) ON DELETE CASCADE,
  direcao TEXT NOT NULL CHECK (direcao IN ('entrada', 'saida')),
  estado TEXT NOT NULL CHECK (estado IN ('recebido', 'enviando', 'enviado', 'falhou')),
  motivo TEXT,
  -- Do provedor (recebido) ou do navegador (enviado): o mesmo e-mail entra uma vez.
  provedor_id TEXT,
  chave UUID,
  remetente TEXT,
  remetente_nome TEXT,
  destinatario TEXT,
  responder_para TEXT,
  assunto TEXT,
  texto TEXT,
  message_id TEXT,
  em_resposta_a UUID REFERENCES modulo_crm.crm_email (id) ON DELETE SET NULL,
  automatica BOOLEAN NOT NULL DEFAULT false,
  autor_id UUID REFERENCES public.usuarios (id) ON DELETE SET NULL,
  -- A cópia ao "e-mail para respostas" do DONO; nulo quando não se aplica.
  copia TEXT CHECK (copia IN ('pendente', 'enviada', 'falhou')),
  copia_tentativas INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, provedor_id),
  UNIQUE (tenant_id, chave)
);

CREATE INDEX idx_crm_email_lead ON modulo_crm.crm_email (tenant_id, lead_id, created_at DESC);
CREATE INDEX idx_crm_email_lead_fk ON modulo_crm.crm_email (lead_id);
CREATE INDEX idx_crm_email_resposta_fk ON modulo_crm.crm_email (em_resposta_a);
CREATE INDEX idx_crm_email_message_id ON modulo_crm.crm_email (tenant_id, message_id)
  WHERE message_id IS NOT NULL;
CREATE INDEX idx_crm_email_enviados ON modulo_crm.crm_email (tenant_id, created_at)
  WHERE chave IS NOT NULL;
CREATE INDEX idx_crm_email_pendentes ON modulo_crm.crm_email (tenant_id)
  WHERE estado = 'enviando' OR copia = 'pendente';

-- Anexo recebido. Sem `arquivo_id` e sem `motivo`, ainda não foi baixado. Sem `email_id`, o
-- e-mail foi apagado (ou anonimizado) e o worker apaga o arquivo guardado e a linha.
CREATE TABLE modulo_crm.crm_email_anexo (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  email_id UUID REFERENCES modulo_crm.crm_email (id) ON DELETE SET NULL,
  provedor_id TEXT NOT NULL,
  nome TEXT,
  mime TEXT,
  tamanho_bytes BIGINT,
  arquivo_id UUID,
  motivo TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (email_id, provedor_id)
);

CREATE INDEX idx_crm_email_anexo_arquivo ON modulo_crm.crm_email_anexo (tenant_id, arquivo_id);
CREATE INDEX idx_crm_email_anexo_soltos ON modulo_crm.crm_email_anexo (tenant_id)
  WHERE email_id IS NULL;

DO $$
DECLARE
  tabela TEXT;
BEGIN
  FOREACH tabela IN ARRAY ARRAY['crm_email_endereco', 'crm_email', 'crm_email_anexo'] LOOP
    EXECUTE format('ALTER TABLE modulo_crm.%I ENABLE ROW LEVEL SECURITY', tabela);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON modulo_crm.%I '
      'USING (tenant_id = current_setting(''app.current_tenant'', true)::uuid) '
      'WITH CHECK (tenant_id = current_setting(''app.current_tenant'', true)::uuid)',
      tabela
    );
  END LOOP;
END $$;

-- O schema dá DELETE por padrão às tabelas novas: o endereço nunca é apagado.
REVOKE ALL ON modulo_crm.crm_email_endereco FROM app_tenant;
GRANT SELECT, INSERT, UPDATE ON modulo_crm.crm_email_endereco TO app_tenant;
GRANT SELECT, INSERT, UPDATE, DELETE ON modulo_crm.crm_email, modulo_crm.crm_email_anexo TO app_tenant;
REVOKE ALL ON public.emails_entrada FROM app_tenant;
