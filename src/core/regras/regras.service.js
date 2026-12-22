/**
 * @file Regras versionadas por tenant (M8.1): rascunho, prévia, ativação, restauração. A regra
 * de dinheiro (`tipo.sensivel`) só ativa com o hash da prévia que o DONO viu; o que uma regra
 * faz lê-se da versão ativa (`regraAtiva`), então editar só vale dali em diante.
 */
import { createHash } from 'node:crypto';

import { getTenantClient } from '#core/db/tenantClient.js';
import { AppError } from '#core/errors/app-error.js';
import { erroDeModuloNegado } from '#core/impersonacao/regras.js';
import { exigirModuloDoTenant, listarModulosAtivos } from '#core/tenant/module-access.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import { LIMITES_DE_REGRAS, MENSAGENS_DE_REGRAS, ORIGEM_DA_REGRA } from './constants.js';
import { tipoDeRegra, tiposDeRegra } from './registro.js';
import {
  arquivarRegra as arquivarNoBanco,
  ativarNovaVersao,
  buscarRegra as buscarNoBanco,
  buscarVersao,
  contarRegras,
  contarVersoes,
  existeNome,
  gravarRascunho,
  inserirRegra,
  lerAtivas,
  listarRegras as listarNoBanco,
  listarVersoes as listarVersoesNoBanco,
  travarRegrasDoTenant,
} from './regras.repository.js';

/** @typedef {{ tenantId: string, userId: string }} AtorDaRegra */

/**
 * @param {number} statusCode
 * @param {string} code
 * @param {string} message
 */
const recusa = (statusCode, code, message) => new AppError({ statusCode, code, message });

const naoEncontrada = () =>
  recusa(HTTP_STATUS.NOT_FOUND, ERROR_CODES.RESOURCE_NOT_FOUND, MENSAGENS_DE_REGRAS.NAO_ENCONTRADA);

/** JSON com as chaves em ordem, para o mesmo conteúdo dar sempre o mesmo hash. */
function canonico(valor) {
  if (Array.isArray(valor)) {
    return `[${valor.map(canonico).join(',')}]`;
  }

  if (valor && typeof valor === 'object') {
    return `{${Object.keys(valor)
      .sort()
      .map((chave) => `${JSON.stringify(chave)}:${canonico(valor[chave])}`)
      .join(',')}}`;
  }

  return JSON.stringify(valor) ?? 'null';
}

/**
 * O tipo tem de existir e o módulo dono estar contratado pelo tenant.
 *
 * @param {string} tenantId
 * @param {string} tipo
 */
async function exigirTipo(tenantId, tipo) {
  const definicao = tipoDeRegra(tipo);

  if (!definicao) {
    throw recusa(
      HTTP_STATUS.BAD_REQUEST,
      ERROR_CODES.VALIDATION_ERROR,
      MENSAGENS_DE_REGRAS.TIPO_DESCONHECIDO,
    );
  }

  await exigirModuloDoTenant(tenantId, definicao.modulo);

  return definicao;
}

/** Profundidade de um valor JSON, parando no teto (sem recursão além dele). */
function profundidade(valor, nivel = 1) {
  if (nivel > LIMITES_DE_REGRAS.DADOS_PROFUNDIDADE) {
    return nivel;
  }

  if (valor && typeof valor === 'object') {
    return Math.max(nivel, ...Object.values(valor).map((filho) => profundidade(filho, nivel + 1)));
  }

  return nivel;
}

/**
 * `dados` é JSON de tamanho e profundidade limitados, qualquer que seja o schema do tipo:
 * o autor do tipo pode esquecer o `.max()`, e a regra tem até 50 versões.
 *
 * @param {unknown} dados
 */
function exigirDadosPequenos(dados) {
  let texto;

  try {
    texto = JSON.stringify(dados);
  } catch {
    texto = undefined;
  }

  if (
    texto === undefined ||
    texto.length > LIMITES_DE_REGRAS.DADOS_BYTES ||
    profundidade(dados) > LIMITES_DE_REGRAS.DADOS_PROFUNDIDADE
  ) {
    throw recusa(
      HTTP_STATUS.BAD_REQUEST,
      ERROR_CODES.VALIDATION_ERROR,
      MENSAGENS_DE_REGRAS.DADOS_GRANDES,
    );
  }
}

/**
 * @param {import('#core/types/module.js').TipoDeRegra} definicao
 * @param {unknown} dados
 */
