/**
 * @file SERVICE: a página pública do link de autoagendamento (S3-B01), sem login. Superfície
 * hostil: o visitante só vê o nome da empresa, os serviços do escopo, os horários LIVRES (com o
 * nome de quem atende) e o aviso de privacidade; nunca cliente, reserva, agenda ocupada ou id de
 * outro tenant. A reserva passa pelo C14 (`reservarHorario`, mesma trava e mesma idempotência)
 * e é confirmada no mesmo pedido, o que dispara a confirmação, o lembrete e a anamnese que já
 * existem (consumidor do C1 no atendimento, que respeita opt-out e contato bloqueado).
 *
 * Regras de segurança:
 *
 * - Qualquer motivo para não abrir (token mal formado, inexistente, desligado, revogado, recurso
 *   inativo, módulo ou flag desligados, tenant suspenso) dá a MESMA resposta 404.
 * - A pessoa é casada pelo telefone no CRM sem revelar se já existia: a resposta de sucesso é
 *   sempre `{ agendado: true }`, e o nome digitado não muda a pessoa que já existe.
 * - No máximo `RESERVAS_ATIVAS_POR_TELEFONE` reservas futuras pela página por pessoa; o pedido
 *   além disso, ou de telefone com mais de uma pessoa sem escolha, recebe a mesma recusa
 *   genérica.
 * - Campo-isca preenchido: finge sucesso e não grava nada.
 * - Não há rota para ver, cancelar ou remarcar: isso é pela conversa (botões do lembrete).
 * - Agendar NÃO move o negócio (decisão 7); o vínculo é só a regra do S3-A02 (um único aberto).
 */
import { AppError } from '#core/errors/app-error.js';
import { obterApiPublica } from '#core/registry/modules.js';
import { featureAtiva } from '#core/tenant/feature-flags.js';
import { moduloAtivo } from '#core/tenant/module-access.js';
import { garantirUsuarioBot } from '#core/tenant/usuario-bot.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import { lerCatalogoDaEscolha } from '../adapters/agenda-escolha.repository.js';
import {
  buscarLinkPeloHash,
  ligarVagaAReserva,
  nomeDaEmpresa,
  prenderVaga,
  soltarVaga,
  tenantDoTokenDoLink,
} from '../adapters/agenda-links.repository.js';
import { buscarReservaPorChave } from '../adapters/agenda-reservas.repository.js';
import {
  AGENDA_FEATURES,
  ESTADOS_DA_RESERVA,
  MODULO_AGENDA,
  ORIGENS_DA_RESERVA,
  TEMPO,
} from '../constants.js';
import {
  AVISO_DE_PRIVACIDADE,
  ESCOPOS_DO_LINK,
  FORMATO_DO_TOKEN_DO_LINK,
  LIMITES_DO_LINK as L,
} from '../constants/link-de-agendamento.js';
import { consultarDisponibilidade, fusoDoTenant } from './disponibilidade.service.js';
import { confirmarReserva, reservarHorario } from './reservas.service.js';
import { hashDoTokenDoLink } from './token-do-link.js';

/** `AAAA-MM-DD`: o tamanho da data num instante ISO. */
const CASAS_DA_DATA_ISO = 10;

/** O CRM guarda a pessoa: sem ele contratado, a página não abre. */
const MODULO_CRM = 'crm';

/** @returns {Record<string, (...args: any[]) => Promise<any>>} */
const apiDoCrm = () => /** @type {any} */ (obterApiPublica(MODULO_CRM));

/** A mesma resposta para todo link que não abre. */
export const erroLinkIndisponivel = () =>
  new AppError({
    statusCode: HTTP_STATUS.NOT_FOUND,
    code: ERROR_CODES.RESOURCE_NOT_FOUND,
    message: 'Este link de agendamento não está disponível',
  });

/** Horário tomado, fora do escopo ou que a agenda recusou: o visitante escolhe outro. */
export const erroHorarioTomado = () =>
  new AppError({
    statusCode: HTTP_STATUS.CONFLICT,
    code: ERROR_CODES.RESOURCE_CONFLICT,
    message: 'Esse horário não está mais disponível. Escolha outro.',
    fields: { inicio: ['Esse horário não está mais disponível. Escolha outro.'] },
  });

/** Limite por telefone ou telefone ambíguo: a mesma recusa, sem dizer o motivo. */
export const erroAgendamentoRecusado = () =>
  new AppError({
    statusCode: HTTP_STATUS.CONFLICT,
    code: ERROR_CODES.RESOURCE_CONFLICT,
    message:
      'Não conseguimos concluir este agendamento pela página. Fale com a gente pelo WhatsApp.',
  });

