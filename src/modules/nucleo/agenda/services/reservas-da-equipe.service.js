/**
 * @file SERVICE: a equipe agenda, cancela e remarca na ficha da pessoa (S2-B08). Camada fina
 * sobre o C14 (`reservarHorario`, `cancelarReserva`, `remarcarReserva`, que NÃO mudam): aqui só
 * entram a visibilidade da pessoa (C3 `pessoaVisivelParaOPapel`, funil oculto vira 404), a
 * origem `equipe` com o autor, as listas com nome de recurso e serviço, e o registro (melhor
 * esforço) de uma atividade na linha do tempo da pessoa. Mover a oportunidade NÃO é feito aqui:
 * a tela usa o mesmo caminho humano do CRM, com as regras de Ganho, Perdido e campos obrigatórios.
 * @layer service
 */
import { randomUUID } from 'node:crypto';

import { erroNaoEncontrado } from '#core/errors/app-error.js';
import { obterApiPublica } from '#core/registry/modules.js';

import {
  buscarReservaComNomes,
  listarPassadasDaOportunidade,
  listarPassadasDaPessoa,
  listarProximasDaOportunidade,
  listarProximasDaPessoa,
} from '../adapters/agenda-reservas-da-pessoa.repository.js';
import { ESTADOS_DA_RESERVA, MOTIVOS_DE_CANCELAMENTO, ORIGENS_DA_RESERVA } from '../constants.js';
import { apiPublicaDaAgenda } from '../public-api.js';
import { LIMITES_DA_LISTA_POR_PESSOA } from '../schemas/reservas.schema.js';
import { fusoDoTenant } from './disponibilidade.service.js';
import { erroReservaNaoEncontrada } from './erros.js';
import { formatarReserva } from './reservas.service.js';

/** Tipo da atividade que o agendamento deixa na linha do tempo (lista "Tipo de atividade"). */
const TIPO_DA_ATIVIDADE = 'reuniao';
/** Marca a atividade como da agenda: a ficha não a repete na aba Atividades. */
const ORIGEM_DA_ATIVIDADE = 'agenda';
const MENSAGEM_PESSOA = 'Pessoa não encontrada';

/**
 * @typedef {import('./reservas.service.js').Reserva & {
 *   recursoNome: string, servicoNome: string | null,
 * }} ReservaDaPessoa
 *
 * @typedef {{ usuarioId: string, papel: string }} Autor
 */

/** @returns {any} */
const apiDoCrm = () => obterApiPublica('crm');

/**
 * Uma pendente vencida já não segura o horário: para quem lê, é cancelada por expiração (a
 * varredura só grava depois).
 *
 * @param {import('../adapters/agenda-reservas-da-pessoa.repository.js').ReservaComNomes} linha
 * @param {Date} agora
 * @returns {ReservaDaPessoa}
 */
export function formatarReservaDaPessoa(linha, agora) {
  const reserva = formatarReserva(linha);
  const vencida =
    linha.estado === ESTADOS_DA_RESERVA.PENDENTE &&
    linha.expira_em !== null &&
    new Date(linha.expira_em) <= agora;

  return {
    ...reserva,
    ...(vencida && {
      estado: ESTADOS_DA_RESERVA.CANCELADA,
      expiraEm: null,
      motivoCancelamento: MOTIVOS_DE_CANCELAMENTO.EXPIRADA,
    }),
    recursoNome: linha.recurso_nome,
    servicoNome: linha.servico_nome,
  };
}

/**
 * Pessoa inexistente neste tenant ou oculta ao papel (funil oculto, D4): 404.
 *
 * @param {string} tenantId
 * @param {string} pessoaId
 * @param {string} papel
 */
async function garantirPessoaVisivel(tenantId, pessoaId, papel) {
  if (!(await apiDoCrm().pessoaVisivelParaOPapel(tenantId, pessoaId, papel))) {
    throw erroNaoEncontrado(MENSAGEM_PESSOA);
  }
}

/**
 * Os agendamentos da pessoa: `proximas` (confirmadas e pendentes que ainda vão acontecer, a mais
 * próxima primeiro) e `passadas` (já passaram, canceladas ou expiradas, a mais recente primeiro),
 * mais o `fuso` do tenant para a tela mostrar o horário certo.
 *
 * @param {string} tenantId
 * @param {string} pessoaId
 * @param {{ papel: string, limite?: number }} acesso
 * @param {{ agora?: Date }} [opcoes]
 */
export async function listarReservasDaPessoa(tenantId, pessoaId, acesso, opcoes = {}) {
  await garantirPessoaVisivel(tenantId, pessoaId, acesso.papel);

  const agora = opcoes.agora ?? new Date();
  const limite = acesso.limite ?? LIMITES_DA_LISTA_POR_PESSOA.PADRAO;
  const [fuso, proximas, passadas] = await Promise.all([
    fusoDoTenant(tenantId),
    listarProximasDaPessoa(tenantId, pessoaId, { agora, limite }),
    listarPassadasDaPessoa(tenantId, pessoaId, { agora, limite }),
  ]);

  return {
    fuso,
    proximas: proximas.map((linha) => formatarReservaDaPessoa(linha, agora)),
    passadas: passadas.map((linha) => formatarReservaDaPessoa(linha, agora)),
  };
}

