/**
 * @file Limites e textos da conferência de posse do número na Meta (R-30, decisão A): timeout,
 * nova tentativa, paginação da lista do WABA, limite de conferências por tenant e as mensagens
 * públicas do cadastro de canais.
 */

/** Chamada à Graph na conferência: curta, porque o usuário espera com o diálogo aberto. */
export const CONFERENCIA_NA_GRAPH = Object.freeze({
  TIMEOUT_MS: 8_000,
  /** Só erro de rede/timeout ou 5xx ganha uma nova tentativa; 429 não. */
  NOVAS_TENTATIVAS: 1,
  /** Páginas de `/{waba_id}/phone_numbers` lidas no máximo (a Meta pagina em 25 ou mais). */
  MAX_PAGINAS: 20,
  CAMPOS_DO_NUMERO: 'id,display_phone_number,verified_name',
  CAMPOS_DA_LISTA: 'id',
});

/** Erros da Meta (`error.code`) que querem dizer token inválido ou expirado. */
export const CODIGO_META_TOKEN_INVALIDO = 190;

/**
 * Limite de conferências por tenant (janela fixa, `#core/cache/contador-janela.js`): impede usar
 * o cadastro para testar números alheios.
 */
export const LIMITE_DE_CONFERENCIAS = Object.freeze({
  MAXIMO: 10,
  JANELA_MS: 10 * 60 * 1_000,
  PREFIXO: 'atendimento:canais:posse:',
});

/** `details.motivo` do 503 da conferência (o 503 da chave de cifra tem o mesmo código). */
export const MOTIVO_META_INDISPONIVEL = 'meta_indisponivel';

/** Mensagens públicas da conferência. Não dizem de quem é o número nem repetem a Meta. */
export const MENSAGENS_DA_POSSE = Object.freeze({
  TOKEN_NAO_ENXERGA_NUMERO:
    'O token informado não enxerga este número. Confira o phone_number_id e se o token tem acesso ao WABA do número.',
  TOKEN_INVALIDO: 'O token informado é inválido ou expirou. Gere um novo no Business Manager.',
  TOKEN_NAO_ENXERGA_WABA:
    'O token informado não enxerga este WABA. Confira o WABA ID e as permissões do token.',
  NUMERO_FORA_DO_WABA:
    'Este número não pertence ao WABA informado. Confira o WABA ID no Business Manager.',
  POSSE_NAO_CONFIRMADA: 'Não foi possível confirmar na Meta que este número é seu.',
  WABA_PARA_ATIVAR:
    'Informe o WABA ID para ativar o canal: ele é conferido na Meta junto com o número.',
  META_FORA: 'Não foi possível conferir com a Meta agora, tente de novo.',
  MUITAS_CONFERENCIAS:
    'Muitas conferências de número seguidas. Aguarde alguns minutos e tente de novo.',
});
