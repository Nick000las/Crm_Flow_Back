/**
 * @file Constantes da trava de afirmações comerciais (S2-AJ09): o que conta como número ou
 * afirmação comercial no texto do bot, as listas fechadas de padrões (todas lineares, sem
 * quantificador aninhado sem limite: nada de ReDoS) e os limites. Os padrões casam com o texto já
 * normalizado (`normalizar` das regras: minúsculas, sem acento, espaço único).
 */

/**
 * `rodadas_bot.motivo` e `transbordos.motivo` (VARCHAR livre) quando a regeneração também cita
 * número ou afirmação sem fonte. Entra como gatilho `regra` (S1-D04).
 */
export const MOTIVO_AFIRMACAO_SEM_FONTE = 'afirmacao_sem_fonte';

/** O que violou. */
export const TIPOS_DA_VIOLACAO = Object.freeze({
  VALOR: 'valor',
  PRAZO: 'prazo',
  DATA: 'data',
  AFIRMACAO: 'afirmacao',
  CONTA: 'conta',
});

/** Por que violou. */
export const REGRAS_DA_VIOLACAO = Object.freeze({
  /** Não está no catálogo, na base do dono, nos documentos, no orçamento nem numa ferramenta. */
  SEM_FONTE: 'sem_fonte',
  /**
   * Só o cliente disse o valor (ou o prazo, ou a data), e o bot o afirma como do negócio: o
   * cliente nunca autoriza. Repetir para confirmar vale.
   */
  SO_DO_CLIENTE: 'so_do_cliente',
  /** O total não bate com a soma feita em código dos valores citados. */
  TOTAL_NAO_BATE: 'total_nao_bate',
  /** A parcela não bate com nenhum valor da base dividido pelo número de parcelas. */
  PARCELA_NAO_BATE: 'parcela_nao_bate',
  /** O valor com desconto não bate com a conta em código (percentual ou valor do desconto). */
  DESCONTO_NAO_BATE: 'desconto_nao_bate',
});

/** Como a trava terminou (vai na auditoria, `fontes.travaComercial.resultado`). */
export const RESULTADOS_DA_TRAVA = Object.freeze({
  /** A regeneração saiu limpa: vale a segunda resposta. */
  REGENERADA: 'regenerada',
  /** A regeneração também violou (ou a IA não respondeu): transbordo. */
  TRANSBORDO: 'transbordo',
  /** Modo observação (S2-A08): só registrado, sem regenerar e sem mudar a decisão. */
  OBSERVADA: 'observada',
});

/** Limites da trava. */
export const LIMITES_DA_TRAVA = Object.freeze({
  /** Decisão 4 do S2-AJ09: quantas regenerações antes de transbordar. */
  REGENERACOES: 1,
  /** Caracteres conferidos da resposta (o WhatsApp corta em 4.096; folga para o JSON). */
  CARACTERES_DA_RESPOSTA: 8_000,
  /** Caracteres lidos de cada fonte. */
  CARACTERES_POR_FONTE: 20_000,
  /** Caracteres lidos de todas as fontes juntas (o resto é ignorado: só restringe). */
  CARACTERES_DAS_FONTES: 400_000,
  /** Violações gravadas na auditoria e listadas na instrução da regeneração. */
  VIOLACOES_LISTADAS: 10,
  /** Caracteres antes do valor em que se procura a pista de preço, total ou eco. */
  JANELA_ANTES_DO_VALOR: 40,
  /** Caracteres antes do valor em que se procura a quantidade do item. */
  JANELA_DA_QUANTIDADE: 30,
  /** Caracteres antes do prazo em hora em que se procura a pista de horário ou de prazo. */
  JANELA_DO_HORARIO: 16,
  /** Caracteres em volta da afirmação "incluso" em que se procura o objeto. */
  JANELA_DA_AFIRMACAO: 50,
  /** Letras do prefixo que compara as palavras do objeto (instalação ≈ instalações). */
  PREFIXO_DA_PALAVRA: 6,
  /** Letras mínimas de uma palavra de conteúdo. */
  LETRAS_DA_PALAVRA: 4,
  /** Hora do dia mais alta: "até 18h" é horário; "até 48h" é prazo. */
  HORA_DO_DIA_MAXIMA: 24,
  /** Último dia e mês válidos numa data. */
  DIA_MAXIMO: 31,
  MES_MAXIMO: 12,
  /** Centavos por real e reais por mil. */
  CENTAVOS_POR_REAL: 100,
  REAIS_POR_MIL: 1_000,
  /** 100 % em centésimos de ponto (10,25 % = 1025), como o teto do S2-A10. */
  CEM_POR_CENTO: 10_000,
});

