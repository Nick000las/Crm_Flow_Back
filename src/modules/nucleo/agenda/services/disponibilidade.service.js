/**
 * @file SERVICE: disponibilidade da agenda (S2-B02, C14). Carrega o que o cálculo puro precisa
 * (recurso, serviço ou duração, fuso, expediente, bloqueios, regra AG-06 e as reservas ativas)
 * e responde à consulta por recurso ou por serviço. Também resolve serviço e recurso pelo nome
 * (o bot só conhece nomes). Só leitura: a reserva fica em `reservas.service.js`.
 */
import { listarBloqueiosAplicaveis } from '../adapters/agenda-bloqueios.repository.js';
import { listarExpediente } from '../adapters/agenda-expediente.repository.js';
import {
  buscarRecurso,
  buscarRecursoPorNome,
  buscarRecursosPorIds,
} from '../adapters/agenda-recursos.repository.js';
import { listarReservasAtivas } from '../adapters/agenda-reservas.repository.js';
import {
  buscarServico,
  buscarServicoPorNome,
  listarRecursosDosServicos,
} from '../adapters/agenda-servicos.repository.js';
import { buscarFusoDoTenant } from '../adapters/agenda-tenant.repository.js';
import { LIMITES_AGENDA, LIMITES_DA_RESERVA, TEMPO, TIPOS_RECURSO } from '../constants.js';
import { ocupacoesDoGoogle } from '../google/services/ocupacao.service.js';
import {
  erroCampoInvalido,
  erroConsultaSemAlvo,
  erroDuracaoInvalida,
  erroFusoDoTenant,
  erroHorarioInvalido,
  erroJanelaGrande,
  erroPeriodoInvalido,
  erroRecursoInativo,
  erroRecursoNaoEncontrado,
  erroServicoInativo,
  erroServicoNaoAtendido,
  erroServicoNaoEncontrado,
} from './erros.js';
import { lerInstante, partesLocais } from './fuso.js';
import { calcularHorariosLivres } from './horarios-livres.js';
import { obterRegraEfetiva } from './regras.service.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const NOME_MAXIMO = LIMITES_AGENDA.NOME_MAXIMO;

/**
 * @typedef {{ id: string | null, nome: string | null, duracaoMinutos: number,
 *   intervaloMinutos: number }} ServicoDaReserva
 * @typedef {{ id: string, tipo: string, nome: string, unidade_id: string | null }} RecursoDaReserva
 */

/** @param {unknown} valor */
export const ehUuid = (valor) => typeof valor === 'string' && UUID.test(valor);

/**
 * O id, se for um uuid; senão 400 no campo. `null`/ausente passa como `null`.
 *
 * @param {unknown} valor
 * @param {string} campo
 * @returns {string | null}
 */
export function idOuNulo(valor, campo) {
  if (valor === null || valor === undefined) {
    return null;
  }

  if (!ehUuid(valor)) {
    throw erroCampoInvalido(campo, 'Informe um id válido');
  }

  return /** @type {string} */ (valor);
}

/** @param {string} tenantId */
export async function fusoDoTenant(tenantId) {
  const fuso = await buscarFusoDoTenant(tenantId);

  if (!fuso) {
    throw erroFusoDoTenant();
  }

  return fuso;
}

/**
 * O instante de um campo, no fuso do tenant quando vem sem fuso; senão 400.
 *
 * @param {unknown} valor
 * @param {string} fuso
 * @param {string} campo
 * @returns {number}
 */
export function instanteDoCampo(valor, fuso, campo) {
  const ms = lerInstante(/** @type {any} */ (valor), fuso);

  if (ms === null) {
    throw erroHorarioInvalido(campo);
  }

  return ms;
}

/** @param {unknown} minutos */
function duracaoValida(minutos) {
  return (
    Number.isInteger(minutos) &&
    /** @type {number} */ (minutos) >= LIMITES_AGENDA.DURACAO_MINIMA_MINUTOS &&
    /** @type {number} */ (minutos) <= LIMITES_AGENDA.DURACAO_MAXIMA_MINUTOS
  );
}

