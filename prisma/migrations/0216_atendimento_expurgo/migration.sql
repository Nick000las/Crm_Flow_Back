-- S3-F03 (SEG-08): o expurgo das conversas antigas ANONIMIZA em vez de apagar, por escolha do DONO.
--
-- Até aqui o worker APAGAVA a conversa com mais de `tenants.retencao_conversa_meses` (padrão 18).
--
-- Decisões:
--   * `config_expurgo`: sem linha = desligado (empresa nova nasce desligada). A carga abaixo liga só
--     quem JÁ tem o módulo, com o prazo que já valia, para a limpeza automática não parar.
--   * Os prazos contam da última mensagem da conversa (como antes): conversa em uso não perde nada. O
--     da mídia nunca passa do da conversa. `simulada_*` guarda os prazos da última simulação:
--     ligar, ou encurtar um prazo, exige simulação dos mesmos prazos (a regra é do service).
--   * `expurgo_execucoes`: só contagens e código de erro, nunca conteúdo nem id de cliente.
--   * `conversas.anonimizada_em`: quando a conversa perdeu o conteúdo (expurgo ou titular). A
--     conversa, as datas e as contagens das métricas ficam; a pessoa do CRM não é tocada.
--   * Texto que antes saía com a conversa em CASCADE e agora precisa sair por coluna: o motivo
--     escrito na rejeição de ferramenta e o trecho e o comentário da avaliação da resposta.

CREATE TABLE modulo_atendimento.config_expurgo (
  tenant_id UUID PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  ligado BOOLEAN NOT NULL DEFAULT FALSE,
  meses_conversa INTEGER NOT NULL DEFAULT 18,
  meses_midia INTEGER NOT NULL DEFAULT 18,
  simulada_em TIMESTAMPTZ,
  simulada_meses_conversa INTEGER,
  simulada_meses_midia INTEGER,
  atualizado_por UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT chk_atendimento_config_expurgo_conversa CHECK (meses_conversa BETWEEN 1 AND 600),
  CONSTRAINT chk_atendimento_config_expurgo_midia CHECK (meses_midia BETWEEN 1 AND meses_conversa),
  CONSTRAINT chk_atendimento_config_expurgo_simulada CHECK (
    (simulada_em IS NULL) = (simulada_meses_conversa IS NULL)
    AND (simulada_em IS NULL) = (simulada_meses_midia IS NULL)
  ),
  CONSTRAINT fk_atendimento_config_expurgo_usuario FOREIGN KEY (tenant_id, atualizado_por)
    REFERENCES public.usuarios (tenant_id, id) ON DELETE SET NULL (atualizado_por)
);

ALTER TABLE modulo_atendimento.config_expurgo ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_atendimento.config_expurgo
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
REVOKE DELETE ON modulo_atendimento.config_expurgo FROM app_tenant;
GRANT SELECT, INSERT, UPDATE ON modulo_atendimento.config_expurgo TO app_tenant;

CREATE TABLE modulo_atendimento.expurgo_execucoes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  meses_conversa INTEGER NOT NULL,
  meses_midia INTEGER NOT NULL,
  conversas INTEGER NOT NULL DEFAULT 0,
  mensagens INTEGER NOT NULL DEFAULT 0,
  midias INTEGER NOT NULL DEFAULT 0,
  contatos INTEGER NOT NULL DEFAULT 0,
  erro_codigo VARCHAR(80),
  iniciada_em TIMESTAMPTZ NOT NULL,
  concluida_em TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT uq_atendimento_expurgo_execucoes_id UNIQUE (tenant_id, id),
  CONSTRAINT chk_atendimento_expurgo_execucoes_contagens CHECK (
    conversas >= 0 AND mensagens >= 0 AND midias >= 0 AND contatos >= 0
  )
);

CREATE INDEX idx_atendimento_expurgo_execucoes_recentes
  ON modulo_atendimento.expurgo_execucoes (tenant_id, concluida_em DESC);

ALTER TABLE modulo_atendimento.expurgo_execucoes ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_atendimento.expurgo_execucoes
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
REVOKE UPDATE, DELETE ON modulo_atendimento.expurgo_execucoes FROM app_tenant;
GRANT SELECT, INSERT ON modulo_atendimento.expurgo_execucoes TO app_tenant;

ALTER TABLE modulo_atendimento.conversas
  ADD COLUMN anonimizada_em TIMESTAMPTZ;

-- A varredura da mídia vencida: só as mensagens que ainda têm arquivo.
CREATE INDEX idx_atendimento_mensagens_com_midia
  ON modulo_atendimento.mensagens (tenant_id, conversa_id)
  WHERE arquivo_id IS NOT NULL;

-- Texto livre que sai na anonimização (as duas tabelas seguem append-only no resto).
GRANT UPDATE (motivo_texto) ON modulo_atendimento.ferramentas_auditoria TO app_tenant;
DROP TRIGGER trg_atendimento_ferramentas_auditoria_append_only
  ON modulo_atendimento.ferramentas_auditoria;
CREATE TRIGGER trg_atendimento_ferramentas_auditoria_append_only
  BEFORE UPDATE ON modulo_atendimento.ferramentas_auditoria
  FOR EACH ROW EXECUTE FUNCTION
    modulo_atendimento.ferramentas_so_apaga_conteudo('saida', 'usuario_id', 'motivo_texto');
GRANT UPDATE (comentario, trecho_da_resposta)
  ON modulo_atendimento.bot_avaliacoes_de_resposta TO app_tenant;

-- Quem já tem o módulo (ativo ou não, como o worker sempre fez) continua com a limpeza ligada e o
-- mesmo prazo. Vazio ou inválido valia 18 meses.
INSERT INTO modulo_atendimento.config_expurgo (tenant_id, ligado, meses_conversa, meses_midia)
SELECT prazo.tenant_id, TRUE, prazo.meses, prazo.meses
FROM (
  SELECT
    t.id AS tenant_id,
    CASE
      WHEN t.retencao_conversa_meses > 0 THEN LEAST(t.retencao_conversa_meses, 600)
      ELSE 18
    END AS meses
  FROM public.tenants t
  WHERE EXISTS (
    SELECT 1 FROM public.tenant_modules tm
    WHERE tm.tenant_id = t.id AND tm.module_key = 'atendimento'
  )
) prazo;
