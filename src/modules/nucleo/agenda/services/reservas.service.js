/**
 * @file SERVICE: a reserva de horário da agenda (S2-B02, C14): reservar, confirmar, cancelar,
 * remarcar, ler e expirar as pendentes. A decisão (expediente, bloqueio, regra AG-06, fuso,
 * passado, antecedência, limite por dia e sobreposição) é tomada dentro da transação que segura
 * a trava do recurso, com `avaliarHorario`; a restrição de exclusão da 0143 é a garantia final.
 * Cada mudança publica o evento do C1 na mesma transação.
 */
import { publicarEventosDaAgenda } from '../adapters/agenda-eventos.repository.js';
import {
  buscarReserva,
  buscarReservaParaMudar,
  buscarReservaPorChave,
  expirarPendentesVencidas,
  inserirReserva,
  listarReservasAtivas,
  mudarEstadoDaReserva,
  mudarHorarioDaReserva,
  naTransacaoDaAgenda,
  naTravaDoRecurso,
} from '../adapters/agenda-reservas.repository.js';
import {
  ESTADOS_DA_RESERVA,
  LIMITES_AGENDA,
  LIMITES_DA_RESERVA,
  MOTIVOS_DE_CANCELAMENTO,
  MOTIVOS_DE_INDISPONIBILIDADE,
  ORIGENS_DA_RESERVA,
  TEMPO,
} from '../constants.js';
import {
  agendaDoRecurso,
  comoAgendamento,
  fusoDoTenant,
  idOuNulo,
  instanteDoCampo,
  janelaDeLeitura,
  recursoDoPedido,
  servicoDoPedido,
} from './disponibilidade.service.js';
import {
  erroCampoInvalido,
  erroDuracaoInvalida,
  erroEstadoDaReserva,
  erroFimNaoBateComServico,
  erroHorarioIndisponivel,
  erroMinutoQuebrado,
  erroReservaNaoEncontrada,
} from './erros.js';
import {
  eventoReservaCancelada,
  eventoReservaConfirmada,
  eventoReservaCriada,
  eventoReservaRemarcada,
} from './eventos-da-agenda.js';
import { avaliarHorario } from './horarios-livres.js';

/**
 * @typedef {import('../adapters/agenda-reservas.repository.js').ReservaRow} ReservaRow
 *
 * @typedef {object} Reserva  a reserva como sai do C14 (instantes em ISO 8601 UTC)
 * @property {string} id
 * @property {string} recursoId
 * @property {string | null} servicoId
 * @property {string | null} pessoaId
 * @property {string | null} oportunidadeId  S3-A02: o negócio do CRM, só para consulta
 * @property {string} inicio
 * @property {string} fim
 * @property {string} ocupadoAte  fim + o intervalo do serviço (o recurso fica ocupado até aqui)
 * @property {'pendente_confirmacao' | 'confirmada' | 'cancelada'} estado
 * @property {string | null} expiraEm  só na pendente
 * @property {'bot' | 'equipe' | 'automacao'} origem
 * @property {string | null} criadoPorId
 * @property {string | null} confirmadaEm
 * @property {string | null} confirmadaPeloClienteEm  S2-B06: o cliente confirmou pelo botão do lembrete
 * @property {string | null} canceladaEm
 * @property {string | null} canceladaPorId
 * @property {'cliente' | 'equipe' | 'expirada' | null} motivoCancelamento
 * @property {string} criadaEm
 * @property {string} atualizadaEm
 */

/** Sinaliza, para fora da transação, um conflito que o banco apontou na gravação. */
class ConflitoNaGravacao extends Error {
  /** @param {'horario' | 'chave'} tipo */
  constructor(tipo) {
    super(tipo);
    this.tipo = tipo;
  }
}

/** @param {Date | null} data */
const iso = (data) => (data ? new Date(data).toISOString() : null);

/**
 * @param {ReservaRow} linha
 * @returns {Reserva}
 */