/**
 * O serviço pedido (ativo) ou, sem ele, a duração avulsa (sem intervalo).
 *
 * @param {string} tenantId
 * @param {{ servicoId?: string | null, duracaoMinutos?: number | null }} pedido
 * @returns {Promise<ServicoDaReserva>}
 */
export async function servicoDoPedido(tenantId, { servicoId, duracaoMinutos }) {
  const id = idOuNulo(servicoId, 'servicoId');

  if (!id) {
    if (!duracaoValida(duracaoMinutos)) {
      throw erroDuracaoInvalida();
    }

    return {
      id: null,
      nome: null,
      duracaoMinutos: /** @type {number} */ (duracaoMinutos),
      intervaloMinutos: 0,
    };
  }

  const servico = await buscarServico(tenantId, id);

  if (!servico) {
    throw erroServicoNaoEncontrado();
  }

  if (!servico.ativo) {
    throw erroServicoInativo();
  }

  return {
    id: servico.id,
    nome: servico.nome,
    duracaoMinutos: servico.duracao_minutos,
    intervaloMinutos: servico.intervalo_minutos,
  };
}

/**
 * O recurso (ativo e, com serviço, que o atende).
 *
 * @param {string} tenantId
 * @param {unknown} recursoId
 * @param {ServicoDaReserva} servico
 * @returns {Promise<RecursoDaReserva>}
 */
export async function recursoDoPedido(tenantId, recursoId, servico) {
  const id = idOuNulo(recursoId, 'recursoId');
  const recurso = id ? await buscarRecurso(tenantId, id) : null;

  if (!recurso) {
    throw erroRecursoNaoEncontrado();
  }

  if (!recurso.ativo) {
    throw erroRecursoInativo();
  }

  if (servico.id) {
    const vinculos = await listarRecursosDosServicos(tenantId, [servico.id]);

    if (!vinculos.some((vinculo) => vinculo.recurso_id === recurso.id)) {
      throw erroServicoNaoAtendido();
    }
  }

  return recurso;
}

/**
 * Janela em que o ocupado do Google interessa: a do período com um dia de folga de cada lado (o
 * intervalo depois do atendimento pode encostar num evento logo depois do fim).
 *
 * @param {{ de: Date, ate: Date }} periodo
 */
const janelaDoGoogle = ({ de, ate }) => ({
  de: new Date(de.getTime() - TEMPO.MS_POR_DIA),
  ate: new Date(ate.getTime() + TEMPO.MS_POR_DIA),
});

/**
 * Expediente, bloqueios do período (do recurso, da unidade dele e da empresa), regra AG-06 e,
 * com o Google Calendar vinculado (S2-B04), o ocupado de lá como `ocupacoes` (bloqueio externo
 * que não conta no limite por dia). `avisos` traz `google_indisponivel` quando o Google falhou e
 * valeu o último cache: a reserva nunca trava por causa do Google.
 *
 * @param {string} tenantId
 * @param {RecursoDaReserva} recurso
 * @param {{ de: Date, ate: Date }} periodo
 */
export async function agendaDoRecurso(tenantId, recurso, periodo) {
  const recursosDoBloqueio = recurso.unidade_id ? [recurso.id, recurso.unidade_id] : [recurso.id];
  const [expediente, bloqueios, regra, doGoogle] = await Promise.all([
    listarExpediente(tenantId, recurso.id),
    listarBloqueiosAplicaveis(tenantId, recursosDoBloqueio, periodo),
    obterRegraEfetiva(tenantId, recurso.id),
    ocupacoesDoGoogle(tenantId, recurso.id, janelaDoGoogle(periodo)),
  ]);

  return {
    expediente: expediente.map((linha) => ({
      diaSemana: linha.dia_semana,
      inicioMinutos: linha.inicio_minutos,
      fimMinutos: linha.fim_minutos,
    })),
    bloqueios,
    regra: {
      antecedenciaMinimaMinutos: regra.antecedenciaMinimaMinutos,
      antecedenciaMaximaDias: regra.antecedenciaMaximaDias,
      limitePorDia: regra.limitePorDia,
    },
    ocupacoes: doGoogle.ocupacoes,
    avisos: doGoogle.avisos,
  };
}

