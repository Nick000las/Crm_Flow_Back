/**
 * @file Perguntas sem resposta (S2-C06, BC-07, MET-11): registra, por rodada do bot, a pergunta que
 * a base de conhecimento não cobriu, agrupa por semelhança, lista ao DONO e guarda a decisão dele
 * (ignorar, já respondido, reabrir). Nunca guarda pessoa, telefone, conversa nem texto sem
 * máscara. Quem registra nunca derruba a rodada do bot.
 */
import { Buffer } from 'node:buffer';

import { erroNaoEncontrado } from '#core/errors/app-error.js';
import { listarTenantsDoModulo } from '#core/tenant/module-access.js';
import { ESTADOS_DO_DOCUMENTO } from '#modules/nucleo/atendimento/conhecimento/documentos/constants.js';
import { enviarDocumento } from '#modules/nucleo/atendimento/conhecimento/documentos/services/documentos.service.js';
import { MODULO_ATENDIMENTO } from '#modules/nucleo/atendimento/constants.js';

import {
  apagarVencidas,
  aparaOcorrencias,
  comTransacaoDasLacunas,
  contarPorSituacao,
  decidirGrupo,
  existeGrupo,
  gruposParaComparar,
  inserirGrupo,
  inserirOcorrencia,
  ocorrenciaJaRegistrada,
  selecionarLacunas,
  somarNoGrupo,
  travarLacunasDoTenant,
} from '../adapters/lacunas.repository.js';
import { grupoMaisParecido } from '../agrupamento.js';
import {
  JANELAS_EM_DIAS,
  LIMITES_DAS_LACUNAS,
  MENSAGEM_NAO_ENCONTRADA,
  MOTIVOS_DE_NAO_REGISTRAR as NAO,
  MS_POR_DIA,
  PREFIXO_DO_LOG,
  SITUACOES_DA_LACUNA as SITUACOES,
} from '../constants.js';
import { decidirLacuna } from '../detectar.js';

/**
 * Registra a rodada como pergunta sem resposta, se for o caso. Idempotente por rodada.
 *
 * @param {string} tenantId
 * @param {{ rodadaId: string | null | undefined, texto: unknown, decisao?: string | null,
 *   motivo?: string | null, fontes?: any, semConteudo?: boolean, agora?: Date }} rodada
 * @returns {Promise<{ registrada: boolean, motivo?: string, lacunaId?: string }>}
 */
export async function registrarLacuna(tenantId, rodada) {
  const { rodadaId, agora = new Date() } = rodada;

  if (!rodadaId) {
    return { registrada: false, motivo: NAO.SEM_RODADA };
  }

  const decidida = decidirLacuna(rodada);

  if (!decidida.registrar) {
    return { registrada: false, motivo: decidida.motivo };
  }

  const { sinal, pergunta, termos } = decidida;

  return comTransacaoDasLacunas(tenantId, async (tx) => {
    await travarLacunasDoTenant(tx, tenantId);

    if (await ocorrenciaJaRegistrada(tx, tenantId, rodadaId)) {
      return { registrada: false, motivo: NAO.JA_REGISTRADA };
    }

    const grupos = await gruposParaComparar(tx, tenantId);
    const parecido = grupoMaisParecido(termos, grupos);

    if (parecido?.situacao === SITUACOES.IGNORADA) {
      return { registrada: false, motivo: NAO.IGNORADA };
    }

    if (!parecido && grupos.length >= LIMITES_DAS_LACUNAS.GRUPOS_POR_TENANT) {
      return { registrada: false, motivo: NAO.LIMITE_DE_GRUPOS };
    }

    let lacunaId;

    if (parecido) {
      await somarNoGrupo(tx, tenantId, parecido.id, agora);
      lacunaId = parecido.id;
    } else {
      lacunaId = await inserirGrupo(tx, tenantId, { pergunta, termos, agora });
    }

    await inserirOcorrencia(tx, tenantId, { lacunaId, rodadaId, sinal, agora });
    await aparaOcorrencias(tx, tenantId, lacunaId, LIMITES_DAS_LACUNAS.OCORRENCIAS_POR_GRUPO);

    return { registrada: true, lacunaId };
  });
}

/**
 * O que o orquestrador chama: nunca rejeita (a rodada do bot não pode cair por causa disto).
 *
 * @param {string} tenantId
 * @param {Parameters<typeof registrarLacuna>[1]} rodada
 */
export async function registrarLacunaSemFalhar(tenantId, rodada) {
  try {
    return await registrarLacuna(tenantId, rodada);
  } catch (erro) {
    const { name, code } = /** @type {{ name?: string, code?: string }} */ (erro ?? {});

    console.warn(
      `${PREFIXO_DO_LOG} lacuna não registrada: rodada ${rodada.rodadaId} (tenant ${tenantId}): ${[name, code].filter(Boolean).join('/') || 'erro'}`,
    );

    return { registrada: false, motivo: 'erro' };
  }
}

