/**
 * @file Serviço de consulta, limites e alertas de consumo de IA por tenant.
 */
import { erroDeValidacao, erroNaoEncontrado } from '#core/errors/app-error.js';
import { criarNotificacoes, donosAtivosDoTenant } from '#core/notificacoes/notificacoes.js';
import { featureAtiva } from '#core/tenant/feature-flags.js';
import { moduloAtivo } from '#core/tenant/module-access.js';
import { uuidSchema } from '#shared/validators/index.js';

import {
  buscarFusoDoTenant,
  buscarTeto,
  gravarTeto,
  inserirUso,
  liberarAviso,
  listarUsoDasEmpresas,
  reservarAviso,
  somarDoMes,
  usoDoMesPorModelo,
} from '../adapters/uso-ia.repository.js';
import {
  ATENDIMENTO_FEATURES,
  AVISOS_DE_USO_IA,
  MODULO_ATENDIMENTO,
  MOTIVOS_DO_BLOQUEIO_DA_IA,
  NIVEIS_DO_AVISO_DE_IA,
  PRECOS_IA,
  USO_IA,
} from '../constants.js';
import {
  custoComoNumero,
  mesDoInstante,
  motivoDoBloqueio,
  percentualDoTeto,
  precoDoModelo,
  validarMes,
} from './uso-ia.calculo.js';

/**
 * SERVICE: medição do uso de IA por empresa (C6, docs/bot/contratos.md).
 *
 * - `registrarUsoIA`: uma linha por chamada ao provedor (em tokens ou minutos,
 *   C6 v2), com o custo já calculado (`ia.service.js`). Ao cruzar 80% e 100% do teto do mês, avisa o
 *   DONO uma vez por mês e nível.
 * - `obterUsoMensal`: total e uso por modelo do mês, no fuso da empresa.
 * - `podeUsarIA`: módulo e flag ligados, teto definido e não atingido.
 *
 * Nunca recebe nem guarda prompt ou resposta da IA; os logs levam só ids,
 * modelo, tokens e códigos. O aviso nunca lança para quem chama.
 *
 * @typedef {{
 *   mes: string, totalCentavos: number, tetoCentavos: number | null, percentual: number | null,
 *   porModelo: { modelo: string, unidade: string, quantidade: number, chamadas: number,
 *     tokensEntrada: number, tokensSaida: number, tokensCache: number, totalCentavos: number }[],
 * }} UsoMensal
 * @typedef {{ permitido: boolean, motivo?: string }} PermissaoDaIA
 */

const MENSAGEM_EMPRESA_NAO_ENCONTRADA = 'Empresa não encontrada.';

/** Código do erro para log: nome e código, nunca a mensagem. @param {unknown} erro */
function codigoDoErro(erro) {
  const { name, code } = /** @type {{ name?: unknown, code?: unknown }} */ (erro ?? {});
  const nome = typeof name === 'string' && name ? name : 'Erro';

  return typeof code === 'string' && code ? `${nome}/${code}` : nome;
}

/** @param {string} tenantId */
async function fusoOuErro(tenantId) {
  const fuso = uuidSchema.safeParse(tenantId).success ? await buscarFusoDoTenant(tenantId) : null;

  if (!fuso) {
    throw erroNaoEncontrado(MENSAGEM_EMPRESA_NAO_ENCONTRADA);
  }

  return fuso;
}

/**
 * @param {Record<string, unknown>} campos
 * @param {string[]} inteirosNaoNegativos
 */
function validarContagens(campos, inteirosNaoNegativos) {
  for (const nome of inteirosNaoNegativos) {
    const valor = campos[nome];

    if (!Number.isInteger(valor) || /** @type {number} */ (valor) < 0) {
      throw erroDeValidacao(nome, `Valor inválido em ${nome}: use um inteiro maior ou igual a 0.`);
    }
  }
}

/**
 * Unidade e quantidade coerentes (C6 v2). `tokens`: a quantidade é entrada +
 * saída (derivada; se vier e diferir, 400). `minutos`: quantidade > 0 com até
 * 4 casas e nenhum token. A unidade tem de ser a do modelo, se ele está na
 * tabela de preços.
 *
 * @param {{
 *   modelo: string, unidade: unknown, quantidade: unknown, tokensEntrada: number,
 *   tokensSaida: number, tokensCache: number,
 * }} uso
 * @returns {number}  a quantidade a gravar
 */
