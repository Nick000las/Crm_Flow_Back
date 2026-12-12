-- S2-A09 (C15 v0, decisão 7): "parar o bot ao entrar numa etapa".
--
-- Decisões:
--   * A configuração por etapa (parar o bot e rotina preferida) NÃO ganha tabela: é a chave
--     `atendimento.funil.gatilhos_de_etapa` da configuração por tenant (S2-A18, migration 0106),
--     que já guarda cada versão com autor e data, restaura versão antiga e tem RLS. Como a chave
--     é JSON (sem FK para a etapa do CRM nem para a rotina), o service confere a etapa e a rotina
--     ao gravar e de novo a cada leitura: o que não existe mais é ignorado.
--   * Parar o bot é um transbordo (S1-D04): a conversa passa a aguardar humano, o transbordo
--     entra no histórico (`transbordos`) e o `conversa.transbordo` do C1 sai na mesma transação.
--     "Devolver ao bot" (S1-D07) desfaz, como em qualquer transbordo. Sair da etapa não devolve.
--   * Gatilho novo `etapa` nos dois CHECKs (conversa e histórico). O motivo é o código fixo
--     `etapa_parar_bot` e o `termo` guarda o nome da etapa no momento (texto do dono, até 60).

ALTER TABLE modulo_atendimento.conversas
  DROP CONSTRAINT chk_atendimento_conversas_transbordo_gatilho;
ALTER TABLE modulo_atendimento.conversas
  ADD CONSTRAINT chk_atendimento_conversas_transbordo_gatilho
    CHECK (
      transbordo_gatilho IS NULL
      OR transbordo_gatilho IN ('pedido_do_cliente', 'regra', 'palavra_de_risco', 'etapa')
    );

ALTER TABLE modulo_atendimento.transbordos
  DROP CONSTRAINT chk_atendimento_transbordos_gatilho;
ALTER TABLE modulo_atendimento.transbordos
  ADD CONSTRAINT chk_atendimento_transbordos_gatilho
    CHECK (gatilho IN ('pedido_do_cliente', 'regra', 'palavra_de_risco', 'etapa'));
