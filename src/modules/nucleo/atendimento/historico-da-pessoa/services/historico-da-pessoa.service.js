/**
 * @file SERVICE: a linha do tempo de uma pessoa (E04): conversas e transbordos (com quem vê a
 * conversa), atividades, orçamentos e formulários (CRM) e agendamentos (agenda), em ordem
 * cronológica decrescente, com cursor e filtro por tipo. Pessoa oculta ao papel ou de outro tenant:
 * 404. Cada módulo entrega a sua parte pela API pública (sem importar tabela de outro módulo); aqui
 * só a visibilidade da conversa, a intercalação e o cursor.
 * @layer service
 */
import { erroNaoEncontrado } from '#core/errors/app-error.js';
import { obterApiPublica } from '#core/registry/modules.js';
import { ehGestao } from '#modules/nucleo/atendimento/inbox/visibilidade.js';

import {
  listarConversasDaPessoaParaHistorico,
  listarTransbordosDaPessoaParaHistorico,
} from '../adapters/historico-da-pessoa.repository.js';
import { LIMITES_DO_HISTORICO, TIPOS_DO_HISTORICO } from '../constants.js';
import { escreverCursorDoHistorico, lerCursorDoHistorico } from '../cursor.js';
import { intercalarHistorico, linhaDoHistorico } from '../titulos.js';

/** @returns {any} */
const apiDoCrm = () => obterApiPublica('crm');

/** @returns {any} */
const apiDaAgenda = () => obterApiPublica('agenda');

/**
 * @typedef {{ tenantId: string, userId: string, role: string }} Leitor
 * @typedef {{ tipo?: string | null, limite?: number, cursor?: string }} Consulta
 */

const TIPOS_DO_CRM = [
  TIPOS_DO_HISTORICO.ATIVIDADE,
  TIPOS_DO_HISTORICO.ORCAMENTO,
  TIPOS_DO_HISTORICO.FORMULARIO,
];

/**
 * Página da linha do tempo. `tipo` vazio: todos os tipos. O cursor só serve com o mesmo filtro.
 *
 * @param {Leitor} leitor
 * @param {string} pessoaId
 * @param {Consulta} [consulta]
 */
export async function consultarHistoricoDaPessoa(leitor, pessoaId, consulta = {}) {
  const { tenantId, userId, role } = leitor;
  const tipo = consulta.tipo ?? null;
  const limite = consulta.limite ?? LIMITES_DO_HISTORICO.PADRAO;

  if (!(await apiDoCrm().pessoaVisivelParaOPapel(tenantId, pessoaId, role))) {
    throw erroNaoEncontrado('Pessoa não encontrada');
  }

  const posicao = lerCursorDoHistorico(consulta.cursor, tipo);
  const quantos = limite + 1;
  const quer = (alvo) => tipo === null || tipo === alvo;
  const buscas = [];

  if (quer(TIPOS_DO_HISTORICO.CONVERSA)) {
    buscas.push(
      listarConversasDaPessoaParaHistorico({
        tenantId,
        pessoaId,
        quantos,
        cursor: posicao,
        leitor: { todas: ehGestao(role), usuarioId: userId },
      }).then((linhas) =>
        linhas.map((linha) => ({
          tipo: TIPOS_DO_HISTORICO.CONVERSA,
          id: linha.id,
          instante: linha.instante,
          canalTipo: linha.canalTipo,
        })),
      ),
    );
  }

  if (quer(TIPOS_DO_HISTORICO.TRANSBORDO)) {
    buscas.push(
      listarTransbordosDaPessoaParaHistorico({
        tenantId,
        pessoaId,
        quantos,
        cursor: posicao,
        leitor: { todas: ehGestao(role), usuarioId: userId },
      }).then((linhas) =>
        linhas.map((linha) => ({
          tipo: TIPOS_DO_HISTORICO.TRANSBORDO,
          id: linha.id,
          instante: linha.instante,
        })),
      ),
    );
  }

  const tiposDoCrm = TIPOS_DO_CRM.filter(quer);

  if (tiposDoCrm.length > 0) {
    buscas.push(
      apiDoCrm().listarEventosDaPessoaNoCrm(tenantId, pessoaId, {
        papel: role,
        tipos: tiposDoCrm,
        quantos,
        cursor: posicao,
      }),
    );
  }

  if (quer(TIPOS_DO_HISTORICO.AGENDAMENTO)) {
    buscas.push(
      apiDaAgenda()
        .listarEventosDeReservasDaPessoa(tenantId, pessoaId, {
          papel: role,
          quantos,
          cursor: posicao,
        })
        .then((linhas) =>
          linhas.map((linha) => ({
            tipo: TIPOS_DO_HISTORICO.AGENDAMENTO,
            id: linha.id,
            instante: linha.instante,
            estado: linha.estado,
            servicoNome: linha.servicoNome,
          })),
        ),
    );
  }

  const { pagina, temMais } = intercalarHistorico((await Promise.all(buscas)).flat(), limite);
  const ultimo = pagina.at(-1);

  return {
    itens: pagina.map(linhaDoHistorico),
    proximoCursor: temMais && ultimo ? escreverCursorDoHistorico(ultimo, tipo) : null,
  };
}
