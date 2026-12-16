/**
 * @file Constantes da precedência entre fontes (S2-AJ08): a ordem fixa das fontes, a tabela de
 * autoridade por tipo de afirmação (quem decide e quem só informa), as ações diante de uma
 * divergência, os motivos da auditoria, os rótulos das linhas do prompt e os limites. Decisões 1
 * a 3 dos ajustes do bot: preço e composição vêm do catálogo e da base do dono; o RAG fica para
 * FAQ e política; divergência entre autoridades vira pergunta ou transbordo, nunca escolha.
 */

/**
 * `rodadas_bot.motivo` e `transbordos.motivo` (VARCHAR livre) quando duas fontes de autoridade
 * divergem sobre valor ou "incluso" do que o cliente perguntou. Gatilho `regra` (S1-D04).
 */
export const MOTIVO_DIVERGENCIA_DE_FONTES = 'divergencia_de_fontes';

/** As fontes de uma rodada. `cliente` está na lista só para dizer que nunca autoriza. */
export const FONTES = Object.freeze({
  DONO: 'dono',
  CATALOGO: 'catalogo',
  ROTINA: 'rotina',
  DOCUMENTO: 'documento',
  CLIENTE: 'cliente',
});

/**
 * A ordem de precedência, da mais forte para a mais fraca: regra do dono (instruções, FAQ, dados
 * fixos, políticas) > catálogo e orçamento > rotina em andamento > documentos (RAG) > cliente.
 */
export const ORDEM_DE_PRECEDENCIA = Object.freeze([
  FONTES.DONO,
  FONTES.CATALOGO,
  FONTES.ROTINA,
  FONTES.DOCUMENTO,
  FONTES.CLIENTE,
]);

/** Os tipos de afirmação. */
export const TIPOS_DE_AFIRMACAO = Object.freeze({
  PRECO: 'preco',
  COMPOSICAO: 'composicao',
  PRAZO: 'prazo',
  POLITICA: 'politica',
  PROCEDIMENTO: 'procedimento',
  FAQ: 'faq',
});

/**
 * Os tipos que o código detecta sozinho (sem IA), com o extrator de afirmações do S2-AJ09: valor
 * em reais, prazo e "incluso/não incluso". Política, procedimento e FAQ têm autoridade definida
 * (vai ao prompt), mas a contradição de texto livre não é detectável sem IA.
 */
export const TIPOS_DETECTAVEIS = Object.freeze([
  TIPOS_DE_AFIRMACAO.PRECO,
  TIPOS_DE_AFIRMACAO.COMPOSICAO,
  TIPOS_DE_AFIRMACAO.PRAZO,
]);

/** O que fazer com uma divergência. */
export const ACOES_DA_PRECEDENCIA = Object.freeze({
  /** Permitida: vale a fonte de maior precedência (a inferior só informa sobre o tipo). */
  VALE_SUPERIOR: 'vale_superior',
  /** Autoridades divergem sobre algo que o cliente não perguntou, ou o tipo é seguro: não afirmar. */
  PERGUNTAR: 'perguntar',
  /** Autoridades divergem sobre valor ou "incluso" (envolve preço) do que o cliente perguntou. */
  TRANSBORDAR: 'transbordar',
});

/** Papel de uma fonte num tipo. */
export const PAPEIS_DA_FONTE = Object.freeze({
  AUTORIDADE: 'autoridade',
  INFORMA: 'informa',
  NUNCA: 'nunca',
});

const F = FONTES;
const T = TIPOS_DE_AFIRMACAO;
const A = ACOES_DA_PRECEDENCIA;

/**
 * A tabela tipo × autoridade. `autoridades` em ordem de precedência; `informam`: a fonte pode
 * confirmar ou gerar divergência, mas nunca decide; fonte fora das duas listas (o cliente sempre)
 * nunca autoriza. `semAcordo`: a ação quando duas AUTORIDADES divergem sobre o que o cliente
 * perguntou. Decisão 3 dos ajustes do bot, no padrão recomendado: transbordar se envolve preço
 * (valor, e "incluso", que decide se o item é cobrado à parte); senão, perguntar, porque o cliente
 * pode esclarecer (prazo, política, procedimento, FAQ: "para qual cidade?", "qual modelo?").
 */
