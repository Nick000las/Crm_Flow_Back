/**
 * @file Orquestra a anonimização de titulares entre módulos registrados e registra pendências.
 */
import { criarNotificacoes, donosAtivosDoTenant } from '#core/notificacoes/notificacoes.js';
import { anonimizadoresDeTitular } from '#core/registry/modules.js';

import {
  concluirPendencia,
  condicaoSemPendencia,
  inserirPendencias,
  listarPendentesDoTenant,
  listarVencidas,
  registrarFalhaDaPendencia,
  reservarPendencia,
} from './anonimizacao.repository.js';
import {
  ANONIMIZACAO_PENDENTE,
  AVISO_DE_ANONIMIZACAO_PENDENTE,
  ERRO_MODULO_SEM_GANCHO,
  ERRO_RESPOSTA_INVALIDA,
} from './constants.js';
import { codigoDoErro, contagensDoGancho, deveAvisar, esperaDepoisDaFalha } from './regras.js';

/**
 * Anonimização do titular em todos os módulos (C4, docs/bot/contratos.md).
 *
 * - O CRM anonimiza a pessoa e, na MESMA transação, chama
 *   `registrarPendencias`: uma pendência por pessoa (a da cadeia mesclada
 *   inteira) e por módulo com o gancho `anonimizarTitular`. É o "evento"
 *   `titular.anonimizado` do C4: some junto se a anonimização for desfeita.
 * - O job (`processarPendencias`, worker do CRM, a cada minuto) chama o
 *   gancho de cada pendência vencida. Sucesso conclui e grava uma linha no
 *   `audit_log` com as contagens, uma vez só. Falha: espera crescente (1, 5,
 *   15, 60 e 240 min); na 5ª, os DONOs ativos recebem um aviso (uma vez por
 *   pendência), e daí em diante uma tentativa a cada 6 h, até dar certo.
 * - O gancho roda mesmo com o módulo desligado no tenant: dado antigo também
 *   é dado pessoal.
 * - Só ids, contagens e códigos em pendência, auditoria, aviso e log.
 *
 * @typedef {import('./anonimizacao.repository.js').Transacao} Transacao
 * @typedef {import('./anonimizacao.repository.js').PendenciaReservada} PendenciaReservada
 * @typedef {{ tentadas: number, concluidas: number, avisos: number, falhas: { tenantId: string, erro: string }[] }} RelatorioDaRodada
 */

/**
 * Grava, na transação recebida, uma pendência por pessoa × módulo com o
 * gancho. Repetir não duplica (`ON CONFLICT DO NOTHING`). Exige os módulos
 * registrados no processo (`registrarModulos`): sem eles, lança, e a
 * anonimização do CRM é desfeita junto — melhor que anonimizar pela metade
 * em silêncio.
 *
 * @param {Transacao} tx  a transação de quem anonimizou, já no tenant
 * @param {{ tenantId: string, pessoaIds: string[] }} titular
 * @returns {Promise<number>} quantas pendências entraram agora
 */
export async function registrarPendencias(tx, { tenantId, pessoaIds }) {
  const modulos = anonimizadoresDeTitular().map(({ chave }) => chave);
  const pessoas = [...new Set(pessoaIds)];

  if (modulos.length === 0 || pessoas.length === 0) {
    return 0;
  }

  return inserirPendencias(tx, { tenantId, pessoaIds: pessoas, modulos });
}

/**
 * Uma rodada do job: pega até `lote` pendências vencidas de todos os tenants
 * e chama o gancho de cada uma, uma por vez. Duas instâncias ao mesmo tempo
 * não pegam a mesma pendência (reserva atômica, `reservarPendencia`).
 *
 * @param {{ agora?: Date, lote?: number, tenantIds?: string[] }} [opcoes]  `agora`
 *   injetável em teste (sem ele, o relógio do banco); `tenantIds` restringe a
 *   rodada a esses tenants (teste e operação), sem ele, todos
 * @returns {Promise<RelatorioDaRodada>}
 */
