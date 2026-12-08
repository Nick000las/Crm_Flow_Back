-- S1-C09 e S1-D06 (docs/bot/sprint-1.md, CAN-10, RESP-14, RESP-16, TRA-05): textos
-- automáticos do bot (boas-vindas, fora do horário e encerramento por inatividade) e a
-- marca que impede repeti-los.
--
-- Decisões:
--   * `textos_automaticos`: uma linha por tenant. Texto vazio = desligado, e sem linha
--     os três estão desligados. O encerramento por inatividade precisa do texto E das
--     horas; as horas vão de 1 a 23, para a mensagem sair dentro da janela de 24 h.
--   * Tabela própria (não coluna de `config_bot`): gravar um texto nunca liga o bot.
--   * `avisos_automaticos`: uma linha por rodada e tipo (`boas_vindas`,
--     `fora_do_horario`) ou por silêncio encerrado (`inatividade`, sem rodada). Só ids
--     e códigos, nunca texto. `chave` é o período fechado (a próxima abertura) ou a
--     última mensagem antes do silêncio.
--   * O aviso de uma rodada só conta como entregue quando a rodada tem a mensagem de
--     saída (ou está enviando): rascunho descartado ou envio recusado não bloqueiam.
--   * A conversa apagada (retenção) leva as marcas (`CASCADE`).

CREATE TABLE modulo_atendimento.textos_automaticos (
  tenant_id UUID PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  boas_vindas VARCHAR(1000) NOT NULL DEFAULT '',
  fora_do_horario VARCHAR(1000) NOT NULL DEFAULT '',
  inatividade VARCHAR(1000) NOT NULL DEFAULT '',
  inatividade_horas SMALLINT,
  atualizado_em TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  atualizado_por UUID,

  CONSTRAINT chk_atendimento_textos_automaticos_horas
    CHECK (inatividade_horas IS NULL OR inatividade_horas BETWEEN 1 AND 23),
  CONSTRAINT fk_atendimento_textos_automaticos_usuario FOREIGN KEY (tenant_id, atualizado_por)
    REFERENCES public.usuarios (tenant_id, id) ON DELETE SET NULL (atualizado_por)
);

CREATE TABLE modulo_atendimento.avisos_automaticos (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  conversa_id UUID NOT NULL,
  rodada_id UUID,
  tipo VARCHAR NOT NULL,
  chave VARCHAR(80) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,

  UNIQUE (tenant_id, id),
  CONSTRAINT uq_atendimento_avisos_automaticos_rodada UNIQUE (tenant_id, rodada_id, tipo),
  CONSTRAINT chk_atendimento_avisos_automaticos_tipo
    CHECK (tipo IN ('boas_vindas', 'fora_do_horario', 'inatividade')),
  CONSTRAINT chk_atendimento_avisos_automaticos_rodada
    CHECK (tipo = 'inatividade' OR rodada_id IS NOT NULL),
  CONSTRAINT fk_atendimento_avisos_automaticos_conversa FOREIGN KEY (tenant_id, conversa_id)
    REFERENCES modulo_atendimento.conversas (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_atendimento_avisos_automaticos_rodada FOREIGN KEY (tenant_id, rodada_id)
    REFERENCES modulo_atendimento.rodadas_bot (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX idx_atendimento_avisos_automaticos_conversa
  ON modulo_atendimento.avisos_automaticos (tenant_id, conversa_id, tipo);
-- Um encerramento por silêncio: duas execuções do job não mandam duas mensagens.
CREATE UNIQUE INDEX uq_atendimento_avisos_automaticos_inatividade
  ON modulo_atendimento.avisos_automaticos (tenant_id, conversa_id, chave)
  WHERE tipo = 'inatividade';

-- RLS e GRANT.
ALTER TABLE modulo_atendimento.textos_automaticos ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_atendimento.textos_automaticos
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON modulo_atendimento.textos_automaticos TO app_tenant;

ALTER TABLE modulo_atendimento.avisos_automaticos ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_atendimento.avisos_automaticos
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON modulo_atendimento.avisos_automaticos TO app_tenant;