/**
 * @typedef {import('../adapters/agenda-links.repository.js').LinkRow} LinkRow
 * @typedef {{ tenantId: string, link: LinkRow }} LinkAberto
 * @typedef {{ servicos: { id: string, nome: string, duracaoMinutos: number }[],
 *   recursos: { id: string, nome: string, tipo: string, servicoIds: string[] }[] }} CatalogoDoLink
 */

/**
 * O link que o token abre, ou o 404 genérico.
 *
 * @param {unknown} token
 * @returns {Promise<LinkAberto & { tokenHash: Buffer }>}
 */
export async function resolverLinkPublico(token) {
  if (typeof token !== 'string' || !FORMATO_DO_TOKEN_DO_LINK.test(token)) {
    throw erroLinkIndisponivel();
  }

  const tokenHash = hashDoTokenDoLink(token);
  const tenantId = await tenantDoTokenDoLink(tokenHash);

  if (!tenantId) {
    throw erroLinkIndisponivel();
  }

  const [agenda, crm, base] = await Promise.all([
    moduloAtivo(tenantId, MODULO_AGENDA),
    moduloAtivo(tenantId, MODULO_CRM),
    featureAtiva(tenantId, AGENDA_FEATURES.BASE),
  ]);

  if (!agenda || !crm || !base) {
    throw erroLinkIndisponivel();
  }

  const link = await buscarLinkPeloHash(tenantId, tokenHash);
  const recursoOk = !link?.recurso_id || link.recurso_ativo === true;

  if (!link || !link.ligado || link.revogado_em || !recursoOk) {
    throw erroLinkIndisponivel();
  }

  return { tenantId, link, tokenHash };
}

/**
 * O recurso está no escopo do link? Empresa: todos; unidade: ela e quem é dela; profissional:
 * só ele. Recurso de unidade inativa fica de fora.
 *
 * @param {LinkRow} link
 * @param {{ id: string, unidade_id: string | null, unidade_ativa: boolean | null }} recurso
 */
export function noEscopo(link, recurso) {
  if (recurso.unidade_id && recurso.unidade_ativa === false) {
    return false;
  }

  if (link.escopo === ESCOPOS_DO_LINK.EMPRESA) {
    return true;
  }

  if (link.escopo === ESCOPOS_DO_LINK.UNIDADE) {
    return recurso.id === link.recurso_id || recurso.unidade_id === link.recurso_id;
  }

  return recurso.id === link.recurso_id;
}

/**
 * Os serviços ativos que alguém do escopo atende e os recursos do escopo (só id, nome, tipo e os
 * serviços que atendem).
 *
 * @param {string} tenantId
 * @param {LinkRow} link
 * @returns {Promise<CatalogoDoLink>}
 */
export async function catalogoDoLink(tenantId, link) {
  const { servicos, recursos } = await lerCatalogoDaEscolha(tenantId, {
    servicosMaximo: L.SERVICOS_LIDOS,
    recursosMaximo: L.RECURSOS_LIDOS,
  });
  const doEscopo = recursos
    .filter((recurso) => noEscopo(link, recurso) && recurso.servico_ids.length > 0)
    .map((recurso) => ({
      id: recurso.id,
      nome: recurso.nome,
      tipo: recurso.tipo,
      servicoIds: recurso.servico_ids,
    }));
  const atendidos = new Set(doEscopo.flatMap((recurso) => recurso.servicoIds));

  return {
    servicos: servicos
      .filter((servico) => atendidos.has(servico.id))
      .map((servico) => ({
        id: servico.id,
        nome: servico.nome,
        duracaoMinutos: servico.duracao_minutos,
      })),
    recursos: doEscopo,
  };
}

/**
 * `GET /public/agendar/:token`: o que a página precisa para começar. `listaDeEspera` (S3-B02) vem
 * de quem chama (o controller passa a do serviço da lista pelo link): `null` quando a página não
 * oferece a lista.
 *
 * @param {unknown} token
 * @param {{ listaDeEspera?: (tenantId: string, link: LinkRow, catalogo: CatalogoDoLink) =>
 *   Promise<object | null> }} [opcoes]
 */
