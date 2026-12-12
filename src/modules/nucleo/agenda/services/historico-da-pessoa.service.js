/**
 * @file SERVICE: as reservas da pessoa na linha do tempo (E04). Pessoa oculta ao papel (C3) ou de
 * outro tenant: 404. Devolve id, estado, serviço e instante; o título e a intercalação ficam com o
 * atendimento.
 * @layer service
 */
import { erroNaoEncontrado } from '#core/errors/app-error.js';
import { obterApiPublica } from '#core/registry/modules.js';

import { listarReservasDaPessoaParaHistorico } from '../adapters/agenda-reservas-da-pessoa.repository.js';

/** @returns {any} */
const apiDoCrm = () => obterApiPublica('crm');

/**
 * @param {string} tenantId
 * @param {string} pessoaId
 * @param {{ papel: string, quantos: number, cursor: { instante: string, id: string } | null }} consulta
 */
export async function listarEventosDeReservasDaPessoa(tenantId, pessoaId, consulta) {
  if (!(await apiDoCrm().pessoaVisivelParaOPapel(tenantId, pessoaId, consulta.papel))) {
    throw erroNaoEncontrado('Pessoa não encontrada');
  }

  return listarReservasDaPessoaParaHistorico(tenantId, pessoaId, {
    quantos: consulta.quantos,
    cursor: consulta.cursor,
  });
}