/** Minutos de cada unidade de prazo (dia útil conta como dia; mês, 30 dias; ano, 12 meses). */
export const MINUTOS_DA_UNIDADE = Object.freeze({
  minuto: 1,
  hora: 60,
  dia: 1_440,
  semana: 10_080,
  mes: 43_200,
  /** Doze meses de 30 dias: "1 ano" = "12 meses" (garantia costuma vir assim). */
  ano: 518_400,
});

/** Números por extenso aceitos num prazo ("dois dias úteis"). "Um/uma" fica de fora (ambíguo). */
export const NUMEROS_POR_EXTENSO = Object.freeze({
  dois: 2,
  duas: 2,
  tres: 3,
  quatro: 4,
  cinco: 5,
  seis: 6,
  sete: 7,
  oito: 8,
  nove: 9,
  dez: 10,
  onze: 11,
  doze: 12,
  quinze: 15,
  vinte: 20,
  trinta: 30,
  quarenta: 40,
  sessenta: 60,
  noventa: 90,
});

/** Meses por extenso, para datas como "15 de dezembro". */
export const MESES = Object.freeze({
  janeiro: 1,
  fevereiro: 2,
  marco: 3,
  abril: 4,
  maio: 5,
  junho: 6,
  julho: 7,
  agosto: 8,
  setembro: 9,
  outubro: 10,
  novembro: 11,
  dezembro: 12,
});

/** Número em reais: `1.234,50`, `1234,5`, `99.90`, `120`. Limitado (sem repetição livre). */
const NUMERO = String.raw`\d{1,3}(?:\.\d{3}){1,4}(?:,\d{1,2})?|\d{1,9}(?:[.,]\d{1,2})?`;

/**
 * Valores em reais. Grupo 1: o número; grupo 2: `mil` ou `k` (só depois de `r$`). Cobre
 * `R$ 1.234,50`, `R$1.200`, `R$ 2 mil`, `R$ 1,5 mil`, `R$ 3k`, `150 reais`, `2 mil reais`.
 */
export const PADROES_DE_VALOR = Object.freeze([
  new RegExp(String.raw`r\$ ?(${NUMERO})(?: ?(mil|k)\b)?`, 'gu'),
  new RegExp(String.raw`(?<![\d.,]|r\$ ?)(${NUMERO}) ?(mil )?reais\b`, 'gu'),
  new RegExp(String.raw`(?<![\d.,]|r\$ ?)(${NUMERO}) ?(mil )?real\b`, 'gu'),
]);

const EXTENSO = Object.keys(NUMEROS_POR_EXTENSO).join('|');
const NUMERO_DO_PRAZO = String.raw`\d{1,4}|${EXTENSO}`;
const UNIDADE_DO_PRAZO = String.raw`dias? uteis|dias? corridos|dias?|horas?|hrs?|hs|h|semanas?|meses|mes|anos?|minutos?|min`;

/**
 * Prazos: `5 dias úteis`, `em até 48h`, `2 a 5 dias`, `duas semanas`, `12 meses`. Grupo 1: o
 * número; grupo 2: o fim do intervalo (opcional); grupo 3: a unidade. Número colado em `:`/`/`/
 * `,` (hora, data, decimal) e depois de `r$` não conta.
 */
export const PADRAO_DE_PRAZO = new RegExp(
  String.raw`(?<![\d.,:/]|r\$ ?)\b(${NUMERO_DO_PRAZO})(?: ?(?:a|-|ate) ?(${NUMERO_DO_PRAZO}))? ?(${UNIDADE_DO_PRAZO})\b`,
  'gu',
);

