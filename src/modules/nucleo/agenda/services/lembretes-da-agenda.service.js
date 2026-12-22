/**
 * @file SERVICE: a agenda a serviço dos lembretes (S2-B06, C14 v1.3, aditivo): as reservas
 * confirmadas numa janela (a varredura do worker de lembretes) e o carimbo de que o cliente
 * confirmou a presença pelo botão do lembrete. Nada aqui envia mensagem: quem envia é o
 * atendimento. A confirmação do cliente NÃO muda o estado da reserva, a etapa do negócio nem o
 * estado do bot (decisão 7): só grava o carimbo e publica um evento.
 */
import { publicarEventosDaAgenda } from '../adapters/agenda-eventos.repository.js';
import {
  buscarReservasComNomes,
  carimbarConfirmacaoDoCliente,
  listarConfirmadasDaPessoa,
  listarConfirmadasNaJanela,
  tenantsComReservaNaJanela,
} from '../adapters/agenda-lembretes.repository.js';
import {
  buscarReservaParaMudar,
  naTransacaoDaAgenda,
} from '../adapters/agenda-reservas.repository.js';
import { ESTADOS_DA_RESERVA } from '../constants.js';
import { fusoDoTenant } from './disponibilidade.service.js';
import { erroCampoInvalido, erroEstadoDaReserva, erroReservaNaoEncontrada } from './erros.js';
import { eventoReservaConfirmadaPeloCliente } from './eventos-da-agenda.js';
import { partesLocais } from './fuso.js';
import { formatarReserva } from './reservas.service.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const LIMITE_PADRAO = 200;
const LIMITE_MAXIMO = 500;
const CASAS_DA_DATA = 2;

/** Motivos do 409 de `confirmarPeloCliente` (`details.motivo`). */
export const MOTIVOS_DA_CONFIRMACAO_DO_CLIENTE = Object.freeze({
  NAO_CONFIRMADA: 'reserva_nao_confirmada',
  JA_PASSOU: 'reserva_ja_passou',
});

const dois = (numero) => String(numero).padStart(CASAS_DA_DATA, '0');

/** @param {unknown} valor @param {string} campo */
function umId(valor, campo) {
  if (typeof valor !== 'string' || !UUID.test(valor)) {
    throw erroCampoInvalido(campo, 'Informe um id válido');
  }

  return valor;
}

/** @param {unknown} valor @param {string} campo @returns {Date} */
function umInstante(valor, campo) {
  const data = valor instanceof Date ? valor : new Date(/** @type {string} */ (valor));

  if (Number.isNaN(data.getTime())) {
    throw erroCampoInvalido(campo, 'Informe uma data e hora válidas');
  }

  return data;
}

/**
 * @typedef {object} ReservaDoLembrete
 * @property {string} id
 * @property {string | null} pessoaId
 * @property {string | null} servicoId
 * @property {string | null} servicoNome
 * @property {string} recursoNome
 * @property {string | null} endereco  da unidade (o próprio recurso ou a unidade dele)
 * @property {string | null} linkDoMapa
 * @property {string | null} instrucoesDePreparo  do serviço
 * @property {string | null} profissionalUsuarioId  usuário ligado ao recurso, se houver
 * @property {string} inicio  ISO em UTC
 * @property {string} fim  ISO em UTC
 * @property {string} data  `AAAA-MM-DD` no relógio do negócio
 * @property {string} hora  `HH:MM` no relógio do negócio
 * @property {string} estado
 * @property {string | null} confirmadaPeloClienteEm
 * @property {string} criadaEm
 */

/**
 * @param {import('../adapters/agenda-lembretes.repository.js').ReservaParaLembrar} linha
 * @param {string} fuso
 * @returns {ReservaDoLembrete}
 */
function paraOLembrete(linha, fuso) {
  const inicio = new Date(linha.inicio);
  const { ano, mes, dia, hora, minuto } = partesLocais(inicio.getTime(), fuso);

  return {
    id: linha.id,
    pessoaId: linha.pessoa_id,
    servicoId: linha.servico_id,
    servicoNome: linha.servico_nome,
    recursoNome: linha.recurso_nome,
    endereco: linha.endereco,
    linkDoMapa: linha.link_do_mapa,
    instrucoesDePreparo: linha.instrucoes_preparo,
    profissionalUsuarioId: linha.profissional_usuario_id,
    inicio: inicio.toISOString(),
    fim: new Date(linha.fim).toISOString(),
    data: `${ano}-${dois(mes)}-${dois(dia)}`,
    hora: `${dois(hora)}:${dois(minuto)}`,
    estado: linha.estado,
    confirmadaPeloClienteEm: linha.confirmada_pelo_cliente_em
      ? new Date(linha.confirmada_pelo_cliente_em).toISOString()
      : null,
    criadaEm: new Date(linha.created_at).toISOString(),
  };
}

/**
 * C14 `tenantsComReservaParaLembrar`: tenants com reserva confirmada começando na janela. Para o
 * worker (varre todos os tenants, só ids).
 *
 * @param {{ de: Date | string, ate: Date | string }} janela
 * @returns {Promise<string[]>}
 */
export function tenantsComReservaParaLembrar(janela) {
  return tenantsComReservaNaJanela({
    de: umInstante(janela?.de, 'de'),
    ate: umInstante(janela?.ate, 'ate'),
  });
}

