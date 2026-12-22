-- S3-D04 (PRO-14, escopo reduzido): qualidade do número do WhatsApp e pausa dos envios automáticos.
--
-- Só acrescenta. Sem linha em `qualidade_do_numero` o número está liberado (nada muda para quem
-- já usa).
--
--   * `qualidade_do_numero`: o estado atual de cada canal. `qualidade` usa o vocabulário da Meta
--     (`quality_rating` da Graph: GREEN, YELLOW, RED; `NA` e o desconhecido viram UNKNOWN).
--     `qualidade_em` é a hora da leitura aplicada: leitura mais velha não sobrescreve a nova (o
--     webhook pode chegar fora de ordem). `limite` é o `current_limit` /
--     `max_daily_conversations_per_business` do webhook `phone_number_quality_update`.
--     `erros_altos` é o sinal da taxa de erro e bloqueio dos envios nas últimas 24 h.
--     `nivel` é a pausa que esses sinais pedem (`parcial`: automações; `total`: também os
--     lembretes fora da janela), gravado pelo serviço sob trava da linha. `liberado_ate` é a
--     retomada manual do DONO: vale até o nível que ele liberou; se piorar, pausa de novo; se
--     voltar ao verde, é limpa.
--   * `verificado_em`: última consulta à Graph (as repetidas em menos de 1 min não chamam a Meta).
--   * O histórico vai para a tabela legada `public.quality_rating_history` (0001, já com RLS e o
--     GRANT do `app_tenant` na 0006), uma linha a cada mudança de qualidade ou de limite.
--   * Índice parcial das saídas por canal e data, para a conta da taxa de erro das 24 h.

CREATE TABLE modulo_atendimento.qualidade_do_numero (
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  canal_id UUID NOT NULL,
  qualidade VARCHAR(10) NOT NULL DEFAULT 'UNKNOWN',
  qualidade_em TIMESTAMPTZ,
  qualidade_origem VARCHAR(10),
  limite VARCHAR(20),
  limite_em TIMESTAMPTZ,
  ultimo_evento VARCHAR(30),
  verificado_em TIMESTAMPTZ,
  erros_altos BOOLEAN NOT NULL DEFAULT FALSE,
  erros_em TIMESTAMPTZ,
  nivel VARCHAR(8) NOT NULL DEFAULT 'nenhuma',
  nivel_desde TIMESTAMPTZ,
  liberado_ate VARCHAR(8),
  liberado_em TIMESTAMPTZ,
  liberado_por_id UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  PRIMARY KEY (tenant_id, canal_id),
  CONSTRAINT chk_atendimento_qualidade_valor CHECK (
    qualidade IN ('GREEN', 'YELLOW', 'RED', 'UNKNOWN')
  ),
  CONSTRAINT chk_atendimento_qualidade_origem CHECK (
    qualidade_origem IS NULL OR qualidade_origem IN ('graph', 'webhook')
  ),
  CONSTRAINT chk_atendimento_qualidade_nivel CHECK (nivel IN ('nenhuma', 'parcial', 'total')),
  CONSTRAINT chk_atendimento_qualidade_liberado CHECK (
    liberado_ate IS NULL OR liberado_ate IN ('parcial', 'total')
  ),
  CONSTRAINT fk_atendimento_qualidade_canal FOREIGN KEY (tenant_id, canal_id)
    REFERENCES modulo_atendimento.canais (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_atendimento_qualidade_usuario FOREIGN KEY (tenant_id, liberado_por_id)
    REFERENCES public.usuarios (tenant_id, id) ON DELETE SET NULL (liberado_por_id)
);

ALTER TABLE modulo_atendimento.qualidade_do_numero ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_atendimento.qualidade_do_numero
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
GRANT SELECT, INSERT, UPDATE ON modulo_atendimento.qualidade_do_numero TO app_tenant;
REVOKE DELETE ON modulo_atendimento.qualidade_do_numero FROM app_tenant;

CREATE INDEX idx_atendimento_mensagens_saida_do_canal ON modulo_atendimento.mensagens
  (tenant_id, canal_id, created_at)
  WHERE direcao = 'saida';
