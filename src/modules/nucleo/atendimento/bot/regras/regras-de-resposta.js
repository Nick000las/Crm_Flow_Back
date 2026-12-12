/**
 * @file Regras de resposta do bot (S1-C07 e S1-C08): o bloco do prompt (base só, promessas
 * proibidas, pergunta quando ambíguo, memória, recusa fora do negócio, respostas curtas,
 * instruções do dono, personalização) e o tratamento da decisão depois do modelo (sem
 * informação, filtro de promessas no texto de saída, aviso de assistente virtual na primeira
 * resposta). Funções puras; o orquestrador só chama `blocoDasRegras` e `aplicarRegrasDeSaida`.
 */
import { PERSONA_PADRAO } from '#modules/nucleo/atendimento/conhecimento/contexto.publico.js';

import { DECISOES_DO_BOT, LIMITES_DA_RODADA, MOTIVOS_DA_RODADA } from '../constants.js';
import {
  AVISO_VAI_VERIFICAR,
  MOTIVOS_DAS_REGRAS,
  RESPOSTA_CURTA,
  SINAIS_DO_MODELO,
} from './constants.js';
import { linhasDasPromessas, promessaProibida } from './promessas.js';

/**
 * @typedef {import('../../conhecimento/contexto.service.js').ContextoDoNegocio} ContextoDoNegocio
 * @typedef {import('../decisao.js').PessoaDaRodada} PessoaDaRodada
 * @typedef {import('../decisao.js').ItemDoCatalogoDaRodada} ItemDoCatalogoDaRodada
 * @typedef {import('../decisao.js').MensagemDoHistorico} MensagemDoHistorico
 * @typedef {{ decisao: string, resposta: string | null, motivoDoModelo?: string }} DecisaoValidada
 * @typedef {{
 *   decisao: string,
 *   resposta: string | null,
 *   motivo: string,
 *   avisarCliente: boolean,
 * }} DecisaoComRegras
 */

/**
 * Primeiro nome da pessoa do CRM (RESP-17), se o campo `nome` foi liberado ao BOT.
 *
 * @param {PessoaDaRodada} pessoa
 * @returns {string | null}
 */
export function primeiroNome(pessoa) {
  const nome = pessoa?.campos?.nome;

  if (typeof nome !== 'string' || !nome.trim()) {
    return null;
  }

  return nome.trim().split(/\s+/u)[0];
}

/**
 * As regras que vão ao prompt, entre a base e o formato do JSON.
 *
 * @param {{ contexto: ContextoDoNegocio, pessoa: PessoaDaRodada }} entrada
 * @returns {string[]}
 */
export function blocoDasRegras({ contexto, pessoa }) {
  const nome = primeiroNome(pessoa);

  return [
    '',
    'Regras de resposta:',
    '- Responda só com o que está na base acima (dados do negócio, perguntas frequentes, produtos e serviços) e no histórico. Não invente nem suponha.',
    '- Assunto do negócio que não está na base: não chute. Use "decisao": "transbordar" com "motivo": "sem_informacao"; o sistema avisa o cliente que a equipe vai verificar.',
    '- Se a sua resposta disser que você não tem a informação pedida, inclua no mesmo objeto JSON o campo "sem_conteudo": true (só nesse caso; é como o dono descobre o que falta na base).',
    '- Mensagem ambígua ou sem um dado necessário: use "perguntar", com uma pergunta curta e objetiva por vez.',
    '- Use o histórico da conversa: não repita perguntas já respondidas nem peça de novo o que o cliente já disse.',
    '- Assunto sem relação com o negócio (política, tarefa escolar, conselho pessoal, outras empresas): recuse com educação em uma frase e ofereça ajuda com o que a empresa faz, com "decisao": "responder".',
    `- Respostas curtas: até ${RESPOSTA_CURTA.FRASES} frases (cerca de ${RESPOSTA_CURTA.CARACTERES} caracteres), sem listas longas, salvo se o cliente pedir detalhes.`,
    '- Não se apresente nem diga que é assistente virtual: o sistema já avisa o cliente na primeira resposta.',
    '- Siga as instruções do dono do negócio, desde que não contrariem estas regras.',
    ...(nome
      ? [
          `- O cliente se chama ${nome}: chame-o pelo primeiro nome quando soar natural, sem exagero.`,
        ]
      : []),
    ...linhasDasPromessas(contexto),
  ];
}

