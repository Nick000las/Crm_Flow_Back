/**
 * @file Constantes do orçamento pelo bot (S2-D04, C13 sobre o C3 v3): nomes das duas ferramentas,
 * ações do vínculo (migration 0181, espelham o CHECK), limites da lista curta do catálogo e do
 * bloco do orçamento no prompt, e os limites da entrada do modelo.
 */

/** As ferramentas: o nome é a chave da configuração do tenant (estável). */
export const NOMES_DAS_FERRAMENTAS_DO_ORCAMENTO = Object.freeze({
  MONTAR: 'montar_orcamento',
  ENVIAR: 'enviar_orcamento',
  /** O aceite do cliente pela conversa: aceito no CRM e o negócio na etapa do aceite. */
  ACEITAR: 'registrar_aceite_do_orcamento',
});

/** `orcamentos_do_bot.acao` (CHECK da 0181). */
export const ACOES_DO_ORCAMENTO_DO_BOT = Object.freeze({
  MONTADO: 'montado',
  ENVIADO: 'enviado',
});

/**
 * O que entra no prompt (só com uma das ferramentas liberada). A lista do catálogo é curta de
 * propósito: custa tokens em toda rodada. Medido em `prompt-do-orcamento.test.js`.
 */
export const LIMITES_DO_ORCAMENTO_NO_PROMPT = Object.freeze({
  /** Itens do catálogo oferecidos ao modelo (os primeiros, na ordem do catálogo). */
  ITENS: 30,
  /** Itens lidos do catálogo antes do filtro (preço fixo, ativo). */
  ITENS_LIDOS: 60,
  NOME: 60,
  /** Itens do orçamento da conversa mostrados (o resto vira "e mais N"). */
  ITENS_DO_ORCAMENTO: 15,
  /** Estimativa conservadora para português (a mesma da biblioteca de arquivos). */
  CARACTERES_POR_TOKEN: 4,
  /** Teto de tokens estimados da lista do catálogo, com cabeçalho e rodapé. */
  TOKENS_DO_CATALOGO: 1_500,
});

/** A entrada do modelo (o CRM confere de novo: `ORCAMENTO_DO_BOT`). */
export const LIMITES_DO_PEDIDO_DE_ORCAMENTO = Object.freeze({
  ITENS: 20,
  QUANTIDADE: 999,
  PERCENTUAL: 100,
});

/** Tempo das ferramentas: o envio gera o PDF (até 10 s), guarda e enfileira. */
export const TEMPO_DAS_FERRAMENTAS_DO_ORCAMENTO = Object.freeze({
  MONTAR_MS: 15_000,
  ENVIAR_MS: 25_000,
  ACEITAR_MS: 15_000,
});

/** Itens citados no resumo de quem aprova (o resumo tem até 200 caracteres). */
export const ITENS_NO_RESUMO = 3;
