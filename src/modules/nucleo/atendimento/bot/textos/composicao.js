/**
 * @file Funções puras dos textos automáticos (S1-C09 e S1-D06): a promessa de retorno no
 * próximo horário útil, no fuso da empresa, e a montagem das partes numa mensagem só.
 */
import { partesNoFuso } from '#modules/nucleo/atendimento/conhecimento/horario.js';

import { LIMITES_DA_RODADA } from '../constants.js';
import { APRESENTA_ASSISTENTE, DIAS_PARA_O_CLIENTE, PROMESSA_SEM_DATA } from './constants.js';

const MINUTOS_DA_HORA = 60;
const DIGITOS = 2;

/** @param {number} n */
const doisDigitos = (n) => String(n).padStart(DIGITOS, '0');

/**
 * "Nossa equipe volta a atender na segunda-feira, 11/01, às 09:00." Sempre com a data: o
 * texto pode ser lido (ou, no rascunho, aprovado) em outro dia.
 *
 * @param {string | null} proximaAbertura  instante ISO (`haHumanoNoHorario`)
 * @param {string} fuso  fuso IANA da empresa
 */
export function promessaDeRetorno(proximaAbertura, fuso) {
  if (!proximaAbertura) {
    return PROMESSA_SEM_DATA;
  }

  const { data, dia, minutos } = partesNoFuso(new Date(proximaAbertura), fuso);
  const [, mes, diaDoMes] = data.split('-');
  const hora = `${doisDigitos(Math.floor(minutos / MINUTOS_DA_HORA))}:${doisDigitos(minutos % MINUTOS_DA_HORA)}`;

  return `Nossa equipe volta a atender ${DIAS_PARA_O_CLIENTE[dia]}, ${diaDoMes}/${mes}, às ${hora}.`;
}

/**
 * Tira o aviso de assistente virtual (RESP-03) do começo da resposta quando as boas-vindas já
 * se apresentam assim, para o cliente não ler duas apresentações.
 *
 * @param {string} resposta
 * @param {{ boasVindas: string, avisoDoAssistente: string }} textos
 */
export function semApresentacaoRepetida(resposta, { boasVindas, avisoDoAssistente }) {
  const prefixo = `${avisoDoAssistente}\n`;

  return APRESENTA_ASSISTENTE.test(boasVindas) && resposta.startsWith(prefixo)
    ? resposta.slice(prefixo.length)
    : resposta;
}

/**
 * Boas-vindas, o corpo e o fim numa mensagem só. Acima do limite do WhatsApp, `null`: quem
 * chama mantém a resposta do bot como estava (com o aviso de assistente virtual).
 *
 * @param {{ inicio?: string | null, corpo: string, fim?: string | null }} partes
 * @returns {string | null}
 */
export function juntarPartes({ inicio, corpo, fim }) {
  const junto = [inicio, corpo, fim].filter(Boolean).join('\n\n');

  return junto.length > LIMITES_DA_RODADA.RESPOSTA_MAX ? null : junto;
}