/**
 * C14 `reservasParaLembrar`: as reservas CONFIRMADAS do tenant que começam depois de `de` e até
 * `ate`, em ordem de início, com o dia e a hora no relógio do negócio e os nomes do serviço e do
 * recurso. Consulta indexada por janela (migration 0170).
 *
 * @param {string} tenantId
 * @param {{ de: Date | string, ate: Date | string, limite?: number }} pedido
 * @returns {Promise<{ fuso: string, itens: ReservaDoLembrete[] }>}
 */
export async function reservasParaLembrar(tenantId, pedido) {
  const de = umInstante(pedido?.de, 'de');
  const ate = umInstante(pedido?.ate, 'ate');
  const limite = Math.min(Number(pedido?.limite ?? LIMITE_PADRAO) || LIMITE_PADRAO, LIMITE_MAXIMO);
  const fuso = await fusoDoTenant(tenantId);
  const linhas = await listarConfirmadasNaJanela(tenantId, { de, ate, limite });

  return { fuso, itens: linhas.map((linha) => paraOLembrete(linha, fuso)) };
}

/**
 * C14 `reservasPorId`: as reservas do tenant pelos ids (qualquer estado), com os mesmos campos
 * de `reservasParaLembrar`. Id de outro tenant ou inexistente não volta.
 *
 * @param {string} tenantId
 * @param {{ ids: string[] }} pedido
 * @returns {Promise<{ fuso: string, itens: ReservaDoLembrete[] }>}
 */
export async function reservasPorId(tenantId, pedido) {
  if (!Array.isArray(pedido?.ids)) {
    throw erroCampoInvalido('ids', 'Informe a lista de ids');
  }

  const ids = pedido.ids.map((id) => umId(id, 'ids'));
  const fuso = await fusoDoTenant(tenantId);
  const linhas = await buscarReservasComNomes(tenantId, ids);

  return { fuso, itens: linhas.map((linha) => paraOLembrete(linha, fuso)) };
}

/**
 * C14 `reservasDaPessoaParaLembrar` (S3-A06): as reservas CONFIRMADAS da pessoa que ainda não
 * terminaram, com os mesmos campos de `reservasParaLembrar`.
 *
 * @param {string} tenantId
 * @param {{ pessoaId: string, de: Date | string }} pedido
 * @returns {Promise<{ fuso: string, itens: ReservaDoLembrete[] }>}
 */
export async function reservasDaPessoaParaLembrar(tenantId, pedido) {
  const pessoaId = umId(pedido?.pessoaId, 'pessoaId');
  const de = umInstante(pedido?.de, 'de');
  const fuso = await fusoDoTenant(tenantId);
  const linhas = await listarConfirmadasDaPessoa(tenantId, { pessoaId, de, limite: LIMITE_PADRAO });

  return { fuso, itens: linhas.map((linha) => paraOLembrete(linha, fuso)) };
}

/**
 * C14 `confirmarPeloCliente`: o cliente confirmou a presença (botão "Confirmo" do lembrete).
 * Só a reserva CONFIRMADA e que ainda não começou; com `pessoaId`, só a reserva dessa pessoa (404
 * para outra). Idempotente: confirmar de novo não muda nada (`mudou: false`). Não muda o estado
 * da reserva. Publica `agenda.reserva_confirmada_pelo_cliente` na mesma transação.
 *
 * @param {string} tenantId
 * @param {{ reservaId: string, pessoaId?: string }} pedido
 * @param {{ agora?: Date }} [opcoes]
 * @returns {Promise<{ reserva: import('./reservas.service.js').Reserva, mudou: boolean }>}
 */
export async function confirmarPeloCliente(tenantId, pedido, opcoes = {}) {
  const reservaId = umId(pedido?.reservaId, 'reservaId');
  const pessoaId = pedido?.pessoaId === undefined ? null : umId(pedido.pessoaId, 'pessoaId');
  const agora = opcoes.agora ?? new Date();

  return naTransacaoDaAgenda(tenantId, async (tx) => {
    const linha = await buscarReservaParaMudar(tx, tenantId, reservaId);

    if (!linha || (pessoaId && linha.pessoa_id !== pessoaId)) {
      throw erroReservaNaoEncontrada();
    }

    if (linha.estado !== ESTADOS_DA_RESERVA.CONFIRMADA) {
      throw erroEstadoDaReserva(
        MOTIVOS_DA_CONFIRMACAO_DO_CLIENTE.NAO_CONFIRMADA,
        'Só uma reserva confirmada pode ter a presença confirmada pelo cliente',
      );
    }

    if (new Date(linha.inicio) <= agora) {
      throw erroEstadoDaReserva(
        MOTIVOS_DA_CONFIRMACAO_DO_CLIENTE.JA_PASSOU,
        'Esta reserva já começou',
      );
    }

    if (linha.confirmada_pelo_cliente_em) {
      return { reserva: formatarReserva(linha), mudou: false };
    }

    const carimbada = await carimbarConfirmacaoDoCliente(tx, tenantId, reservaId, agora);

    await publicarEventosDaAgenda(tx, tenantId, [eventoReservaConfirmadaPeloCliente(carimbada)]);

    return { reserva: formatarReserva(carimbada), mudou: true };
  });
}
