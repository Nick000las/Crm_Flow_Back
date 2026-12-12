/**
 * @file SERVICE: catálogo estruturado de produtos e serviços (S2-AJ02, decisão 1 dos ajustes:
 * preço e composição do bot e do orçamento vêm daqui). Casos de uso da tela "Catálogo" do
 * Atendimento: lista, criar, salvar com trava de versão, arquivar, auditoria, importação com
 * prévia e exportação; e a leitura por id para o orçamento e as ferramentas do bot (C3). A flag
 * `crm.catalogo` e o papel ficam no controller (ou na API pública).
 * @layer service
 */
import { AppError } from '#core/errors/app-error.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import {
  buscarConflitos,
  buscarItemEstruturado,
  comCatalogo,
  contarItens,
  gravarItemEstruturado,
  inserirItemEstruturado,
  listarAuditoriaDoItem,
  listarCategorias,
  listarChavesDosItens,
  listarItensEstruturados,
  marcarArquivado,
  registrarAuditoriaDoCatalogo,
} from '../adapters/crm-catalogo-estruturado.repository.js';
import {
  ACOES_DA_AUDITORIA_DO_CATALOGO as ACOES,
  ESTADOS_DA_LISTA,
  LIMITES_CATALOGO_ESTRUTURADO as L,
  MENSAGENS_DO_CATALOGO as M,
} from '../constants.js';
import {
  camposQueMudaram,
  colunasDoCorpo,
  formatarItemEstruturado,
} from './catalogo-estruturado-formato.service.js';
import { catalogoEmCsv, lerImportacao } from './catalogo-importacao.service.js';

/** @typedef {import('./catalogo-estruturado-formato.service.js').ItemEstruturado} ItemEstruturado */

/** Estado da lista → filtros de `ativo` e `arquivado`. */
const FILTRO_DO_ESTADO = Object.freeze({
  [ESTADOS_DA_LISTA.ATUAIS]: { ativo: null, arquivado: false },
  [ESTADOS_DA_LISTA.ATIVOS]: { ativo: true, arquivado: false },
  [ESTADOS_DA_LISTA.INATIVOS]: { ativo: false, arquivado: false },
  [ESTADOS_DA_LISTA.ARQUIVADOS]: { ativo: null, arquivado: true },
  [ESTADOS_DA_LISTA.TODOS]: { ativo: null, arquivado: null },
});

const naoEncontrado = () =>
  new AppError({
    statusCode: HTTP_STATUS.NOT_FOUND,
    code: ERROR_CODES.RESOURCE_NOT_FOUND,
    message: M.NAO_ENCONTRADO,
  });

/** @param {string} campo @param {string} mensagem */
const conflito = (campo, mensagem) =>
  new AppError({
    statusCode: HTTP_STATUS.CONFLICT,
    code: ERROR_CODES.RESOURCE_CONFLICT,
    message: mensagem,
    fields: { [campo]: [mensagem] },
  });

/**
 * Nome e código livres (sem diferenciar maiúscula), fora o próprio item.
 *
 * @param {import('../adapters/crm-catalogo-estruturado.repository.js').Tx} tx
 * @param {string} tenantId
 * @param {{ nome: string, codigo: string | null }} corpo
 * @param {string | null} [exceto]
 */
async function garantirChavesLivres(tx, tenantId, corpo, exceto = null) {
  const outros = await buscarConflitos(tx, tenantId, {
    nome: corpo.nome,
    codigo: corpo.codigo,
    exceto,
  });
  const mesmo = (a, b) => Boolean(a && b) && a.toLowerCase() === b.toLowerCase();

  if (outros.some((outro) => mesmo(outro.nome, corpo.nome))) {
    throw conflito('nome', M.NOME_REPETIDO);
  }

  if (outros.some((outro) => mesmo(outro.codigo, corpo.codigo))) {
    throw conflito('codigo', M.CODIGO_REPETIDO);
  }
}

