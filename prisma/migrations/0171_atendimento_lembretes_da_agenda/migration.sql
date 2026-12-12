-- S2-B06 e S2-B07 (docs/bot/contratos.md, C14 v1.3; docs/produto/agenda.md): confirmação, lembrete
-- com botões e anamnese antes da consulta, enviados pela conversa do cliente.
--
-- Decisões:
--   * `lembretes_config` (uma linha por tenant, opcional: sem linha vale o padrão do código, lembrete
--     24 h antes e confirmação ligada) guarda a janela do lembrete (`24h`, `2h` ou `desligado`), o
--     liga/desliga da confirmação, os TEMPLATES de utilidade aprovados pela Meta que o dono informou
--     (nome, idioma e variáveis tipadas, em `templates`, validados pelo Zod do service) e o padrão
--     da anamnese do tenant (formulário e antecedência em horas). `configurado_por_id` é quem salvou
--     por último: é o ator do CRM ao gerar o link da anamnese (o envio agendado não tem usuário
--     logado). Some com o usuário (SET NULL).
--   * `lembretes_anamnese_servico`: o dono liga a anamnese por serviço (formulário + horas antes) e
--     isso vale mais que o padrão do tenant. `servico_id` e `formulario_id` são referências soltas
--     (outros módulos, como `conversas.lead_id`): nada de dado pessoal aqui.
--   * `lembretes_enviados` é o registro e a trava de idempotência: UMA linha por reserva, tipo e
--     horário da reserva (`UNIQUE (tenant_id, reserva_id, tipo, inicio_da_reserva)`): o mesmo
--     lembrete nunca sai duas vezes para o mesmo horário; reserva remarcada tem horário novo e,
--     portanto, lembrete novo. O texto da mensagem NÃO fica aqui (fica na mensagem da conversa); só
--     ids, códigos e instantes. A resposta do botão (`confirmou`, `quer_remarcar`) também.
--   * Estados: `tentando` (a rodada pegou a linha; `proxima_tentativa_em` é a posse e a espera de
--     tentativa nova), `enviado`, `nao_enviado` (com `motivo`: `janela_fechada` volta a tentar até o
--     horário da reserva; os outros são finais), `falhou` (tentativas esgotadas) e `cancelado`
--     (reserva cancelada ou remarcada antes do envio).

CREATE TABLE modulo_atendimento.lembretes_config (
  tenant_id UUID PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  lembrete_antecedencia VARCHAR(12) NOT NULL DEFAULT '24h',
  confirmacao_ativa BOOLEAN NOT NULL DEFAULT TRUE,
  templates JSONB NOT NULL DEFAULT '{}'::jsonb,
  anamnese_formulario_id UUID,
  anamnese_antecedencia_horas INTEGER,
  configurado_por_id UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT chk_atendimento_lembretes_config_antecedencia CHECK (
    lembrete_antecedencia IN ('24h', '2h', 'desligado')
  ),
  CONSTRAINT chk_atendimento_lembretes_config_anamnese CHECK (
    (anamnese_formulario_id IS NULL) = (anamnese_antecedencia_horas IS NULL)
    AND (anamnese_antecedencia_horas IS NULL OR anamnese_antecedencia_horas BETWEEN 1 AND 720)
  ),
  CONSTRAINT chk_atendimento_lembretes_config_templates CHECK (jsonb_typeof(templates) = 'object'),
  CONSTRAINT fk_atendimento_lembretes_config_usuario FOREIGN KEY (tenant_id, configurado_por_id)
    REFERENCES public.usuarios (tenant_id, id) ON DELETE SET NULL (configurado_por_id)
);

ALTER TABLE modulo_atendimento.lembretes_config ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_atendimento.lembretes_config
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
GRANT SELECT, INSERT, UPDATE ON modulo_atendimento.lembretes_config TO app_tenant;
REVOKE DELETE ON modulo_atendimento.lembretes_config FROM app_tenant;

CREATE TABLE modulo_atendimento.lembretes_anamnese_servico (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  servico_id UUID NOT NULL,
  formulario_id UUID NOT NULL,
  antecedencia_horas INTEGER NOT NULL,
  ativo BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, servico_id),
  CONSTRAINT chk_atendimento_lembretes_anamnese_horas CHECK (antecedencia_horas BETWEEN 1 AND 720)
);

ALTER TABLE modulo_atendimento.lembretes_anamnese_servico ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_atendimento.lembretes_anamnese_servico
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON modulo_atendimento.lembretes_anamnese_servico TO app_tenant;

CREATE TABLE modulo_atendimento.lembretes_enviados (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  reserva_id UUID NOT NULL,
  tipo VARCHAR(20) NOT NULL,
  inicio_da_reserva TIMESTAMPTZ NOT NULL,
  estado VARCHAR(20) NOT NULL DEFAULT 'tentando',
  motivo VARCHAR(40),
  forma VARCHAR(12),
  conversa_id UUID,
  mensagem_id UUID,
  formulario_id UUID,
  link_id UUID,
  tentativas INTEGER NOT NULL DEFAULT 0,
  proxima_tentativa_em TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  enviado_em TIMESTAMPTZ,
  resposta VARCHAR(20),
  respondido_em TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, reserva_id, tipo, inicio_da_reserva),
  CONSTRAINT chk_atendimento_lembretes_tipo CHECK (tipo IN ('confirmacao', 'lembrete', 'anamnese')),
  CONSTRAINT chk_atendimento_lembretes_estado CHECK (
    estado IN ('tentando', 'enviado', 'nao_enviado', 'falhou', 'cancelado')
  ),
  CONSTRAINT chk_atendimento_lembretes_forma CHECK (
    forma IS NULL OR forma IN ('texto', 'botoes', 'template')
  ),
  CONSTRAINT chk_atendimento_lembretes_resposta CHECK (
    resposta IS NULL OR resposta IN ('confirmou', 'quer_remarcar')
  ),
  CONSTRAINT chk_atendimento_lembretes_tentativas CHECK (tentativas >= 0),
  CONSTRAINT chk_atendimento_lembretes_enviado CHECK (
    (estado = 'enviado') = (enviado_em IS NOT NULL)
  ),
  CONSTRAINT fk_atendimento_lembretes_conversa FOREIGN KEY (tenant_id, conversa_id)
    REFERENCES modulo_atendimento.conversas (tenant_id, id) ON DELETE SET NULL (conversa_id),
  CONSTRAINT fk_atendimento_lembretes_mensagem FOREIGN KEY (tenant_id, mensagem_id)
    REFERENCES modulo_atendimento.mensagens (tenant_id, id) ON DELETE SET NULL (mensagem_id)
);

CREATE INDEX idx_atendimento_lembretes_reserva
  ON modulo_atendimento.lembretes_enviados (tenant_id, reserva_id);
CREATE INDEX idx_atendimento_lembretes_conversa
  ON modulo_atendimento.lembretes_enviados (tenant_id, conversa_id, enviado_em DESC)
  WHERE estado = 'enviado';

ALTER TABLE modulo_atendimento.lembretes_enviados ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_atendimento.lembretes_enviados
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
GRANT SELECT, INSERT, UPDATE ON modulo_atendimento.lembretes_enviados TO app_tenant;
REVOKE DELETE ON modulo_atendimento.lembretes_enviados FROM app_tenant;