export const AUTORIDADE_POR_TIPO = Object.freeze({
  [T.PRECO]: Object.freeze({
    autoridades: Object.freeze([F.DONO, F.CATALOGO]),
    informam: Object.freeze([F.ROTINA, F.DOCUMENTO]),
    semAcordo: A.TRANSBORDAR,
  }),
  [T.COMPOSICAO]: Object.freeze({
    autoridades: Object.freeze([F.DONO, F.CATALOGO]),
    informam: Object.freeze([F.ROTINA, F.DOCUMENTO]),
    semAcordo: A.TRANSBORDAR,
  }),
  [T.PRAZO]: Object.freeze({
    autoridades: Object.freeze([F.DONO, F.CATALOGO, F.ROTINA, F.DOCUMENTO]),
    informam: Object.freeze([]),
    semAcordo: A.PERGUNTAR,
  }),
  [T.POLITICA]: Object.freeze({
    autoridades: Object.freeze([F.DONO, F.DOCUMENTO]),
    informam: Object.freeze([F.CATALOGO, F.ROTINA]),
    semAcordo: A.PERGUNTAR,
  }),
  [T.PROCEDIMENTO]: Object.freeze({
    autoridades: Object.freeze([F.DONO, F.ROTINA]),
    informam: Object.freeze([F.DOCUMENTO]),
    semAcordo: A.PERGUNTAR,
  }),
  [T.FAQ]: Object.freeze({
    autoridades: Object.freeze([F.DONO, F.DOCUMENTO]),
    informam: Object.freeze([F.CATALOGO, F.ROTINA]),
    semAcordo: A.PERGUNTAR,
  }),
});

/** Por que a divergência terminou como terminou (auditoria). */
export const MOTIVOS_DA_PRECEDENCIA = Object.freeze({
  /** A fonte inferior só informa sobre o tipo: vale a superior. */
  INFERIOR_SO_INFORMA: 'inferior_so_informa',
  /** Nenhuma das duas é autoridade do tipo: ninguém vence (o bot não afirma pela fonte). */
  NENHUMA_AUTORIDADE: 'nenhuma_autoridade',
  /** O cliente nunca autoriza (defesa: o cliente não é fonte de fato). */
  CLIENTE_NUNCA_AUTORIZA: 'cliente_nunca_autoriza',
  /** Duas autoridades divergem sobre o que o cliente perguntou. */
  AUTORIDADES_DIVERGEM: 'autoridades_divergem',
  /** Duas autoridades divergem, mas não sobre o que o cliente perguntou: o bot não afirma. */
  FORA_DA_PERGUNTA: 'fora_da_pergunta',
});

/** Rótulos curtos das linhas do prompt. */
export const ROTULOS_DAS_FONTES = Object.freeze({
  [F.DONO]: 'regras do dono',
  [F.CATALOGO]: 'catálogo',
  [F.ROTINA]: 'rotina',
  [F.DOCUMENTO]: 'documentos',
  [F.CLIENTE]: 'cliente',
});

export const ROTULOS_DOS_TIPOS = Object.freeze({
  [T.PRECO]: 'preço',
  [T.COMPOSICAO]: 'itens inclusos',
  [T.PRAZO]: 'prazo',
  [T.POLITICA]: 'política',
  [T.PROCEDIMENTO]: 'procedimento',
  [T.FAQ]: 'dúvidas frequentes',
});

/** Cabeçalho das linhas do prompt (só aparece com divergência). */
export const CABECALHO_DA_PRECEDENCIA = 'Precedência entre fontes:';

export const LIMITES_DA_PRECEDENCIA = Object.freeze({
  /** Caracteres lidos de cada texto de fonte (o resto é ignorado: só restringe). */
  CARACTERES_POR_TEXTO: 4_000,
  /** Caracteres lidos de todas as fontes da rodada somadas. */
  CARACTERES_DA_RODADA: 120_000,
  /** Fatos considerados por rodada (o resto é ignorado). */
  FATOS: 600,
  /** Divergências registradas na auditoria. */
  DIVERGENCIAS: 10,
  /**
   * Caracteres antes do fato que dão o assunto dele ("o Kit Pro custa R$", "entregamos em"), e
   * depois do prazo ("5 dias para a entrega"). Depois do valor não conta: costuma ser outro item.
   */
  JANELA_ANTES_DO_FATO: 40,
  JANELA_DEPOIS_DO_PRAZO: 20,
  /** Caracteres antes do valor onde se procura a condição ("acima de", "3x de"). */
  JANELA_DA_CONDICAO: 24,
  /** Letras mínimas de uma palavra de assunto e prefixo comparado (instalação ≈ instalações). */
  LETRAS_DA_PALAVRA: 3,
  PREFIXO_DA_PALAVRA: 6,
  /** Minutos de um dia e de uma hora (rótulo canônico do prazo na auditoria). */
  MINUTOS_DO_DIA: 1_440,
  MINUTOS_DA_HORA: 60,
});