/**
 * A lista da tela, com o total (o teto conta todos os estados) e as categorias do filtro.
 *
 * @param {string} tenantId
 * @param {{ busca?: string, tipo?: string, categoria?: string, estado?: string,
 *   limite?: number }} [filtro]
 */
export function listarItensEstruturadosDaTela(tenantId, filtro = {}) {
  const limite = filtro.limite ?? L.LISTA_MAXIMA;
  const estado = FILTRO_DO_ESTADO[filtro.estado ?? ESTADOS_DA_LISTA.ATUAIS];

  return comCatalogo(tenantId, async (tx) => {
    const linhas = await listarItensEstruturados(tx, tenantId, { ...filtro, ...estado, limite });
    const total = await contarItens(tx, tenantId);
    const categorias = await listarCategorias(tx, tenantId);
    const agora = new Date();

    return {
      itens: linhas.slice(0, limite).map((linha) => formatarItemEstruturado(linha, agora)),
      truncado: linhas.length > limite,
      total,
      limites: {
        itensPorEmpresa: L.ITENS_POR_EMPRESA,
        componentesPorItem: L.COMPONENTES_POR_ITEM,
        linhasDaImportacao: L.LINHAS_DA_IMPORTACAO,
      },
      categorias,
    };
  });
}

/**
 * Os itens por id e/ou só os ativos (não arquivados), no formato estruturado. É a leitura que o
 * orçamento (D02) e as ferramentas do bot (D04) usam: preço vigente e composição por id.
 *
 * @param {string} tenantId
 * @param {{ ids?: string[], ativos?: boolean }} [filtro]
 * @returns {Promise<ItemEstruturado[]>}
 */
export function listarItensDoCatalogoPorTenant(tenantId, { ids, ativos = true } = {}) {
  if (Array.isArray(ids) && ids.length === 0) {
    return Promise.resolve([]);
  }

  return comCatalogo(tenantId, async (tx) => {
    const linhas = await listarItensEstruturados(tx, tenantId, {
      ids: ids ?? null,
      ativo: ativos ? true : null,
      arquivado: ativos ? false : null,
      limite: L.LISTA_MAXIMA,
    });
    const agora = new Date();

    return linhas.slice(0, L.LISTA_MAXIMA).map((linha) => formatarItemEstruturado(linha, agora));
  });
}

/**
 * @param {string} tenantId
 * @param {string} itemId
 * @returns {Promise<ItemEstruturado>}
 */
export async function obterItemEstruturado(tenantId, itemId) {
  const linha = await comCatalogo(tenantId, (tx) => buscarItemEstruturado(tx, tenantId, itemId));

  if (!linha) {
    throw naoEncontrado();
  }

  return formatarItemEstruturado(linha);
}

/**
 * @param {{ tenantId: string, usuarioId: string | null }} quem
 * @param {Record<string, any>} corpo  saída do `itemEstruturadoSchema`
 * @returns {Promise<ItemEstruturado>}
 */
export function criarItemEstruturado({ tenantId, usuarioId }, corpo) {
  return comCatalogo(tenantId, async (tx) => {
    if ((await contarItens(tx, tenantId)) >= L.ITENS_POR_EMPRESA) {
      throw conflito('nome', M.TETO_DE_ITENS);
    }

    await garantirChavesLivres(tx, tenantId, corpo);

    const item = formatarItemEstruturado(
      await inserirItemEstruturado(tx, tenantId, colunasDoCorpo(corpo), usuarioId),
    );

    await registrarAuditoriaDoCatalogo(tx, tenantId, {
      itemId: item.id,
      nome: item.nome,
      acao: ACOES.CRIADO,
      versao: item.versao,
      campos: [],
      usuarioId,
    });

    return item;
  });
}