/**
 * Reserva ativa → agendamento do cálculo puro (o intervalo é o que ela ocupa depois do fim).
 *
 * @param {{ inicio: Date, fim: Date, ocupado_ate: Date }} reserva
 */
export function comoAgendamento(reserva) {
  return {
    inicio: reserva.inicio,
    fim: reserva.fim,
    intervaloMinutos: Math.round(
      (new Date(reserva.ocupado_ate).getTime() - new Date(reserva.fim).getTime()) /
        TEMPO.MS_POR_MINUTO,
    ),
  };
}

/**
 * A janela de leitura das reservas em volta de `[de, ate)`: cobre o dia local inteiro (limite
 * por dia) e a reserva que começou antes e ainda ocupa.
 *
 * @param {number} de
 * @param {number} ate
 */
export function janelaDeLeitura(de, ate) {
  const folga = LIMITES_DA_RESERVA.FOLGA_DE_LEITURA_DIAS * TEMPO.MS_POR_DIA;

  return { de: new Date(de - folga), ate: new Date(ate + folga) };
}

/** `HH:MM` no relógio do fuso. */
function horaLocal(instanteIso, fuso) {
  const { hora, minuto } = partesLocais(new Date(instanteIso).getTime(), fuso);
  const dois = (numero) => String(numero).padStart(TEMPO.CASAS_DATA, '0');

  return `${dois(hora)}:${dois(minuto)}`;
}

/**
 * S3-A05: os recursos de uma lista (ex.: os profissionais da unidade escolhida). Ids que não são
 * deste tenant, inativos ou que não atendem o serviço ficam de fora, sem erro.
 */
async function recursosDaLista(tenantId, recursoIds, servico) {
  if (!Array.isArray(recursoIds) || recursoIds.some((id) => !ehUuid(id))) {
    throw erroCampoInvalido('recursoIds', 'Informe ids válidos');
  }

  const ids = [...new Set(recursoIds)].slice(0, LIMITES_DA_RESERVA.RECURSOS_POR_CONSULTA_MAXIMO);
  const atende = servico.id
    ? new Set((await listarRecursosDosServicos(tenantId, [servico.id])).map((v) => v.recurso_id))
    : null;
  const ativos = (ids.length > 0 ? await buscarRecursosPorIds(tenantId, ids) : []).filter(
    (recurso) => recurso.ativo && (!atende || atende.has(recurso.id)),
  );

  return Promise.all(ativos.map((recurso) => buscarRecurso(tenantId, recurso.id)));
}

/** Os recursos da consulta: o pedido, a lista ou os ativos que atendem o serviço. */
async function recursosDaConsulta(tenantId, pedido, servico) {
  if (pedido.recursoId !== null && pedido.recursoId !== undefined) {
    return [await recursoDoPedido(tenantId, pedido.recursoId, servico)];
  }

  if (pedido.recursoIds !== null && pedido.recursoIds !== undefined) {
    return recursosDaLista(tenantId, pedido.recursoIds, servico);
  }

  if (!servico.id) {
    throw erroConsultaSemAlvo();
  }

  const vinculos = await listarRecursosDosServicos(tenantId, [servico.id]);
  const ids = vinculos.map((vinculo) => vinculo.recurso_id);
  const ativos = (ids.length > 0 ? await buscarRecursosPorIds(tenantId, ids) : [])
    .filter((recurso) => recurso.ativo)
    .slice(0, LIMITES_DA_RESERVA.RECURSOS_POR_CONSULTA_MAXIMO);

  return Promise.all(ativos.map((recurso) => buscarRecurso(tenantId, recurso.id)));
}

