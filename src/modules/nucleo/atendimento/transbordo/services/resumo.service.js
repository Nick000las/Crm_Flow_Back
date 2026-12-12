/**
 * @file Resumo para o atendente no transbordo (S1-D05, TRA-03): motivo, resumo da conversa e
 * dados coletados. A visibilidade é a da conversa (EQP-06) e os dados do CRM são lidos com o
 * ator de quem olha, então valem as permissões por campo dele. O resumo da IA só nasce a pedido
 * (`gerarResumoComIA`), passa pelo teto (C6) e pelo mascaramento (C11) e tem alternativa sem IA.
 * Quando o bot transferiu pela ferramenta (S2-AJ03), `transferencia` traz o resumo dele.
 * @layer service
 */
import { createHash } from 'node:crypto';

import { cacheGet, cacheSet } from '#core/cache/cache.js';
import { AppError, erroNaoEncontrado } from '#core/errors/app-error.js';
import { obterApiPublica } from '#core/registry/modules.js';
import { lerCamposMarcados } from '#modules/nucleo/atendimento/configuracao/adapters/campos.repository.js';
import { DEPENDENCIAS_DO_CRM, STATUS_DA_CONVERSA } from '#modules/nucleo/atendimento/constants.js';
import { podeVerConversa } from '#modules/nucleo/atendimento/inbox/visibilidade.js';
import { gerarRespostaIA } from '#modules/nucleo/atendimento/services/ia.service.js';
import { podeUsarIA } from '#modules/nucleo/atendimento/services/uso-ia.service.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';

import { lerConversaDoResumo, lerMensagensAteOTransbordo } from '../adapters/resumo.repository.js';
import {
  CACHE_DO_RESUMO,
  LIMITES_DO_RESUMO,
  ORIGENS_DO_RESUMO,
  SITUACOES_DOS_DADOS,
} from '../constants.js';
import {
  dadosColetados,
  linhasDaIA,
  pedidoDoResumo,
  resumoSemIA,
  temFalaDoCliente,
} from '../resumo.js';
import { transferenciaDoTransbordo } from './transferencia.service.js';

/** @typedef {{ tenantId: string, userId: string, role: string }} Leitor */

/** Origem do ator humano no C2 do CRM (`ORIGENS_ATOR.USUARIO`). */
const ORIGEM_HUMANA = 'usuario';

/** Situação da pessoa anonimizada em `lerContextoPessoa` (C3). */
const PESSOA_ANONIMIZADA = 'anonimizada';

const PREFIXO_DO_LOG = '[atendimento]';

/** Respostas do CRM que significam "este leitor não vê esta pessoa". */
const RECUSAS_DO_CRM = Object.freeze([HTTP_STATUS.FORBIDDEN, HTTP_STATUS.NOT_FOUND]);

/**
 * A conversa existe e o leitor a vê (EQP-06); fora disso, 404.
 *
 * @param {Leitor} leitor
 * @param {string} conversaId
 */
async function conversaVisivel(leitor, conversaId) {
  const conversa = await lerConversaDoResumo(leitor.tenantId, conversaId);

  if (!conversa || !podeVerConversa({ usuarioId: leitor.userId, papel: leitor.role }, conversa)) {
    throw erroNaoEncontrado('Conversa não encontrada');
  }

  return conversa;
}

/** Transbordo em vigor: a conversa aguarda humano e não foi resolvida. */
const emTransbordo = (conversa) =>
  Boolean(conversa.desde) && conversa.status !== STATUS_DA_CONVERSA.RESOLVIDA;

/**
 * Os campos que o dono mandou o bot coletar, com o valor que o **leitor** pode ler no CRM.
 * Nada vem do que o BOT leu: campo oculto ao papel de quem olha não sai, nem o rótulo.
 *
 * @param {Leitor} leitor
 * @param {string | null} pessoaId
 */
async function dadosDoLeitor(leitor, pessoaId) {
  const sem = (situacao) => ({ situacao, itens: [] });

  if (!pessoaId) {
    return sem(SITUACOES_DOS_DADOS.SEM_PESSOA);
  }

  const marcados = await lerCamposMarcados(leitor.tenantId);

  if (marcados.length === 0) {
    return sem(SITUACOES_DOS_DADOS.OK);
  }

  const ator = {
    tenantId: leitor.tenantId,
    usuarioId: leitor.userId,
    papel: leitor.role,
    origem: ORIGEM_HUMANA,
  };

  try {
    const api = obterApiPublica(DEPENDENCIAS_DO_CRM.MODULO);
    const chaves = new Set(marcados.map((campo) => campo.chave));
    const { campos } = await api.listarCamposLegiveis(ator);
    const legiveis = campos.filter((campo) => chaves.has(campo.chave));

    if (legiveis.length === 0) {
      return sem(SITUACOES_DOS_DADOS.OK);
    }

    const pessoa = await api.lerContextoPessoa(ator, pessoaId, {
      campos: legiveis.map((campo) => campo.chave),
    });

    if (pessoa.situacao === PESSOA_ANONIMIZADA) {
      return sem(SITUACOES_DOS_DADOS.OK);
    }

    return { situacao: SITUACOES_DOS_DADOS.OK, itens: dadosColetados(legiveis, pessoa.campos) };
  } catch (erro) {
    if (erro instanceof AppError && RECUSAS_DO_CRM.includes(erro.statusCode)) {
      return sem(SITUACOES_DOS_DADOS.SEM_ACESSO);
    }

    // CRM fora não esconde o motivo e o resumo. O log leva só ids.
    console.warn(
      `${PREFIXO_DO_LOG} resumo sem os dados do CRM (tenant ${leitor.tenantId}, pessoa ${pessoaId})`,
    );

    return sem(SITUACOES_DOS_DADOS.SEM_ACESSO);
  }
}

