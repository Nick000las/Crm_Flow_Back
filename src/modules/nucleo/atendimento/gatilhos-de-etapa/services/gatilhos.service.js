/**
 * @file Gatilhos de etapa do funil (S2-A09, C15 v0): a tela do dono (ler e gravar, com a etapa e a
 * rotina conferidas), "parar o bot ao entrar" (lido do evento do CRM no C1 quando uma pessoa move
 * o card; e o gancho da ferramenta quando uma pessoa aprova o movimento pedido pelo bot) e a
 * rotina preferida da conversa (sugestão ao modelo). Decisão 7: a etapa e o estado do bot são
 * independentes; o bot nunca se cala sozinho e sair da etapa não devolve a conversa ao bot.
 * @layer service
 */
import {
  lerConfiguracao,
  obterConfiguracao,
  salvarConfiguracao,
} from '#core/configuracao-tenant/configuracao-tenant.service.js';
import { AppError } from '#core/errors/app-error.js';
import { obterApiPublica } from '#core/registry/modules.js';
import { buscarUsuarioBot } from '#core/tenant/usuario-bot.js';
import { DEPENDENCIAS_DO_CRM } from '#modules/nucleo/atendimento/constants.js';
import { TIPOS_DE_AVISO } from '#modules/nucleo/atendimento/inbox/tempo-real.publico.js';
import { rotearAposTransbordo } from '#modules/nucleo/atendimento/roteamento/roteamento.publico.js';
import { avisarSemFalhar } from '#modules/nucleo/atendimento/services/avisar-conversa.service.js';
import { marcarAguardandoHumano } from '#modules/nucleo/atendimento/transbordo/adapters/transbordo.repository.js';
import { GATILHOS_DE_TRANSBORDO } from '#modules/nucleo/atendimento/transbordo/constants.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import {
  lerPessoaDaConversa,
  listarConversasAbertasDaPessoa,
  listarRotinasAtivasDoTenant,
} from '../adapters/gatilhos.repository.js';
import {
  CHAVE_DOS_GATILHOS_DE_ETAPA,
  LIMITES_DOS_GATILHOS,
  MOTIVO_ETAPA_PARAR_BOT,
  PREFIXO_DO_LOG,
} from '../constants.js';
import {
  chaveDoItem,
  entradaNaEtapa,
  errosDosGatilhos,
  gatilhosQueValem,
  gatilhosSchema,
  itensDoValor,
  rotinaPreferida,
  termoDaEtapa,
  visaoDosGatilhos,
} from '../gatilhos.js';

/**
 * @typedef {import('../gatilhos.js').Gatilho} Gatilho
 * @typedef {{ tenantId: string, usuarioId: string, papel: string, origem: 'usuario' }} AtorDoDono
 */

const MENSAGEM_DE_REVISAO = 'Revise as etapas destacadas antes de salvar.';

/** @param {unknown} erro */
const codigoDoErro = (erro) => /** @type {any} */ (erro)?.code ?? /** @type {any} */ (erro)?.name;

/** A API pública do CRM (C3); o CRM é módulo do núcleo, sempre registrado. */
const apiDoCrm = () => /** @type {any} */ (obterApiPublica(DEPENDENCIAS_DO_CRM.MODULO));

/**
 * O que existe hoje no tenant para conferir a configuração: funis e etapas ativos (CRM) e as
 * rotinas ativas (atendimento).
 *
 * @param {string} tenantId
 */
async function existentesDoTenant(tenantId) {
  const [{ funis }, rotinas] = await Promise.all([
    apiDoCrm().listarEtapasDosFunis(tenantId),
    listarRotinasAtivasDoTenant(tenantId, LIMITES_DOS_GATILHOS.ETAPAS),
  ]);

  return { funis, rotinas };
}

/**
 * Os gatilhos que valem no tenant, já conferidos (etapa ativa e rotina ativa do tenant). A chave
 * pode ter sido gravada pela rota genérica do S2-A18 ou restaurada de uma versão antiga: por isso
 * a conferência acontece a cada leitura, não só ao gravar.
 *
 * @param {string} tenantId
 */
export async function gatilhosValidosDoTenant(tenantId) {
  return validosEntre(tenantId, await itensDoTenant(tenantId));
}

/** @param {string} tenantId */
async function itensDoTenant(tenantId) {
  return itensDoValor(await lerConfiguracao(tenantId, CHAVE_DOS_GATILHOS_DE_ETAPA));
}

/**
 * @param {string} tenantId
 * @param {Gatilho[]} itens
 */
