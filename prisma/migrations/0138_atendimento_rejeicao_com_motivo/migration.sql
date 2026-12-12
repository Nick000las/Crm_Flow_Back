-- S2-A15 (SOM-03, SOM-05): rejeitar a sugestão de ferramenta com motivo.
--
-- Decisões:
--   * O motivo vai na própria linha `rejeitada` de `ferramentas_auditoria` (append-only, RLS e
--     GRANT da 0113 continuam valendo: nenhuma tabela nova, nenhuma policy nova).
--   * `motivo` é um código de lista fechada (CHECK); `motivo_texto` é texto livre curto, tratado
--     como DADO (nunca instrução, nunca entra em prompt), saneado no serviço antes de gravar.
--   * Só `rejeitada` pode ter motivo; as demais linhas ficam com as duas colunas nulas.
--   * Linhas antigas de `rejeitada` ficam sem motivo (nulo): a taxa as conta como "sem motivo".
--   * O gatilho append-only compara a linha inteira (menos `saida` e `usuario_id`): as colunas
--     novas nascem no INSERT e nunca mais mudam.
--   * Índice parcial para a taxa por ação (janela de 30 dias, por tenant).

ALTER TABLE modulo_atendimento.ferramentas_auditoria
  ADD COLUMN motivo VARCHAR(30),
  ADD COLUMN motivo_texto VARCHAR(200);

ALTER TABLE modulo_atendimento.ferramentas_auditoria
  ADD CONSTRAINT chk_atendimento_ferramentas_auditoria_motivo
    CHECK (
      motivo IS NULL
      OR (
        tipo = 'rejeitada'
        AND motivo IN (
          'resposta_errada', 'dados_incorretos', 'nao_era_para_fazer',
          'cliente_nao_pediu', 'tom_inadequado', 'outro'
        )
      )
    ),
  ADD CONSTRAINT chk_atendimento_ferramentas_auditoria_motivo_texto
    CHECK (motivo_texto IS NULL OR (tipo = 'rejeitada' AND motivo IS NOT NULL));

CREATE INDEX idx_atendimento_ferramentas_auditoria_tipo_data
  ON modulo_atendimento.ferramentas_auditoria (tenant_id, tipo, created_at DESC);