/**
 * S3-A02: os agendamentos vinculados a um negócio, para o painel dele (mesmo formato da lista da
 * pessoa). Negócio inexistente, na lixeira, de outro tenant ou de funil oculto ao papel: 404.
 * Só leitura: nada aqui move o negócio (decisão 7).
 *
 * @param {string} tenantId
 * @param {string} oportunidadeId
 * @param {{ papel: string, limite?: number }} acesso
 * @param {{ agora?: Date }} [opcoes]
 */
export async function listarReservasDaOportunidade(tenantId, oportunidadeId, acesso, opcoes = {}) {
  if (!(await apiDoCrm().oportunidadeVisivelParaOPapel(tenantId, oportunidadeId, acesso.papel))) {
    throw erroNaoEncontrado('Negócio não encontrado');
  }

  const agora = opcoes.agora ?? new Date();
  const limite = acesso.limite ?? LIMITES_DA_LISTA_POR_PESSOA.PADRAO;
  const [fuso, proximas, passadas] = await Promise.all([
    fusoDoTenant(tenantId),
    listarProximasDaOportunidade(tenantId, oportunidadeId, { agora, limite }),
    listarPassadasDaOportunidade(tenantId, oportunidadeId, { agora, limite }),
  ]);

  return {
    fuso,
    proximas: proximas.map((linha) => formatarReservaDaPessoa(linha, agora)),
    passadas: passadas.map((linha) => formatarReservaDaPessoa(linha, agora)),
  };
}

/**
 * Atividade na linha do tempo, pelo C3 (`registrarAtividade`), melhor esforço: flag
 * `crm.atividades` desligada, tipo removido pelo tenant ou ação não permitida NÃO desfazem o
 * agendamento. Devolve se registrou.
 *
 * @param {string} tenantId
 * @param {Autor} autor
 * @param {string} pessoaId
 * @param {{ titulo: string, agendadaPara: Date | null, concluida: boolean }} atividade
 */
async function registrarNaLinhaDoTempo(tenantId, autor, pessoaId, atividade) {
  try {
    await apiDoCrm().registrarAtividade(
      { tenantId, usuarioId: autor.usuarioId, papel: autor.papel, origem: 'usuario' },
      pessoaId,
      { tipoKey: TIPO_DA_ATIVIDADE, origem: ORIGEM_DA_ATIVIDADE, ...atividade },
    );

    return true;
  } catch {
    return false;
  }
}

/**
 * "10/03/2026 14:30" no fuso do tenant.
 *
 * @param {string | Date} instante
 * @param {string} fuso
 */
function dataLocal(instante, fuso) {
  return new Intl.DateTimeFormat('pt-BR', {
    timeZone: fuso,
    dateStyle: 'short',
    timeStyle: 'short',
  }).format(new Date(instante));
}

/**
 * @param {{ recursoNome: string, servicoNome: string | null }} reserva
 * @param {string} prefixo
 */
const tituloDa = (reserva, prefixo) =>
  `${prefixo}: ${[reserva.servicoNome, reserva.recursoNome].filter(Boolean).join(' com ')}`;

/**
 * S3-A02: o negócio a que a reserva fica vinculada. O escolhido na tela ("mover ao agendar") tem
 * de ser da pessoa e visível ao papel (404). Sem escolha, o único em aberto da pessoa; com nenhum,
 * vários ou falha na leitura, `null`. Só o vínculo: nada aqui move o negócio.
 *
 * @param {string} tenantId
 * @param {{ pessoaId: string, oportunidadeId?: string }} pedido
 * @param {string} papel
 * @returns {Promise<string | null>}
 */
async function negocioDoAgendamento(tenantId, { pessoaId, oportunidadeId }, papel) {
  if (oportunidadeId) {
    const daPessoa = await apiDoCrm().oportunidadeVisivelParaOPapel(
      tenantId,
      oportunidadeId,
      papel,
      pessoaId,
    );

    if (!daPessoa) {
      throw erroNaoEncontrado('Negócio não encontrado');
    }

    return oportunidadeId;
  }

  try {
    return await apiDoCrm().oportunidadeAbertaUnicaDaPessoa(tenantId, pessoaId);
  } catch {
    return null;
  }
}

/**
 * A equipe agenda: reserva CONFIRMADA (origem `equipe`) no recurso e serviço, num horário que a
 * agenda ainda considera livre (a mesma conferência e a mesma trava do bot). A chave de
 * idempotência, se a tela mandar, faz o duplo clique devolver a mesma reserva.
 *
 * @param {string} tenantId
 * @param {{ pessoaId: string, recursoId: string, servicoId: string, inicio: Date,
 *   oportunidadeId?: string, chaveDeIdempotencia?: string }} pedido
 * @param {Autor} autor
 * @param {{ agora?: Date }} [opcoes]
 * @returns {Promise<{ reserva: ReservaDaPessoa, criada: boolean, atividadeRegistrada: boolean }>}
 */