function validarDados(definicao, dados) {
  exigirDadosPequenos(dados);

  const conferido = definicao.schema.safeParse(dados);

  if (conferido.success) {
    exigirDadosPequenos(conferido.data);

    return conferido.data;
  }

  /** @type {Record<string, string[]>} */
  const fields = {};

  for (const problema of conferido.error?.issues ?? []) {
    const campo = ['dados', ...problema.path].join('.');

    fields[campo] = [...(fields[campo] ?? []), problema.message];
  }

  throw new AppError({
    statusCode: HTTP_STATUS.BAD_REQUEST,
    code: ERROR_CODES.VALIDATION_ERROR,
    message: MENSAGENS_DE_REGRAS.DADOS_INVALIDOS,
    fields,
  });
}

/**
 * Texto, exemplo e hash do que seria ativado, com as referências dos `dados` conferidas.
 *
 * @param {import('@prisma/client').Prisma.TransactionClient} tx
 * @param {string} tenantId
 * @param {import('#core/types/module.js').TipoDeRegra} definicao
 * @param {unknown} dados
 * @param {string} regraId
 */
async function montarPrevia(tx, tenantId, definicao, dados, regraId) {
  const { texto, exemplo } = definicao.previa(
    dados,
    await definicao.contexto?.(tx, tenantId, dados),
  );
  const previaHash = createHash('sha256')
    .update(canonico({ regraId, tipo: definicao.tipo, dados, texto, exemplo }))
    .digest('hex');

  return { sensivel: definicao.sensivel, texto, exemplo, previaHash };
}

/** @param {import('@prisma/client').Prisma.TransactionClient} tx @param {string} id */
async function carregarParaMudar(tx, id) {
  const regra = await buscarNoBanco(tx, id, { travar: true });

  if (!regra) {
    throw naoEncontrada();
  }

  return regra;
}

/** @param {import('@prisma/client').Prisma.TransactionClient} tx @param {string} regraId */
async function exigirVagaDeVersao(tx, regraId) {
  if ((await contarVersoes(tx, regraId)) >= LIMITES_DE_REGRAS.VERSOES_POR_REGRA) {
    throw recusa(HTTP_STATUS.CONFLICT, ERROR_CODES.REGRA_LIMITE, MENSAGENS_DE_REGRAS.LIMITE_DE_VERSOES);
  }
}

/**
 * @param {import('@prisma/client').Prisma.TransactionClient} tx
 * @param {import('#core/types/module.js').TipoDeRegra} definicao
 * @param {unknown} dados
 * @param {string} id
 */
async function exigirSemConflito(tx, definicao, dados, id) {
  if (!definicao.conflita) {
    return;
  }

  const outra = (await lerAtivas(tx, { tipo: definicao.tipo })).find(
    (ativa) => ativa.id !== id && definicao.conflita?.(dados, ativa.dados),
  );

  if (outra) {
    throw recusa(
      HTTP_STATUS.CONFLICT,
      ERROR_CODES.REGRA_CONFLITO,
      `${MENSAGENS_DE_REGRAS.CONFLITO}: "${outra.nome}"`,
    );
  }
}

/** @param {import('@prisma/client').Prisma.TransactionClient} tx @param {string} nome @param {string} [exceto] */
async function exigirNomeLivre(tx, nome, exceto) {
  if (await existeNome(tx, nome, exceto)) {
    throw recusa(
      HTTP_STATUS.CONFLICT,
      ERROR_CODES.REGRA_NOME_DUPLICADO,
      MENSAGENS_DE_REGRAS.NOME_DUPLICADO,
    );
  }
}

/** @param {string} tipo @param {string[]} negados módulos que quem pede não pode ler */
const ehNegado = (tipo, negados) => negados.includes(tipoDeRegra(tipo)?.modulo ?? '');

/**
 * Os tipos que o tenant pode configurar: os dos módulos que ele contratou.
 *
 * @param {string} tenantId
 * @param {string[]} [negados] módulos que a sessão de suporte não recebeu
 */
export async function listarTipos(tenantId, negados = []) {
  const ativos = new Set(await listarModulosAtivos(tenantId));

  return tiposDeRegra()
    .filter(({ modulo }) => ativos.has(modulo) && !negados.includes(modulo))
    .map(({ tipo, titulo, sensivel, exemplo, modulo }) => ({ tipo, titulo, sensivel, exemplo, modulo }));
}

/** @param {string} tenantId @param {string} [tipo] @param {string[]} [negados] */
export async function listarRegras(tenantId, tipo, negados = []) {
  const regras = await getTenantClient(tenantId, (tx) => listarNoBanco(tx, tipo));

  return regras.filter((regra) => !ehNegado(regra.tipo, negados));
}

/** @param {string} tenantId @param {string} id @param {string[]} [negados] */
export async function buscarRegra(tenantId, id, negados = []) {
  const regra = await getTenantClient(tenantId, (tx) => buscarNoBanco(tx, id));

  if (!regra) {
    throw naoEncontrada();
  }

  if (ehNegado(regra.tipo, negados)) {
    throw erroDeModuloNegado();
  }

  return regra;
}

