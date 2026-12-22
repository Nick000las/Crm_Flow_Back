/**
 * @file Roteamento automático da conversa (S3-C02, TRA-08, com o limite do S3-C03, EQP-04): a
 * conversa nova que o bot não atende e a que o bot passa para a equipe vão para o responsável do
 * cliente no CRM (a carteira), se ele está disponível e com vaga; senão, para o atendente
 * disponível da fila com menos conversas abertas; ninguém disponível, ficam na fila sem dono,
 * visíveis a todos. Só com o roteamento ligado pelo dono (desligado por padrão). Nunca tira a
 * conversa de quem já é dono, e a decisão roda sob a trava do tenant.
 * @layer service
 */
import { criarNotificacoes } from '#core/notificacoes/notificacoes.js';
import { obterApiPublica } from '#core/registry/modules.js';
import { featureAtiva } from '#core/tenant/feature-flags.js';
import { botEstaLigado } from '#modules/nucleo/atendimento/configuracao/services/bot.service.js';
import {
  lerFusoDoTenant,
  lerHorarioGravado,
} from '#modules/nucleo/atendimento/conhecimento/adapters/horario.repository.js';
import { montarHorario } from '#modules/nucleo/atendimento/conhecimento/contexto.service.js';
import { haHumanoDisponivel } from '#modules/nucleo/atendimento/conhecimento/horario.js';
import {
  ATENDIMENTO_FEATURES,
  DEPENDENCIAS_DO_CRM,
  MODULO_ATENDIMENTO,
  STATUS_DA_CONVERSA,
} from '#modules/nucleo/atendimento/constants.js';
import { modoObservacaoLigado } from '#modules/nucleo/atendimento/ferramentas/services/configuracao.service.js';
import { TIPOS_DE_EVENTO_DA_CONVERSA } from '#modules/nucleo/atendimento/inbox/atribuicao.constants.js';
import { TIPOS_DE_AVISO } from '#modules/nucleo/atendimento/inbox/tempo-real.publico.js';
import { avisarSemFalhar } from '#modules/nucleo/atendimento/services/avisar-conversa.service.js';
import { FUSO_HORARIO_PADRAO } from '#shared/constants/index.js';

import {
  atribuirSemDono,
  buscarConversaDoRoteamento,
  comTravaDoRoteamento,
  definirFilaDaConversa,
  lerCandidatos,
  lerConfigDoRoteamento,
  lerConversaParaRoteamento,
  lerFilaOuPadrao,
} from '../adapters/roteamento.repository.js';
import {
  IGNORADOS_DO_ROTEAMENTO,
  MOTIVOS_DO_ROTEAMENTO,
  NOTAS_DO_ROTEAMENTO,
  NOTIFICACAO_DO_ROTEAMENTO,
  ORIGENS_DO_ROTEAMENTO,
} from '../constants.js';
import { decidirDestino } from '../regras.js';

const PREFIXO_DO_LOG = '[atendimento]';

/**
 * @typedef {object} PedidoDeRoteamento
 * @property {string} tenantId
 * @property {string} conversaId
 * @property {string} origem  `ORIGENS_DO_ROTEAMENTO`
 * @property {() => Promise<boolean>} [deveAtribuir]  conferido só com o roteamento ligado; `false`
 *   só põe a conversa na fila (o bot atende). Sem ele, atribui.
 * @property {string[]} [excluir]  quem não pode receber desta vez (ex.: o S3-C05 reencaminhando)
 * @property {Date} [agora]
 *
 * @typedef {object} ResultadoDoRoteamento
 * @property {string} conversaId
 * @property {string} [ignorado]  `IGNORADOS_DO_ROTEAMENTO`: nada mudou
 * @property {string | null} [filaId]
 * @property {string | null} [responsavelId]  quem ficou com a conversa (`null`: na fila sem dono)
 * @property {string} [motivo]  `MOTIVOS_DO_ROTEAMENTO`
 */

/**
 * Dentro do horário de atendimento da empresa agora? Sem horário cadastrado: sempre (como o bot,
 * S1-G05). Fora dele todos contam como ausentes.
 *
 * @param {string} tenantId
 * @param {Date} [agora]
 * @returns {Promise<boolean>}
 */
export async function dentroDoHorarioDeAtendimento(tenantId, agora = new Date()) {
  const [gravado, fuso] = await Promise.all([
    lerHorarioGravado(tenantId),
    lerFusoDoTenant(tenantId),
  ]);
  const horario = montarHorario(gravado, fuso ?? FUSO_HORARIO_PADRAO, agora);

  return haHumanoDisponivel(horario, agora).disponivel;
}

/**
 * O dono ligou o roteamento? (S3-C05: só reencaminha com ele ligado.)
 *
 * @param {string} tenantId
 */
export async function roteamentoLigado(tenantId) {
  return (await lerConfigDoRoteamento(tenantId)).ativo === true;
}

