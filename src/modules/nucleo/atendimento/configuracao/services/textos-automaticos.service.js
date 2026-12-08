/**
 * @file Regra dos textos automáticos do bot (S1-C09, CAN-10, RESP-14, RESP-16): valida e grava
 * boas-vindas, fora do horário e encerramento por inatividade.
 */
import { erroDeValidacao } from '#core/errors/app-error.js';
import { invalidarContextoDoNegocio } from '#modules/nucleo/atendimento/conhecimento/contexto.publico.js';

import {
  gravarTextosAutomaticos,
  lerTextosAutomaticos,
} from '../adapters/textos-automaticos.repository.js';
import { LIMITES_DOS_TEXTOS } from '../constants.js';

const PADRAO_DE_HTML = /<\/?[a-z][^>]*>|<!--/iu;
const CAMPOS_DE_TEXTO = Object.freeze(['boasVindas', 'foraDoHorario', 'inatividade']);

/**
 * Como a tela mostra. Sem linha gravada, tudo vazio (desligado).
 *
 * @param {string} tenantId
 */
export async function obterTextosAutomaticos(tenantId) {
  const gravados = await lerTextosAutomaticos(tenantId);

  return {
    boasVindas: gravados?.boasVindas ?? '',
    foraDoHorario: gravados?.foraDoHorario ?? '',
    inatividade: gravados?.inatividade ?? '',
    inatividadeHoras: gravados?.inatividadeHoras ?? null,
    atualizadoEm: gravados?.atualizadoEm ? new Date(gravados.atualizadoEm).toISOString() : null,
    limites: {
      texto: LIMITES_DOS_TEXTOS.TEXTO,
      horasMinimo: LIMITES_DOS_TEXTOS.HORAS_MINIMO,
      horasMaximo: LIMITES_DOS_TEXTOS.HORAS_MAXIMO,
    },
  };
}

/**
 * Valida (400 com o campo), grava sem os espaços das pontas e devolve o gravado. Quem chama
 * já garantiu o papel (DONO).
 *
 * @param {string} tenantId
 * @param {import('../adapters/textos-automaticos.repository.js').TextosAutomaticos
 *   & { usuarioId: string }} dados
 */
export async function definirTextosAutomaticos(tenantId, dados) {
  const limpos = Object.fromEntries(
    CAMPOS_DE_TEXTO.map((campo) => {
      const texto = dados[campo].trim();

      if (texto.length > LIMITES_DOS_TEXTOS.TEXTO) {
        throw erroDeValidacao(campo, `Use até ${LIMITES_DOS_TEXTOS.TEXTO} caracteres.`);
      }

      if (PADRAO_DE_HTML.test(texto)) {
        throw erroDeValidacao(campo, 'Use só texto, sem HTML.');
      }

      return [campo, texto];
    }),
  );
  const horas = dados.inatividadeHoras;
  const { HORAS_MINIMO, HORAS_MAXIMO } = LIMITES_DOS_TEXTOS;

  if (horas !== null && (horas < HORAS_MINIMO || horas > HORAS_MAXIMO)) {
    throw erroDeValidacao('inatividadeHoras', `Use de ${HORAS_MINIMO} a ${HORAS_MAXIMO} horas.`);
  }

  if (limpos.inatividade && horas === null) {
    throw erroDeValidacao('inatividadeHoras', 'Informe depois de quantas horas encerrar.');
  }

  if (!limpos.inatividade && horas !== null) {
    throw erroDeValidacao('inatividade', 'Escreva a mensagem de encerramento.');
  }

  await gravarTextosAutomaticos(tenantId, {
    .../** @type {any} */ (limpos),
    inatividadeHoras: horas,
    usuarioId: dados.usuarioId,
  });

  // Boas-vindas e fora do horário chegam ao bot pelo contexto do negócio (C11).
  await invalidarContextoDoNegocio(tenantId);

  return obterTextosAutomaticos(tenantId);
}