/** A unidade (como casou) para a forma canônica. */
export const UNIDADES_DO_PRAZO = Object.freeze([
  Object.freeze({ padrao: /^dias?/u, unidade: 'dia' }),
  Object.freeze({ padrao: /^(?:horas?|hrs?|hs|h)$/u, unidade: 'hora' }),
  Object.freeze({ padrao: /^semanas?$/u, unidade: 'semana' }),
  Object.freeze({ padrao: /^mes(?:es)?$/u, unidade: 'mes' }),
  Object.freeze({ padrao: /^anos?$/u, unidade: 'ano' }),
  Object.freeze({ padrao: /^min(?:utos?)?$/u, unidade: 'minuto' }),
]);

/** Logo antes de "15h"/"15 horas": é hora do dia, não prazo. Casa no fim da janela. */
export const PISTA_DE_HORARIO =
  /(?:\bas|\bdas|\ba partir das|\bentre|\bate as|\bpor volta das|\bapos as|\bantes das) ?$/u;

/** Logo antes de "48h": é prazo, não hora do dia. Casa no fim da janela. */
export const PISTA_DE_PRAZO_EM_HORAS =
  /(?:\bem|\bem ate|\bdentro de|\bprazo de|\bno maximo|\bno maximo em|\bdaqui a|\bdepois de|\bapos|\bcom|\bantecedencia de) ?$/u;

/** "até" logo antes da hora: horário até 24 ("até 18h"), prazo acima ("até 48h"). */
export const PISTA_ATE = /\bate ?$/u;

/** Unidade abreviada `h` (sem "horas" por extenso). */
export const HORA_ABREVIADA = /^(?:h|hs|hrs?)$/u;

/** Datas: `15/12`, `15/12/2026`. Grupo 1: dia; grupo 2: mês. */
export const PADRAO_DE_DATA_NUMERICA =
  /(?<![\d/])(\d{1,2})\/(\d{1,2})(?:\/(?:\d{4}|\d{2}))?(?![\d/])/gu;

/** Datas por extenso: `15 de dezembro`. Grupo 1: dia; grupo 2: o mês. */
export const PADRAO_DE_DATA_POR_EXTENSO = new RegExp(
  String.raw`(?<!\d)(\d{1,2}) de (${Object.keys(MESES).join('|')})\b`,
  'gu',
);

/** Na mesma frase da data, sinal de entrega ou prazo: só então a data é afirmação comercial. */
export const PISTA_DE_ENTREGA =
  /\b(?:entreg|cheg|fica pront|ficara pront|pront[oa]s?\b|prazo|envi|despach|postag|postad|instal|disponive)/u;

/** Logo antes do valor: o bot afirma preço, total, parcela ou condição. */
export const PISTA_DE_PRECO =
  /\b(?:preco|custa|custam|custo|valor|total|sai por|sai a|fica por|fica em|por apenas|por so|parcelas?|pagar|paga|pagamento|cobra|cobramos|cobrado|fechado|fechamos|fazemos|faco|faz por|consigo|conseguimos|oferec\w{0,4}|promocao|condicao)\b/u;

/** Logo antes do valor: o bot só repete o que o cliente disse. */
export const PISTA_DE_ECO =
  /\b(?:(?:voce|vc) (?:disse|falou|mencionou|comentou|citou|informou|pediu|propos|ofereceu|sugeriu|tem|quer|pretende|pensa)|(?:seu|sua) (?:orcamento|verba|limite|proposta|oferta)|orcamento de|verba de|ate quanto)\b/u;

/** Antes do prazo ou da data, na frase: o bot repete o que o cliente disse ou pediu. */
export const PISTA_DE_ECO_DO_PRAZO =
  /\b(?:voce|vc|seu|sua|precisa|precisaria|quer|queria|gostaria|pediu|disse|falou|mencionou|comentou|anotado|anotei)\b/u;

/** Logo antes do valor: é o total. */
export const PISTA_DE_TOTAL =
  /\b(?:total|totaliza\w{0,4}|ao todo|soma|somando|somados?|fica tudo|tudo fica|tudo sai|sai tudo|valor final)\b/u;

/** Logo antes do valor: é o valor já com desconto. */
export const PISTA_DO_VALOR_COM_DESCONTO =
  /\b(?:fica|ficaria|sai|sairia|por|para|final|com desconto|com o desconto)\b/u;