/**
 * A lista ordenada do dono e o resumo por situação.
 *
 * @param {string} tenantId
 * @param {{ situacao?: string, agora?: Date }} [filtro]
 */
export function listarLacunas(tenantId, { situacao = SITUACOES.ABERTA, agora = new Date() } = {}) {
  return comTransacaoDasLacunas(tenantId, async (tx) => {
    const [linhas, contagens] = await Promise.all([
      selecionarLacunas(tx, tenantId, {
        situacao,
        agora,
        limite: LIMITES_DAS_LACUNAS.LISTA,
        diasCurtos: JANELAS_EM_DIAS.CURTA,
        diasLongos: JANELAS_EM_DIAS.LONGA,
      }),
      contarPorSituacao(tx, tenantId),
    ]);
    const quantos = (/** @type {string} */ chave) =>
      contagens.find((linha) => linha.situacao === chave)?.quantos ?? 0;

    return {
      itens: linhas.map((linha) => ({
        id: linha.id,
        pergunta: linha.pergunta,
        total: linha.total,
        situacao: linha.situacao,
        primeiraVez: linha.primeiraEm,
        ultimaVez: linha.ultimaEm,
        nosUltimosSeteDias: linha.nosSeteDias,
        nosUltimosTrintaDias: linha.nosTrintaDias,
        reaberta: linha.reabertaEm !== null,
      })),
      resumo: {
        abertas: quantos(SITUACOES.ABERTA),
        ignoradas: quantos(SITUACOES.IGNORADA),
        resolvidas: quantos(SITUACOES.RESOLVIDA),
      },
      retencaoDias: LIMITES_DAS_LACUNAS.RETENCAO_DIAS,
    };
  });
}

/**
 * Ignorar, marcar como já respondido ou reabrir. Só o DONO chega aqui (rota).
 *
 * @param {string} tenantId
 * @param {string} id
 * @param {{ situacao: string, usuarioId?: string | null, agora?: Date }} decisao
 */
export function decidirLacunaDoDono(
  tenantId,
  id,
  { situacao, usuarioId = null, agora = new Date() },
) {
  return comTransacaoDasLacunas(tenantId, async (tx) => {
    if (!(await decidirGrupo(tx, tenantId, id, { situacao, usuarioId, agora }))) {
      throw erroNaoEncontrado(MENSAGEM_NAO_ENCONTRADA);
    }

    return { id, situacao };
  });
}

/**
 * S3-F08: a resposta da pergunta vira um documento TXT da base (mesmo caminho do envio) e a
 * pergunta é marcada como respondida. Falha no documento (recusado, duplicado ou sem fila para
 * processar) deixa a pergunta aberta.
 *
 * @param {string} tenantId
 * @param {string} id
 * @param {{ titulo: string, texto: string, validoAte?: string | null,
 *   usuarioId?: string | null }} conteudo
 */
export async function criarDocumentoDaLacuna(
  tenantId,
  id,
  { titulo, texto, validoAte = null, usuarioId = null },
) {
  if (!(await comTransacaoDasLacunas(tenantId, (tx) => existeGrupo(tx, tenantId, id)))) {
    throw erroNaoEncontrado(MENSAGEM_NAO_ENCONTRADA);
  }

  const documento = await enviarDocumento({
    tenantId,
    usuarioId,
    arquivo: { buffer: Buffer.from(`${titulo}\n\n${texto}\n`, 'utf8'), nome: `${titulo}.txt` },
    validoAte,
  });

  if (documento.estado === ESTADOS_DO_DOCUMENTO.ERRO) {
    return { documento, lacuna: { id, situacao: SITUACOES.ABERTA } };
  }

  const lacuna = await decidirLacunaDoDono(tenantId, id, {
    situacao: SITUACOES.RESOLVIDA,
    usuarioId,
  });

  return { documento, lacuna };
}

/**
 * Retenção (job do worker de atendimento): apaga o que não teve nova ocorrência em
 * `RETENCAO_DIAS` dias. Um tenant com falha não impede os outros.
 *
 * @param {{ agora?: Date, tenantIds?: string[] }} [opcoes]  `tenantIds`: só estes (testes)
 * @returns {Promise<{ tenants: number, grupos: number, ocorrencias: number, falhas: number }>}
 */
export async function aplicarRetencaoDasLacunas({ agora = new Date(), tenantIds } = {}) {
  const tenants = tenantIds ?? (await listarTenantsDoModulo(MODULO_ATENDIMENTO));
  const corte = new Date(agora.getTime() - LIMITES_DAS_LACUNAS.RETENCAO_DIAS * MS_POR_DIA);
  const relatorio = { tenants: tenants.length, grupos: 0, ocorrencias: 0, falhas: 0 };

  for (const tenantId of tenants) {
    try {
      const apagadas = await comTransacaoDasLacunas(tenantId, (tx) =>
        apagarVencidas(tx, tenantId, corte),
      );

      relatorio.grupos += apagadas.grupos;
      relatorio.ocorrencias += apagadas.ocorrencias;
    } catch {
      relatorio.falhas += 1;
    }
  }

  return relatorio;
}