export async function processarPendencias({
  agora,
  lote = ANONIMIZACAO_PENDENTE.LOTE_PADRAO,
  tenantIds,
} = {}) {
  /** @type {RelatorioDaRodada} */
  const relatorio = { tentadas: 0, concluidas: 0, avisos: 0, falhas: [] };
  const ganchos = new Map(
    anonimizadoresDeTitular().map(({ chave, anonimizar }) => [chave, anonimizar]),
  );
  const vencidas = await listarVencidas({ agora, lote, tenantIds });

  for (const { id, tenantId } of vencidas) {
    const pendencia = await reservarPendencia(tenantId, id, {
      agora,
      reservaSegundos: ANONIMIZACAO_PENDENTE.RESERVA_SEGUNDOS,
    });

    if (!pendencia) {
      continue;
    }

    relatorio.tentadas += 1;

    try {
      const afetados = await chamarGancho(ganchos.get(pendencia.modulo), tenantId, pendencia);
      const concluiu = await concluirPendencia(tenantId, { ...pendencia, afetados, agora });

      if (concluiu) {
        relatorio.concluidas += 1;
      }
    } catch (erro) {
      const codigo = codigoDoErro(erro);

      relatorio.falhas.push({ tenantId, erro: `${pendencia.modulo}/${codigo}` });

      const avisou = await registrarFalha(tenantId, pendencia, codigo, agora);

      if (avisou) {
        relatorio.avisos += 1;
      }
    }
  }

  return relatorio;
}

/**
 * @param {import('#core/types/module.js').AnonimizarTitular | undefined} gancho
 * @param {string} tenantId
 * @param {PendenciaReservada} pendencia
 * @returns {Promise<Record<string, number>>}
 */
async function chamarGancho(gancho, tenantId, pendencia) {
  if (!gancho) {
    throw Object.assign(new Error(ERRO_MODULO_SEM_GANCHO), { code: ERRO_MODULO_SEM_GANCHO });
  }

  const resposta = await gancho({ tenantId, pessoaId: pendencia.pessoaId });
  const afetados = contagensDoGancho(resposta);

  if (!afetados) {
    throw Object.assign(new Error(ERRO_RESPOSTA_INVALIDA), { code: ERRO_RESPOSTA_INVALIDA });
  }

  return afetados;
}

/**
 * Grava a falha e, na que alcança o limite, avisa os DONOs ativos (uma vez
 * por pendência). O aviso é best-effort: falhar nele não perde a falha.
 *
 * @param {string} tenantId
 * @param {PendenciaReservada} pendencia
 * @param {string} codigo
 * @param {Date | undefined} agora
 * @returns {Promise<boolean>} se avisou agora
 */
async function registrarFalha(tenantId, pendencia, codigo, agora) {
  const tentativas = pendencia.tentativas + 1;
  const avisar = deveAvisar(tentativas, pendencia.avisada);

  console.warn(
    `[anonimizacao] pendência ${pendencia.id} (tenant ${tenantId}, módulo ${pendencia.modulo}) falhou (${codigo}), tentativa ${tentativas}`,
  );

  const { avisarAgora } = await registrarFalhaDaPendencia(tenantId, {
    id: pendencia.id,
    tentativas,
    ultimoErro: codigo,
    esperaSegundos: esperaDepoisDaFalha(tentativas),
    avisar,
    agora,
  });

  if (!avisarAgora) {
    return false;
  }

  try {
    await avisarDonos(tenantId, pendencia.id);

    return true;
  } catch (erro) {
    console.error(
      `[anonimizacao] aviso da pendência ${pendencia.id} (tenant ${tenantId}) falhou (${codigoDoErro(erro)})`,
    );

    return false;
  }
}

/**
 * @param {string} tenantId
 * @param {string} pendenciaId
 */
async function avisarDonos(tenantId, pendenciaId) {
  const donos = await donosAtivosDoTenant(tenantId);
  const { MODULO, TIPO, TITULO, CORPO } = AVISO_DE_ANONIMIZACAO_PENDENTE;

  await criarNotificacoes(
    tenantId,
    donos.map((usuarioId) => ({
      usuarioId,
      modulo: MODULO,
      tipo: TIPO,
      titulo: TITULO,
      corpo: CORPO,
      dados: { pendenciaId },
      chaveDedup: `${TIPO}:${pendenciaId}`,
    })),
  );
}

/**
 * Condição SQL para o módulo dono da pessoa: ela não tem anonimização
 * pendente em nenhum módulo (`concluida_em` nula). A purga da lixeira do CRM
 * pula quem ainda tem, e purga numa rodada seguinte.
 *
 * @param {string} tenantId
 * @param {import('@prisma/client').Prisma.Sql} colunaDaPessoa  ex.: Prisma.sql`id`
 */
export function semAnonimizacaoPendente(tenantId, colunaDaPessoa) {
  return condicaoSemPendencia(tenantId, colunaDaPessoa);
}

/**
 * `GET /anonimizacoes/pendentes`: as pendências não concluídas do tenant.
 * Só ids, módulo, contagem e o código do último erro.
 *
 * @param {string} tenantId
 */
export function listarPendencias(tenantId) {
  return listarPendentesDoTenant(tenantId);
}
