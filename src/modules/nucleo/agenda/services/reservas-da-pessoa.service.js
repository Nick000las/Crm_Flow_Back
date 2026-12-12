/**
 * @file C14 `reservasAtivasDaPessoa` (S2-B05): as próximas reservas ativas de uma pessoa do CRM,
 * com o dia e a hora no relógio do negócio e o nome do recurso e do serviço. É a leitura que o
 * bot usa para mostrar ao modelo os agendamentos do cliente da conversa e para achar, em código,
 * a reserva que ele pede para confirmar, remarcar ou cancelar (só da própria pessoa).
 */
import { listarProximasDaPessoa } from '../adapters/agenda-reservas-da-pessoa.repository.js';
import { TEMPO } from '../constants.js';
import { fusoDoTenant } from './disponibilidade.service.js';
import { erroCampoInvalido } from './erros.js';
import { partesLocais } from './fuso.js';

const LIMITE_PADRAO = 10;
const LIMITE_MAXIMO = 50;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

/**
 * @typedef {object} ReservaDaPessoa
 * @property {string} id
 * @property {string} recursoId
 * @property {string} recursoNome
 * @property {string | null} servicoId
 * @property {string | null} servicoNome
 * @property {string | null} pessoaId
 * @property {string} inicio  ISO em UTC
 * @property {string} fim  ISO em UTC
 * @property {string} data  `AAAA-MM-DD` no relógio do negócio
 * @property {string} hora  `HH:MM` no relógio do negócio
 * @property {'pendente_confirmacao' | 'confirmada'} estado
 * @property {string | null} expiraEm
 * @property {string} origem
 */

const dois = (numero) => String(numero).padStart(TEMPO.CASAS_DATA, '0');

/** @param {Date} instante  @param {string} fuso */
function diaEHoraLocais(instante, fuso) {
  const { ano, mes, dia, hora, minuto } = partesLocais(instante.getTime(), fuso);

  return { data: `${ano}-${dois(mes)}-${dois(dia)}`, hora: `${dois(hora)}:${dois(minuto)}` };
}

/** @param {unknown} limite */
function limiteDoPedido(limite) {
  if (limite === undefined || limite === null) {
    return LIMITE_PADRAO;
  }

  if (!Number.isInteger(limite) || /** @type {number} */ (limite) < 1) {
    throw erroCampoInvalido('limite', `Informe um número de 1 a ${LIMITE_MAXIMO}`);
  }

  return Math.min(/** @type {number} */ (limite), LIMITE_MAXIMO);
}

/**
 * C14 `reservasAtivasDaPessoa`: confirmadas e pendentes não vencidas que ainda não terminaram, em
 * ordem de início. Pessoa sem reserva (ou de outro tenant): lista vazia.
 *
 * @param {string} tenantId
 * @param {{ pessoaId: string, limite?: number }} pedido
 * @param {{ agora?: Date }} [opcoes]
 * @returns {Promise<{ fuso: string, itens: ReservaDaPessoa[] }>}
 */
export async function reservasAtivasDaPessoa(tenantId, pedido, opcoes = {}) {
  const pessoaId = pedido?.pessoaId;

  if (typeof pessoaId !== 'string' || !UUID.test(pessoaId)) {
    throw erroCampoInvalido('pessoaId', 'Informe um id válido');
  }

  const limite = limiteDoPedido(pedido.limite);
  const fuso = await fusoDoTenant(tenantId);
  // A mesma leitura dos "próximos" da ficha da pessoa (S2-B08).
  const linhas = await listarProximasDaPessoa(tenantId, pessoaId, {
    agora: opcoes.agora ?? new Date(),
    limite,
  });

  return {
    fuso,
    itens: linhas.map((linha) => ({
      id: linha.id,
      recursoId: linha.recurso_id,
      recursoNome: linha.recurso_nome,
      servicoId: linha.servico_id,
      servicoNome: linha.servico_nome,
      pessoaId: linha.pessoa_id,
      inicio: new Date(linha.inicio).toISOString(),
      fim: new Date(linha.fim).toISOString(),
      ...diaEHoraLocais(new Date(linha.inicio), fuso),
      estado: /** @type {ReservaDaPessoa['estado']} */ (linha.estado),
      expiraEm: linha.expira_em ? new Date(linha.expira_em).toISOString() : null,
      origem: linha.origem,
    })),
  };
}