export function formatarReserva(linha) {
  return {
    id: linha.id,
    recursoId: linha.recurso_id,
    servicoId: linha.servico_id,
    pessoaId: linha.pessoa_id,
    oportunidadeId: linha.oportunidade_id,
    inicio: iso(linha.inicio),
    fim: iso(linha.fim),
    ocupadoAte: iso(linha.ocupado_ate),
    estado: /** @type {Reserva['estado']} */ (linha.estado),
    expiraEm: iso(linha.expira_em),
    origem: /** @type {Reserva['origem']} */ (linha.origem),
    criadoPorId: linha.criado_por_id,
    confirmadaEm: iso(linha.confirmada_em),
    confirmadaPeloClienteEm: iso(linha.confirmada_pelo_cliente_em),
    canceladaEm: iso(linha.cancelada_em),
    canceladaPorId: linha.cancelada_por_id,
    motivoCancelamento: /** @type {Reserva['motivoCancelamento']} */ (linha.motivo_cancelamento),
    criadaEm: iso(linha.created_at),
    atualizadaEm: iso(linha.updated_at),
  };
}

/** @param {ReservaRow} linha  @param {Date} agora */
const pendenteVencida = (linha, agora) =>
  linha.estado === ESTADOS_DA_RESERVA.PENDENTE && new Date(linha.expira_em) <= agora;

/**
 * @param {unknown} valor
 * @param {readonly string[]} aceitos
 * @param {string} campo
 * @param {string} [padrao]
 */
function daLista(valor, aceitos, campo, padrao) {
  const lido = valor ?? padrao;

  if (!aceitos.includes(/** @type {string} */ (lido))) {
    throw erroCampoInvalido(campo, `Use um de: ${aceitos.join(', ')}`);
  }

  return /** @type {string} */ (lido);
}

/** @param {unknown} chave */
function chaveDoPedido(chave) {
  const texto = typeof chave === 'string' ? chave.trim() : '';

  if (texto.length === 0 || texto.length > LIMITES_DA_RESERVA.CHAVE_MAXIMA) {
    throw erroCampoInvalido(
      'chaveDeIdempotencia',
      `Informe a chave de idempotência (até ${LIMITES_DA_RESERVA.CHAVE_MAXIMA} caracteres)`,
    );
  }

  return texto;
}

/** @param {unknown} minutos */
function expiracaoDoPedido(minutos) {
  const lido = minutos ?? LIMITES_DA_RESERVA.EXPIRACAO_PADRAO_MINUTOS;

  if (
    !Number.isInteger(lido) ||
    lido < LIMITES_DA_RESERVA.EXPIRACAO_MINIMA_MINUTOS ||
    lido > LIMITES_DA_RESERVA.EXPIRACAO_MAXIMA_MINUTOS
  ) {
    throw erroCampoInvalido(
      'expiraEmMinutos',
      `A pendente expira entre ${LIMITES_DA_RESERVA.EXPIRACAO_MINIMA_MINUTOS} e ${LIMITES_DA_RESERVA.EXPIRACAO_MAXIMA_MINUTOS} minutos`,
    );
  }

  return /** @type {number} */ (lido);
}

/** @param {number} ms  @param {string} campo */
function exigirMinutoCheio(ms, campo) {
  if (ms % TEMPO.MS_POR_MINUTO !== 0) {
    throw erroMinutoQuebrado(campo);
  }
}

/**
 * O fim do atendimento: com serviço, início + duração (o `fim` informado tem de bater); sem
 * serviço, o `fim` informado ou `duracaoMinutos`.
 *
 * @param {{ fim?: unknown, duracaoMinutos?: unknown }} pedido
 * @param {number} inicio
 * @param {{ id: string | null, duracaoMinutos: number }} servico
 * @param {string} fuso
 */