function limiteDaConsulta(limite) {
  if (limite === undefined || limite === null) {
    return LIMITES_DA_RESERVA.HORARIOS_POR_CONSULTA_PADRAO;
  }

  if (
    !Number.isInteger(limite) ||
    limite < 1 ||
    limite > LIMITES_DA_RESERVA.HORARIOS_POR_CONSULTA_MAXIMO
  ) {
    throw erroCampoInvalido(
      'limite',
      `Peça de 1 a ${LIMITES_DA_RESERVA.HORARIOS_POR_CONSULTA_MAXIMO} horários`,
    );
  }

  return limite;
}

/**
 * @typedef {object} PedidoDeDisponibilidade
 * @property {string} [recursoId]  o profissional, a sala ou a unidade; sem ele, todos os
 *   recursos ativos que atendem o serviço
 * @property {string[]} [recursoIds]  S3-A05: só estes (os ativos que atendem o serviço); lista
 *   vazia, nenhum horário
 * @property {string} [servicoId]  dá a duração e o intervalo; sem ele, `duracaoMinutos`
 * @property {number} [duracaoMinutos]  de 5 a 1440, quando não há serviço
 * @property {Date | string} de  início da janela (ISO com fuso, `AAAA-MM-DD` ou
 *   `AAAA-MM-DDTHH:MM` no relógio do tenant)
 * @property {Date | string} ate  fim da janela (até 62 dias depois de `de`)
 * @property {number} [passoMinutos]  grade dos inícios (padrão: a duração; mínimo 5)
 * @property {number} [limite]  máximo de horários devolvidos (padrão 50, até 500)
 */

/**
 * C14 `consultarDisponibilidade`: os horários livres na janela, de um recurso ou de todos que
 * atendem o serviço, já descontadas as reservas ativas. Ordem: início, depois o nome do recurso.
 *
 * @param {string} tenantId
 * @param {PedidoDeDisponibilidade} pedido
 * @param {{ agora?: Date }} [opcoes]
 * @returns {Promise<{ fuso: string, horarios: { inicio: string, fim: string, data: string,
 *   hora: string, recursoId: string, recursoNome: string }[], avisos?: string[] }>}
 */
export async function consultarDisponibilidade(tenantId, pedido, opcoes = {}) {
  const fuso = await fusoDoTenant(tenantId);
  const de = instanteDoCampo(pedido.de, fuso, 'de');
  const ate = instanteDoCampo(pedido.ate, fuso, 'ate');
  const limite = limiteDaConsulta(pedido.limite);

  if (ate <= de) {
    throw erroPeriodoInvalido('ate');
  }

  if (ate - de > LIMITES_AGENDA.JANELA_MAXIMA_DIAS * TEMPO.MS_POR_DIA) {
    throw erroJanelaGrande(LIMITES_AGENDA.JANELA_MAXIMA_DIAS);
  }

  const servico = await servicoDoPedido(tenantId, pedido);
  const recursos = (await recursosDaConsulta(tenantId, pedido, servico)).filter(Boolean);
  const agora = opcoes.agora ?? new Date();

  if (recursos.length === 0) {
    return { fuso, horarios: [] };
  }

  const reservas = await listarReservasAtivas(null, tenantId, {
    recursoIds: recursos.map((recurso) => recurso.id),
    ...janelaDeLeitura(de, ate),
    agora,
  });
  const avisos = new Set();
  const porRecurso = await Promise.all(
    recursos.map(async (recurso) => {
      const agenda = await agendaDoRecurso(tenantId, recurso, {
        de: new Date(de),
        ate: new Date(ate),
      });
      const horarios = calcularHorariosLivres({
        fuso,
        janela: { inicio: de, fim: ate },
        agora,
        servico: {
          duracaoMinutos: servico.duracaoMinutos,
          intervaloMinutos: servico.intervaloMinutos,
        },
        ...agenda,
        agendamentos: reservas
          .filter((reserva) => reserva.recurso_id === recurso.id)
          .map(comoAgendamento),
        passoMinutos: pedido.passoMinutos,
      });

      agenda.avisos.forEach((aviso) => avisos.add(aviso));

      return horarios.map((horario) => ({
        ...horario,
        hora: horaLocal(horario.inicio, fuso),
        recursoId: recurso.id,
        recursoNome: recurso.nome,
      }));
    }),
  );
  const horarios = porRecurso
    .flat()
    .sort((a, b) => a.inicio.localeCompare(b.inicio) || a.recursoNome.localeCompare(b.recursoNome))
    .slice(0, limite);

  // S2-B04: `avisos` só aparece quando há aviso (ex.: `google_indisponivel`), sem mudar a forma
  // da resposta de quem não usa o Google.
  return avisos.size > 0 ? { fuso, horarios, avisos: [...avisos] } : { fuso, horarios };
}

