/**
 * @file Constantes do assistente de configuração (M8.2 da sprint de negócio).
 */

/** `uso_ia.modulo` das chamadas do assistente. */
export const MODULO_DO_USO = 'assistente';

export const LIMITES_DO_ASSISTENTE = Object.freeze({
  ALVO: 80,
  MENSAGENS: 20,
  /** Uma mensagem, o `textoOriginal` da configuração e o `pedido` da demanda. */
  TEXTO: 2000,
  TOKENS_DA_RESPOSTA: 2500,
  /** Resposta que não é o JSON combinado: uma segunda chance, e só. */
  TENTATIVAS: 2,
});

export const AUTOR = Object.freeze({ CLIENTE: 'cliente', ASSISTENTE: 'assistente' });

export const SITUACAO = Object.freeze({
  PERGUNTA: 'pergunta',
  PROPOSTA: 'proposta',
  /** O pedido foi entendido, mas não pode ser salvo assim (o texto diz por quê). */
  IMPEDIDA: 'impedida',
  NAO_SUPORTADA: 'nao_suportada',
});

export const ACAO = Object.freeze({ CRIAR: 'criar', ALTERAR: 'alterar' });

/** Quem criou a configuração. */
export const ORIGEM_DA_CONFIGURACAO = Object.freeze({ DONO: 'dono', ASSISTENTE: 'assistente' });

/** Nenhum módulo registrado oferece IA: para quem usa, é o mesmo que ela estar desligada. */
export const MOTIVO_SEM_PROVEDOR = 'ia_desligada';

export const MENSAGENS_DO_ASSISTENTE = Object.freeze({
  ALVO_DESCONHECIDO: 'O assistente não configura isto',
  INDISPONIVEL: 'O assistente não está disponível: a IA está desligada ou chegou ao teto do mês',
  FORA_DO_AR: 'O assistente está fora do ar agora. Tente de novo em instantes.',
  NAO_ENTENDI: 'Não consegui entender o pedido. Pode escrever de outro jeito?',
  FORMATO: 'A sua resposta não seguiu o formato. Responda de novo só com o JSON combinado.',
});