function fimDoPedido(pedido, inicio, servico, fuso) {
  const temFim = pedido.fim !== null && pedido.fim !== undefined;
  const fimInformado = temFim ? instanteDoCampo(pedido.fim, fuso, 'fim') : null;

  if (servico.id) {
    const fim = inicio + servico.duracaoMinutos * TEMPO.MS_POR_MINUTO;

    if (fimInformado !== null && fimInformado !== fim) {
      throw erroFimNaoBateComServico();
    }

    return fim;
  }

  const fim = fimInformado ?? inicio + servico.duracaoMinutos * TEMPO.MS_POR_MINUTO;
  const minutos = (fim - inicio) / TEMPO.MS_POR_MINUTO;

  if (
    !Number.isInteger(minutos) ||
    minutos < LIMITES_AGENDA.DURACAO_MINIMA_MINUTOS ||
    minutos > LIMITES_AGENDA.DURACAO_MAXIMA_MINUTOS
  ) {
    throw erroDuracaoInvalida(temFim ? 'fim' : 'duracaoMinutos');
  }

  return fim;
}

/**
 * A mesma chave só devolve a reserva se o pedido for o mesmo (recurso e início); senão, 409.
 *
 * @param {ReservaRow} existente
 * @param {{ recursoId: string, inicio: number }} pedido
 */
function repeticao(existente, pedido) {
  const mesma =
    existente.recurso_id === pedido.recursoId &&
    new Date(existente.inicio).getTime() === pedido.inicio;

  if (!mesma) {
    throw erroEstadoDaReserva(
      'chave_reutilizada',
      'Essa chave de idempotência já foi usada em outra reserva',
    );
  }

  return { reserva: formatarReserva(existente), criada: false };
}

/**
 * Expira (sob a trava) as pendentes vencidas do recurso e publica o cancelamento delas.
 *
 * @param {import('../adapters/agenda-reservas.repository.js').Tx} tx
 * @param {string} tenantId
 * @param {string | null} recursoId
 * @param {Date} agora
 */
async function expirarNaTransacao(tx, tenantId, recursoId, agora) {
  const expiradas = await expirarPendentesVencidas(tx, tenantId, {
    recursoId,
    agora,
    motivo: MOTIVOS_DE_CANCELAMENTO.EXPIRADA,
  });

  if (expiradas.length > 0) {
    await publicarEventosDaAgenda(tx, tenantId, expiradas.map(eventoReservaCancelada));
  }

  return expiradas.length;
}

/**
 * Confere o horário com tudo o que vale para o recurso, lendo as reservas na transação (depois
 * da trava). Lança 409 com o motivo quando não serve.
 */
async function conferirHorario(tx, tenantId, contexto) {
  const { recurso, servico, agenda, fuso, inicio, fim, agora, exceto = null } = contexto;
  const reservas = await listarReservasAtivas(tx, tenantId, {
    recursoIds: [recurso.id],
    ...janelaDeLeitura(inicio, fim),
    agora,
    exceto,
  });
  const avaliacao = avaliarHorario({
    fuso,
    inicio,
    agora,
    servico: {
      duracaoMinutos: (fim - inicio) / TEMPO.MS_POR_MINUTO,
      intervaloMinutos: servico.intervaloMinutos,
    },
    ...agenda,
    agendamentos: reservas.map(comoAgendamento),
  });

  if (!avaliacao.livre) {
    throw erroHorarioIndisponivel(avaliacao.motivo);
  }
}

/**
 * @typedef {object} PedidoDeReserva
 * @property {string} recursoId
 * @property {string} [servicoId]  dá a duração e o intervalo depois do atendimento
 * @property {number} [duracaoMinutos]  sem serviço e sem `fim`
 * @property {Date | string} inicio  ISO com fuso ou `AAAA-MM-DDTHH:MM` no relógio do tenant
 * @property {Date | string} [fim]  com serviço, tem de bater com a duração
 * @property {string} [pessoaId]  a pessoa do CRM (só o id)
 * @property {string} [oportunidadeId]  o negócio do CRM (só o id; quem chama confere que é da pessoa)
 * @property {'bot' | 'equipe' | 'automacao'} origem
 * @property {string} chaveDeIdempotencia  a mesma chave devolve a mesma reserva
 * @property {'pendente_confirmacao' | 'confirmada'} [estado]  padrão `confirmada`
 * @property {number} [expiraEmMinutos]  só a pendente (padrão 30, de 1 a 10080)
 * @property {string} [criadoPorId]  o usuário (pessoa da equipe ou o BOT)
 */