/**
 * Cria a regra como rascunho; nada fica ativo até o DONO ativar.
 *
 * @param {AtorDaRegra} ator
 * @param {{ tipo: string, nome: string, dados: unknown, textoOriginal?: string | null }} entrada
 */
export async function criarRegra(ator, entrada) {
  const definicao = await exigirTipo(ator.tenantId, entrada.tipo);
  const dados = validarDados(definicao, entrada.dados);

  return getTenantClient(ator.tenantId, async (tx) => {
    await travarRegrasDoTenant(tx, ator.tenantId);

    if ((await contarRegras(tx)) >= LIMITES_DE_REGRAS.REGRAS_POR_TENANT) {
      throw recusa(HTTP_STATUS.CONFLICT, ERROR_CODES.REGRA_LIMITE, MENSAGENS_DE_REGRAS.LIMITE_DE_REGRAS);
    }

    await exigirNomeLivre(tx, entrada.nome);
    await definicao.contexto?.(tx, ator.tenantId, dados);

    return inserirRegra(tx, {
      tenantId: ator.tenantId,
      tipo: entrada.tipo,
      nome: entrada.nome,
      rascunho: dados,
      textoOriginal: entrada.textoOriginal ?? null,
      origem: entrada.textoOriginal ? ORIGEM_DA_REGRA.ASSISTENTE : ORIGEM_DA_REGRA.DONO,
      usuarioId: ator.userId,
    });
  });
}

/**
 * Troca o rascunho (e, se vier, o nome e o texto original). A versão ativa não muda.
 *
 * @param {AtorDaRegra} ator
 * @param {string} id
 * @param {{ nome?: string, dados: unknown, textoOriginal?: string | null }} entrada
 */
export function salvarRascunho(ator, id, entrada) {
  return getTenantClient(ator.tenantId, async (tx) => {
    await travarRegrasDoTenant(tx, ator.tenantId);

    const regra = await carregarParaMudar(tx, id);
    const definicao = await exigirTipo(ator.tenantId, regra.tipo);
    const dados = validarDados(definicao, entrada.dados);
    const nome = entrada.nome ?? regra.nome;

    if (nome.toLowerCase() !== regra.nome.toLowerCase()) {
      await exigirNomeLivre(tx, nome, id);
    }

    await definicao.contexto?.(tx, ator.tenantId, dados);

    return gravarRascunho(tx, id, {
      nome,
      rascunho: dados,
      textoOriginal: entrada.textoOriginal === undefined ? regra.textoOriginal : entrada.textoOriginal,
      origem: entrada.textoOriginal ? ORIGEM_DA_REGRA.ASSISTENTE : ORIGEM_DA_REGRA.DONO,
    });
  });
}

/**
 * A prévia do rascunho: o que a regra diz, um exemplo numérico e o hash que a confirma.
 *
 * @param {string} tenantId
 * @param {string} id
 * @param {string[]} [negados]
 */
export async function previaDaRegra(tenantId, id, negados) {
  const regra = await buscarRegra(tenantId, id, negados);

  if (regra.rascunho === null) {
    throw recusa(HTTP_STATUS.CONFLICT, ERROR_CODES.REGRA_SEM_RASCUNHO, MENSAGENS_DE_REGRAS.SEM_RASCUNHO);
  }

  const definicao = await exigirTipo(tenantId, regra.tipo);

  return getTenantClient(tenantId, (tx) =>
    montarPrevia(tx, tenantId, definicao, regra.rascunho, id),
  );
}

/**
 * Ativa o rascunho como a próxima versão. Regra de dinheiro exige `previaHash` igual ao da
 * prévia do rascunho de agora: se o rascunho mudou depois, o DONO vê a prévia de novo.
 *
 * @param {AtorDaRegra} ator
 * @param {string} id
 * @param {{ previaHash?: string }} entrada
 */