/**
 * Salva o item inteiro se ninguém salvou depois de a pessoa abrir (`versao`); senão 409.
 *
 * @param {{ tenantId: string, usuarioId: string | null }} quem
 * @param {string} itemId
 * @param {Record<string, any> & { versao: number }} corpo  saída do `salvarItemEstruturadoSchema`
 * @returns {Promise<ItemEstruturado>}
 */
export function salvarItemEstruturado({ tenantId, usuarioId }, itemId, corpo) {
  return comCatalogo(tenantId, async (tx) => {
    const atual = await buscarItemEstruturado(tx, tenantId, itemId, { travar: true });

    if (!atual) {
      throw naoEncontrado();
    }

    if (atual.versao !== corpo.versao) {
      throw conflito('versao', M.VERSAO_DESATUALIZADA);
    }

    await garantirChavesLivres(tx, tenantId, corpo, itemId);

    const antes = formatarItemEstruturado(atual);
    const depois = formatarItemEstruturado(
      /** @type {Record<string, any>} */ (
        await gravarItemEstruturado(tx, tenantId, itemId, colunasDoCorpo(corpo), usuarioId)
      ),
    );
    const campos = camposQueMudaram(antes, depois);

    if (campos.length > 0) {
      await registrarAuditoriaDoCatalogo(tx, tenantId, {
        itemId,
        nome: depois.nome,
        acao: ACOES.EDITADO,
        versao: depois.versao,
        campos,
        usuarioId,
      });
    }

    return depois;
  });
}

/**
 * Arquiva ou desarquiva. Desarquivar volta inativo: a pessoa revisa antes de ligar de novo.
 *
 * @param {{ tenantId: string, usuarioId: string | null }} quem
 * @param {string} itemId
 * @param {boolean} arquivar
 * @returns {Promise<ItemEstruturado>}
 */
export function mudarArquivamento({ tenantId, usuarioId }, itemId, arquivar) {
  return comCatalogo(tenantId, async (tx) => {
    const atual = await buscarItemEstruturado(tx, tenantId, itemId, { travar: true });

    if (!atual) {
      throw naoEncontrado();
    }

    const linha = await marcarArquivado(tx, tenantId, itemId, { arquivar, usuarioId });
    const item = formatarItemEstruturado(/** @type {Record<string, any>} */ (linha));

    if (item.versao !== atual.versao) {
      await registrarAuditoriaDoCatalogo(tx, tenantId, {
        itemId,
        nome: item.nome,
        acao: arquivar ? ACOES.ARQUIVADO : ACOES.DESARQUIVADO,
        versao: item.versao,
        campos: camposQueMudaram(formatarItemEstruturado(atual), item),
        usuarioId,
      });
    }

    return item;
  });
}

/**
 * A trilha do item (mais recente primeiro). Item de outro tenant: lista vazia (RLS).
 *
 * @param {string} tenantId
 * @param {string} itemId
 */
export async function auditoriaDoItem(tenantId, itemId) {
  const linhas = await comCatalogo(tenantId, (tx) =>
    listarAuditoriaDoItem(tx, tenantId, itemId, L.AUDITORIA_POR_ITEM),
  );

  return {
    eventos: linhas.map((linha) => ({
      id: linha.id,
      acao: linha.acao,
      versao: linha.versao,
      usuarioId: linha.usuario_id,
      campos: linha.campos,
      criadoEm: new Date(linha.created_at).toISOString(),
    })),
  };
}

/** @param {string} mensagem */
const erroDaImportacao = (mensagem) =>
  new AppError({
    statusCode: HTTP_STATUS.BAD_REQUEST,
    code: ERROR_CODES.VALIDATION_ERROR,
    message: mensagem,
    fields: { texto: [mensagem] },
  });

/**
 * A prévia linha a linha (nada é gravado).
 *
 * @param {import('../adapters/crm-catalogo-estruturado.repository.js').Tx} tx
 * @param {string} tenantId
 * @param {string} texto
 */