/**
 * C14 `reservarHorario`.
 *
 * @param {string} tenantId
 * @param {PedidoDeReserva} pedido
 * @param {{ agora?: Date }} [opcoes]
 * @returns {Promise<{ reserva: Reserva, criada: boolean }>}
 */
export async function reservarHorario(tenantId, pedido, opcoes = {}) {
  const chave = chaveDoPedido(pedido.chaveDeIdempotencia);
  const recursoId = idOuNulo(pedido.recursoId, 'recursoId');
  const fuso = await fusoDoTenant(tenantId);
  const inicio = instanteDoCampo(pedido.inicio, fuso, 'inicio');
  const existente = await buscarReservaPorChave(null, tenantId, chave);

  if (existente) {
    return repeticao(existente, { recursoId, inicio });
  }

  const origem = daLista(pedido.origem, Object.values(ORIGENS_DA_RESERVA), 'origem');
  const estado = daLista(
    pedido.estado,
    [ESTADOS_DA_RESERVA.PENDENTE, ESTADOS_DA_RESERVA.CONFIRMADA],
    'estado',
    ESTADOS_DA_RESERVA.CONFIRMADA,
  );
  const pessoaId = idOuNulo(pedido.pessoaId, 'pessoaId');
  const oportunidadeId = idOuNulo(pedido.oportunidadeId, 'oportunidadeId');
  const criadoPorId = idOuNulo(pedido.criadoPorId, 'criadoPorId');
  const expiraEmMinutos = expiracaoDoPedido(pedido.expiraEmMinutos);
  const servico = await servicoDoPedido(tenantId, pedido);
  const recurso = await recursoDoPedido(tenantId, recursoId, servico);

  exigirMinutoCheio(inicio, 'inicio');

  const fim = fimDoPedido(pedido, inicio, servico, fuso);
  const agenda = await agendaDoRecurso(tenantId, recurso, {
    de: new Date(inicio),
    ate: new Date(fim),
  });
  const agora = opcoes.agora ?? new Date();
  const pendente = estado === ESTADOS_DA_RESERVA.PENDENTE;

  try {
    return await naTravaDoRecurso(tenantId, recurso.id, async (tx) => {
      const repetida = await buscarReservaPorChave(tx, tenantId, chave);

      if (repetida) {
        return repeticao(repetida, { recursoId, inicio });
      }

      await expirarNaTransacao(tx, tenantId, recurso.id, agora);
      await conferirHorario(tx, tenantId, { recurso, servico, agenda, fuso, inicio, fim, agora });

      const gravada = await inserirReserva(tx, tenantId, {
        recursoId: recurso.id,
        servicoId: servico.id,
        pessoaId,
        oportunidadeId,
        inicio: new Date(inicio),
        fim: new Date(fim),
        ocupadoAte: new Date(fim + servico.intervaloMinutos * TEMPO.MS_POR_MINUTO),
        estado,
        expiraEm: pendente
          ? new Date(agora.getTime() + expiraEmMinutos * TEMPO.MS_POR_MINUTO)
          : null,
        origem,
        chave,
        criadoPorId,
        confirmadaEm: pendente ? null : agora,
      });

      if ('conflito' in gravada) {
        throw new ConflitoNaGravacao(gravada.conflito);
      }

      await publicarEventosDaAgenda(tx, tenantId, [eventoReservaCriada(gravada)]);

      return { reserva: formatarReserva(gravada), criada: true };
    });
  } catch (erro) {
    if (!(erro instanceof ConflitoNaGravacao)) {
      throw erro;
    }

    if (erro.tipo === 'horario') {
      throw erroHorarioIndisponivel(MOTIVOS_DE_INDISPONIBILIDADE.OCUPADO);
    }

    // A mesma chave gravada ao mesmo tempo por outro recurso: a que entrou vale.
    const vencedora = await buscarReservaPorChave(null, tenantId, chave);

    return repeticao(vencedora, { recursoId, inicio });
  }
}

/**
 * Lê e trava a reserva para mudar; 404 se não existe.
 *
 * @param {import('../adapters/agenda-reservas.repository.js').Tx} tx
 * @param {string} tenantId
 * @param {string} reservaId
 */