function validarUnidade({ modelo, unidade, quantidade, tokensEntrada, tokensSaida, tokensCache }) {
  const { TOKENS, MINUTOS } = USO_IA.UNIDADES;

  if (unidade !== TOKENS && unidade !== MINUTOS) {
    throw erroDeValidacao('unidade', `Unidade inválida: use ${TOKENS} ou ${MINUTOS}.`);
  }

  const preco = precoDoModelo(modelo);

  if (preco && preco.unidade !== unidade) {
    throw erroDeValidacao('unidade', 'A unidade não é a do modelo na tabela de preços.');
  }

  if (unidade === TOKENS) {
    const derivada = tokensEntrada + tokensSaida;

    if (quantidade !== undefined && quantidade !== derivada) {
      throw erroDeValidacao('quantidade', 'Em tokens, a quantidade é entrada + saída.');
    }

    return derivada;
  }

  for (const [nome, valor] of Object.entries({ tokensEntrada, tokensSaida, tokensCache })) {
    if (valor !== 0) {
      throw erroDeValidacao(nome, `Em ${MINUTOS}, ${nome} deve ser 0 ou ausente.`);
    }
  }

  const escala = USO_IA.BASE_DECIMAL ** USO_IA.CASAS_DA_QUANTIDADE;
  const valida =
    typeof quantidade === 'number' &&
    Number.isFinite(quantidade) &&
    quantidade > 0 &&
    Math.abs(quantidade * escala - Math.round(quantidade * escala)) < USO_IA.TOLERANCIA_DAS_CASAS;

  if (!valida) {
    throw erroDeValidacao(
      'quantidade',
      `Quantidade inválida: use minutos maiores que 0, com até ${USO_IA.CASAS_DA_QUANTIDADE} casas.`,
    );
  }

  return quantidade;
}

/**
 * Grava o uso de uma chamada de IA e, se cruzou 80% ou 100% do teto do mês,
 * avisa o DONO (uma vez por mês e nível). O custo vem calculado (`custoEstimadoCentavos`,
 * em centavos de real, fração permitida).
 *
 * @param {{
 *   tenantId: string, modulo?: string, conversaId?: string | null, modelo: string,
 *   unidade?: 'tokens' | 'minutos', quantidade?: number,
 *   tokensEntrada?: number, tokensSaida?: number, tokensCache?: number,
 *   custoEstimadoCentavos: number, em?: Date,
 * }} uso
 * @returns {Promise<{ id: string }>}
 */
export async function registrarUsoIA(uso) {
  const {
    tenantId,
    modulo = USO_IA.MODULO_PADRAO,
    conversaId = null,
    modelo,
    unidade = USO_IA.UNIDADES.TOKENS,
    quantidade,
    tokensEntrada = 0,
    tokensSaida = 0,
    tokensCache = 0,
    custoEstimadoCentavos,
    em = new Date(),
  } = uso ?? {};

  if (!uuidSchema.safeParse(tenantId).success) {
    throw erroDeValidacao('tenantId', 'Tenant inválido.');
  }

  if (typeof modulo !== 'string' || !modulo || modulo.length > USO_IA.MODULO_MAX) {
    throw erroDeValidacao('modulo', 'Módulo inválido.');
  }

  if (typeof modelo !== 'string' || !modelo || modelo.length > USO_IA.MODELO_MAX) {
    throw erroDeValidacao('modelo', 'Modelo inválido.');
  }

  if (conversaId !== null && !uuidSchema.safeParse(conversaId).success) {
    throw erroDeValidacao('conversaId', 'Conversa inválida.');
  }

  validarContagens({ tokensEntrada, tokensSaida, tokensCache }, [
    'tokensEntrada',
    'tokensSaida',
    'tokensCache',
  ]);

  const quantidadeGravada = validarUnidade({
    modelo,
    unidade,
    quantidade,
    tokensEntrada,
    tokensSaida,
    tokensCache,
  });

  if (
    typeof custoEstimadoCentavos !== 'number' ||
    !Number.isFinite(custoEstimadoCentavos) ||
    custoEstimadoCentavos < 0
  ) {
    throw erroDeValidacao(
      'custoEstimadoCentavos',
      'Custo inválido: use um número maior ou igual a 0.',
    );
  }

  if (!(em instanceof Date) || Number.isNaN(em.getTime())) {
    throw erroDeValidacao('em', 'Data inválida.');
  }

  const id = await inserirUso(tenantId, {
    modulo,
    conversaId,
    modelo,
    unidade,
    quantidade: quantidadeGravada,
    tokensEntrada,
    tokensSaida,
    tokensCache,
    custoCentavos: custoEstimadoCentavos,
    versaoPrecos: PRECOS_IA.VERSAO,
    em,
  });

  await avisarSemLancar(tenantId, em);

  return { id };
}