/** Parcelas: `3x de R$ 50`, `3 vezes de R$ 50`, `12 parcelas de R$ 10`, `10x sem juros R$ 9,90`. */
export const PADROES_DE_PARCELA = Object.freeze([
  new RegExp(
    String.raw`(?<!\d)(\d{1,2}) ?(?:x|vezes|parcelas) (?:sem juros )?de r\$ ?(${NUMERO})`,
    'gu',
  ),
  new RegExp(String.raw`(?<!\d)(\d{1,2}) ?x sem juros r\$ ?(${NUMERO})`, 'gu'),
]);

/** Desconto em reais: `R$ 20 de desconto`, `desconto de R$ 20`. Grupo 1: o número. */
export const PADROES_DE_DESCONTO_EM_REAIS = Object.freeze([
  new RegExp(String.raw`r\$ ?(${NUMERO}) (?:de )?(?:desconto|abatimento|a menos|off)\b`, 'gu'),
  new RegExp(String.raw`\b(?:desconto|abatimento) de r\$ ?(${NUMERO})`, 'gu'),
]);

/** Quantidade logo antes do valor do item: `2x R$ 50`, `3 camisetas de R$ 40`. Casa no fim. */
export const PADRAO_DA_QUANTIDADE =
  /(?<![\d.,])(\d{1,3}) ?(?:x|[a-z]{2,20}(?: [a-z]{2,20})?)? ?(?:de |por |a )?(?:r\$ ?)?$/u;

/**
 * Afirmações de composição NEGATIVAS ("não incluso", "cobrado à parte"). Conferidas antes das
 * positivas, e o trecho é apagado para "não é grátis" não contar como "grátis".
 */
export const AFIRMACOES_NEGATIVAS = Object.freeze([
  Object.freeze({
    termo: 'não incluso',
    padrao: /\bnao (?:esta |estao |e |sao |vem |fica |ficam )?(?:inclus|incluid)[a-z]{0,3}\b/gu,
  }),
  Object.freeze({ termo: 'não incluso', padrao: /\bnao (?:inclui|incluem|vem com)\b/gu }),
  Object.freeze({
    termo: 'não é grátis',
    padrao: /\bnao (?:e|sao|esta|fica|ficam) (?:gratis|gratuit[oa]s?|de graca)\b/gu,
  }),
  Object.freeze({
    termo: 'cobrado à parte',
    padrao:
      /\b(?:cobrad[oa]s?|pag[oa]s?|vendid[oa]s?|fica|ficam) (?:a parte|separadamente|separado)\b/gu,
  }),
  Object.freeze({
    termo: 'custo adicional',
    padrao:
      /(?<!\bsem (?:nenhum |nenhuma )?)\b(?:custo|valor|taxa|cobranca) (?:adicional|extra)\b/gu,
  }),
]);

/** Afirmações de composição POSITIVAS ("incluso", "grátis", "de série", "sem custo"). */
export const AFIRMACOES_POSITIVAS = Object.freeze([
  Object.freeze({ termo: 'incluso', padrao: /\b(?:inclus[oa]s?|incluid[oa]s?)\b/gu }),
  Object.freeze({ termo: 'incluso', padrao: /\b(?:ja )?(?:inclui|incluem)\b/gu }),
  Object.freeze({ termo: 'incluso', padrao: /\b(?:ja vem com|vem junto)\b/gu }),
  Object.freeze({ termo: 'de série', padrao: /\bde serie\b/gu }),
  Object.freeze({
    termo: 'grátis',
    padrao: /\b(?:gratis|gratuit[oa]s?|de graca|cortesia|brindes?)\b/gu,
  }),
  Object.freeze({
    termo: 'sem custo',
    padrao: /\bsem (?:nenhum |nenhuma )?(?:custos?|cobranca|taxas?)(?: adicional| extra)?\b/gu,
  }),
  Object.freeze({
    termo: 'sem custo',
    padrao: /\bsem (?:nenhum )?valor (?:adicional|extra)\b/gu,
  }),
  Object.freeze({ termo: 'sem custo', padrao: /\bsem pagar (?:nada|a mais)\b/gu }),
]);

