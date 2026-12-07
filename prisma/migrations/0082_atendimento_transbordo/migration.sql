-- S1-D04 (docs/bot/sprint-1.md, TRA-01, TRA-02 e TRA-12): transbordo para
-- humano com motivo. Três gatilhos: o cliente pede uma pessoa
-- (`pedido_do_cliente`), uma regra (`regra`: assunto que o dono mandou passar
-- para humano, ou a regra do próprio bot: decisão do modelo, resposta
-- inválida, IA indisponível) e palavra de risco (`palavra_de_risco`).
--
-- Decisões:
--   * O estado fica na conversa: `aguardando_humano_desde` (nulo = não aguarda)
--     e o último transbordo (`transbordo_gatilho`, `transbordo_motivo` em
--     código fixo e `transbordo_termo`, o termo configurado que casou, nunca o
--     texto do cliente). O filtro "aguardando humano" do inbox lê essa coluna.
--     Devolver ao bot (S1-D07) zera `aguardando_humano_desde`.
--   * O histórico de transbordos é tabela própria (`transbordos`), só de
--     inserção: a `conversa_eventos` nasce na 0095, depois desta. O histórico
--     da conversa no inbox junta as duas.
--   * `config_transbordo`: uma linha por tenant com o que o DONO acrescenta às
--     listas padrão (que ficam no código e não podem ser desligadas: pedir
--     humano tem de funcionar sempre, LGPD art. 20). Sem linha = só o padrão.
--   * Conversa que já transbordou pela rodada do bot (0077) antes desta
--     migration passa a aguardar humano com gatilho `regra` e o motivo da
--     rodada, para o filtro não perder ninguém.

ALTER TABLE modulo_atendimento.conversas
  ADD COLUMN aguardando_humano_desde TIMESTAMP,
  ADD COLUMN transbordo_gatilho VARCHAR,
  ADD COLUMN transbordo_motivo VARCHAR,
  ADD COLUMN transbordo_termo VARCHAR(60),
  ADD CONSTRAINT chk_atendimento_conversas_transbordo_gatilho
    CHECK (transbordo_gatilho IS NULL OR transbordo_gatilho IN ('pedido_do_cliente', 'regra', 'palavra_de_risco')),
  ADD CONSTRAINT chk_atendimento_conversas_transbordo_motivo
    CHECK (aguardando_humano_desde IS NULL OR (transbordo_gatilho IS NOT NULL AND transbordo_motivo IS NOT NULL));
CREATE INDEX idx_atendimento_conversas_aguardando ON modulo_atendimento.conversas
  (tenant_id, aguardando_humano_desde) WHERE aguardando_humano_desde IS NOT NULL;

CREATE TABLE modulo_atendimento.transbordos (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  conversa_id UUID NOT NULL,
  rodada_id UUID,
  gatilho VARCHAR NOT NULL,
  motivo VARCHAR NOT NULL,
  termo VARCHAR(60),
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  UNIQUE (tenant_id, id),
  CONSTRAINT chk_atendimento_transbordos_gatilho
    CHECK (gatilho IN ('pedido_do_cliente', 'regra', 'palavra_de_risco')),
  CONSTRAINT fk_atendimento_transbordos_conversa FOREIGN KEY (tenant_id, conversa_id)
    REFERENCES modulo_atendimento.conversas (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_atendimento_transbordos_rodada FOREIGN KEY (tenant_id, rodada_id)
    REFERENCES modulo_atendimento.rodadas_bot (tenant_id, id) ON DELETE SET NULL (rodada_id)
);
CREATE INDEX idx_atendimento_transbordos_conversa ON modulo_atendimento.transbordos
  (tenant_id, conversa_id, created_at, id);

CREATE TABLE modulo_atendimento.config_transbordo (
  tenant_id UUID PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  pedido_humano TEXT[] NOT NULL DEFAULT '{}',
  palavras_de_risco TEXT[] NOT NULL DEFAULT '{}',
  assuntos_para_humano TEXT[] NOT NULL DEFAULT '{}',
  atualizado_em TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  atualizado_por UUID,

  CONSTRAINT chk_atendimento_config_transbordo_tamanho CHECK (
    cardinality(pedido_humano) <= 50
    AND cardinality(palavras_de_risco) <= 50
    AND cardinality(assuntos_para_humano) <= 50
  ),
  CONSTRAINT fk_atendimento_config_transbordo_usuario FOREIGN KEY (tenant_id, atualizado_por)
    REFERENCES public.usuarios (tenant_id, id) ON DELETE SET NULL (atualizado_por)
);

-- Conversas que já transbordaram pela rodada do bot (0077).
UPDATE modulo_atendimento.conversas v
SET
  aguardando_humano_desde = u.updated_at,
  transbordo_gatilho = 'regra',
  transbordo_motivo = COALESCE(u.motivo, 'decisao_do_modelo')
FROM (
  SELECT DISTINCT ON (r.tenant_id, r.conversa_id)
    r.tenant_id, r.conversa_id, r.decisao, r.motivo, r.updated_at
  FROM modulo_atendimento.rodadas_bot r
  WHERE r.decisao IS NOT NULL
  ORDER BY r.tenant_id, r.conversa_id, r.created_at DESC, r.id DESC
) u
WHERE v.tenant_id = u.tenant_id
  AND v.id = u.conversa_id
  AND u.decisao = 'transbordar'
  AND v.status <> 'resolvida';

-- RLS e GRANT.
ALTER TABLE modulo_atendimento.transbordos ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_atendimento.transbordos
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON modulo_atendimento.transbordos TO app_tenant;

ALTER TABLE modulo_atendimento.config_transbordo ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_atendimento.config_transbordo
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON modulo_atendimento.config_transbordo TO app_tenant;
