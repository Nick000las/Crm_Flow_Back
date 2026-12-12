/**
 * @file Pontuação do lead pela conversa (S2-E06, migration 0176): a chave da configuração em que
 * o atendimento guarda os pesos e as faixas, os limites e os textos. O CRM guarda e entrega a nota;
 * quem calcula é o atendimento (`atendimento/pontuacao`), sem IA. É só informação: não move etapa,
 * não atribui e não silencia o bot.
 */

/**
 * Id da chave da configuração por tenant (S2-A18) dona dos pesos e das faixas. Declarada pelo
 * atendimento; o CRM lê só `faixas` e `ativo` por este id, sem importar o atendimento.
 */
export const CHAVE_DA_PONTUACAO_DA_CONVERSA = 'atendimento.pontuacao.pesos';

export const PONTUACAO_DA_CONVERSA = Object.freeze({
  /** Últimos valores da nota guardados (a tendência compara com o anterior). */
  HISTORICO: 10,
  /** Linhas da explicação (os sinais que mais pesaram). */
  EXPLICACAO_MAXIMO: 5,
  /** Pessoas por consulta em lote (coluna da lista). */
  CONSULTA_EM_LOTE: 100,
  /** Pessoas por página no recálculo e na prévia. */
  PAGINA_DO_RECALCULO: 500,
  /** Tamanho máximo do retrato de sinais guardado (chaves fixas; segurança contra lixo). */
  SINAIS_MAXIMO_CHAVES: 30,
  ROTULO_MAXIMO: 120,
  /** Mudança (em pontos) a partir da qual a tendência é "subiu" ou "caiu". */
  TENDENCIA_MINIMA: 5,
});

export const MENSAGENS_DA_PONTUACAO_DA_CONVERSA = Object.freeze({
  SOMENTE_BOT: 'A pontuação da conversa só é gravada pelo atendimento.',
  PEDIR_PESSOA_OU_OPORTUNIDADE: 'Informe a pessoa ou a oportunidade.',
  MUITOS_IDS: `Consulte no máximo ${PONTUACAO_DA_CONVERSA.CONSULTA_EM_LOTE} pessoas por vez.`,
  IDS_INVALIDOS: 'Envie ids de pessoa válidos, separados por vírgula.',
});

/** Faixa pedida na lista de Negócios. */
export const MENSAGEM_FAIXA_INVALIDA = 'Faixa de pontuação inválida';

/** Faixas de quem nunca configurou (o mesmo padrão do atendimento, `PADRAO_GENERICO`). */
export const FAIXAS_DE_FABRICA_DA_PONTUACAO = Object.freeze([
  Object.freeze({ chave: 'frio', rotulo: 'Frio', minimo: 0, cor: 'azul' }),
  Object.freeze({ chave: 'morno', rotulo: 'Morno', minimo: 35, cor: 'amarelo' }),
  Object.freeze({ chave: 'quente', rotulo: 'Quente', minimo: 65, cor: 'vermelho' }),
]);

/** Limites do que o atendimento grava (a nota, os pontos de uma linha, o tamanho da chave). */
export const LIMITES_DA_GRAVACAO_DA_PONTUACAO = Object.freeze({
  NOTA_MAXIMA: 100,
  PONTOS_MINIMO: -100,
  PONTOS_MAXIMO: 100,
  CHAVE_MAXIMA: 40,
  TAMANHO_DOS_SINAIS: 4_000,
});

/** A nota anterior no histórico (o último é a atual). */
export const POSICAO_DA_NOTA_ANTERIOR = -2;
