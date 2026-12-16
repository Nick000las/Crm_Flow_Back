-- S2-F04 (pesquisa de satisfação após o atendimento): opt-in por empresa (chave de configuração
-- `atendimento.pesquisa_de_satisfacao`, desligada por padrão, só o DONO muda). Quando a conversa é
-- resolvida, o consumidor do C1 (`conversa.resolvida`) manda UMA pergunta curta ("de 1 a 5, como
-- foi o atendimento?"), só dentro da janela de 24 h da Meta. A resposta do cliente que for só a
-- nota (um dígito de 1 a 5, ou "nota 4") em até 24 h grava a nota e fecha a pesquisa, sem acionar
-- o bot nem criar pessoa ou negócio. Qualquer outra mensagem fecha a pesquisa sem nota.
--
-- Decisões:
--   * Uma pesquisa por conversa (`UNIQUE (tenant_id, conversa_id)`): a conversa resolvida não
--     reabre, então conversa = resolução. O consumidor repete (at-least-once) sem reenviar.
--   * No máximo uma pesquisa em curso por contato (índice único parcial em `pendente`/`aberta`):
--     a resposta é casada pelo contato, porque a conversa resolvida não recebe mais mensagens.
--   * Nenhum texto livre: só a nota (1 a 5) e o id da Meta da mensagem que respondeu (a entrega
--     repetida do webhook não vira mensagem nova).
--   * `janela_fechada`: a conversa foi resolvida com a janela de 24 h vencida. Não manda template.
--   * RLS por `tenant_id` com WITH CHECK; FKs compostas com `tenant_id` (cobertura de FK).

CREATE TABLE modulo_atendimento.pesquisas_de_satisfacao (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  conversa_id UUID NOT NULL,
  contato_id UUID NOT NULL,
  situacao VARCHAR(20) NOT NULL DEFAULT 'pendente',
  nota SMALLINT,
  -- A pergunta enviada (mensagem de saída). A retenção que apaga a mensagem zera a referência.
  mensagem_id UUID,
  -- Id da Meta da mensagem do cliente que respondeu (idempotência da entrada).
  resposta_external_id VARCHAR(255),
  enviada_em TIMESTAMPTZ,
  respondida_em TIMESTAMPTZ,
  fechada_em TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT uq_atendimento_pesquisas_de_satisfacao_conversa UNIQUE (tenant_id, conversa_id),
  CONSTRAINT chk_atendimento_pesquisas_de_satisfacao_situacao CHECK (
    situacao IN ('pendente', 'aberta', 'respondida', 'sem_resposta', 'janela_fechada', 'opt_out', 'falhou')
  ),
  CONSTRAINT chk_atendimento_pesquisas_de_satisfacao_nota CHECK (nota BETWEEN 1 AND 5),
  -- Nota existe se, e só se, a pesquisa foi respondida (com a hora da resposta).
  CONSTRAINT chk_atendimento_pesquisas_de_satisfacao_respondida CHECK (
    (situacao = 'respondida') = (nota IS NOT NULL)
    AND (situacao <> 'respondida' OR respondida_em IS NOT NULL)
  ),
  -- Aberta é a que saiu: tem a hora do envio.
  CONSTRAINT chk_atendimento_pesquisas_de_satisfacao_aberta CHECK (
    situacao NOT IN ('aberta', 'respondida') OR enviada_em IS NOT NULL
  ),
  CONSTRAINT fk_atendimento_pesquisas_de_satisfacao_conversa FOREIGN KEY (tenant_id, conversa_id)
    REFERENCES modulo_atendimento.conversas (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_atendimento_pesquisas_de_satisfacao_contato FOREIGN KEY (tenant_id, contato_id)
    REFERENCES modulo_atendimento.contatos_canal (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_atendimento_pesquisas_de_satisfacao_mensagem FOREIGN KEY (tenant_id, mensagem_id)
    REFERENCES modulo_atendimento.mensagens (tenant_id, id) ON DELETE SET NULL (mensagem_id)
);

ALTER TABLE modulo_atendimento.pesquisas_de_satisfacao ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_atendimento.pesquisas_de_satisfacao
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON modulo_atendimento.pesquisas_de_satisfacao TO app_tenant;

CREATE INDEX idx_atendimento_pesquisas_de_satisfacao_tenant_id
  ON modulo_atendimento.pesquisas_de_satisfacao (tenant_id);

-- Uma pesquisa em curso por contato; é por aqui que a entrada acha a pesquisa a responder.
CREATE UNIQUE INDEX uq_atendimento_pesquisas_de_satisfacao_em_curso
  ON modulo_atendimento.pesquisas_de_satisfacao (tenant_id, contato_id)
  WHERE situacao IN ('pendente', 'aberta');

-- Entrega repetida da resposta e resposta em dobro logo depois (duas notas seguidas).
CREATE INDEX idx_atendimento_pesquisas_de_satisfacao_contato
  ON modulo_atendimento.pesquisas_de_satisfacao (tenant_id, contato_id, respondida_em DESC);

-- Média e contagem por período.
CREATE INDEX idx_atendimento_pesquisas_de_satisfacao_periodo
  ON modulo_atendimento.pesquisas_de_satisfacao (tenant_id, created_at);

CREATE INDEX idx_atendimento_pesquisas_de_satisfacao_mensagem
  ON modulo_atendimento.pesquisas_de_satisfacao (tenant_id, mensagem_id)
  WHERE mensagem_id IS NOT NULL;
