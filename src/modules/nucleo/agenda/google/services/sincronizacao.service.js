/**
 * @file SERVICE: a sincronização de ESCRITA das reservas com o Google Calendar (S2-B04, D-S2-4
 * b). A Matiz é a fonte da verdade: cada mudança da reserva (evento do C1) marca a linha do
 * outbox como `pendente`, e o worker reconcilia o Google com o estado ATUAL da reserva: só a
 * CONFIRMADA vira evento (id derivado da reserva: idempotente); cancelada ou pendente remove.
 * Falha do Google nunca toca a reserva: espera crescente, depois `falhou` até reprocessar.
 */
import { buscarReserva } from '#modules/nucleo/agenda/adapters/agenda-reservas.repository.js';
import { buscarServico } from '#modules/nucleo/agenda/adapters/agenda-servicos.repository.js';
import { ESTADOS_DA_RESERVA } from '#modules/nucleo/agenda/constants.js';

import {
  buscarConexao,
  buscarSincronizacao,
  buscarVinculoDoRecurso,
  gravarResultadoDaSincronizacao,
  marcarSincronizacaoPendente,
  reservarSincronizacoesPendentes,
  tenantsComSincronizacaoPendente,
} from '../adapters/google.repository.js';
import {
  DESCRICAO_DO_EVENTO,
  ESPERA_DA_SINCRONIZACAO,
  ESTADOS_DA_CONEXAO,
  ESTADOS_DA_SINCRONIZACAO,
  PREFIXO_DO_EVENTO,
  TIPOS_DE_ERRO_DO_GOOGLE,
  TITULO_DO_EVENTO,
} from '../constants.js';
import {
  codigoDoErroDoGoogle,
  ErroDoGoogle,
  jaExisteNoGoogle,
  naoEncontradoNoGoogle,
  tokenInvalido,
} from '../erro-do-google.js';
import { configuracaoDoGoogle, obterProvedorDoGoogle } from '../provedor.js';
import { comTokenDeAcesso } from './acesso.service.js';

/** Quanto a rodada segura as linhas que pegou (outra instância não as pega enquanto isso). */
const POSSE_DA_RODADA_MS = 120_000;
const DOIS = 2;

/**
 * @typedef {{ conexaoId: string | null, calendarioId: string, eventoId: string }} OndeEsta
 * @typedef {{ conexaoId: string, calendarioId: string }} OndeDeveEstar
 */

/**
 * O id do evento no Google: `reserva` + o id sem hífens (base32hex, 39 caracteres).
 *
 * @param {string} reservaId
 */
export const idDoEvento = (reservaId) =>
  `${PREFIXO_DO_EVENTO}${reservaId.replaceAll('-', '').toLowerCase()}`;

/**
 * Espera antes da tentativa `n` (1, 2, ...): `BASE * 2^(n-1)`, até o teto.
 *
 * @param {number} tentativa
 */
export function esperaDaTentativa(tentativa) {
  const espera = ESPERA_DA_SINCRONIZACAO.BASE_MS * DOIS ** Math.max(0, tentativa - 1);

  return Math.min(espera, ESPERA_DA_SINCRONIZACAO.TETO_MS);
}

/**
 * Onde o evento DEVE estar: só a reserva confirmada com o recurso vinculado a uma conexão ativa.
 * Vínculo com a conexão em `reautorizar` não tem destino possível agora (`bloqueado`).
 *
 * @param {{ estado: string }} reserva
 * @param {{ conexao_id: string, calendario_id: string, conexao_estado: string } | undefined} vinculo
 * @returns {{ destino: OndeDeveEstar | null, bloqueado: boolean }}
 */
export function destinoDaReserva(reserva, vinculo) {
  if (reserva.estado !== ESTADOS_DA_RESERVA.CONFIRMADA || !vinculo) {
    return { destino: null, bloqueado: false };
  }

  if (vinculo.conexao_estado !== ESTADOS_DA_CONEXAO.CONECTADA) {
    return { destino: null, bloqueado: true };
  }

  return {
    destino: { conexaoId: vinculo.conexao_id, calendarioId: vinculo.calendario_id },
    bloqueado: false,
  };
}

/**
 * Marca a reserva para sincronizar, se houver algo a fazer no Google (recurso vinculado, ou um
 * evento já criado que precisa mudar ou sair). É o handler do consumidor `agenda_google` do C1.
 *
 * @param {string} tenantId
 * @param {string} reservaId
 * @param {{ agora?: Date }} [opcoes]
 * @returns {Promise<boolean>} se marcou
 */