async function previaNaTransacao(tx, tenantId, texto) {
  const existentes = await listarChavesDosItens(tx, tenantId);
  const lida = lerImportacao(texto, existentes);

  if (lida.erroGeral) {
    throw erroDaImportacao(lida.erroGeral);
  }

  const resumo = {
    total: lida.linhas.length,
    criar: lida.linhas.filter((l) => l.acao === 'criar').length,
    atualizar: lida.linhas.filter((l) => l.acao === 'atualizar').length,
    comErro: lida.linhas.filter((l) => l.acao === 'erro').length,
  };
  const cabe = existentes.length + resumo.criar <= L.ITENS_POR_EMPRESA;

  return { lida, existentes, resumo, cabe };
}

/**
 * @param {string} tenantId
 * @param {string} texto
 */
export function previaDaImportacao(tenantId, texto) {
  return comCatalogo(tenantId, async (tx) => {
    const { lida, resumo, cabe } = await previaNaTransacao(tx, tenantId, texto);

    return {
      linhas: lida.linhas.map(({ numero, acao, nome, item, erros }) => ({
        numero,
        acao,
        nome,
        item,
        erros,
      })),
      resumo,
      podeImportar: resumo.comErro === 0 && cabe,
      avisos: cabe ? [] : [M.IMPORTACAO_ACIMA_DO_TETO],
      colunasReconhecidas: lida.colunasReconhecidas,
      colunasIgnoradas: lida.colunasIgnoradas,
    };
  });
}

/**
 * Grava tudo ou nada: com qualquer linha com erro, ou passando do teto, nada muda. Cada item
 * criado ou atualizado entra na auditoria como `importado`.
 *
 * @param {{ tenantId: string, usuarioId: string | null }} quem
 * @param {string} texto
 */
export function importarCatalogo({ tenantId, usuarioId }, texto) {
  return comCatalogo(tenantId, async (tx) => {
    const { lida, existentes, resumo, cabe } = await previaNaTransacao(tx, tenantId, texto);

    if (resumo.comErro > 0) {
      throw erroDaImportacao(M.IMPORTACAO_COM_ERRO);
    }

    if (!cabe) {
      throw erroDaImportacao(M.IMPORTACAO_ACIMA_DO_TETO);
    }

    const versaoDe = new Map(existentes.map((e) => [e.id, e.versao]));
    let criados = 0;
    let atualizados = 0;

    for (const linha of lida.linhas) {
      const corpo = /** @type {Record<string, any>} */ (linha.item);
      const colunas = colunasDoCorpo(corpo);
      const gravada = linha.alvoId
        ? await gravarItemEstruturado(tx, tenantId, linha.alvoId, colunas, usuarioId)
        : await inserirItemEstruturado(tx, tenantId, colunas, usuarioId);
      const item = formatarItemEstruturado(/** @type {Record<string, any>} */ (gravada));

      if (linha.alvoId) {
        atualizados += 1;
      } else {
        criados += 1;
      }

      if (!linha.alvoId || versaoDe.get(linha.alvoId) !== item.versao) {
        await registrarAuditoriaDoCatalogo(tx, tenantId, {
          itemId: item.id,
          nome: item.nome,
          acao: ACOES.IMPORTADO,
          versao: item.versao,
          campos: [],
          usuarioId,
        });
      }
    }

    return { criados, atualizados };
  });
}

/**
 * O catálogo atual (sem arquivados) em CSV, nas colunas da importação.
 *
 * @param {string} tenantId
 * @param {Date} [hoje]
 */
export async function exportarCatalogo(tenantId, hoje = new Date()) {
  const { itens } = await listarItensEstruturadosDaTela(tenantId, {
    estado: ESTADOS_DA_LISTA.ATUAIS,
  });
  const dia = hoje.toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' });

  return { nomeDoArquivo: `catalogo-${dia}.csv`, conteudo: catalogoEmCsv(itens) };
}
