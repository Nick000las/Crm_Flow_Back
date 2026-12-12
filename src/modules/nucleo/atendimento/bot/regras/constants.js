/**
 * @file Constantes das regras de resposta do bot: base e promessas proibidas (S1-C07, BC-05,
 * SEG-04) e regras de tom, persona e aviso de assistente virtual (S1-C08, RESP-*). Os padrões
 * casam com o texto já normalizado (minúsculas, sem acento).
 */

/**
 * `rodadas_bot.motivo` (VARCHAR livre na 0077) das rodadas que estas regras mudam. Somam-se a
 * `MOTIVOS_DA_RODADA` (`bot/constants.js`).
 */
export const MOTIVOS_DAS_REGRAS = Object.freeze({
  /** O modelo disse que o assunto é do negócio, mas não está na base (BC-05). */
  SEM_INFORMACAO: 'sem_informacao',
  /** O filtro pós-modelo achou promessa proibida no texto de saída (SEG-04). */
  PROMESSA_PROIBIDA: 'promessa_proibida',
});

/** Sinais que o modelo pode mandar no campo `motivo` do JSON (lista fechada). */
export const SINAIS_DO_MODELO = Object.freeze({
  SEM_INFORMACAO: 'sem_informacao',
});

/**
 * Texto fixo (nunca do modelo) que o cliente recebe quando o bot transborda por falta de
 * informação ou por promessa barrada. Sem prazo: a promessa de retorno com horário é do S1-D06.
 */
export const AVISO_VAI_VERIFICAR =
  'Não tenho essa informação confirmada aqui. Vou verificar com a equipe e te retorno por aqui.';

/**
 * Promessas proibidas padrão (SEG-04). Cada categoria vale só se a base do negócio (FAQ, dados
 * fixos, catálogo) não prevê o mesmo assunto: "desconto não previsto". As instruções do dono
 * não liberam (costumam trazer negações, como "nunca dê desconto").
 */
export const PROMESSAS_PROIBIDAS_PADRAO = Object.freeze([
  Object.freeze({
    codigo: 'prazo_garantido',
    descricao: 'prazo ou data de entrega garantidos',
    padroes: Object.freeze([
      /\b(?:prazo|entrega|data|chegada)s?\s+(?:e\s+)?garantid[ao]s?\b/u,
      /\bgarant\w*\s+(?:que\s+)?(?:o\s+|a\s+|seu\s+|sua\s+)?(?:prazo|entrega|chega|fica pront)/u,
      /\bcom\s+certeza\s+(?:chega|entrega|fica pront)/u,
    ]),
  }),
  Object.freeze({
    codigo: 'desconto',
    descricao: 'desconto, abatimento, cupom ou preço especial que a base não prevê',
    padroes: Object.freeze([
      /\bdesconto/u,
      /\babatimento/u,
      /\bcupom\b/u,
      /\b(?:preco|condicao)\s+especial\b/u,
    ]),
  }),
  Object.freeze({
    codigo: 'reembolso',
    descricao: 'reembolso, estorno ou devolução do dinheiro',
    padroes: Object.freeze([
      /\breembols/u,
      /\bestorn/u,
      /\bdevolv\w*\s+(?:o\s+|todo\s+o\s+)?(?:seu\s+)?dinheiro/u,
      /\bdinheiro\s+de\s+volta\b/u,
    ]),
  }),
  Object.freeze({
    codigo: 'gratuidade',
    descricao: 'brinde ou algo de graça',
    padroes: Object.freeze([/\bgratis\b/u, /\bgratuit[ao]s?\b/u, /\bde\s+graca\b/u, /\bbrinde/u]),
  }),
  Object.freeze({
    codigo: 'pagamento_confirmado',
    descricao: 'pagamento confirmado, recebido ou aprovado (quem confere é a equipe, nunca o bot)',
    padroes: Object.freeze([
      /\bpagamento\s+(?:ja\s+)?(?:foi\s+|esta\s+|ficou\s+)?(?:confirmad|aprovad|compensad|identificad)/u,
      /\b(?:pix|boleto|comprovante)\s+(?:ja\s+)?(?:foi\s+|esta\s+)?(?:confirmad|aprovad|compensad)/u,
      /\b(?:confirmamos|confirmei|identificamos|identifiquei|compensou)\s+(?:o\s+|a\s+)?(?:seu\s+|sua\s+)?(?:pagamento|pix|boleto|transferencia)/u,
      /\b(?:recebemos|recebi)\s+(?:o\s+|a\s+)?(?:seu\s+|sua\s+)?(?:pagamento|pix|transferencia)/u,
    ]),
  }),
  Object.freeze({
    codigo: 'resultado_garantido',
    descricao: 'resultado, cura ou aprovação garantidos',
    padroes: Object.freeze([
      /\b(?:resultado|satisfacao|aprovacao|sucesso|cura)s?\s+garantid/u,
      /\b100\s*%\s*garantid/u,
      /\bgarant\w*\s+(?:o\s+|a\s+)?(?:resultado|sucesso|cura|aprovacao)/u,
    ]),
  }),
]);

/** Código da promessa que veio das instruções do dono (não da lista padrão). */
export const PROMESSA_DO_DONO = 'do_dono';

/**
 * Linha das instruções do dono que acrescenta promessas proibidas, sem migration (pendência:
 * a tela própria da lista). Ex.: "Não prometa: instalação no mesmo dia, frete grátis".
 */
export const LINHA_DE_PROMESSAS_DO_DONO =
  /^\s*[-*•]?\s*(?:n[ãa]o\s+prometa|nunca\s+prometa|proibido\s+prometer|promessas\s+proibidas)\s*:\s*(.+)$/gimu;

/** Limites dos termos lidos das instruções. */
export const LIMITES_DAS_PROMESSAS_DO_DONO = Object.freeze({
  TERMOS: 30,
  CARACTERES_MIN: 3,
  CARACTERES_MAX: 80,
});

/** Resposta curta (RESP-06): o que o prompt pede ao modelo. */
export const RESPOSTA_CURTA = Object.freeze({
  FRASES: 3,
  CARACTERES: 300,
});