async function validosEntre(tenantId, itens) {
  if (itens.length === 0) {
    return new Map();
  }

  return gatilhosQueValem(itens, await existentesDoTenant(tenantId)).validos;
}

// ---------------------------------------------------------------------------
// Tela do dono
// ---------------------------------------------------------------------------

/**
 * GET: os funis ativos com as etapas e o que está marcado em cada uma, as rotinas ativas, quantos
 * itens gravados não valem mais (etapa que sumiu) e a versão (para a trava otimista do PUT).
 *
 * @param {string} tenantId
 */
export async function obterGatilhosDeEtapa(tenantId) {
  const [configuracao, existentes] = await Promise.all([
    obterConfiguracao(tenantId, CHAVE_DOS_GATILHOS_DE_ETAPA),
    existentesDoTenant(tenantId),
  ]);

  return {
    ...visaoDosGatilhos(itensDoValor(configuracao.valor), existentes),
    versao: configuracao.versao,
    atualizadoEm: configuracao.atualizadoEm,
    atualizadoPor: configuracao.atualizadoPor,
  };
}

/**
 * Confere o formato, a etapa (ativa, do funil ativo) e a rotina (ativa e deste tenant) da lista
 * inteira e devolve como se grava. 400 com os campos (índices do corpo).
 *
 * @param {string} tenantId
 * @param {unknown} etapas
 * @returns {Promise<Gatilho[]>}
 */
export async function conferirEtapasDosGatilhos(tenantId, etapas) {
  const lido = gatilhosSchema.safeParse({ etapas });

  if (!lido.success) {
    throw erroDosCampos(
      Object.fromEntries(
        lido.error.issues.map((issue) => [issue.path.join('.') || 'etapas', [issue.message]]),
      ),
    );
  }

  // Confere sobre a lista como veio (os índices dos erros batem com os do corpo).
  const comoVeio = /** @type {Gatilho[]} */ (
    (Array.isArray(etapas) ? etapas : []).map((item) => ({
      pipelineId: item.pipelineId,
      etapa: String(item.etapa).trim(),
      pararBot: item.pararBot === true,
      rotinaId: item.rotinaId ?? null,
    }))
  );
  const erros = errosDosGatilhos(comoVeio, await existentesDoTenant(tenantId));

  if (Object.keys(erros).length > 0) {
    throw erroDosCampos(erros);
  }

  return /** @type {Gatilho[]} */ (lido.data.etapas);
}

/**
 * PUT: troca a lista inteira, conferida antes de gravar uma versão nova (S2-A18: autor, data,
 * histórico).
 *
 * @param {AtorDoDono} ator
 * @param {{ etapas: unknown, versaoAtual?: number }} corpo
 */
export async function salvarGatilhosDeEtapa(ator, { etapas, versaoAtual }) {
  const conferidas = await conferirEtapasDosGatilhos(ator.tenantId, etapas);

  await salvarConfiguracao(
    ator.tenantId,
    CHAVE_DOS_GATILHOS_DE_ETAPA,
    { etapas: conferidas },
    ator,
    versaoAtual === undefined ? {} : { versaoAtual },
  );

  return obterGatilhosDeEtapa(ator.tenantId);
}

/** @param {Record<string, string[]>} fields */
function erroDosCampos(fields) {
  return new AppError({
    statusCode: HTTP_STATUS.BAD_REQUEST,
    code: ERROR_CODES.VALIDATION_ERROR,
    message: MENSAGEM_DE_REVISAO,
    fields,
  });
}

// ---------------------------------------------------------------------------
// Parar o bot
// ---------------------------------------------------------------------------

/**
 * Para o bot nas conversas abertas da pessoa: transbordo com o gatilho `etapa` (conversa
 * aguardando humano, linha em `transbordos`, `conversa.transbordo` do C1 na mesma transação) e o
 * aviso ao inbox. Conversa que já aguardava humano não muda. "Devolver ao bot" desfaz.
 *
 * @param {{ tenantId: string, pessoaId: string, etapa: string | null }} pedido
 * @returns {Promise<string[]>} as conversas que pararam agora
 */