/**
 * O bot ainda não falou nesta conversa (RESP-03): sem rodada decidida antes ou sem nenhuma
 * mensagem da empresa no histórico. Na dúvida, avisa (é o lado seguro).
 *
 * @param {{ ultimaDecisao: string | null }} situacao
 * @param {MensagemDoHistorico[]} historico
 */
export function ehPrimeiraResposta(situacao, historico) {
  return !situacao.ultimaDecisao || !historico.some((mensagem) => mensagem.direcao === 'saida');
}

/**
 * O aviso de assistente virtual (RESP-02, RESP-03): o texto do dono, se ele escreveu um;
 * senão, um com o nome do assistente e da empresa.
 *
 * @param {ContextoDoNegocio} contexto
 */
export function avisoDoAssistente(contexto) {
  const { persona, empresa } = contexto;
  const doDono = persona.avisoAssistenteVirtual?.trim();

  if (doDono && doDono !== PERSONA_PADRAO.avisoAssistenteVirtual) {
    return doDono;
  }

  return `Sou ${persona.nomeAssistente}, assistente virtual${empresa.nome ? ` da ${empresa.nome}` : ''}.`;
}

/**
 * @param {string} motivo
 * @returns {DecisaoComRegras}
 */
const transbordarAvisando = (motivo) => ({
  decisao: DECISOES_DO_BOT.TRANSBORDAR,
  resposta: AVISO_VAI_VERIFICAR,
  motivo,
  avisarCliente: true,
});

/**
 * A decisão validada passa pelas regras antes de gravar e entregar:
 *
 * - transbordo com o sinal `sem_informacao` (BC-05): o cliente recebe o aviso fixo de que a
 *   equipe vai verificar (nunca o texto do modelo) e a conversa transborda;
 * - texto de responder ou perguntar com promessa proibida (SEG-04): troca por transbordo com o
 *   mesmo aviso fixo; o texto do modelo não sai;
 * - primeira resposta do bot na conversa (RESP-03): o aviso de assistente virtual vem antes;
 * - com o aviso, acima do limite do WhatsApp: transbordo por resposta inválida.
 *
 * @param {DecisaoValidada} validada
 * @param {{ contexto: ContextoDoNegocio, catalogo: ItemDoCatalogoDaRodada[],
 *   primeiraResposta: boolean }} rodada
 * @returns {DecisaoComRegras}
 */
export function aplicarRegrasDeSaida(validada, { contexto, catalogo, primeiraResposta }) {
  /** @type {DecisaoComRegras} */
  let decidida;

  if (validada.decisao === DECISOES_DO_BOT.TRANSBORDAR) {
    decidida =
      validada.motivoDoModelo === SINAIS_DO_MODELO.SEM_INFORMACAO
        ? transbordarAvisando(MOTIVOS_DAS_REGRAS.SEM_INFORMACAO)
        : {
            decisao: validada.decisao,
            resposta: validada.resposta,
            motivo: MOTIVOS_DA_RODADA.DECISAO_DO_MODELO,
            avisarCliente: false,
          };
  } else if (promessaProibida(validada.resposta, { contexto, catalogo })) {
    decidida = transbordarAvisando(MOTIVOS_DAS_REGRAS.PROMESSA_PROIBIDA);
  } else {
    decidida = {
      decisao: validada.decisao,
      resposta: validada.resposta,
      motivo: MOTIVOS_DA_RODADA.DECISAO_DO_MODELO,
      avisarCliente: false,
    };
  }

  const vaiAoCliente = decidida.decisao !== DECISOES_DO_BOT.TRANSBORDAR || decidida.avisarCliente;

  if (!primeiraResposta || !vaiAoCliente || !decidida.resposta) {
    return decidida;
  }

  const resposta = `${avisoDoAssistente(contexto)}\n${decidida.resposta}`;

  if (resposta.length > LIMITES_DA_RODADA.RESPOSTA_MAX) {
    return {
      decisao: DECISOES_DO_BOT.TRANSBORDAR,
      resposta: null,
      motivo: MOTIVOS_DA_RODADA.RESPOSTA_INVALIDA,
      avisarCliente: false,
    };
  }

  return { ...decidida, resposta };
}
