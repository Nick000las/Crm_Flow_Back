/**
 * @file SERVICE: os eventos do CRM na linha do tempo de uma pessoa (E04): atividades, orçamentos
 * dos negócios dela e formulários respondidos. Pessoa oculta ao papel ou de outro tenant: 404.
 * Orçamento de funil oculto ao papel não sai. Devolve só o que a linha do tempo mostra; a
 * intercalação com as outras fontes e o cursor global ficam com o atendimento.
 * @layer service
 */
import { erroNaoEncontrado } from '#core/errors/app-error.js';

import {
  listarAtividadesDaPessoaParaHistorico,
  listarFormulariosDaPessoaParaHistorico,
  listarOrcamentosDaPessoaParaHistorico,
} from '../adapters/historico-da-pessoa.repository.js';
import { pessoaVisivelParaOPapel } from './api-publica-visibilidade.service.js';
import { pipelinesOcultos } from './visibilidade-pipeline.service.js';

/** Tipos de evento que o CRM entrega ao histórico. */
export const TIPOS_DO_HISTORICO_DO_CRM = Object.freeze({
  ATIVIDADE: 'atividade',
  ORCAMENTO: 'orcamento',
  FORMULARIO: 'formulario',
});

/**
 * @typedef {{ tipo: 'atividade', id: string, instante: string, titulo: string, tipoDaAtividade: string }
 *   | { tipo: 'orcamento', id: string, instante: string, numero: number, situacao: string }
 *   | { tipo: 'formulario', id: string, instante: string, formNome: string }} EventoDoCrm
 */

/**
 * Os eventos do CRM da pessoa, até `quantos` por tipo, do mais novo para o mais antigo (cada tipo
 * já vem na ordem; quem chama intercala).
 *
 * @param {string} tenantId
 * @param {string} pessoaId
 * @param {{ papel: string, tipos: string[], quantos: number,
 *   cursor: { instante: string, id: string } | null }} consulta
 * @returns {Promise<EventoDoCrm[]>}
 */
export async function listarEventosDaPessoaNoCrm(tenantId, pessoaId, consulta) {
  if (!(await pessoaVisivelParaOPapel(tenantId, pessoaId, consulta.papel))) {
    throw erroNaoEncontrado('Pessoa não encontrada');
  }

  const ocultos = await pipelinesOcultos(tenantId, consulta.papel);
  const pagina = { tenantId, pessoaId, quantos: consulta.quantos, cursor: consulta.cursor };
  const buscas = [];

  if (consulta.tipos.includes(TIPOS_DO_HISTORICO_DO_CRM.ATIVIDADE)) {
    buscas.push(
      listarAtividadesDaPessoaParaHistorico(pagina).then((linhas) =>
        linhas.map((linha) => ({
          tipo: TIPOS_DO_HISTORICO_DO_CRM.ATIVIDADE,
          id: linha.id,
          instante: linha.instante,
          titulo: linha.titulo,
          tipoDaAtividade: linha.tipo,
        })),
      ),
    );
  }

  if (consulta.tipos.includes(TIPOS_DO_HISTORICO_DO_CRM.ORCAMENTO)) {
    buscas.push(
      listarOrcamentosDaPessoaParaHistorico({ ...pagina, ocultos }).then((linhas) =>
        linhas.map((linha) => ({
          tipo: TIPOS_DO_HISTORICO_DO_CRM.ORCAMENTO,
          id: linha.id,
          instante: linha.instante,
          numero: linha.numero,
          situacao: linha.situacao,
        })),
      ),
    );
  }

  if (consulta.tipos.includes(TIPOS_DO_HISTORICO_DO_CRM.FORMULARIO)) {
    buscas.push(
      listarFormulariosDaPessoaParaHistorico(pagina).then((linhas) =>
        linhas.map((linha) => ({
          tipo: TIPOS_DO_HISTORICO_DO_CRM.FORMULARIO,
          id: linha.id,
          instante: linha.instante,
          formNome: linha.formNome,
        })),
      ),
    );
  }

  return (await Promise.all(buscas)).flat();
}