export async function marcarReservaParaSincronizar(tenantId, reservaId, opcoes = {}) {
  if (!configuracaoDoGoogle()) {
    return false;
  }

  const reserva = await buscarReserva(tenantId, reservaId);

  if (!reserva) {
    return false;
  }

  const [vinculo, existente] = await Promise.all([
    buscarVinculoDoRecurso(tenantId, reserva.recurso_id),
    buscarSincronizacao(tenantId, reservaId),
  ]);

  if (!vinculo && !existente?.evento_externo_id) {
    return false;
  }

  await marcarSincronizacaoPendente(tenantId, reservaId, opcoes.agora ?? new Date());

  return true;
}

/**
 * Handler do C1 (`agenda.reserva_*`): a reserva do evento, marcada para sincronizar.
 *
 * @param {import('#core/types/module.js').EventoCRM} evento
 * @param {{ tenantId: string }} ctx
 */
export async function tratarEventoDaAgenda(evento, { tenantId }) {
  await marcarReservaParaSincronizar(tenantId, evento.entidade.id);
}

/**
 * Roda uma chamada ao Google com a conexão indicada.
 *
 * @template T
 * @param {string} tenantId
 * @param {string} conexaoId
 * @param {(accessToken: string) => Promise<T>} chamada
 */
async function comConexao(tenantId, conexaoId, chamada) {
  const conexao = await buscarConexao(tenantId, conexaoId);

  if (!conexao) {
    throw new ErroDoGoogle(TIPOS_DE_ERRO_DO_GOOGLE.TOKEN_INVALIDO, { codigo: 'sem_conexao' });
  }

  return comTokenDeAcesso(tenantId, conexao, chamada);
}

/**
 * O evento da reserva para o Google: título e descrição fixos (nada do cliente) e o horário.
 *
 * @param {string} tenantId
 * @param {import('#modules/nucleo/agenda/adapters/agenda-reservas.repository.js').ReservaRow} reserva
 */
async function eventoDaReserva(tenantId, reserva) {
  const servico = reserva.servico_id ? await buscarServico(tenantId, reserva.servico_id) : null;

  return {
    id: idDoEvento(reserva.id),
    titulo: servico ? `${TITULO_DO_EVENTO}: ${servico.nome}` : TITULO_DO_EVENTO,
    descricao: DESCRICAO_DO_EVENTO,
    inicio: new Date(reserva.inicio).toISOString(),
    fim: new Date(reserva.fim).toISOString(),
  };
}

/**
 * Remove o evento de onde está. Já sumido no Google conta como removido. Sem conexão (o usuário
 * desconectou): não há como remover; o evento fica lá e a linha segue.
 *
 * @param {string} tenantId
 * @param {OndeEsta} atual
 */
async function removerDeOndeEsta(tenantId, atual) {
  if (!atual.conexaoId) {
    return;
  }

  try {
    await comConexao(tenantId, atual.conexaoId, (accessToken) =>
      obterProvedorDoGoogle().removerEvento({
        accessToken,
        calendarioId: atual.calendarioId,
        eventoId: atual.eventoId,
      }),
    );
  } catch (erro) {
    if (!naoEncontradoNoGoogle(erro)) {
      throw erro;
    }
  }
}

/**
 * Cria (ou, se já existe ou já estava lá, atualiza) o evento no destino.
 *
 * @param {string} tenantId
 * @param {OndeDeveEstar} destino
 * @param {Awaited<ReturnType<typeof eventoDaReserva>>} evento
 * @param {boolean} jaEstavaLa
 * @returns {Promise<string>} o id do evento
 */
async function gravarNoDestino(tenantId, destino, evento, jaEstavaLa) {
  return comConexao(tenantId, destino.conexaoId, async (accessToken) => {
    const provedor = obterProvedorDoGoogle();
    const pedido = { accessToken, calendarioId: destino.calendarioId };
    const atualizar = () => provedor.atualizarEvento({ ...pedido, eventoId: evento.id, evento });
    const criar = () => provedor.criarEvento({ ...pedido, evento });

    try {
      return (await (jaEstavaLa ? atualizar() : criar())).eventoId;
    } catch (erro) {
      // Criar o que já existe (retry depois de uma resposta perdida): atualiza.
      if (jaExisteNoGoogle(erro)) {
        return (await atualizar()).eventoId;
      }

      // Atualizar o que sumiu do Google (alguém apagou lá): cria de novo.
      if (jaEstavaLa && naoEncontradoNoGoogle(erro)) {
        return (await criar()).eventoId;
      }

      throw erro;
    }
  });
}

/**
 * Uma tentativa de sincronizar a linha. Nunca lança: grava o resultado (sincronizada, pendente
 * com espera crescente ou falhou) e o devolve.
 *
 * @param {string} tenantId
 * @param {import('../adapters/google.repository.js').SincronizacaoRow} linha
 * @param {{ agora?: Date }} [opcoes]
 * @returns {Promise<{ estado: string, codigo: string | null }>}
 */