/**
 * Uso do mês (`AAAA-MM`, padrão: o mês atual no fuso da empresa).
 *
 * @param {string} tenantId
 * @param {string} [mes]
 * @returns {Promise<UsoMensal>}
 */
export async function obterUsoMensal(tenantId, mes) {
  const fuso = await fusoOuErro(tenantId);
  const referencia = mes === undefined ? mesDoInstante(new Date(), fuso) : validarMes(mes);
  const [total, tetoCentavos, modelos] = await Promise.all([
    somarDoMes(tenantId, referencia, fuso),
    buscarTeto(tenantId),
    usoDoMesPorModelo(tenantId, referencia, fuso),
  ]);

  return {
    mes: referencia,
    totalCentavos: custoComoNumero(total),
    tetoCentavos,
    percentual: percentualDoTeto(total, tetoCentavos),
    porModelo: modelos.map(({ total: totalDoModelo, ...resto }) => ({
      ...resto,
      totalCentavos: custoComoNumero(totalDoModelo),
    })),
  };
}

/**
 * A IA pode ser usada agora? Barra se o módulo ou a flag `atendimento.ia`
 * estão desligados, se não há teto, ou se o gasto do mês já chegou ao teto
 * (a chamada que cruza o teto passa; a seguinte é barrada). Ao barrar por
 * teto, dispara o aviso de 100% (uma vez por mês).
 *
 * @param {string} tenantId
 * @param {{ avisar?: boolean, agora?: Date }} [opcoes]  `avisar: false` para só consultar
 * @returns {Promise<PermissaoDaIA>}
 */
export async function podeUsarIA(tenantId, { avisar = true, agora = new Date() } = {}) {
  const [moduloLigado, flagLigada] = await Promise.all([
    moduloAtivo(tenantId, MODULO_ATENDIMENTO),
    featureAtiva(tenantId, ATENDIMENTO_FEATURES.IA),
  ]);
  const iaLigada = moduloLigado && flagLigada;
  const tetoCentavos = iaLigada ? await buscarTeto(tenantId) : null;
  let total = '0';

  if (tetoCentavos !== null) {
    const fuso = await fusoOuErro(tenantId);

    total = await somarDoMes(tenantId, mesDoInstante(agora, fuso), fuso);
  }

  const motivo = motivoDoBloqueio({ iaLigada, tetoCentavos, total });

  if (motivo === null) {
    return { permitido: true };
  }

  if (avisar && motivo === MOTIVOS_DO_BLOQUEIO_DA_IA.TETO_MENSAL) {
    await avisarSemLancar(tenantId, agora);
  }

  return { permitido: false, motivo };
}

/**
 * Uso do mês da própria empresa mais a permissão atual (`podeUsarIA`).
 *
 * @param {string} tenantId
 * @param {string} [mes]
 */
export async function obterUsoComPermissao(tenantId, mes) {
  const [uso, permissao] = await Promise.all([
    obterUsoMensal(tenantId, mes),
    podeUsarIA(tenantId, { avisar: false }),
  ]);

  return { ...uso, ...permissao };
}

/**
 * Lista do MASTER: todas as empresas com o módulo, do maior uso para o menor.
 * `permitido` e `motivo` seguem o mês listado.
 *
 * @param {string} [mes]  `AAAA-MM`; sem ele, o mês atual de cada empresa
 */
export async function listarUsoDasEmpresasParaOMaster(mes) {
  const referencia = mes === undefined ? null : validarMes(mes);
  const empresas = await listarUsoDasEmpresas(referencia);

  return empresas.map(({ tenantId, nome, tetoCentavos, iaLigada, total }) => {
    const motivo = motivoDoBloqueio({ iaLigada, tetoCentavos, total });

    return {
      tenantId,
      nome,
      totalCentavos: custoComoNumero(total),
      tetoCentavos,
      percentual: percentualDoTeto(total, tetoCentavos),
      permitido: motivo === null,
      ...(motivo === null ? {} : { motivo }),
    };
  });
}