export function ativarRegra(ator, id, { previaHash } = {}) {
  return getTenantClient(ator.tenantId, async (tx) => {
    // Duas ativações ao mesmo tempo não passam juntas pela conferência de conflito.
    await travarRegrasDoTenant(tx, ator.tenantId);

    const regra = await carregarParaMudar(tx, id);

    if (regra.rascunho === null) {
      throw recusa(HTTP_STATUS.CONFLICT, ERROR_CODES.REGRA_SEM_RASCUNHO, MENSAGENS_DE_REGRAS.SEM_RASCUNHO);
    }

    const definicao = await exigirTipo(ator.tenantId, regra.tipo);
    const dados = regra.rascunho;

    if (definicao.sensivel) {
      if (!previaHash) {
        throw recusa(
          HTTP_STATUS.BAD_REQUEST,
          ERROR_CODES.REGRA_CONFIRMACAO_OBRIGATORIA,
          MENSAGENS_DE_REGRAS.CONFIRMACAO_OBRIGATORIA,
        );
      }

      const previa = await montarPrevia(tx, ator.tenantId, definicao, dados, id);

      if (previaHash !== previa.previaHash) {
        throw recusa(
          HTTP_STATUS.CONFLICT,
          ERROR_CODES.REGRA_PREVIA_DESATUALIZADA,
          MENSAGENS_DE_REGRAS.PREVIA_DESATUALIZADA,
        );
      }
    }

    await exigirSemConflito(tx, definicao, dados, id);
    await exigirVagaDeVersao(tx, id);

    return ativarNovaVersao(tx, {
      tenantId: ator.tenantId,
      regraId: id,
      dados,
      textoOriginal: regra.textoOriginal,
      origem: regra.origem,
      restauradaDe: null,
      criadaPor: regra.criadaPor,
      confirmadaPor: ator.userId,
    });
  });
}

/** @param {string} tenantId @param {string} id @param {string[]} [negados] */
export async function listarVersoes(tenantId, id, negados) {
  await buscarRegra(tenantId, id, negados);

  return getTenantClient(tenantId, (tx) => listarVersoesNoBanco(tx, id));
}

/**
 * Volta a uma versão antiga. Regra que não mexe com dinheiro vira uma versão nova, ativa na
 * hora; a de dinheiro só vira rascunho, e o DONO confirma a prévia como em qualquer ativação.
 *
 * @param {AtorDaRegra} ator
 * @param {string} id
 * @param {number} numero
 */
export function restaurarVersao(ator, id, numero) {
  return getTenantClient(ator.tenantId, async (tx) => {
    await travarRegrasDoTenant(tx, ator.tenantId);

    const regra = await carregarParaMudar(tx, id);
    const definicao = await exigirTipo(ator.tenantId, regra.tipo);
    const antiga = await buscarVersao(tx, id, numero);

    if (!antiga) {
      throw recusa(
        HTTP_STATUS.NOT_FOUND,
        ERROR_CODES.RESOURCE_NOT_FOUND,
        MENSAGENS_DE_REGRAS.VERSAO_NAO_ENCONTRADA,
      );
    }

    // Não sobrescreve uma alteração que o DONO ainda não ativou (nem a ativa por cima).
    if (regra.rascunho !== null) {
      throw recusa(
        HTTP_STATUS.CONFLICT,
        ERROR_CODES.REGRA_RASCUNHO_PENDENTE,
        MENSAGENS_DE_REGRAS.RASCUNHO_PENDENTE,
      );
    }

    // Os dados gravados já passaram pelo schema (que pode transformá-los): não se reparseia.
    const dados = antiga.dados;

    if (definicao.sensivel) {
      return gravarRascunho(tx, id, {
        nome: regra.nome,
        rascunho: dados,
        textoOriginal: antiga.textoOriginal,
        origem: antiga.origem,
      });
    }

    await exigirSemConflito(tx, definicao, dados, id);
    await exigirVagaDeVersao(tx, id);

    return ativarNovaVersao(tx, {
      tenantId: ator.tenantId,
      regraId: id,
      dados,
      textoOriginal: antiga.textoOriginal,
      origem: antiga.origem,
      restauradaDe: numero,
      criadaPor: antiga.criadaPor,
      confirmadaPor: ator.userId,
    });
  });
}

/**
 * Tira a regra de uso (desativa e some da lista); as versões ficam e a vaga é liberada.
 *
 * @param {AtorDaRegra} ator
 * @param {string} id
 */
export function arquivarRegra(ator, id) {
  return getTenantClient(ator.tenantId, async (tx) => {
    await carregarParaMudar(tx, id);
    await arquivarNoBanco(tx, id);

    return { id };
  });
}

/**
 * O que o módulo dono lê para aplicar a regra: a versão ativa de agora. Nula sem regra,
 * arquivada ou sem versão ativa.
 *
 * @param {string} tenantId
 * @param {string} id
 */
export async function regraAtiva(tenantId, id) {
  const [regra] = await getTenantClient(tenantId, (tx) => lerAtivas(tx, { id }));

  return regra ?? null;
}

/**
 * As regras ativas de um tipo (cada uma na versão de agora), para o módulo dono do tipo. Com
 * `tx` (do mesmo tenant), lê dentro da transação de quem aplica a regra.
 *
 * @param {string} tenantId
 * @param {string} tipo
 * @param {import('@prisma/client').Prisma.TransactionClient} [tx]
 */
export function regrasAtivasDoTipo(tenantId, tipo, tx) {
  return tx ? lerAtivas(tx, { tipo }) : getTenantClient(tenantId, (novo) => lerAtivas(novo, { tipo }));
}
