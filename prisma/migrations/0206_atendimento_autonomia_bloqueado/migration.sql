-- S3-A07 (SOM-04): nível "Bloqueado" na autonomia do bot e os assuntos com nível próprio.
--
-- Decisões:
--   * `bloqueado` entra nos CHECKs de `ferramentas_config` (0113), `ferramentas_chamadas` (0113)
--     e `ferramentas_config_historico` (0127). Só alarga a lista: toda linha existente continua
--     válida, nenhum dado muda e nenhum tenant muda de comportamento.
--   * "Bloqueado" é diferente de "Nunca faz" (`desligado`): o modelo vê a ação, mas quando ela é
--     pedida o bot não executa e passa a conversa para a equipe (motivo `acao_bloqueada`, código
--     fixo em `rodadas_bot.motivo`, `transbordos.motivo` e `ferramentas_auditoria.codigo`, colunas
--     que já aceitam o código). A chamada recusada fica com a autonomia `bloqueado`.
--   * Os assuntos "Informar preço" e "Dar desconto" (`informar_preco`, `aplicar_desconto`) usam a
--     mesma tabela e o mesmo histórico: o nome já cabe no CHECK de nome. Sem linha, valem como
--     antes (o padrão é decidido no código), então nenhuma linha é criada aqui.
--   * O CHECK novo é criado `NOT VALID` e validado em seguida: o VALIDATE só lê (não bloqueia
--     escrita) e as linhas antigas passam, porque a lista nova contém a antiga.
--   * RLS, GRANTs e gatilhos de append-only não mudam.

ALTER TABLE modulo_atendimento.ferramentas_config
  DROP CONSTRAINT chk_atendimento_ferramentas_config_autonomia;
ALTER TABLE modulo_atendimento.ferramentas_config
  ADD CONSTRAINT chk_atendimento_ferramentas_config_autonomia
    CHECK (autonomia IN ('desligado', 'bloqueado', 'sombra', 'autonomo')) NOT VALID;
ALTER TABLE modulo_atendimento.ferramentas_config
  VALIDATE CONSTRAINT chk_atendimento_ferramentas_config_autonomia;

ALTER TABLE modulo_atendimento.ferramentas_chamadas
  DROP CONSTRAINT chk_atendimento_ferramentas_chamadas_autonomia;
ALTER TABLE modulo_atendimento.ferramentas_chamadas
  ADD CONSTRAINT chk_atendimento_ferramentas_chamadas_autonomia
    CHECK (autonomia IN ('desligado', 'bloqueado', 'sombra', 'autonomo')) NOT VALID;
ALTER TABLE modulo_atendimento.ferramentas_chamadas
  VALIDATE CONSTRAINT chk_atendimento_ferramentas_chamadas_autonomia;

ALTER TABLE modulo_atendimento.ferramentas_config_historico
  DROP CONSTRAINT chk_atendimento_ferramentas_config_historico_anterior;
ALTER TABLE modulo_atendimento.ferramentas_config_historico
  ADD CONSTRAINT chk_atendimento_ferramentas_config_historico_anterior
    CHECK (
      autonomia_anterior IS NULL
      OR autonomia_anterior IN ('desligado', 'bloqueado', 'sombra', 'autonomo')
    ) NOT VALID;
ALTER TABLE modulo_atendimento.ferramentas_config_historico
  VALIDATE CONSTRAINT chk_atendimento_ferramentas_config_historico_anterior;

ALTER TABLE modulo_atendimento.ferramentas_config_historico
  DROP CONSTRAINT chk_atendimento_ferramentas_config_historico_autonomia;
ALTER TABLE modulo_atendimento.ferramentas_config_historico
  ADD CONSTRAINT chk_atendimento_ferramentas_config_historico_autonomia
    CHECK (autonomia IN ('desligado', 'bloqueado', 'sombra', 'autonomo')) NOT VALID;
ALTER TABLE modulo_atendimento.ferramentas_config_historico
  VALIDATE CONSTRAINT chk_atendimento_ferramentas_config_historico_autonomia;