async function pararOBotDaPessoa({ tenantId, pessoaId, etapa }) {
  const conversas = await listarConversasAbertasDaPessoa(tenantId, {
    pessoaId,
    limite: LIMITES_DOS_GATILHOS.CONVERSAS_POR_EVENTO,
  });
  const paradas = [];

  for (const conversaId of conversas) {
    const parou = await marcarAguardandoHumano(tenantId, {
      conversaId,
      rodadaId: null,
      gatilho: GATILHOS_DE_TRANSBORDO.ETAPA,
      motivo: MOTIVO_ETAPA_PARAR_BOT,
      termo: termoDaEtapa(etapa),
    });

    if (parou) {
      paradas.push(conversaId);
      await avisarSemFalhar(tenantId, conversaId, TIPOS_DE_AVISO.TRANSBORDO);
      // S3-C02: com o roteamento ligado, a conversa vai para o responsável ou para a fila.
      await rotearAposTransbordo({ tenantId, conversaId });
    }
  }

  if (paradas.length > 0) {
    console.info(
      `${PREFIXO_DO_LOG} bot parado pela etapa: ${paradas.length} conversa(s) (tenant ${tenantId})`,
    );
  }

  return paradas;
}

/**
 * Handler do consumidor do C1 (`deal.*` do CRM): o negócio entrou numa etapa com "parar o bot" e
 * quem moveu é uma PESSOA. Movimento do BOT (mesmo aprovado: o gancho da ferramenta já cuidou) e
 * do sistema não param nada (decisão 7). Sair da etapa não é entrada: nada acontece. Idempotente
 * (a conversa que já aguarda humano não muda). Erro sobe para o C1 tentar de novo.
 *
 * @param {import('#core/types/module.js').EventoCRM} evento
 * @param {{ tenantId: string }} ctx
 */
export async function tratarEventoDoCrm(evento, { tenantId }) {
  const entrada = entradaNaEtapa(/** @type {any} */ (evento));

  if (!entrada?.autorId) {
    return;
  }

  // Só confere funis e rotinas no CRM quando a etapa está marcada na configuração crua.
  const chave = chaveDoItem(entrada);
  const marcados = (await itensDoTenant(tenantId)).filter(
    (item) => item.pararBot && chaveDoItem(item) === chave,
  );
  const gatilho = (await validosEntre(tenantId, marcados)).get(chave);

  if (gatilho?.pararBot !== true) {
    return;
  }

  if (entrada.autorId === (await buscarUsuarioBot(tenantId))) {
    return;
  }

  await pararOBotDaPessoa({ tenantId, pessoaId: entrada.pessoaId, etapa: gatilho.nome });
}

/**
 * Gancho das ferramentas (`definirGanchoDePausarOBot`): uma pessoa aprovou o bot mover o card
 * para uma etapa que para o bot, então o movimento conta como dela e o bot para nas conversas
 * abertas da pessoa do CRM daquela conversa. `true` se a conversa da ferramenta parou agora.
 * Nunca lança: falha vira `false` e log só com ids.
 *
 * @param {{ tenantId: string, conversaId: string, usuarioId: string, etapa?: string | null }} pedido
 * @returns {Promise<boolean>}
 */
export async function pararOBotPelaAprovacao({ tenantId, conversaId, usuarioId, etapa = null }) {
  try {
    if (!usuarioId) {
      return false;
    }

    const pessoaId = await lerPessoaDaConversa(tenantId, conversaId);

    if (!pessoaId) {
      return false;
    }

    return (await pararOBotDaPessoa({ tenantId, pessoaId, etapa })).includes(conversaId);
  } catch (erro) {
    console.error(
      `${PREFIXO_DO_LOG} bot não parado pela aprovação: conversa ${conversaId} (tenant ${tenantId}): ${codigoDoErro(erro)}`,
    );

    return false;
  }
}

// ---------------------------------------------------------------------------
// Rotina preferida
// ---------------------------------------------------------------------------

/**
 * A rotina preferida da conversa: a da etapa do negócio aberto da pessoa (C15 v0). Sem pessoa,
 * sem negócio aberto, sem preferência, rotina inativa ou negócios com rotinas diferentes:
 * `null`. É dado para o prompt; o modelo ainda decide. Nunca lança.
 *
 * @param {string} tenantId
 * @param {string | null} conversaId
 * @returns {Promise<string | null>}
 */
export async function rotinaPreferidaDaConversa(tenantId, conversaId) {
  if (!conversaId) {
    return null;
  }

  try {
    const pessoaId = await lerPessoaDaConversa(tenantId, conversaId);

    if (!pessoaId) {
      return null;
    }

    const validos = await gatilhosValidosDoTenant(tenantId);

    if (![...validos.values()].some((gatilho) => gatilho.rotinaId)) {
      return null;
    }

    return rotinaPreferida(await apiDoCrm().etapasAbertasDaPessoa(tenantId, pessoaId), validos);
  } catch (erro) {
    console.warn(
      `${PREFIXO_DO_LOG} rotina preferida não lida: conversa ${conversaId} (tenant ${tenantId}): ${codigoDoErro(erro)}`,
    );

    return null;
  }
}
