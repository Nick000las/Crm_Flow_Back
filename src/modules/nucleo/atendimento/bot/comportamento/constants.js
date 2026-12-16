/**
 * @file Constantes do comportamento do bot (S2-G09: ENT-09, ENT-13, RESP-07, RESP-15): a chave da
 * configuração por tenant, os sinais da irritação do cliente, os limites da resposta dividida e
 * da resposta citada e o "ainda está aí?". Os padrões casam com o texto já normalizado
 * (minúsculas, sem acento, só letras e números separados por um espaço).
 */

/** Id estável da chave em `configuracao_tenant` (S2-A18). */
export const CHAVE_DO_COMPORTAMENTO = 'atendimento.bot.comportamento';

/**
 * Motivo gravado em `rodadas_bot.motivo`, `conversas.transbordo_motivo` e `transbordos.motivo`
 * quando a irritação do cliente passa a conversa para a equipe. O gatilho é `regra`.
 */
export const MOTIVO_IRRITACAO = 'irritacao_do_cliente';

/**
 * Irritação (ENT-09): conservadora. Uma frase forte de reclamação basta; os sinais fracos (frase
 * de impaciência, palavrão, ênfase) só valem juntos: palavrão sozinho, ou dois palavrões, nunca
 * transbordam (um ponto só); duas frases de impaciência diferentes valem dois. Em contexto positivo ("porra, adorei!") os sinais fracos não
 * contam e a frase forte vale só um ponto (precisa de duas).
 *
 * Termos com `*` no fim casam o começo da palavra ("irritad*" casa "irritado", "irritada"); os
 * outros, a palavra ou a frase inteira.
 */
export const IRRITACAO = Object.freeze({
  PONTOS_PARA_TRANSBORDAR: 2,
  PONTOS_FORTE: 2,
  /** Frase forte em contexto positivo. */
  PONTOS_FORTE_EM_CONTEXTO_POSITIVO: 1,
  PONTOS_FRACO: 1,
  /** Frases de impaciência diferentes contam até este tanto. */
  MAX_PONTOS_DE_IMPACIENCIA: 2,
  /** Grito: tantas letras ou mais, com esta fração delas em maiúsculas. */
  MIN_LETRAS_DO_GRITO: 12,
  PROPORCAO_DO_GRITO: 0.7,
  /** "!!!" ou "???" (três ou mais). Grito e pontuação juntos são UM sinal (ênfase). */
  PONTUACAO_REPETIDA: /[!?]{3,}/u,
  /** Negação que desfaz a palavra positiva logo depois ("não gostei"). */
  NEGACOES: Object.freeze(['nao', 'nem', 'nunca']),
  FRASES_FORTES: Object.freeze([
    'que absurdo',
    'um absurdo',
    'isso e absurdo',
    'palhacada',
    'falta de respeito',
    'pessimo atendimento',
    'atendimento pessimo',
    'atendimento horrivel',
    'pior atendimento',
    'ninguem resolve',
    'ninguem me responde',
    'ninguem responde',
    'cansei de esperar',
    'cansado de esperar',
    'cansada de esperar',
    'voces sao incompetentes',
    'bando de incompetentes',
    'incompetencia',
    'vou cancelar tudo',
    'quero cancelar tudo',
    'nunca mais compro',
    'nunca mais volto',
    'me enrolando',
    'robo burro',
    'bot burro',
    'para de me enrolar',
    'pare de me enrolar',
    'que vergonha',
    'descaso',
  ]),
  FRASES_FRACAS: Object.freeze([
    'ja falei',
    'ja disse',
    'ja expliquei',
    'nao entende',
    'nao adianta',
    'irritad*',
    'chatead*',
    'decepcionad*',
    'insatisfeit*',
    'ridiculo',
    'lamentavel',
    'inacreditavel',
  ]),
  /** Palavrões (palavra inteira). Só um sinal fraco, por mais que se repitam. */
  PALAVROES: Object.freeze([
    'porra',
    'caralho',
    'merda',
    'bosta',
    'droga',
    'puta',
    'fdp',
    'pqp',
    'vsf',
    'cacete',
  ]),
  POSITIVAS: Object.freeze([
    'adorei',
    'amei',
    'top',
    'otimo',
    'otima',
    'perfeit*',
    'maravilh*',
    'show',
    'incrivel',
    'sensacional',
    'obrigad*',
    'valeu',
    'parabens',
    'gostei',
    'lind*',
    'demais',
    'massa',
    'excelente',
  ]),
});