/**
 * Texto do bot → um nome limpo, ou `null` se vazio.
 *
 * @param {unknown} valor
 * @param {string} campo
 */
function nomeDoPedido(valor, campo) {
  if (valor === null || valor === undefined) {
    return null;
  }

  const nome = typeof valor === 'string' ? valor.trim() : '';

  if (nome.length === 0 || nome.length > NOME_MAXIMO) {
    throw erroCampoInvalido(campo, 'Informe o nome ou o id');
  }

  return nome;
}

async function servicoPeloNome(tenantId, valor) {
  const id = ehUuid(valor) ? valor : (await buscarServicoPorNome(tenantId, valor))?.id;
  const servico = id ? await buscarServico(tenantId, id) : null;

  if (!servico || !servico.ativo) {
    throw erroCampoInvalido('servico', 'Serviço não encontrado ou inativo');
  }

  return { id: servico.id, nome: servico.nome, duracaoMinutos: servico.duracao_minutos };
}

async function recursoPeloNome(tenantId, valor) {
  let id = ehUuid(valor) ? valor : null;

  // Pelo nome: o profissional primeiro, depois a sala e a unidade (nomes podem repetir por tipo).
  for (const tipo of Object.values(TIPOS_RECURSO)) {
    if (id) {
      break;
    }

    id = (await buscarRecursoPorNome(tenantId, tipo, valor))?.id ?? null;
  }

  const recurso = id ? await buscarRecurso(tenantId, id) : null;

  if (!recurso || !recurso.ativo) {
    throw erroCampoInvalido('recurso', 'Profissional ou recurso não encontrado ou inativo');
  }

  return { id: recurso.id, nome: recurso.nome, tipo: recurso.tipo };
}

/**
 * C14 `encontrarRecursoEServico`: resolve o que o bot disse (nome exato, sem diferenciar
 * maiúscula, ou o id) para os ids da agenda. Só ativos; o que não existe é 400 no campo.
 *
 * @param {string} tenantId
 * @param {{ recurso?: string | null, servico?: string | null }} pedido
 * @returns {Promise<{ recurso: { id: string, nome: string, tipo: string } | null,
 *   servico: { id: string, nome: string, duracaoMinutos: number } | null }>}
 */
export async function encontrarRecursoEServico(tenantId, pedido) {
  const nomeDoRecurso = nomeDoPedido(pedido.recurso, 'recurso');
  const nomeDoServico = nomeDoPedido(pedido.servico, 'servico');
  const [recurso, servico] = await Promise.all([
    nomeDoRecurso ? recursoPeloNome(tenantId, nomeDoRecurso) : null,
    nomeDoServico ? servicoPeloNome(tenantId, nomeDoServico) : null,
  ]);

  return { recurso, servico };
}
