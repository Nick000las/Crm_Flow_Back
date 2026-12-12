/**
 * @file Casos de teste do bot (S2-A16): o dono cadastra a conversa de entrada e o que a resposta
 * deve ou não conter, as ferramentas e o transbordo esperados. Até 100 casos por empresa (contados
 * sob trava do tenant), título único, versão na edição.
 * @layer service
 */
import { AppError, erroDeConflito, erroNaoEncontrado } from '#core/errors/app-error.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import {
  apagarCaso,
  atualizarCaso,
  comTransacaoDosTestes,
  contarCasos,
  definirAtivoDoCaso,
  inserirCaso,
  lerDosTestes,
  selecionarCasos,
  tituloEmUso,
} from '../adapters/testes.repository.js';
import { CODIGOS_DOS_TESTES, LIMITES_DOS_TESTES } from '../constants.js';

const MENSAGEM_NAO_ENCONTRADO = 'Caso de teste não encontrado.';

/** @param {import('../adapters/testes.repository.js').LinhaDoCaso} linha */
export function formatarCaso(linha) {
  return {
    id: linha.id,
    titulo: linha.titulo,
    mensagens: linha.mensagens,
    esperado: linha.esperado,
    ativo: linha.ativo,
    versao: linha.versao,
    criadoEm: linha.criadoEm,
    atualizadoEm: linha.atualizadoEm,
    atualizadoPorNome: linha.atualizadoPorNome ?? null,
  };
}

const tituloRepetido = () =>
  erroDeConflito('titulo', 'Já existe um caso com este título. Use outro título.');

function limiteAtingido() {
  return new AppError({
    statusCode: HTTP_STATUS.CONFLICT,
    code: ERROR_CODES.RESOURCE_CONFLICT,
    message: `Você chegou ao limite de ${LIMITES_DOS_TESTES.CASOS_POR_TENANT} casos. Apague um caso que não usa mais.`,
    details: { codigo: CODIGOS_DOS_TESTES.LIMITE_DE_CASOS },
  });
}

/** @param {string} tenantId */
export async function listarCasos(tenantId) {
  const linhas = await lerDosTestes(tenantId, (tx) => selecionarCasos(tx, tenantId, null));

  return {
    itens: linhas.map(formatarCaso),
    limite: LIMITES_DOS_TESTES.CASOS_POR_TENANT,
    limiteDeTurnos: LIMITES_DOS_TESTES.TURNOS_POR_CASO,
  };
}

/**
 * @param {string} tenantId
 * @param {string} id
 */
export async function obterCaso(tenantId, id) {
  const [linha] = await lerDosTestes(tenantId, (tx) => selecionarCasos(tx, tenantId, id));

  if (!linha) {
    throw erroNaoEncontrado(MENSAGEM_NAO_ENCONTRADO);
  }

  return formatarCaso(linha);
}

/**
 * @param {string} tenantId
 * @param {{ conteudo: object, usuarioId: string }} dados
 */
export function criarCaso(tenantId, { conteudo, usuarioId }) {
  const caso =
    /** @type {{ titulo: string, mensagens: object[], esperado: object, ativo: boolean }} */ (
      conteudo
    );

  return comTransacaoDosTestes(tenantId, async (tx) => {
    if ((await contarCasos(tx, tenantId)) >= LIMITES_DOS_TESTES.CASOS_POR_TENANT) {
      throw limiteAtingido();
    }

    if (await tituloEmUso(tx, tenantId, caso.titulo)) {
      throw tituloRepetido();
    }

    const id = await inserirCaso(tx, tenantId, caso, usuarioId);
    const [linha] = await selecionarCasos(tx, tenantId, id);

    return formatarCaso(linha);
  });
}

/**
 * @param {string} tenantId
 * @param {string} id
 * @param {{ conteudo: object, versao: number, usuarioId: string }} dados
 */
export function editarCaso(tenantId, id, { conteudo, versao, usuarioId }) {
  const caso =
    /** @type {{ titulo: string, mensagens: object[], esperado: object, ativo: boolean }} */ (
      conteudo
    );

  return comTransacaoDosTestes(tenantId, async (tx) => {
    const [atual] = await selecionarCasos(tx, tenantId, id);

    if (!atual) {
      throw erroNaoEncontrado(MENSAGEM_NAO_ENCONTRADO);
    }

    if (await tituloEmUso(tx, tenantId, caso.titulo, id)) {
      throw tituloRepetido();
    }

    if (!(await atualizarCaso(tx, tenantId, id, caso, versao, usuarioId))) {
      throw erroDeConflito(
        'versao',
        'Este caso foi alterado por outra pessoa. Recarregue a lista e edite de novo.',
      );
    }

    const [linha] = await selecionarCasos(tx, tenantId, id);

    return formatarCaso(linha);
  });
}

/**
 * @param {string} tenantId
 * @param {string} id
 * @param {boolean} ativo
 * @param {string} usuarioId
 */
export function definirAtivo(tenantId, id, ativo, usuarioId) {
  return comTransacaoDosTestes(tenantId, async (tx) => {
    if (!(await definirAtivoDoCaso(tx, tenantId, id, ativo, usuarioId))) {
      throw erroNaoEncontrado(MENSAGEM_NAO_ENCONTRADO);
    }

    const [linha] = await selecionarCasos(tx, tenantId, id);

    return formatarCaso(linha);
  });
}

/**
 * @param {string} tenantId
 * @param {string} id
 */
export function apagarCasoDoTenant(tenantId, id) {
  return comTransacaoDosTestes(tenantId, async (tx) => {
    if (!(await apagarCaso(tx, tenantId, id))) {
      throw erroNaoEncontrado(MENSAGEM_NAO_ENCONTRADO);
    }

    return { id };
  });
}