/**
 * Frase do dono que proíbe ("nunca diga que o frete é grátis"): não vale como fonte de afirmação
 * (as instruções trazem negações).
 */
export const PISTA_DE_PROIBICAO =
  /\b(?:nunca|jamais|proibid[oa]|nao (?:diga|digam|prometa|prometam|ofereca|oferecam|fale|falem|informe|afirme|cite))\b/u;

/** Palavras que não identificam o objeto da afirmação (comparadas inteiras, normalizadas). */
export const PALAVRAS_VAZIAS = Object.freeze(
  new Set([
    'esta',
    'estao',
    'voce',
    'voces',
    'para',
    'pelo',
    'pela',
    'pelos',
    'pelas',
    'como',
    'mais',
    'menos',
    'isso',
    'isto',
    'esse',
    'essa',
    'esses',
    'essas',
    'este',
    'estes',
    'aqui',
    'sobre',
    'entao',
    'tambem',
    'todo',
    'toda',
    'todos',
    'todas',
    'nosso',
    'nossa',
    'nossos',
    'nossas',
    'cada',
    'qualquer',
    'quando',
    'onde',
    'sempre',
    'nunca',
    'muito',
    'muita',
    'ainda',
    'apenas',
    'somente',
    'claro',
    'certo',
    'pode',
    'podem',
    'fica',
    'ficam',
    'sera',
    'serao',
    'sendo',
    'temos',
    'possui',
    'compra',
    'pedido',
    'valor',
    'custo',
    'custos',
    'preco',
    'precos',
    'taxa',
    'taxas',
    'adicional',
    'extra',
    'gratis',
    'gratuito',
    'gratuita',
    'gratuitos',
    'gratuitas',
    'graca',
    'incluso',
    'inclusa',
    'inclusos',
    'inclusas',
    'incluido',
    'incluida',
    'incluidos',
    'incluidas',
    'inclui',
    'incluem',
    'serie',
    'junto',
    'cortesia',
    'brinde',
    'brindes',
    'cobranca',
    'cobrado',
    'cobrada',
    'cobrados',
    'cobradas',
    'parte',
    'separadamente',
    'separado',
    'nenhum',
    'nenhuma',
    'nada',
    'pagar',
    'olha',
    'otimo',
    'otima',
    'perfeito',
    'perfeita',
    'disso',
    'desse',
    'dessa',
    'nele',
    'nela',
    'dele',
    'dela',
    'deles',
    'delas',
    'pois',
    'porque',
    'porem',
    'mas',
    'tudo',
    'item',
    'itens',
    'produto',
    'produtos',
    'servico',
    'servicos',
    'seria',
    'seriam',
    'vale',
    'mesmo',
    'mesma',
    'assim',
    'sim',
  ]),
);

/**
 * A instrução fixa da regeneração (nunca com texto do cliente): a lista vem em forma canônica
 * (`valor R$ 1.234,50`, `prazo 5 dias`, `afirmação "incluso"`), montada em código.
 */
export const INSTRUCAO_DA_REGENERACAO = [
  'Revisão obrigatória da sua última resposta, que não foi enviada: ela citou números ou',
  'afirmações comerciais que não estão na base do negócio, no catálogo nem no resultado de uma',
  'ferramenta. Itens barrados:',
].join('\n');

export const INSTRUCAO_DA_REGENERACAO_FIM = [
  'Escreva a resposta de novo, no mesmo formato JSON, sem esses itens. Cite valor, prazo, data de',
  'entrega e o que está ou não incluso só como estão na base, no catálogo ou no resultado de uma',
  'ferramenta. Nunca calcule total, parcela nem desconto. Se a informação não estiver na base,',
  'transborde com "motivo": "sem_informacao".',
].join('\n');

/** Como cada regra aparece na lista da instrução e na auditoria. */
export const ROTULOS_DAS_REGRAS = Object.freeze({
  sem_fonte: 'sem fonte',
  so_do_cliente: 'só o cliente disse; não é preço da base',
  total_nao_bate: 'o total não bate com a soma',
  parcela_nao_bate: 'a parcela não bate com o valor',
  desconto_nao_bate: 'o valor com desconto não bate com a conta',
});
