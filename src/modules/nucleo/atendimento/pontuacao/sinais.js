/**
 * @file Lê os sinais objetivos da conversa (S2-E06): do que o cliente escreveu, só se pediu
 * preço, orçamento ou agendamento e se levantou objeção (por listas de termos comerciais, sem
 * IA); da cadência, quantas mensagens mandou, há quanto tempo foi a última e se responde rápido.
 * O texto passa por aqui e SAI como verdadeiro ou falso: nada dele é guardado, logado ou usado
 * para outra coisa, e a lista só tem termos comerciais (nunca saúde, religião ou outro dado
 * sensível). Limite conhecido: sem análise de negação ("não quero orçamento" conta como pedido).
 * Funções puras.
 */
import { DIRECOES_DA_MENSAGEM } from '#modules/nucleo/atendimento/constants.js';

import { DOIS, LIMITES_DA_PONTUACAO as LIMITES, MS_POR_MINUTO } from './constants.js';

/**
 * @typedef {{ direcao: string, texto: string | null, em: Date | string }} MensagemDaConversa
 */

const MARCAS = /[̀-ͯ]/g;

/** @param {string} texto */
const normalizar = (texto) => texto.normalize('NFD').replace(MARCAS, '').toLowerCase();

const PRECO =
  /\b(quanto (custa|fica|sai|cobra|e|ta|esta|vai ficar)|qual (e )?(o )?(valor|preco)|precos?|valores?|custa|mensalidade|tabela de precos?)\b/;
const ORCAMENTO = /\b(orcamentos?|cotacao|cotacoes|proposta|simulacao|me passa (um )?valor)\b/;
const AGENDAMENTO =
  /\b(agendar|agendamento|agenda|marcar|remarcar|reservar|reserva|horarios?|disponibilidade|tem vaga|vagas?)\b/;
const OBJECAO =
  /\b(muito caro|caro demais|achei caro|ta caro|esta caro|ficou caro|sem dinheiro|nao tenho (dinheiro|condicoes)|vou pensar|preciso pensar|depois eu vejo|mais barato|abaixar o preco|concorrente|outro lugar|desconto)\b/;

/**
 * O que o texto do cliente diz sobre compra, em verdadeiro ou falso.
 *
 * @param {string} texto
 */
export function termosComerciais(texto) {
  const limpo = normalizar(texto);

  return {
    perguntouPreco: PRECO.test(limpo),
    pediuOrcamento: ORCAMENTO.test(limpo),
    pediuAgendamento: AGENDAMENTO.test(limpo),
    objecao: OBJECAO.test(limpo),
  };
}

/** @param {number[]} valores */
function mediana(valores) {
  const ordenados = [...valores].sort((a, b) => a - b);
  const meio = Math.floor(ordenados.length / DOIS);

  return ordenados.length % DOIS === 0
    ? (ordenados[meio - 1] + ordenados[meio]) / DOIS
    : ordenados[meio];
}

/**
 * Se o cliente responde rápido: a mediana do tempo entre uma mensagem da empresa e a resposta
 * dele. Menos de `RESPOSTAS_PARA_MEDIR` respostas: `null` (não se sabe).
 *
 * @param {MensagemDaConversa[]} mensagens  da mais antiga para a mais nova
 * @returns {boolean | null}
 */
export function respondeuRapido(mensagens) {
  /** @type {number[]} */
  const esperas = [];
  let saidaEm = null;

  for (const mensagem of mensagens) {
    const instante = new Date(mensagem.em).getTime();

    if (mensagem.direcao === DIRECOES_DA_MENSAGEM.SAIDA) {
      saidaEm = instante;
    } else if (saidaEm !== null) {
      esperas.push(Math.max(0, instante - saidaEm));
      saidaEm = null;
    }
  }

  if (esperas.length < LIMITES.RESPOSTAS_PARA_MEDIR) {
    return null;
  }

  return mediana(esperas) <= LIMITES.RESPOSTA_RAPIDA_MINUTOS * MS_POR_MINUTO;
}

/**
 * Os sinais que vêm das mensagens. O texto some aqui: só ficam os booleanos e os números.
 *
 * @param {MensagemDaConversa[]} mensagens  da mais antiga para a mais nova
 */
export function sinaisDasMensagens(mensagens) {
  const doCliente = mensagens.filter(
    (mensagem) => mensagem.direcao === DIRECOES_DA_MENSAGEM.ENTRADA,
  );
  const termos = doCliente.map((mensagem) => termosComerciais(mensagem.texto ?? ''));
  const ultima = doCliente.at(-1);

  return {
    perguntouPreco: termos.some((item) => item.perguntouPreco),
    pediuOrcamento: termos.some((item) => item.pediuOrcamento),
    pediuAgendamento: termos.some((item) => item.pediuAgendamento),
    objecao: termos.some((item) => item.objecao),
    respondeuRapido: respondeuRapido(mensagens),
    mensagensDoCliente: doCliente.length,
    ultimaRespostaDoClienteEm: ultima ? new Date(ultima.em).toISOString() : null,
  };
}

/**
 * Preenchimento dos dados que o dono mandou o bot coletar, sem os sensíveis (o campo marcado
 * como sensível no CRM nunca é sinal) e sem o nome (vem do perfil do canal).
 *
 * @param {{ chave: string, sensivel?: boolean }[]} coletaveis
 * @param {Record<string, unknown>} valores
 * @returns {{ preenchidos: number, total: number } | null}
 */
export function preenchimentoDosCampos(coletaveis, valores) {
  const relevantes = coletaveis.filter((campo) => campo.chave !== 'nome' && !campo.sensivel);

  if (relevantes.length === 0) {
    return null;
  }

  const preenchidos = relevantes.filter((campo) => {
    const valor = valores[campo.chave];

    return (
      valor !== null &&
      valor !== undefined &&
      valor !== '' &&
      !(Array.isArray(valor) && valor.length === 0)
    );
  }).length;

  return { preenchidos, total: relevantes.length };
}