export async function agendarPelaEquipe(tenantId, pedido, autor, opcoes = {}) {
  await garantirPessoaVisivel(tenantId, pedido.pessoaId, autor.papel);

  const oportunidadeId = await negocioDoAgendamento(tenantId, pedido, autor.papel);
  const { reserva, criada } = await apiPublicaDaAgenda.reservarHorario(
    tenantId,
    {
      recursoId: pedido.recursoId,
      servicoId: pedido.servicoId,
      pessoaId: pedido.pessoaId,
      oportunidadeId,
      inicio: pedido.inicio,
      origem: ORIGENS_DA_RESERVA.EQUIPE,
      estado: ESTADOS_DA_RESERVA.CONFIRMADA,
      criadoPorId: autor.usuarioId,
      chaveDeIdempotencia: pedido.chaveDeIdempotencia ?? `equipe:${randomUUID()}`,
    },
    opcoes,
  );
  const detalhada = await comNomes(tenantId, reserva, opcoes.agora);
  const atividadeRegistrada = criada
    ? await registrarNaLinhaDoTempo(tenantId, autor, pedido.pessoaId, {
        titulo: tituloDa(detalhada, 'Agendamento'),
        agendadaPara: new Date(reserva.inicio),
        concluida: false,
      })
    : false;

  return { reserva: detalhada, criada, atividadeRegistrada };
}

/**
 * @param {string} tenantId
 * @param {import('./reservas.service.js').Reserva} reserva
 * @param {Date} [agora]
 * @returns {Promise<ReservaDaPessoa>}
 */
async function comNomes(tenantId, reserva, agora = new Date()) {
  const linha = await buscarReservaComNomes(tenantId, reserva.id);

  if (!linha) {
    throw erroReservaNaoEncontrada();
  }

  return formatarReservaDaPessoa(linha, agora);
}

/**
 * Lê a reserva e confere a visibilidade da pessoa dela (reserva sem pessoa, como a do bot que
 * ainda não identificou ninguém, é da agenda e a equipe mexe).
 *
 * @param {string} tenantId
 * @param {string} reservaId
 * @param {string} papel
 */
async function reservaDaEquipe(tenantId, reservaId, papel) {
  const linha = await buscarReservaComNomes(tenantId, reservaId);

  if (!linha) {
    throw erroReservaNaoEncontrada();
  }

  if (linha.pessoa_id) {
    await garantirPessoaVisivel(tenantId, linha.pessoa_id, papel);
  }

  return linha;
}

/**
 * A equipe cancela (motivo `equipe`, ou `cliente` se `opcoes.motivo` disser). Já cancelada: `mudou: false`, sem erro.
 *
 * @param {string} tenantId
 * @param {string} reservaId
 * @param {Autor} autor
 * @param {{ agora?: Date, motivo?: 'cliente' | 'equipe' }} [opcoes]
 */
export async function cancelarPelaEquipe(tenantId, reservaId, autor, opcoes = {}) {
  const antes = await reservaDaEquipe(tenantId, reservaId, autor.papel);
  const { reserva, mudou } = await apiPublicaDaAgenda.cancelarReserva(
    tenantId,
    {
      reservaId,
      motivo: opcoes.motivo ?? MOTIVOS_DE_CANCELAMENTO.EQUIPE,
      canceladaPorId: autor.usuarioId,
    },
    opcoes,
  );
  const detalhada = await comNomes(tenantId, reserva, opcoes.agora);
  const atividadeRegistrada =
    mudou && antes.pessoa_id
      ? await registrarNaLinhaDoTempo(tenantId, autor, antes.pessoa_id, {
          titulo: tituloDa(detalhada, 'Agendamento cancelado'),
          agendadaPara: null,
          concluida: true,
        })
      : false;

  return { reserva: detalhada, mudou, atividadeRegistrada };
}

/**
 * A equipe remarca (mesmo recurso, mesma duração). Mesmo horário: `mudou: false`.
 *
 * @param {string} tenantId
 * @param {string} reservaId
 * @param {{ inicio: Date }} pedido
 * @param {Autor} autor
 * @param {{ agora?: Date }} [opcoes]
 */
export async function remarcarPelaEquipe(tenantId, reservaId, pedido, autor, opcoes = {}) {
  const antes = await reservaDaEquipe(tenantId, reservaId, autor.papel);
  const { reserva, mudou } = await apiPublicaDaAgenda.remarcarReserva(
    tenantId,
    { reservaId, inicio: pedido.inicio },
    opcoes,
  );
  const detalhada = await comNomes(tenantId, reserva, opcoes.agora);
  const fuso = await fusoDoTenant(tenantId);
  const atividadeRegistrada =
    mudou && antes.pessoa_id
      ? await registrarNaLinhaDoTempo(tenantId, autor, antes.pessoa_id, {
          titulo: `${tituloDa(detalhada, 'Agendamento remarcado')} para ${dataLocal(reserva.inicio, fuso)}`,
          agendadaPara: new Date(reserva.inicio),
          concluida: false,
        })
      : false;

  return { reserva: detalhada, mudou, atividadeRegistrada };
}
