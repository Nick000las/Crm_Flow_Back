-- S2-E02 (CRM-08, docs/produto/atendimento.md, docs/sprint-2_1.md): envio de formulário (anamnese)
-- pela conversa. Cada linha é um envio: a conversa, o formulário, o link pessoal que saiu e a
-- mensagem de texto que o levou.
--
-- Decisões:
--   * Só ids. Nenhuma resposta, nenhum dado de saúde e nenhum token fica aqui: o link fica no
--     `crm_form_link` (cifrado) e o texto fica na mensagem. A situação (enviada, preenchida,
--     expirada) é lida do CRM na consulta, sem copiar.
--   * `formulario_id` e `link_id` são referências soltas ao CRM (como `conversas.lead_id`): o
--     atendimento não tem FK para o módulo do CRM.
--   * Reserva em duas etapas: a linha nasce com `link_id` e `mensagem_id` nulos (a reserva,
--     feita sob a trava da conversa) e recebe os dois depois do envio. A CHECK garante que os
--     dois estão preenchidos juntos. Reserva que falha é apagada, para o atendente tentar de novo.
--   * Idempotência em curto prazo: a consulta por (conversa, formulário) nos últimos 10 min acha
--     o envio anterior; o índice abaixo atende a consulta.
--   * `usuario_id` é quem enviou (auditoria). Some com o usuário (SET NULL), a linha continua.

CREATE TABLE modulo_atendimento.conversa_formularios (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  conversa_id UUID NOT NULL,
  formulario_id UUID NOT NULL,
  link_id UUID,
  mensagem_id UUID,
  usuario_id UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  UNIQUE (tenant_id, id),
  CONSTRAINT chk_atendimento_conversa_formularios_envio CHECK (
    (link_id IS NULL) = (mensagem_id IS NULL)
  ),
  CONSTRAINT fk_atendimento_conversa_formularios_conversa FOREIGN KEY (tenant_id, conversa_id)
    REFERENCES modulo_atendimento.conversas (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_atendimento_conversa_formularios_mensagem FOREIGN KEY (tenant_id, mensagem_id)
    REFERENCES modulo_atendimento.mensagens (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_atendimento_conversa_formularios_usuario FOREIGN KEY (tenant_id, usuario_id)
    REFERENCES public.usuarios (tenant_id, id) ON DELETE SET NULL (usuario_id)
);

CREATE INDEX idx_atendimento_conversa_formularios_recente
  ON modulo_atendimento.conversa_formularios (tenant_id, conversa_id, formulario_id, created_at DESC);

CREATE INDEX idx_atendimento_conversa_formularios_link
  ON modulo_atendimento.conversa_formularios (tenant_id, link_id)
  WHERE link_id IS NOT NULL;

-- RLS e GRANT. Sem DELETE para o app além da reserva que falhou; o UPDATE só troca as duas
-- referências preenchidas depois do envio.
ALTER TABLE modulo_atendimento.conversa_formularios ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_atendimento.conversa_formularios
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
REVOKE UPDATE ON modulo_atendimento.conversa_formularios FROM app_tenant;
GRANT SELECT, INSERT, DELETE ON modulo_atendimento.conversa_formularios TO app_tenant;
GRANT UPDATE (link_id, mensagem_id) ON modulo_atendimento.conversa_formularios TO app_tenant;
