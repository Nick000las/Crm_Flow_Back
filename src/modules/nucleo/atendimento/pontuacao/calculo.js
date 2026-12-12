/**
 * @file O cálculo da pontuação do lead (S2-E06): dos sinais objetivos e dos pesos do tenant à nota
 * de 0 a 100 com a explicação. Funções puras e determinísticas (mesma entrada, mesma nota), sem
 * IA, sem banco, sem relógio (o `agora` entra por parâmetro). Nada daqui lê texto do cliente:
 * os sinais já chegam como verdadeiro/falso e números.
 */
import { LIMITES_DA_PONTUACAO as LIMITES, MS_POR_DIA, SINAIS } from './constants.js';

/**
 * Os fatos de que a nota sai. `null` em um sinal = não se sabe (não pontua nem tira ponto).
 *
 * @typedef {{
 *   campos: { preenchidos: number, total: number } | null,
 *   perguntouPreco: boolean, pediuOrcamento: boolean, pediuAgendamento: boolean,
 *   objecao: boolean, respondeuRapido: boolean | null, mensagensDoCliente: number,
 *   intencao: string | null, ultimaRespostaDoClienteEm: string | null,
 *   origem: string | null,
 * }} SinaisDoLead
 * @typedef {{ sinal: string, rotulo: string, pontos: number }} LinhaDaExplicacao
 * @typedef {{ score: number, explicacao: LinhaDaExplicacao[], parcelas: LinhaDaExplicacao[] }} Pontuacao
 */

/** Como a intenção entendida pela IA aparece na explicação. */
const FRASE_DA_INTENCAO = Object.freeze({
  compra: 'quer comprar',
  orcamento: 'quer um orçamento',
  agendamento: 'quer agendar',
  duvida: 'tem uma dúvida',
  saudacao: 'só cumprimentou',
  suporte: 'pediu ajuda com algo que já comprou',
  reclamacao: 'está reclamando',
  cancelamento: 'quer cancelar',
  falar_com_pessoa: 'quer falar com uma pessoa',
  agradecimento: 'agradeceu',
  outro: 'falou de outro assunto',
});

/** Sinais zerados: o ponto de partida de quem nunca falou nada. @type {SinaisDoLead} */
export const SINAIS_VAZIOS = Object.freeze({
  campos: null,
  perguntouPreco: false,
  pediuOrcamento: false,
  pediuAgendamento: false,
  objecao: false,
  respondeuRapido: null,
  mensagensDoCliente: 0,
  intencao: null,
  ultimaRespostaDoClienteEm: null,
  origem: null,
});

/** @param {number} valor */
const limitar = (valor) =>
  Math.min(LIMITES.NOTA_MAXIMA, Math.max(LIMITES.NOTA_MINIMA, Math.round(valor)));

/**
 * Dias inteiros desde a última resposta do cliente; sem resposta nenhuma, `null`.
 *
 * @param {string | null} ultimaEm
 * @param {Date} agora
 * @returns {number | null}
 */
export function diasSemResposta(ultimaEm, agora) {
  if (!ultimaEm) {
    return null;
  }

  const instante = new Date(ultimaEm).getTime();

  if (Number.isNaN(instante)) {
    return null;
  }

  return Math.max(0, Math.floor((agora.getTime() - instante) / MS_POR_DIA));
}

/**
 * O degrau mais alto que os dias alcançaram.
 *
 * @param {import('./configuracao.js').Degrau[]} degraus
 * @param {number} dias
 */
function degrauDosDias(degraus, dias) {
  return degraus.reduce(
    (escolhido, item) => (dias >= item.aPartirDeDias ? item : escolhido),
    degraus[0],
  );
}

/** @param {number} dias */
const textoDosDias = (dias) => (dias === 1 ? '1 dia' : `${dias} dias`);

/**
 * Cada sinal que se aplica vira uma parcela com os pontos e o texto que a equipe lê.
 *
 * @param {SinaisDoLead} sinais
 * @param {import('./configuracao.js').Pesos} pesos
 * @param {Date} agora
 * @returns {LinhaDaExplicacao[]}
 */