/**
 * O responsável do cliente pela API pública do CRM (C3, `responsavelDaCarteira`). CRM fora do
 * registro, sem a função ou com erro: sem carteira (vai para a fila), com log só de ids.
 *
 * @param {string} tenantId
 * @param {string | null} pessoaId
 * @returns {Promise<string | null>}
 */
async function responsavelDaCarteira(tenantId, pessoaId) {
  if (!pessoaId) {
    return null;
  }

  try {
    const crm = obterApiPublica(DEPENDENCIAS_DO_CRM.MODULO);

    if (typeof crm?.responsavelDaCarteira !== 'function') {
      return null;
    }

    const carteira = await crm.responsavelDaCarteira(tenantId, pessoaId);

    return carteira?.usuarioId ?? null;
  } catch {
    console.warn(
      `${PREFIXO_DO_LOG} carteira não lida no roteamento: pessoa ${pessoaId} (tenant ${tenantId})`,
    );

    return null;
  }
}

/**
 * A nota do evento `roteamento` no histórico.
 *
 * @param {string} motivo
 * @param {string} nomeDaFila
 */
function notaDoEvento(motivo, nomeDaFila) {
  return motivo === MOTIVOS_DO_ROTEAMENTO.CARTEIRA
    ? NOTAS_DO_ROTEAMENTO[MOTIVOS_DO_ROTEAMENTO.CARTEIRA]
    : NOTAS_DO_ROTEAMENTO[MOTIVOS_DO_ROTEAMENTO.FILA](nomeDaFila);
}

/**
 * Avisa o inbox (C12) e o sino de quem recebeu. Depois do commit; nunca lança.
 *
 * @param {string} tenantId
 * @param {{ conversaId: string, usuarioId: string, motivo: string, eventoId: string }} atribuicao
 */
async function avisarAtribuicao(tenantId, { conversaId, usuarioId, motivo, eventoId }) {
  await avisarSemFalhar(tenantId, conversaId, TIPOS_DE_AVISO.ATRIBUICAO);

  try {
    await criarNotificacoes(tenantId, [
      {
        usuarioId,
        modulo: MODULO_ATENDIMENTO,
        tipo: NOTIFICACAO_DO_ROTEAMENTO.TIPO,
        titulo: NOTIFICACAO_DO_ROTEAMENTO.TITULO,
        corpo: NOTIFICACAO_DO_ROTEAMENTO.CORPO[motivo],
        dados: { conversaId },
        chaveDedup: `${NOTIFICACAO_DO_ROTEAMENTO.TIPO}:${eventoId}`,
      },
    ]);
  } catch {
    console.error(
      `${PREFIXO_DO_LOG} roteamento não notificado: conversa ${conversaId} (tenant ${tenantId})`,
    );
  }
}

/**
 * Roteia a conversa. Idempotente: com dono, resolvida ou já roteada, nada muda. A decisão (fila,
 * candidatos, carga) é lida e gravada sob a trava do tenant, então duas conversas ao mesmo tempo
 * não estouram o limite de ninguém. Erro de banco lança (use `rotearSemFalhar` nos fluxos que não
 * podem parar).
 *
 * @param {PedidoDeRoteamento} pedido
 * @returns {Promise<ResultadoDoRoteamento>}
 */
