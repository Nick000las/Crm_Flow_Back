/**
 * @file Destino da oportunidade criada pelo Assistente e a regra de segunda venda (S1-B07,
 * CRM-03; C3 v2 em docs/bot/contratos.md; migration 0094). Os valores aqui são os do contrato:
 * o atendimento depende deles.
 */

/**
 * As ações do bot que têm destino configurável (D-C3-5): chaves fixas, nova ação entra por PR.
 * `lead_qualificado` cobre VEN-01/VEN-09; `pedido_de_orcamento`, o pedido de orçamento.
 */
export const ACOES_COM_DESTINO = Object.freeze({
  LEAD_QUALIFICADO: 'lead_qualificado',
  PEDIDO_DE_ORCAMENTO: 'pedido_de_orcamento',
});

/** Rótulo de cada ação na tela do dono (S1-B08), na ordem em que aparecem. */
export const ACOES_COM_DESTINO_ROTULADAS = Object.freeze([
  Object.freeze({ acao: ACOES_COM_DESTINO.LEAD_QUALIFICADO, label: 'Lead qualificado' }),
  Object.freeze({ acao: ACOES_COM_DESTINO.PEDIDO_DE_ORCAMENTO, label: 'Pedido de orçamento' }),
]);

/** `details.motivo` do 409 de `registrarOportunidadeDaAcao` sem destino válido (contrato). */
export const MOTIVO_DESTINO_NAO_CONFIGURADO = 'destino_nao_configurado';

/**
 * Por que o destino não vale (`details.causa` do 409 e `causa` na tela do dono). Extra ao
 * contrato, que só pede o `motivo`: ajuda o dono a corrigir a configuração.
 */
export const CAUSAS_DESTINO_INVALIDO = Object.freeze({
  SEM_CONFIGURACAO: 'sem_configuracao',
  PIPELINE_INATIVO: 'pipeline_inativo',
  PIPELINE_OCULTO: 'pipeline_oculto',
  ETAPA_INEXISTENTE: 'etapa_inexistente',
  ETAPA_INATIVA: 'etapa_inativa',
  ETAPA_FECHADA: 'etapa_fechada',
});

/**
 * `details.motivo` do 409 de `mudarStatusDaOportunidade` com `statusEsperado`: a oportunidade
 * mudou de etapa entre a decisão do Assistente e a gravação (a segunda venda não move).
 */
export const MOTIVO_STATUS_MUDOU = 'status_mudou';

/** `avisos[].codigo` próprios da segunda venda (somam-se aos de `mudarStatusDaOportunidade`). */
export const AVISOS_SEGUNDA_VENDA = Object.freeze({
  /** A oportunidade aberta ficou na etapa: o BOT não tem `oportunidade.mover`. */
  ETAPA_NAO_MOVIDA: 'ETAPA_NAO_MOVIDA',
});

export const MENSAGENS_DESTINO_OPORTUNIDADE = Object.freeze({
  DESTINO_NAO_CONFIGURADO:
    'O dono ainda não escolheu um pipeline e uma etapa válidos para esta ação do Assistente',
  ACAO_DESCONHECIDA: 'Ação sem destino configurável',
  PIPELINE_INVALIDO: 'Escolha um pipeline ativo',
  PIPELINE_OCULTO: 'O Assistente não vê este pipeline: torne-o visível ao operador',
  ETAPA_INVALIDA: 'Escolha uma etapa aberta e ativa deste pipeline',
  SEGUNDA_VENDA_OCUPADA:
    'Outra conversa está registrando a oportunidade desta pessoa. Tente de novo.',
});

/**
 * Trava por (tenant, pessoa, pipeline) em `registrarOportunidadeDaAcao`: duas rodadas do bot ao
 * mesmo tempo não criam duas oportunidades. Mesmos números da trava do telefone.
 */
export const TRAVA_DA_SEGUNDA_VENDA = Object.freeze({
  PREFIXO: 'crm-segunda-venda',
  DURACAO_MS: 30_000,
  INTERVALO_MS: 100,
  TENTATIVAS: 300,
});