/** A chave do resumo da IA: um por transbordo e por conteúdo resumido. */
function chaveDoCache(tenantId, conversaId, conversa, mensagens) {
  const marca = createHash('sha256')
    .update(JSON.stringify([conversa.transbordoId, pedidoDoResumo(mensagens)]))
    .digest('hex');

  return `${CACHE_DO_RESUMO.PREFIXO}:${tenantId}:${conversaId}:${marca}`;
}

/** Quem pode gastar IA: quem age no inbox. O MASTER só lê (S1-E05). */
const podeGerar = (leitor) => leitor.role !== ROLES.MASTER;

/**
 * Pede o resumo ao modelo. IA barrada (teto, flag), falha ou texto vazio: `null`.
 *
 * @returns {Promise<string[] | null>}
 */
async function pedirResumoAoModelo(tenantId, conversaId, mensagens) {
  try {
    const resposta = await gerarRespostaIA({
      tenantId,
      conversaId,
      mensagens: pedidoDoResumo(mensagens),
      maxTokens: LIMITES_DO_RESUMO.MAX_TOKENS,
    });

    if (resposta.semIA) {
      return null;
    }

    const linhas = linhasDaIA(resposta.texto);

    return linhas.length > 0 ? linhas : null;
  } catch {
    console.warn(
      `${PREFIXO_DO_LOG} resumo do transbordo sem IA: conversa ${conversaId} (tenant ${tenantId})`,
    );

    return null;
  }
}

/**
 * O texto do resumo: o da IA em cache; senão, com `gerar`, pede ao modelo; senão a
 * alternativa sem IA. `podeResumirComIa` diz ao front se vale pedir.
 */
async function textoDoResumo(leitor, conversaId, conversa, gerar) {
  const { tenantId } = leitor;
  const mensagens = await lerMensagensAteOTransbordo(
    tenantId,
    conversaId,
    LIMITES_DO_RESUMO.MENSAGENS,
  );
  const semIa = (podeResumirComIa) => ({
    resumo: { origem: ORIGENS_DO_RESUMO.MENSAGENS, linhas: resumoSemIA(mensagens) },
    podeResumirComIa,
  });
  const daIa = (linhas) => ({
    resumo: { origem: ORIGENS_DO_RESUMO.IA, linhas },
    podeResumirComIa: false,
  });

  if (!temFalaDoCliente(mensagens)) {
    return semIa(false);
  }

  const chave = chaveDoCache(tenantId, conversaId, conversa, mensagens);
  const guardado = /** @type {string[] | undefined} */ (await cacheGet(chave));

  if (guardado) {
    return daIa(guardado);
  }

  if (!podeGerar(leitor)) {
    return semIa(false);
  }

  if (!gerar) {
    const { permitido } = await podeUsarIA(tenantId, { avisar: false });

    return semIa(permitido);
  }

  const linhas = await pedirResumoAoModelo(tenantId, conversaId, mensagens);

  if (!linhas) {
    return semIa(false);
  }

  await cacheSet(chave, linhas, CACHE_DO_RESUMO.TTL_SEGUNDOS);

  return daIa(linhas);
}

/**
 * @param {Leitor} leitor
 * @param {string} conversaId
 * @param {boolean} gerar
 */
async function montarResumo(leitor, conversaId, gerar) {
  const conversa = await conversaVisivel(leitor, conversaId);

  if (!emTransbordo(conversa)) {
    return { transbordo: null };
  }

  const [texto, dados, transferencia] = await Promise.all([
    textoDoResumo(leitor, conversaId, conversa, gerar),
    dadosDoLeitor(leitor, conversa.pessoaId),
    // S2-AJ03: o resumo com as palavras do bot quando ele transferiu pela ferramenta.
    transferenciaDoTransbordo(leitor.tenantId, conversaId),
  ]);

  return {
    transbordo: {
      desde: /** @type {Date} */ (conversa.desde).toISOString(),
      gatilho: conversa.gatilho,
      motivo: conversa.motivo,
      termo: conversa.termo,
    },
    intencao: conversa.intencao,
    ...texto,
    dados,
    transferencia,
  };
}

/**
 * GET: o resumo sem gastar IA (usa o da IA se já foi gerado).
 *
 * @param {Leitor} leitor
 * @param {string} conversaId
 */
export const obterResumoDoTransbordo = (leitor, conversaId) =>
  montarResumo(leitor, conversaId, false);

/**
 * POST: o mesmo, pedindo o texto à IA quando permitido. Barrada ou com falha, volta a
 * alternativa sem IA (nunca erro).
 *
 * @param {Leitor} leitor
 * @param {string} conversaId
 */
export const gerarResumoComIA = (leitor, conversaId) => montarResumo(leitor, conversaId, true);