async function reservaParaMudar(tx, tenantId, reservaId) {
  const linha = await buscarReservaParaMudar(tx, tenantId, reservaId);

  if (!linha) {
    throw erroReservaNaoEncontrada();
  }

  return linha;
}

/** @param {unknown} reservaId */
function idDaReserva(reservaId) {
  const id = idOuNulo(reservaId, 'reservaId');

  if (!id) {
    throw erroReservaNaoEncontrada();
  }

  return id;
}

const erroCancelada = () => erroEstadoDaReserva('cancelada', 'A reserva está cancelada');
const erroExpirada = () =>
  erroEstadoDaReserva('expirada', 'A reserva pendente expirou; reserve de novo');

/**
 * C14 `confirmarReserva`: pendente (não vencida) → confirmada. Já confirmada: `mudou: false`.
 *
 * @param {string} tenantId
 * @param {{ reservaId: string }} pedido
 * @param {{ agora?: Date }} [opcoes]
 * @returns {Promise<{ reserva: Reserva, mudou: boolean }>}
 */
export async function confirmarReserva(tenantId, { reservaId }, opcoes = {}) {
  const id = idDaReserva(reservaId);
  const agora = opcoes.agora ?? new Date();

  return naTransacaoDaAgenda(tenantId, async (tx) => {
    const linha = await reservaParaMudar(tx, tenantId, id);

    if (linha.estado === ESTADOS_DA_RESERVA.CONFIRMADA) {
      return { reserva: formatarReserva(linha), mudou: false };
    }

    if (linha.estado === ESTADOS_DA_RESERVA.CANCELADA) {
      throw erroCancelada();
    }

    if (pendenteVencida(linha, agora)) {
      throw erroExpirada();
    }

    const confirmada = await mudarEstadoDaReserva(tx, tenantId, id, {
      estado: ESTADOS_DA_RESERVA.CONFIRMADA,
      confirmadaEm: agora,
    });

    await publicarEventosDaAgenda(tx, tenantId, [eventoReservaConfirmada(confirmada)]);

    return { reserva: formatarReserva(confirmada), mudou: true };
  });
}

/**
 * C14 `cancelarReserva`: libera o horário. Já cancelada: `mudou: false` (idempotente).
 *
 * @param {string} tenantId
 * @param {{ reservaId: string, motivo: 'cliente' | 'equipe', canceladaPorId?: string }} pedido
 * @param {{ agora?: Date }} [opcoes]
 * @returns {Promise<{ reserva: Reserva, mudou: boolean }>}
 */
export async function cancelarReserva(tenantId, pedido, opcoes = {}) {
  const id = idDaReserva(pedido.reservaId);
  const motivo = daLista(
    pedido.motivo,
    [MOTIVOS_DE_CANCELAMENTO.CLIENTE, MOTIVOS_DE_CANCELAMENTO.EQUIPE],
    'motivo',
  );
  const canceladaPorId = idOuNulo(pedido.canceladaPorId, 'canceladaPorId');
  const agora = opcoes.agora ?? new Date();

  return naTransacaoDaAgenda(tenantId, async (tx) => {
    const linha = await reservaParaMudar(tx, tenantId, id);

    if (linha.estado === ESTADOS_DA_RESERVA.CANCELADA) {
      return { reserva: formatarReserva(linha), mudou: false };
    }

    const cancelada = await mudarEstadoDaReserva(tx, tenantId, id, {
      estado: ESTADOS_DA_RESERVA.CANCELADA,
      canceladaEm: agora,
      motivo: pendenteVencida(linha, agora) ? MOTIVOS_DE_CANCELAMENTO.EXPIRADA : motivo,
      canceladaPorId,
    });

    await publicarEventosDaAgenda(tx, tenantId, [eventoReservaCancelada(cancelada)]);

    return { reserva: formatarReserva(cancelada), mudou: true };
  });
}