/** Códigos dos sinais que a auditoria guarda (nunca o texto do cliente). */
export const SINAIS_DA_IRRITACAO = Object.freeze({
  FRASE_FORTE: 'frase_forte',
  FRASE_FRACA: 'frase_fraca',
  PALAVRAO: 'palavrao',
  /** Grito (texto em maiúsculas) ou "!!!"/"???". */
  ENFASE: 'enfase',
  /** Havia palavra positiva: só frase forte contou. */
  CONTEXTO_POSITIVO: 'contexto_positivo',
});

/** Resposta citada (ENT-13): o bot cita a mensagem do cliente que está respondendo. */
export const CITACAO = Object.freeze({
  /** Mensagens seguidas do cliente (depois da última do bot) a partir das quais cita. */
  MIN_SEGUIDAS: 2,
});

/** Resposta longa dividida (RESP-07). */
export const DIVISAO = Object.freeze({
  /** Abaixo disto, a resposta sai inteira. */
  MIN_CARACTERES: 350,
  MIN_PARTES: 2,
  MAX_PARTES: 3,
  /** A parte fecha quando chega a esta fração do tamanho buscado. */
  FRACAO_DO_ALVO: 0.8,
  /** Tamanho que se busca em cada parte (define se são duas ou três). */
  ALVO_POR_PARTE: 200,
  /** Nenhuma parte menor que isto (junta com a vizinha). */
  MIN_POR_PARTE: 80,
  /** Intervalo entre as partes: base mais um tanto por caractere da parte seguinte, com teto. */
  INTERVALO_BASE_MS: 800,
  INTERVALO_POR_CARACTERE_MS: 10,
  INTERVALO_MIN_MS: 1_200,
  INTERVALO_MAX_MS: 3_500,
  /**
   * Folga do anti-loop (S1-C11): só divide se as mensagens do bot nas janelas do anti-loop,
   * somadas às partes, ficam até esta fração do limite. A divisão nunca leva a conversa perto
   * da pausa por loop.
   */
  FRACAO_DO_LIMITE_DO_LOOP: 0.5,
  /** Teto diário: com isto ou mais mensagens do bot na conversa em 24 h, não divide. */
  MAX_MENSAGENS_DO_BOT_NO_DIA: 60,
  JANELA_DO_DIA_SEGUNDOS: 86_400,
  /** Abreviações que não fecham frase ("Sr. João"). */
  ABREVIACOES: Object.freeze([
    'sr',
    'sra',
    'srta',
    'dr',
    'dra',
    'prof',
    'av',
    'r',
    'n',
    'no',
    'nº',
    'tel',
    'obs',
    'ex',
    'etc',
    'aprox',
    'min',
    'máx',
    'max',
  ]),
});

/** "Ainda está aí?" (RESP-15): uma mensagem só, dentro da janela de 24 h. */
export const AINDA_ESTA_AI = Object.freeze({
  /** `avisos_automaticos.tipo` (0201). */
  TIPO: 'ainda_esta_ai',
  MINUTOS_MIN: 10,
  MINUTOS_MAX: 360,
  MINUTOS_PADRAO: 30,
  TEXTO_MAX: 300,
  TEXTO_PADRAO: 'Oi! Ainda está por aí? Posso continuar de onde paramos.',
  /** A janela precisa ficar aberta pelo menos isto depois do envio. */
  FOLGA_DA_JANELA_MINUTOS: 10,
  /** Uma por conversa neste período, mesmo que o cliente volte e pare de novo. */
  PERIODO_SEGUNDOS: 86_400,
  /** Situações de `rotinas_uso` que dizem "rotina em andamento". */
  ROTINA_EM_ANDAMENTO: Object.freeze(['entrou', 'seguindo']),
  /** Intervalo do job no worker. */
  INTERVALO_MS: 120_000,
  /** Conversas por tenant em cada rodada do job. */
  LOTE: 100,
});