export async function sincronizarReserva(tenantId, linha, opcoes = {}) {
  const agora = opcoes.agora ?? new Date();
  /** @type {OndeEsta | null} */
  let atual = linha.evento_externo_id
    ? {
        conexaoId: linha.conexao_id,
        calendarioId: /** @type {string} */ (linha.calendario_id),
        eventoId: linha.evento_externo_id,
      }
    : null;

  const resultado = (estado, codigo, extra = {}) =>
    gravarResultadoDaSincronizacao(tenantId, linha.id, {
      estado,
      tentativas: 0,
      proximaTentativaEm: agora,
      ultimoErroCodigo: codigo,
      conexaoId: atual?.conexaoId ?? null,
      calendarioId: atual?.calendarioId ?? null,
      eventoExternoId: atual?.eventoId ?? null,
      sincronizadaEm: null,
      ...extra,
    }).then(() => ({ estado, codigo }));

  try {
    const reserva = await buscarReserva(tenantId, linha.reserva_id);

    if (!reserva) {
      return await resultado(ESTADOS_DA_SINCRONIZACAO.SINCRONIZADA, null);
    }

    const vinculo = await buscarVinculoDoRecurso(tenantId, reserva.recurso_id);
    const { destino, bloqueado } = destinoDaReserva(reserva, vinculo);
    const mesmoLugar =
      atual !== null &&
      destino !== null &&
      atual.conexaoId === destino.conexaoId &&
      atual.calendarioId === destino.calendarioId;

    if (bloqueado) {
      return await resultado(
        ESTADOS_DA_SINCRONIZACAO.FALHOU,
        TIPOS_DE_ERRO_DO_GOOGLE.TOKEN_INVALIDO,
      );
    }

    if (atual && !mesmoLugar) {
      await removerDeOndeEsta(tenantId, atual);
      atual = null;
    }

    if (destino) {
      const eventoId = await gravarNoDestino(
        tenantId,
        destino,
        await eventoDaReserva(tenantId, reserva),
        mesmoLugar,
      );

      atual = { conexaoId: destino.conexaoId, calendarioId: destino.calendarioId, eventoId };
    }

    return await resultado(ESTADOS_DA_SINCRONIZACAO.SINCRONIZADA, null, { sincronizadaEm: agora });
  } catch (erro) {
    const tentativas = linha.tentativas + 1;
    const desiste =
      tokenInvalido(erro) ||
      !(erro instanceof ErroDoGoogle) ||
      erro.tipo !== TIPOS_DE_ERRO_DO_GOOGLE.TRANSITORIO ||
      tentativas >= ESPERA_DA_SINCRONIZACAO.MAXIMO_DE_TENTATIVAS;

    return resultado(
      desiste ? ESTADOS_DA_SINCRONIZACAO.FALHOU : ESTADOS_DA_SINCRONIZACAO.PENDENTE,
      codigoDoErroDoGoogle(erro),
      {
        tentativas,
        proximaTentativaEm: new Date(agora.getTime() + esperaDaTentativa(tentativas)),
      },
    );
  }
}

/**
 * Uma rodada do worker: as pendentes vencidas de cada tenant, um lote por tenant.
 *
 * @param {{ agora?: Date, limite?: number }} [opcoes]
 * @returns {Promise<{ tenants: number, sincronizadas: number, pendentes: number,
 *   falhas: number }>}
 */
export async function processarSincronizacoes(opcoes = {}) {
  const relatorio = { tenants: 0, sincronizadas: 0, pendentes: 0, falhas: 0 };

  if (!configuracaoDoGoogle()) {
    return relatorio;
  }

  const agora = opcoes.agora ?? new Date();
  const limite = opcoes.limite ?? ESPERA_DA_SINCRONIZACAO.LOTE;

  for (const tenantId of await tenantsComSincronizacaoPendente(agora)) {
    relatorio.tenants += 1;

    const linhas = await reservarSincronizacoesPendentes(tenantId, {
      agora,
      posseAte: new Date(agora.getTime() + POSSE_DA_RODADA_MS),
      limite,
    });

    for (const linha of linhas) {
      const { estado } = await sincronizarReserva(tenantId, linha, { agora });

      if (estado === ESTADOS_DA_SINCRONIZACAO.SINCRONIZADA) {
        relatorio.sincronizadas += 1;
      } else if (estado === ESTADOS_DA_SINCRONIZACAO.PENDENTE) {
        relatorio.pendentes += 1;
      } else {
        relatorio.falhas += 1;
      }
    }
  }

  return relatorio;
}