/**
 * O MASTER define o teto mensal de IA da empresa (`null`: sem teto, IA
 * bloqueada). Devolve o uso do mês com a permissão resultante.
 *
 * @param {{ tenantId: string, tetoCentavos: number | null, usuarioId: string | null }} pedido
 */
export async function definirTetoDeIA({ tenantId, tetoCentavos, usuarioId }) {
  const valido =
    tetoCentavos === null ||
    (Number.isInteger(tetoCentavos) &&
      tetoCentavos >= 0 &&
      tetoCentavos <= USO_IA.TETO_MAXIMO_CENTAVOS);

  if (!valido) {
    throw erroDeValidacao(
      'tetoCentavos',
      'Teto inválido: use um inteiro maior ou igual a 0, ou null.',
    );
  }

  await fusoOuErro(tenantId);
  await gravarTeto(tenantId, tetoCentavos, usuarioId);

  return obterUsoComPermissao(tenantId);
}

/**
 * Nível mais alto do aviso que o percentual já alcançou, ou `null`.
 *
 * @param {number | null} percentual
 */
function nivelAlcancado(percentual) {
  if (percentual === null) {
    return null;
  }

  if (percentual >= NIVEIS_DO_AVISO_DE_IA.ESGOTADO) {
    return NIVEIS_DO_AVISO_DE_IA.ESGOTADO;
  }

  return percentual >= NIVEIS_DO_AVISO_DE_IA.AVISO ? NIVEIS_DO_AVISO_DE_IA.AVISO : null;
}

/**
 * Avisa o DONO se o mês de `instante` chegou a 80% ou 100% do teto. Um aviso
 * por empresa, mês e nível; se a chamada pulou direto para 100%, só o de 100%
 * sai (o de 80% fica reservado para não vir depois). Sem teto (ou teto 0),
 * nada.
 *
 * @param {string} tenantId
 * @param {Date} instante
 * @returns {Promise<number | null>}  o nível que saiu agora, ou `null`
 */
async function avisarSeCruzou(tenantId, instante) {
  const tetoCentavos = await buscarTeto(tenantId);

  if (tetoCentavos === null || tetoCentavos === 0) {
    return null;
  }

  const fuso = await fusoOuErro(tenantId);
  const mes = mesDoInstante(instante, fuso);
  const nivel = nivelAlcancado(
    percentualDoTeto(await somarDoMes(tenantId, mes, fuso), tetoCentavos),
  );

  if (nivel === null) {
    return null;
  }

  // Os níveis abaixo do alcançado são reservados em silêncio.
  for (const abaixo of Object.values(NIVEIS_DO_AVISO_DE_IA).filter((n) => n < nivel)) {
    await reservarAviso(tenantId, mes, abaixo);
  }

  if (!(await reservarAviso(tenantId, mes, nivel))) {
    return null;
  }

  try {
    const donos = await donosAtivosDoTenant(tenantId);
    const { titulo, corpo } = AVISOS_DE_USO_IA.TEXTOS[nivel];

    await criarNotificacoes(
      tenantId,
      donos.map((usuarioId) => ({
        usuarioId,
        modulo: AVISOS_DE_USO_IA.MODULO,
        tipo: AVISOS_DE_USO_IA.TIPO_DO_NIVEL[nivel],
        titulo,
        corpo,
        dados: { mes, nivel },
        chaveDedup: `uso-ia:${mes}:${nivel}`,
      })),
    );
  } catch (erro) {
    // Não saiu: solta a reserva para a próxima chamada tentar de novo.
    await liberarAviso(tenantId, mes, nivel).catch(() => {});

    throw erro;
  }

  console.info(`[atendimento] aviso de uso de IA em ${nivel}% (tenant ${tenantId}, mês ${mes})`);

  return nivel;
}

/** O aviso nunca derruba quem chama. @param {string} tenantId @param {Date} instante */
async function avisarSemLancar(tenantId, instante) {
  try {
    await avisarSeCruzou(tenantId, instante);
  } catch (erro) {
    console.error(
      `[atendimento] aviso de uso de IA falhou (tenant ${tenantId}): ${codigoDoErro(erro)}`,
    );
  }
}