export async function rotearConversa({
  tenantId,
  conversaId,
  origem,
  deveAtribuir,
  excluir = [],
  agora = new Date(),
}) {
  const config = await lerConfigDoRoteamento(tenantId);

  if (!config.ativo) {
    return { conversaId, ignorado: IGNORADOS_DO_ROTEAMENTO.DESLIGADO };
  }

  const antes = await buscarConversaDoRoteamento(tenantId, conversaId);

  if (!antes) {
    return { conversaId, ignorado: IGNORADOS_DO_ROTEAMENTO.CONVERSA_INEXISTENTE };
  }

  if (antes.status === STATUS_DA_CONVERSA.RESOLVIDA) {
    return { conversaId, ignorado: IGNORADOS_DO_ROTEAMENTO.CONVERSA_RESOLVIDA };
  }

  const atribuir = !antes.responsavelId && (deveAtribuir ? await deveAtribuir() : true);
  const [dentroDoHorario, carteiraId] = atribuir
    ? await Promise.all([
        dentroDoHorarioDeAtendimento(tenantId, agora),
        responsavelDaCarteira(tenantId, antes.pessoaId),
      ])
    : [false, null];

  const resultado = await comTravaDoRoteamento(tenantId, async (tx) => {
    const conversa = await lerConversaParaRoteamento(tx, tenantId, conversaId);

    if (!conversa || conversa.status === STATUS_DA_CONVERSA.RESOLVIDA) {
      return { conversaId, ignorado: IGNORADOS_DO_ROTEAMENTO.CONVERSA_RESOLVIDA };
    }

    const fila = await lerFilaOuPadrao(
      tx,
      tenantId,
      conversa.filaId ?? conversa.filaDoCanalId ?? null,
    );

    if (fila && !conversa.filaId) {
      await definirFilaDaConversa(tx, tenantId, { conversaId, filaId: fila.id });
    }

    if (conversa.responsavelId) {
      return { conversaId, ignorado: IGNORADOS_DO_ROTEAMENTO.JA_TEM_DONO };
    }

    if (!atribuir) {
      return { conversaId, ignorado: IGNORADOS_DO_ROTEAMENTO.BOT_ATENDE, filaId: fila?.id ?? null };
    }

    const candidatos = (
      await lerCandidatos(tx, tenantId, { filaId: fila?.id ?? null, carteiraId })
    ).filter((candidato) => !excluir.includes(candidato.usuarioId));
    const destino = decidirDestino({
      carteiraId,
      candidatos,
      dentroDoHorario,
      limitePadrao: config.limitePadrao,
    });

    if (!destino.usuarioId) {
      return { conversaId, filaId: fila?.id ?? null, responsavelId: null, motivo: destino.motivo };
    }

    const { gravou, eventoId } = await atribuirSemDono(tx, tenantId, {
      conversaId,
      usuarioId: destino.usuarioId,
      tipo: TIPOS_DE_EVENTO_DA_CONVERSA.ROTEAMENTO,
      nota: notaDoEvento(destino.motivo, fila?.nome ?? ''),
    });

    return gravou
      ? {
          conversaId,
          filaId: fila?.id ?? null,
          responsavelId: destino.usuarioId,
          motivo: destino.motivo,
          eventoId,
        }
      : { conversaId, ignorado: IGNORADOS_DO_ROTEAMENTO.JA_TEM_DONO };
  });

  const { eventoId, ...semEvento } = /** @type {ResultadoDoRoteamento & { eventoId?: string }} */ (
    resultado
  );

  if (eventoId && semEvento.responsavelId && semEvento.motivo) {
    console.info(
      `${PREFIXO_DO_LOG} roteamento (${origem}): conversa ${conversaId} (tenant ${tenantId}) para ${semEvento.responsavelId} por ${semEvento.motivo}`,
    );

    await avisarAtribuicao(tenantId, {
      conversaId,
      usuarioId: semEvento.responsavelId,
      motivo: semEvento.motivo,
      eventoId,
    });
  }

  return semEvento;
}

/**
 * `rotearConversa` para os fluxos que não podem parar (entrada, transbordo): erro vira log só com
 * ids e `null`. A conversa continua sem dono e visível a todos, como antes do roteamento.
 *
 * @param {PedidoDeRoteamento} pedido
 * @returns {Promise<ResultadoDoRoteamento | null>}
 */
export async function rotearSemFalhar(pedido) {
  try {
    return await rotearConversa(pedido);
  } catch {
    console.error(
      `${PREFIXO_DO_LOG} roteamento não feito: conversa ${pedido.conversaId} (tenant ${pedido.tenantId}): ${pedido.origem}`,
    );

    return null;
  }
}

/**
 * O bot vai responder esta conversa nova? Flag `atendimento.ia`, chave geral e do canal ligadas
 * e fora do modo observação. Erro na leitura: não (uma pessoa recebe, o lado seguro).
 *
 * @param {string} tenantId
 * @param {string} canalId
 */
async function botAtendeAConversa(tenantId, canalId) {
  try {
    return (
      (await featureAtiva(tenantId, ATENDIMENTO_FEATURES.IA)) === true &&
      (await botEstaLigado(tenantId, canalId)) === true &&
      (await modoObservacaoLigado(tenantId)) !== true
    );
  } catch {
    return false;
  }
}

/**
 * A conversa que acabou de nascer na entrada: entra na fila (a do canal ou a padrão) e, se o bot
 * não vai atendê-la, já vai para uma pessoa. Com o bot atendendo, a pessoa entra no transbordo.
 * Nunca lança.
 *
 * @param {{ tenantId: string, conversaId: string, canalId: string, agora?: Date }} conversa
 */
export function rotearConversaNova({ tenantId, conversaId, canalId, agora }) {
  return rotearSemFalhar({
    tenantId,
    conversaId,
    origem: ORIGENS_DO_ROTEAMENTO.CONVERSA_NOVA,
    deveAtribuir: async () => !(await botAtendeAConversa(tenantId, canalId)),
    agora,
  });
}

/**
 * A conversa que o bot acabou de passar para a equipe (transbordo, ferramenta
 * `transferir_para_equipe` ou etapa que para o bot). Nunca lança.
 *
 * @param {{ tenantId: string, conversaId: string, agora?: Date }} conversa
 */
export function rotearAposTransbordo({ tenantId, conversaId, agora }) {
  return rotearSemFalhar({
    tenantId,
    conversaId,
    origem: ORIGENS_DO_ROTEAMENTO.TRANSBORDO,
    agora,
  });
}