/**
 * C14 `remarcarReserva`: muda o início no mesmo recurso, mantendo a duração e o intervalo da
 * reserva. Mesmo horário: `mudou: false`. Confere tudo como uma reserva nova (a própria reserva
 * não conta como ocupação).
 *
 * @param {string} tenantId
 * @param {{ reservaId: string, inicio: Date | string }} pedido
 * @param {{ agora?: Date }} [opcoes]
 * @returns {Promise<{ reserva: Reserva, mudou: boolean }>}
 */
export async function remarcarReserva(tenantId, pedido, opcoes = {}) {
  const id = idDaReserva(pedido.reservaId);
  const atual = await buscarReserva(tenantId, id);

  if (!atual) {
    throw erroReservaNaoEncontrada();
  }

  const fuso = await fusoDoTenant(tenantId);
  const inicio = instanteDoCampo(pedido.inicio, fuso, 'inicio');

  exigirMinutoCheio(inicio, 'inicio');

  const duracaoMs = new Date(atual.fim).getTime() - new Date(atual.inicio).getTime();
  const intervaloMs = new Date(atual.ocupado_ate).getTime() - new Date(atual.fim).getTime();
  const fim = inicio + duracaoMs;
  const servico = {
    id: null,
    nome: null,
    duracaoMinutos: 0,
    intervaloMinutos: intervaloMs / TEMPO.MS_POR_MINUTO,
  };
  const recurso = await recursoDoPedido(tenantId, atual.recurso_id, servico);
  const agenda = await agendaDoRecurso(tenantId, recurso, {
    de: new Date(inicio),
    ate: new Date(fim),
  });
  const agora = opcoes.agora ?? new Date();

  try {
    return await naTravaDoRecurso(tenantId, recurso.id, async (tx) => {
      const linha = await reservaParaMudar(tx, tenantId, id);

      if (linha.estado === ESTADOS_DA_RESERVA.CANCELADA) {
        throw erroCancelada();
      }

      if (pendenteVencida(linha, agora)) {
        throw erroExpirada();
      }

      if (new Date(linha.inicio).getTime() === inicio) {
        return { reserva: formatarReserva(linha), mudou: false };
      }

      await expirarNaTransacao(tx, tenantId, recurso.id, agora);

      await conferirHorario(tx, tenantId, {
        recurso,
        servico,
        agenda,
        fuso,
        inicio,
        fim,
        agora,
        exceto: id,
      });

      const remarcada = await mudarHorarioDaReserva(tx, tenantId, id, {
        inicio: new Date(inicio),
        fim: new Date(fim),
        ocupadoAte: new Date(fim + intervaloMs),
      });

      if ('conflito' in remarcada) {
        throw new ConflitoNaGravacao(remarcada.conflito);
      }

      await publicarEventosDaAgenda(tx, tenantId, [
        eventoReservaRemarcada(remarcada, { inicio: linha.inicio, fim: linha.fim }),
      ]);

      return { reserva: formatarReserva(remarcada), mudou: true };
    });
  } catch (erro) {
    if (erro instanceof ConflitoNaGravacao) {
      throw erroHorarioIndisponivel(MOTIVOS_DE_INDISPONIBILIDADE.OCUPADO);
    }

    throw erro;
  }
}

/**
 * C14 `obterReserva`.
 *
 * @param {string} tenantId
 * @param {string} reservaId
 * @returns {Promise<Reserva>}
 */
export async function obterReserva(tenantId, reservaId) {
  const linha = await buscarReserva(tenantId, idDaReserva(reservaId));

  if (!linha) {
    throw erroReservaNaoEncontrada();
  }

  return formatarReserva(linha);
}

/**
 * C14 `expirarReservasPendentes`: cancela (motivo `expirada`) as pendentes vencidas do tenant,
 * com o evento de cada uma. Idempotente; para a varredura de um worker.
 *
 * @param {string} tenantId
 * @param {{ agora?: Date }} [opcoes]
 * @returns {Promise<{ expiradas: number }>}
 */
export async function expirarReservasPendentes(tenantId, opcoes = {}) {
  const agora = opcoes.agora ?? new Date();
  const expiradas = await naTransacaoDaAgenda(tenantId, (tx) =>
    expirarNaTransacao(tx, tenantId, null, agora),
  );

  return { expiradas };
}