/**
 * Antes do valor: não é o preço do assunto, é condição, parcela ou desconto ("frete grátis acima
 * de R$ 300", "3x de R$ 400", "entrada de R$ 100"). Esses valores não são comparados.
 */
export const PISTA_DE_CONDICAO =
  /\b(?:acima de|abaixo de|a partir de|partir de|minimo|maximo|ate|compras? de|pedidos? de|desconto de|entrada de|sinal de|parcelas? de|vezes de|\d{1,2} ?x de|\d{1,2} ?x|economi[az]e?)\b/u;

/** Depois do valor: é desconto ou parcela ("R$ 20 de desconto", "R$ 50 por mês"). */
export const PISTA_DEPOIS_DO_VALOR =
  /^\s*(?:de desconto|off|a menos|por mes|mensa(?:l|is)|ao mes|de entrada|de sinal)\b/u;

/**
 * Afirmações negativas de composição que a lista do S2-AJ09 não traz (lá elas mudariam a trava do
 * texto do bot). Aqui só servem para comparar FONTES: o catálogo diz "incluso", o PDF diz
 * "opcional". Ponto de convergência: se o AJ09 passar a ter estes termos, apagar daqui.
 */
export const NEGATIVAS_DA_PRECEDENCIA = Object.freeze([
  Object.freeze({ termo: 'opcional', padrao: /\bopciona(?:l|is)\b/gu }),
  Object.freeze({ termo: 'não acompanha', padrao: /\bnao acompanha(?:m)?\b/gu }),
  Object.freeze({ termo: 'à parte', padrao: /\b(?:pago|paga|pagos|pagas) a parte\b/gu }),
]);

/**
 * Palavras que não identificam o assunto (comparadas já cortadas no prefixo): conectores curtos
 * (a lista do AJ09 só tem palavras de 4+ letras), termos de preço, de composição e de prazo, e
 * números por extenso. Sem elas, "R$ 50" e "R$ 80" de coisas diferentes não viram divergência.
 */
export const PALAVRAS_GENERICAS = Object.freeze(
  new Set([
    'que',
    'com',
    'sem',
    'dos',
    'das',
    'nos',
    'nas',
    'por',
    'uma',
    'uns',
    'mas',
    'sua',
    'seu',
    'ele',
    'ela',
    'sao',
    'tem',
    'vem',
    'ser',
    'foi',
    'nao',
    'sim',
    'qual',
    'quais',
    'quanto',
    'quanta',
    'quant',
    'quando',
    'cada',
    'preco',
    'precos',
    'valor',
    'valore',
    'custa',
    'custam',
    'custo',
    'custos',
    'reais',
    'real',
    'sai',
    'fica',
    'ficam',
    'total',
    'apenas',
    'pagar',
    'pago',
    'paga',
    'inclus',
    'inclui',
    'incluem',
    'incluid',
    'gratis',
    'gratui',
    'graca',
    'serie',
    'opcion',
    'parte',
    'acompa',
    'adicio',
    'extra',
    'prazo',
    'prazos',
    'dias',
    'dia',
    'uteis',
    'corrid',
    'hora',
    'horas',
    'semana',
    'mes',
    'meses',
    'ano',
    'anos',
    'minuto',
    'leva',
    'levam',
    'demora',
    'tempo',
    'vista',
    'avista',
    'unidad',
    'ate',
    'cerca',
    'dois',
    'duas',
    'tres',
    'quatro',
    'cinco',
    'seis',
    'sete',
    'oito',
    'nove',
    'dez',
    'quinze',
    'vinte',
    'trinta',
  ]),
);