export async function abrirAgendamentoPublico(token, opcoes = {}) {
  const { tenantId, link } = await resolverLinkPublico(token);
  const [empresa, fuso, catalogo] = await Promise.all([
    nomeDaEmpresa(tenantId),
    fusoDoTenant(tenantId),
    catalogoDoLink(tenantId, link),
  ]);
  const listaDeEspera = opcoes.listaDeEspera
    ? await opcoes.listaDeEspera(tenantId, link, catalogo)
    : null;

  return {
    linkId: link.id,
    resposta: {
      empresa: { nome: empresa },
      escopo: {
        tipo: link.escopo,
        nome: link.escopo === ESCOPOS_DO_LINK.EMPRESA ? null : link.recurso_nome,
      },
      fuso,
      servicos: catalogo.servicos,
      aviso: { versao: AVISO_DE_PRIVACIDADE.VERSAO, texto: AVISO_DE_PRIVACIDADE.TEXTO },
      listaDeEspera,
    },
  };
}

/**
 * `AAAA-MM-DD` mais `dias` dias, sem fuso (só a data do calendário).
 *
 * @param {string} data
 * @param {number} dias
 */
export function somarDias(data, dias) {
  return new Date(Date.parse(`${data}T00:00:00Z`) + dias * TEMPO.MS_POR_DIA)
    .toISOString()
    .slice(0, CASAS_DA_DATA_ISO);
}

/**
 * `GET /public/agendar/:token/horarios`: os horários livres do serviço no escopo, de `de` (dia
 * local) por `dias` dias. Só o livre: nada de quem ocupa o resto.
 *
 * @param {unknown} token
 * @param {{ servicoId: string, de: string, dias: number }} consulta
 * @param {{ agora?: Date }} [opcoes]
 */
export async function horariosDoLinkPublico(token, consulta, opcoes = {}) {
  const { tenantId, link } = await resolverLinkPublico(token);
  const catalogo = await catalogoDoLink(tenantId, link);
  const servico = catalogo.servicos.find((item) => item.id === consulta.servicoId);
  const recursoIds = catalogo.recursos
    .filter((recurso) => recurso.servicoIds.includes(consulta.servicoId))
    .map((recurso) => recurso.id);

  if (!servico || recursoIds.length === 0) {
    return { linkId: link.id, resposta: { fuso: await fusoDoTenant(tenantId), horarios: [] } };
  }

  const tipos = new Map(catalogo.recursos.map((recurso) => [recurso.id, recurso.tipo]));
  const { fuso, horarios } = await consultarDisponibilidade(
    tenantId,
    {
      servicoId: servico.id,
      recursoIds,
      de: consulta.de,
      ate: somarDias(consulta.de, consulta.dias),
      limite: L.HORARIOS_POR_CONSULTA,
    },
    opcoes,
  );

  return {
    linkId: link.id,
    resposta: {
      fuso,
      horarios: horarios.map((horario) => ({
        inicio: horario.inicio,
        data: horario.data,
        hora: horario.hora,
        recursoId: horario.recursoId,
        recursoNome: horario.recursoNome,
        // A página diz "com Marina" para pessoa e "na Sala 2" para lugar.
        recursoTipo: tipos.get(horario.recursoId),
      })),
    },
  };
}

/**
 * O ator do CRM para a página: o usuário técnico do Assistente (C2), que cria a pessoa nova
 * com origem `formulario`.
 *
 * @param {string} tenantId
 */
async function atorDaPagina(tenantId) {
  const usuarioId = await garantirUsuarioBot(tenantId);

  return { tenantId, usuarioId, papel: ROLES.BOT, origem: 'bot' };
}

/**
 * A pessoa do telefone. Telefone inválido volta como 400 no campo; trava do telefone ocupada ou
 * mais de uma pessoa sem escolha, como a recusa genérica de quem chama (a reserva ou, no S3-B02,
 * a lista de espera), sem dizer se a pessoa já existia.
 *
 * @param {string} tenantId
 * @param {{ nome: string, telefone: string }} corpo
 * @param {() => AppError} [recusa]
 * @returns {Promise<string>}
 */
export async function pessoaDoTelefone(tenantId, corpo, recusa = erroAgendamentoRecusado) {
  let pessoaId;

  try {
    ({ pessoaId } = await apiDoCrm().identificarOuCriarPessoaPeloAgendamento(
      await atorDaPagina(tenantId),
      { telefone: corpo.telefone, nome: corpo.nome },
    ));
  } catch (erro) {
    if (erro instanceof AppError && erro.statusCode === HTTP_STATUS.BAD_REQUEST) {
      throw new AppError({
        statusCode: HTTP_STATUS.BAD_REQUEST,
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Confira o telefone',
        fields: { telefone: ['Informe um telefone com DDD'] },
      });
    }

    if (erro instanceof AppError && erro.statusCode === HTTP_STATUS.CONFLICT) {
      throw recusa();
    }

    throw erro;
  }

  if (!pessoaId) {
    throw recusa();
  }

  return pessoaId;
}