export function parcelasDosSinais(sinais, pesos, agora) {
  /** @type {LinhaDaExplicacao[]} */
  const parcelas = [];
  const soma = (
    /** @type {string} */ sinal,
    /** @type {string} */ rotulo,
    /** @type {number} */ valor,
  ) => {
    if (valor !== 0) {
      parcelas.push({ sinal, rotulo, pontos: valor });
    }
  };

  if (sinais.pediuOrcamento) {
    soma(SINAIS.PEDIU_ORCAMENTO, 'Pediu orçamento', pesos.pediuOrcamento);
  }

  if (sinais.pediuAgendamento) {
    soma(SINAIS.PEDIU_AGENDAMENTO, 'Pediu agendamento', pesos.pediuAgendamento);
  }

  if (sinais.perguntouPreco) {
    soma(SINAIS.PERGUNTOU_PRECO, 'Perguntou o preço', pesos.perguntouPreco);
  }

  if (sinais.intencao && sinais.intencao in pesos.intencoes) {
    soma(
      SINAIS.INTENCAO,
      `A IA entendeu que ${FRASE_DA_INTENCAO[sinais.intencao] ?? 'falou de outro assunto'}`,
      pesos.intencoes[sinais.intencao],
    );
  }

  if (sinais.campos && sinais.campos.total > 0) {
    const { preenchidos, total } = sinais.campos;

    soma(
      SINAIS.CAMPOS,
      `Informou ${preenchidos} de ${total} dados`,
      Math.round((pesos.campos * Math.min(preenchidos, total)) / total),
    );
  }

  if (sinais.respondeuRapido === true) {
    soma(SINAIS.RESPONDEU_RAPIDO, 'Responde rápido', pesos.respondeuRapido);
  }

  if (sinais.mensagensDoCliente > 0) {
    const valor = Math.min(sinais.mensagensDoCliente * pesos.trocasPorMensagem, pesos.trocasMaximo);

    soma(SINAIS.TROCAS, `Mandou ${sinais.mensagensDoCliente} mensagens`, valor);
  }

  if (sinais.origem === 'anuncio') {
    soma(SINAIS.ORIGEM_ANUNCIO, 'Veio de um anúncio', pesos.origemAnuncio);
  }

  if (sinais.objecao) {
    soma(SINAIS.OBJECAO, 'Falou de preço alto ou dúvida na compra', pesos.objecao);
  }

  const dias = diasSemResposta(sinais.ultimaRespostaDoClienteEm, agora);

  if (dias !== null) {
    const { pontos } = degrauDosDias(pesos.semResposta, dias);
    const texto = dias === 0 ? 'Respondeu hoje' : `Sem resposta há ${textoDosDias(dias)}`;

    soma(SINAIS.SEM_RESPOSTA, texto, pontos);
  }

  return parcelas;
}

/**
 * A nota e a explicação: a base mais as parcelas, presa entre 0 e 100. A explicação traz os 3 a 5
 * sinais que mais pesaram (pelo valor absoluto; empate pela ordem de `SINAIS`).
 *
 * @param {SinaisDoLead} sinais
 * @param {import('./configuracao.js').ConfiguracaoDaPontuacao} configuracao
 * @param {Date} agora
 * @returns {Pontuacao}
 */
export function calcularPontuacao(sinais, configuracao, agora) {
  const { pesos } = configuracao;
  const parcelas = parcelasDosSinais({ ...SINAIS_VAZIOS, ...sinais }, pesos, agora);
  const total = parcelas.reduce((soma, parcela) => soma + parcela.pontos, pesos.base);
  const ordem = Object.values(SINAIS);
  const explicacao = [...parcelas]
    .sort(
      (a, b) =>
        Math.abs(b.pontos) - Math.abs(a.pontos) || ordem.indexOf(a.sinal) - ordem.indexOf(b.sinal),
    )
    .slice(0, LIMITES.EXPLICACAO_MAXIMO);

  return { score: limitar(total), explicacao, parcelas };
}

/**
 * A faixa de uma nota: a última cujo `minimo` a nota alcançou. Sem faixas, `null`.
 *
 * @param {number} score
 * @param {import('./configuracao.js').Faixa[]} faixas  crescentes por `minimo`
 * @returns {import('./configuracao.js').Faixa | null}
 */
export function faixaDoScore(score, faixas) {
  return faixas.reduce(
    (escolhida, faixa) => (score >= faixa.minimo ? faixa : escolhida),
    /** @type {import('./configuracao.js').Faixa | null} */ (faixas[0] ?? null),
  );
}

/**
 * Para onde a nota foi em relação à anterior mais recente do histórico.
 *
 * @param {number} score
 * @param {{ score: number }[]} historico  do mais antigo ao mais novo, sem a nota atual
 * @returns {'subiu' | 'caiu' | 'estavel' | null}
 */
export function tendenciaDoScore(score, historico) {
  const anterior = historico.at(-1);

  if (!anterior) {
    return null;
  }

  const diferenca = score - anterior.score;

  if (diferenca >= LIMITES.TENDENCIA_MINIMA) {
    return 'subiu';
  }

  return diferenca <= -LIMITES.TENDENCIA_MINIMA ? 'caiu' : 'estavel';
}