/** O único negócio em aberto da pessoa (S3-A02), ou nada. Nunca move o negócio. */
async function negocioDaPessoa(tenantId, pessoaId) {
  try {
    return await apiDoCrm().oportunidadeAbertaUnicaDaPessoa(tenantId, pessoaId);
  } catch {
    return null;
  }
}

/**
 * Reserva e confirma, soltando a vaga se a reserva não sair. A pendente vive só alguns minutos:
 * se o processo cair entre reservar e confirmar, o horário volta sozinho.
 *
 * @param {string} tenantId
 * @param {{ vagaId: string, pedido: import('./reservas.service.js').PedidoDeReserva,
 *   agora?: Date }} dados
 */
async function reservarEConfirmar(tenantId, { vagaId, pedido, agora }) {
  const opcoes = agora ? { agora } : {};
  let resultado;

  try {
    resultado = await reservarHorario(tenantId, pedido, opcoes);
  } catch (erro) {
    await soltarVaga(tenantId, vagaId);

    if (erro instanceof AppError && erro.statusCode < HTTP_STATUS.INTERNAL_SERVER_ERROR) {
      throw erroHorarioTomado();
    }

    throw erro;
  }

  if (!resultado.criada) {
    // O mesmo pedido chegou duas vezes ao mesmo tempo: a outra vaga já cobre a reserva.
    await soltarVaga(tenantId, vagaId);

    return resultado.reserva;
  }

  await ligarVagaAReserva(tenantId, vagaId, resultado.reserva.id);
  await confirmarReserva(tenantId, { reservaId: resultado.reserva.id }, opcoes);

  return resultado.reserva;
}

/**
 * @typedef {object} PedidoPublico
 * @property {string} servicoId
 * @property {string} recursoId
 * @property {Date} inicio
 * @property {string} nome
 * @property {string} telefone
 * @property {true} aceite
 * @property {string} chave  uuid gerado pela página a cada tentativa (o duplo clique repete)
 * @property {string} [site]  o campo-isca: gente não vê e não preenche
 */

/**
 * `POST /public/agendar/:token/reservas`. Sucesso é sempre `{ agendado: true }`.
 *
 * @param {unknown} token
 * @param {PedidoPublico} corpo
 * @param {{ agora?: Date }} [opcoes]
 * @returns {Promise<{ linkId: string, reservaId: string | null, isca: boolean }>}
 */
export async function reservarPeloLink(token, corpo, opcoes = {}) {
  const { tenantId, link } = await resolverLinkPublico(token);

  if (corpo.site) {
    return { linkId: link.id, reservaId: null, isca: true };
  }

  const catalogo = await catalogoDoLink(tenantId, link);
  const servico = catalogo.servicos.find((item) => item.id === corpo.servicoId);
  const recurso = catalogo.recursos.find((item) => item.id === corpo.recursoId);

  if (!servico || !recurso?.servicoIds.includes(servico.id)) {
    throw erroHorarioTomado();
  }

  const chaveDeIdempotencia = `link:${link.id}:${corpo.chave}`;
  const repetida = await buscarReservaPorChave(null, tenantId, chaveDeIdempotencia);

  if (repetida) {
    const mesma =
      repetida.recurso_id === recurso.id &&
      new Date(repetida.inicio).getTime() === corpo.inicio.getTime();

    if (!mesma) {
      throw erroHorarioTomado();
    }

    return { linkId: link.id, reservaId: repetida.id, isca: false };
  }

  const pessoaId = await pessoaDoTelefone(tenantId, corpo);
  const vagaId = await prenderVaga(tenantId, {
    linkId: link.id,
    pessoaId,
    avisoVersao: AVISO_DE_PRIVACIDADE.VERSAO,
    limite: L.RESERVAS_ATIVAS_POR_TELEFONE,
    vagaSegundos: L.VAGA_EM_ANDAMENTO_SEGUNDOS,
  });

  if (!vagaId) {
    throw erroAgendamentoRecusado();
  }

  const reserva = await reservarEConfirmar(tenantId, {
    vagaId,
    agora: opcoes.agora,
    pedido: {
      recursoId: recurso.id,
      servicoId: servico.id,
      pessoaId,
      oportunidadeId: (await negocioDaPessoa(tenantId, pessoaId)) ?? undefined,
      inicio: corpo.inicio,
      origem: /** @type {any} */ (ORIGENS_DA_RESERVA.LINK),
      estado: ESTADOS_DA_RESERVA.PENDENTE,
      expiraEmMinutos: L.EXPIRACAO_DA_PENDENTE_MINUTOS,
      chaveDeIdempotencia,
    },
  });

  return { linkId: link.id, reservaId: reserva.id, isca: false };
}
