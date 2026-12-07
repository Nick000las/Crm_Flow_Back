/**
 * @file Orquestrador da resposta do bot (S1-C01): uma rodada por mensagem recebida. Monta o
 * contexto (conversa, pessoa, base do C11), chama `gerarRespostaIA`, valida a decisão
 * estruturada (responder, perguntar ou transbordar), grava a rodada e entrega a resposta.
 * Tem um modo teste, para o simulador (S1-G06), que troca o banco das rodadas, o envio e o
 * CRM por dublês.
 * @layer service
 */
import { AppError, erroDeValidacao } from '#core/errors/app-error.js';
import { obterApiPublica } from '#core/registry/modules.js';
import { featureAtiva } from '#core/tenant/feature-flags.js';
import { buscarUsuarioBot } from '#core/tenant/usuario-bot.js';
import { botEstaLigado } from '#modules/nucleo/atendimento/configuracao/services/bot.service.js';
import {
  haHumanoNoHorario,
  obterContextoDoNegocio,
} from '#modules/nucleo/atendimento/conhecimento/contexto.publico.js';
import {
  ATENDIMENTO_FEATURES,
  DEPENDENCIAS_DO_CRM,
  DIRECOES_DA_MENSAGEM,
  JANELA_DE_SERVICO_MS,
  MODOS_DA_IA,
  STATUS_DA_CONVERSA,
  TIPOS_DE_ENVIO,
} from '#modules/nucleo/atendimento/constants.js';
import { enviarMensagem } from '#modules/nucleo/atendimento/envio/services/envio.service.js';
import { gerarRespostaIA } from '#modules/nucleo/atendimento/services/ia.service.js';
import { ROLES } from '#shared/constants/index.js';
import { uuidSchema } from '#shared/validators/index.js';

import {
  concluirEnvioDaRodada,
  falharEnvioDaRodada,
  lerHistorico,
  lerSituacaoDaRodada,
  liberarRodada,
  registrarDecisao,
  tomarRodada,
} from '../adapters/rodadas.repository.js';
import {
  CONVERSA_DE_TESTE,
  DECISOES_DO_BOT,
  ENTREGAS_DA_RODADA,
  ESTADOS_DA_RODADA,
  LIMITES_DA_RODADA,
  MOTIVOS_DA_RODADA,
  MOTIVOS_PARA_IGNORAR,
} from '../constants.js';
import { interpretarDecisao, montarMensagensParaIA } from '../decisao.js';
import { guardarRascunho, pedirTransbordo } from './ganchos-do-bloco-d.service.js';

/**
 * Regras (produto e S1-C01):
 *
 * - Disparo: o job da fila `atendimento-bot`, depois que a entrada gravou a mensagem (nunca
 *   dentro do webhook). Uma rodada por mensagem recebida: a chave é a mensagem
 *   (`rodadas_bot`, 0077), então reprocessar o mesmo job não manda duas respostas.
 * - O bot só age com a flag `atendimento.ia`, o bot ligado (geral e canal, S1-G01), a conversa
 *   não resolvida, com o bot (não pausada em `desativado`, sem humano na conversa e sem
 *   transbordo pendente) e a janela de 24 h aberta. Mensagem sem texto ou já seguida por
 *   outra do cliente não abre rodada (a seguinte responde com o histórico todo).
 * - A decisão vem do modelo em JSON validado. Resposta inválida, IA barrada (`semIA`) ou com
 *   falha definitiva: transbordo, nunca texto quebrado ao cliente. Falha transitória solta a
 *   rodada e relança (o BullMQ repete); na última tentativa, transborda.
 * - Entrega: `autopilot` envia pelo envio normal (`tipo_envio = 'ia'`, janela e fila do C9);
 *   `shadow` deixa o rascunho para a aprovação (S1-D01); transbordo chama o Bloco D.
 * - Uma vez gravada como `enviando`, a rodada nunca reenvia: se o processo cair aí, a resposta
 *   se perde, nunca duplica.
 * - Uso e custo da IA: no registro do C6 (`gerarRespostaIA`). Log só com ids e códigos; o
 *   retorno do job real não leva texto (fica no Redis do BullMQ).
 *
 * @typedef {import('../decisao.js').MensagemDoHistorico} MensagemDoHistorico
 * @typedef {import('../decisao.js').PessoaDaRodada} PessoaDaRodada
 * @typedef {import('../decisao.js').ItemDoCatalogoDaRodada} ItemDoCatalogoDaRodada
 * @typedef {import('../adapters/rodadas.repository.js').SituacaoDaRodada} SituacaoDaRodada
 *
 * @typedef {object} SimulacaoDoBot  o modo teste (simulador, S1-G06)
 * @property {MensagemDoHistorico[]} historico  a conversa de teste; a última é a do cliente
 * @property {PessoaDaRodada} [pessoa]  a pessoa que o dublê do CRM devolve
 * @property {ItemDoCatalogoDaRodada[]} [catalogo]  o catálogo que o dublê do CRM devolve
 * @property {'shadow' | 'autopilot'} [modoIa]  padrão `autopilot`
 *
 * @typedef {object} ResultadoDaRodada
 * @property {'ignorada' | 'concluida' | 'enviando' | 'falhou'} resultado
 * @property {string} [motivo]
 * @property {string} [rodadaId]
 * @property {string} [decisao]
 * @property {string} [entrega]
 * @property {string | null} [respostaMensagemId]
 * @property {string | null} [resposta]  só no modo teste
 * @property {{ tipo: string, texto: string } | null} [envioSimulado]  só no modo teste
 */

const PREFIXO_DO_LOG = '[atendimento]';

/** Só o código do erro, para log: nunca a mensagem. @param {unknown} erro */
function codigoDoErro(erro) {
  if (erro instanceof AppError) {
    return erro.code;
  }

  const { codigo, name } = /** @type {{ codigo?: unknown, name?: unknown }} */ (erro ?? {});

  if (typeof codigo === 'string' && codigo) {
    return codigo;
  }

  return typeof name === 'string' && name ? name : 'erro';
}

/**
 * Por que esta mensagem não abre rodada; `null` se abre. Função pura.
 *
 * "Humano na conversa" (TRA-07), regra conservadora até o S1-D07: a última mensagem da empresa
 * (manual ou da IA) foi de um humano, ou a última rodada da conversa transbordou. Em ambos o
 * bot fica calado até alguém devolver a conversa ao bot.
 *
 * @param {SituacaoDaRodada} situacao
 * @param {Date} agora
 * @returns {string | null}
 */
export function motivoParaIgnorar(situacao, agora) {
  const { mensagem, conversa } = situacao;

  if (mensagem.direcao !== DIRECOES_DA_MENSAGEM.ENTRADA) {
    return MOTIVOS_PARA_IGNORAR.NAO_E_ENTRADA;
  }

  if (!mensagem.texto) {
    return MOTIVOS_PARA_IGNORAR.SEM_TEXTO;
  }

  if (conversa.status === STATUS_DA_CONVERSA.RESOLVIDA) {
    return MOTIVOS_PARA_IGNORAR.CONVERSA_RESOLVIDA;
  }

  if (conversa.modoIa === MODOS_DA_IA.DESATIVADO) {
    return MOTIVOS_PARA_IGNORAR.BOT_PAUSADO;
  }

  if (situacao.ultimaSaidaManual || situacao.ultimaDecisao === DECISOES_DO_BOT.TRANSBORDAR) {
    return MOTIVOS_PARA_IGNORAR.CONVERSA_COM_HUMANO;
  }

  const janela = conversa.janelaExpiraEm ? new Date(conversa.janelaExpiraEm) : null;

  if (!janela || janela.getTime() <= agora.getTime()) {
    return MOTIVOS_PARA_IGNORAR.JANELA_FECHADA;
  }

  if (situacao.haEntradaMaisNova) {
    return MOTIVOS_PARA_IGNORAR.MENSAGEM_SUPERADA;
  }

  return null;
}

/** A API do CRM, se o módulo está registrado (C3). */
function apiDoCrm() {
  try {
    return obterApiPublica(DEPENDENCIAS_DO_CRM.MODULO);
  } catch {
    return null;
  }
}

/** @param {string} tenantId */
async function atorDoBot(tenantId) {
  const usuarioId = await buscarUsuarioBot(tenantId);

  return usuarioId
    ? { tenantId, usuarioId, papel: /** @type {'BOT'} */ (ROLES.BOT), origem: 'bot' }
    : null;
}

/**
 * A pessoa da conversa pelo CRM (C3 `lerContextoPessoa`, só os campos liberados ao BOT). É
 * enriquecimento: sem bot, sem CRM ou com erro, a rodada segue sem pessoa.
 *
 * @param {string} tenantId
 * @param {string | null} leadId
 * @returns {Promise<PessoaDaRodada>}
 */
async function lerPessoaPeloCrm(tenantId, leadId) {
  const api = apiDoCrm();

  if (!leadId || typeof api?.lerContextoPessoa !== 'function') {
    return null;
  }

  try {
    const ator = await atorDoBot(tenantId);

    if (!ator) {
      return null;
    }

    const { campos, situacao } = await api.lerContextoPessoa(ator, leadId);

    return { campos: campos ?? {}, situacao: situacao ?? null };
  } catch (erro) {
    console.warn(`${PREFIXO_DO_LOG} bot sem a pessoa (tenant ${tenantId}): ${codigoDoErro(erro)}`);

    return null;
  }
}

/**
 * O catálogo ativo (C3 v2 `listarCatalogo`, D-C11-3). Sem flag, sem CRM ou com erro: vazio.
 *
 * @param {string} tenantId
 * @returns {Promise<ItemDoCatalogoDaRodada[]>}
 */
async function lerCatalogoPeloCrm(tenantId) {
  const api = apiDoCrm();

  if (typeof api?.listarCatalogo !== 'function') {
    return [];
  }

  try {
    const ator = await atorDoBot(tenantId);

    if (!ator) {
      return [];
    }

    const { itens } = await api.listarCatalogo(ator, { limite: LIMITES_DA_RODADA.CATALOGO });

    return itens ?? [];
  } catch {
    return [];
  }
}

/**
 * As portas reais: banco das rodadas, CRM, envio e Bloco D.
 *
 * @returns {Portas}
 */
function portasReais() {
  return {
    teste: false,
    lerSituacao: lerSituacaoDaRodada,
    botLigado: botEstaLigado,
    lerHistorico: (tenantId, conversaId) =>
      lerHistorico(tenantId, { conversaId, limite: LIMITES_DA_RODADA.HISTORICO }),
    tomarRodada: (tenantId, pedido) =>
      tomarRodada(tenantId, { ...pedido, posseSegundos: LIMITES_DA_RODADA.POSSE_SEGUNDOS }),
    liberarRodada,
    registrarDecisao,
    concluirEnvio: concluirEnvioDaRodada,
    falharEnvio: falharEnvioDaRodada,
    lerPessoa: lerPessoaPeloCrm,
    lerCatalogo: lerCatalogoPeloCrm,
    enviar: async ({ tenantId, conversaId, texto }) => {
      const { mensagemId } = await enviarMensagem({
        tenantId,
        conversaId,
        mensagem: { tipo: 'texto', texto },
        tipoEnvio: TIPOS_DE_ENVIO.IA,
        usuarioId: null,
      });

      return { mensagemId };
    },
    transbordar: pedirTransbordo,
    guardarRascunho,
  };
}

/**
 * Modo teste: a conversa vem do simulador; nada é lido nem gravado nas tabelas da conversa e
 * das rodadas, o envio não vai à Meta (nem à fila) e o CRM é um dublê com a pessoa e o
 * catálogo dados. Continuam reais a base do C11 (o que o dono acabou de editar aparece) e a
 * IA, com o uso registrado (custa como qualquer chamada).
 *
 * @param {SimulacaoDoBot} simulacao
 * @param {Date} agora
 * @returns {{ portas: Portas, capturado: { envio: { tipo: string, texto: string } | null } }}
 */
function portasDeTeste(simulacao, agora) {
  const historico = Array.isArray(simulacao.historico) ? simulacao.historico : [];
  const ultima = historico.at(-1);
  const capturado = { envio: /** @type {{ tipo: string, texto: string } | null} */ (null) };
  const janela = new Date(agora.getTime() + JANELA_DE_SERVICO_MS);
  const nada = async () => {};

  /** @type {Portas} */
  const portas = {
    teste: true,
    lerSituacao: async () =>
      ultima
        ? {
            mensagem: {
              id: CONVERSA_DE_TESTE,
              conversaId: CONVERSA_DE_TESTE,
              direcao: ultima.direcao,
              tipo: ultima.tipo ?? 'texto',
              texto: ultima.texto?.trim() || null,
            },
            conversa: {
              id: CONVERSA_DE_TESTE,
              canalId: CONVERSA_DE_TESTE,
              status: STATUS_DA_CONVERSA.ABERTA,
              modoIa: simulacao.modoIa ?? MODOS_DA_IA.AUTOPILOT,
              leadId: null,
              janelaExpiraEm: janela,
            },
            ultimaSaidaManual: false,
            ultimaDecisao: null,
            haEntradaMaisNova: false,
          }
        : null,
    // O dono testa antes de ligar o bot: a chave não vale no simulador.
    botLigado: async () => true,
    lerHistorico: async () => historico,
    tomarRodada: async () => ({ id: CONVERSA_DE_TESTE, tentativas: 1 }),
    liberarRodada: async () => true,
    registrarDecisao: async () => true,
    concluirEnvio: async () => true,
    falharEnvio: async () => true,
    lerPessoa: async () => simulacao.pessoa ?? null,
    lerCatalogo: async () => simulacao.catalogo ?? [],
    enviar: async ({ texto }) => {
      capturado.envio = { tipo: 'texto', texto };

      return { mensagemId: null };
    },
    transbordar: nada,
    guardarRascunho: nada,
  };

  return { portas, capturado };
}

/**
 * @typedef {object} Portas
 * @property {boolean} teste
 * @property {(tenantId: string, mensagemId: string) => Promise<SituacaoDaRodada | null>} lerSituacao
 * @property {(tenantId: string, canalId: string) => Promise<boolean>} botLigado
 * @property {(tenantId: string, conversaId: string) => Promise<MensagemDoHistorico[]>} lerHistorico
 * @property {(tenantId: string, pedido: { conversaId: string, mensagemId: string }) =>
 *   Promise<{ id: string, tentativas: number } | null>} tomarRodada
 * @property {(tenantId: string, posse: { rodadaId: string, tentativas: number }) =>
 *   Promise<boolean>} liberarRodada
 * @property {(tenantId: string, decisao: any) => Promise<boolean>} registrarDecisao
 * @property {(tenantId: string, pedido: { rodadaId: string, respostaMensagemId: string }) =>
 *   Promise<boolean>} concluirEnvio
 * @property {(tenantId: string, pedido: { rodadaId: string, motivo: string }) =>
 *   Promise<boolean>} falharEnvio
 * @property {(tenantId: string, leadId: string | null) => Promise<PessoaDaRodada>} lerPessoa
 * @property {(tenantId: string) => Promise<ItemDoCatalogoDaRodada[]>} lerCatalogo
 * @property {(pedido: { tenantId: string, conversaId: string, texto: string }) =>
 *   Promise<{ mensagemId: string | null }>} enviar
 * @property {(pedido: { tenantId: string, conversaId: string, rodadaId: string, motivo: string })
 *   => Promise<void>} transbordar
 * @property {(pedido: { tenantId: string, conversaId: string, rodadaId: string }) =>
 *   Promise<void>} guardarRascunho
 */

/**
 * Erro que vale tentar de novo (rede ou 5xx da IA, banco fora). Falha definitiva da IA
 * (`transitorio: false`) e erro de configuração (`AppError`, 503 sem `IA_*`) não melhoram.
 *
 * @param {unknown} erro
 */
function ehTransitorio(erro) {
  if (erro instanceof AppError) {
    return false;
  }

  const { transitorio } = /** @type {{ transitorio?: unknown }} */ (erro ?? {});

  return typeof transitorio === 'boolean' ? transitorio : true;
}

/**
 * Monta o contexto, chama a IA e valida a decisão. Barrada pelo teto ou flag (`semIA`),
 * falha definitiva ou JSON inválido viram transbordo; falha transitória lança.
 *
 * @param {Portas} portas
 * @param {{ tenantId: string, situacao: SituacaoDaRodada, agora: Date }} pedido
 */
async function consultarIA(portas, { tenantId, situacao, agora }) {
  const { conversa } = situacao;
  const contexto = await obterContextoDoNegocio(tenantId);
  const [historico, pessoa, catalogo] = await Promise.all([
    portas.lerHistorico(tenantId, conversa.id),
    portas.lerPessoa(tenantId, conversa.leadId),
    portas.lerCatalogo(tenantId),
  ]);

  const mensagens = montarMensagensParaIA({
    contexto,
    humano: haHumanoNoHorario(contexto.horario, agora),
    pessoa,
    catalogo,
    historico,
  });

  const base = { contextoVersao: contexto.versao, modelo: null, custoCentavos: null };

  const resposta = await gerarRespostaIA({
    tenantId,
    conversaId: portas.teste ? null : conversa.id,
    mensagens,
    maxTokens: LIMITES_DA_RODADA.MAX_TOKENS,
  });

  if (resposta.semIA) {
    return { ...base, decisao: DECISOES_DO_BOT.TRANSBORDAR, motivo: MOTIVOS_DA_RODADA.SEM_IA };
  }

  const comUso = { ...base, modelo: resposta.modelo, custoCentavos: resposta.custoCentavos };
  const validada = interpretarDecisao(resposta.texto);

  if (!validada) {
    return {
      ...comUso,
      decisao: DECISOES_DO_BOT.TRANSBORDAR,
      motivo: MOTIVOS_DA_RODADA.RESPOSTA_INVALIDA,
      resposta: null,
    };
  }

  return { ...comUso, ...validada, motivo: MOTIVOS_DA_RODADA.DECISAO_DO_MODELO };
}

/**
 * @param {string} motivo
 * @param {Record<string, string>} ids
 * @returns {ResultadoDaRodada}
 */
function ignorar(motivo, ids) {
  const partes = Object.entries(ids)
    .map(([chave, valor]) => `${chave} ${valor}`)
    .join(', ');

  console.info(`${PREFIXO_DO_LOG} bot não respondeu (${motivo}): ${partes}`);

  return { resultado: 'ignorada', motivo };
}

/**
 * Entrega a decisão já gravada no autopilot: envia pelo envio normal (que confere a janela
 * de novo e põe na fila). Recusa do envio marca a rodada `falhou`; nunca relança, para o job
 * não repetir o envio.
 *
 * @param {Portas} portas
 * @param {{ tenantId: string, conversaId: string, rodadaId: string, texto: string }} pedido
 * @returns {Promise<{ resultado: 'concluida' | 'falhou' | 'enviando',
 *   respostaMensagemId: string | null, motivo?: string }>}
 */
async function enviarResposta(portas, { tenantId, conversaId, rodadaId, texto }) {
  try {
    const { mensagemId } = await portas.enviar({ tenantId, conversaId, texto });

    if (mensagemId) {
      await portas.concluirEnvio(tenantId, { rodadaId, respostaMensagemId: mensagemId });
    }

    return { resultado: 'concluida', respostaMensagemId: mensagemId };
  } catch (erro) {
    const details = erro instanceof AppError ? /** @type {any} */ (erro.details) : null;
    const motivo = typeof details?.codigo === 'string' ? details.codigo : codigoDoErro(erro);

    console.warn(
      `${PREFIXO_DO_LOG} resposta do bot não enviada: rodada ${rodadaId} (tenant ${tenantId}): ${motivo}`,
    );

    try {
      await portas.falharEnvio(tenantId, { rodadaId, motivo });

      return { resultado: 'falhou', respostaMensagemId: null, motivo };
    } catch {
      // A rodada fica `enviando`: nunca reenvia.
      return { resultado: 'enviando', respostaMensagemId: null, motivo };
    }
  }
}

/**
 * Responde uma mensagem recebida: uma rodada, registrada e auditável.
 *
 * - Real (o job da fila `atendimento-bot`): `pedido = { tenantId, mensagemId }`.
 * - Modo teste (simulador): `opcoes.teste` com a conversa simulada; `mensagemId` não é usado.
 *   Devolve a decisão, o texto e o que teria sido enviado; não chama o envio nem o CRM e não
 *   grava rodada.
 *
 * @param {{ tenantId: string, mensagemId?: string }} pedido
 * @param {{ tentativaFinal?: boolean, agora?: Date, teste?: SimulacaoDoBot }} [opcoes]
 * @returns {Promise<ResultadoDaRodada>}
 */
export async function responderMensagem(pedido, opcoes = {}) {
  const { tentativaFinal = false, agora = new Date(), teste } = opcoes;
  const { tenantId } = pedido ?? {};

  if (!uuidSchema.safeParse(tenantId).success) {
    throw erroDeValidacao('tenantId', 'Tenant inválido.');
  }

  if (!teste && !uuidSchema.safeParse(pedido.mensagemId).success) {
    throw erroDeValidacao('mensagemId', 'Mensagem inválida.');
  }

  const { portas, capturado } = teste
    ? portasDeTeste(teste, agora)
    : { portas: portasReais(), capturado: null };
  const mensagemId = teste ? CONVERSA_DE_TESTE : /** @type {string} */ (pedido.mensagemId);
  const ids = { tenant: tenantId, mensagem: mensagemId };

  const situacao = await portas.lerSituacao(tenantId, mensagemId);

  if (!situacao) {
    return ignorar(MOTIVOS_PARA_IGNORAR.MENSAGEM_AUSENTE, ids);
  }

  const motivo = motivoParaIgnorar(situacao, agora);

  if (motivo) {
    return ignorar(motivo, ids);
  }

  if (!(await featureAtiva(tenantId, ATENDIMENTO_FEATURES.IA))) {
    return ignorar(MOTIVOS_PARA_IGNORAR.IA_DESLIGADA, ids);
  }

  const { conversa } = situacao;

  if (!(await portas.botLigado(tenantId, conversa.canalId))) {
    return ignorar(MOTIVOS_PARA_IGNORAR.BOT_DESLIGADO, ids);
  }

  const posse = await portas.tomarRodada(tenantId, { conversaId: conversa.id, mensagemId });

  if (!posse) {
    return ignorar(MOTIVOS_PARA_IGNORAR.RODADA_JA_FEITA, ids);
  }

  const rodada = { rodadaId: posse.id, tentativas: posse.tentativas };
  let decidida;

  try {
    decidida = await consultarIA(portas, { tenantId, situacao, agora });
  } catch (erro) {
    if (ehTransitorio(erro) && !tentativaFinal) {
      await portas.liberarRodada(tenantId, rodada);

      throw erro;
    }

    console.warn(
      `${PREFIXO_DO_LOG} bot sem resposta da IA: rodada ${rodada.rodadaId} (tenant ${tenantId}): ${codigoDoErro(erro)}`,
    );

    decidida = {
      decisao: DECISOES_DO_BOT.TRANSBORDAR,
      motivo: MOTIVOS_DA_RODADA.IA_FALHOU,
      resposta: null,
      contextoVersao: null,
      modelo: null,
      custoCentavos: null,
    };
  }

  const resposta = decidida.resposta ?? null;
  const transbordar = decidida.decisao === DECISOES_DO_BOT.TRANSBORDAR;
  const sombra = conversa.modoIa === MODOS_DA_IA.SHADOW;
  const entrega = transbordar
    ? ENTREGAS_DA_RODADA.NENHUMA
    : sombra
      ? ENTREGAS_DA_RODADA.RASCUNHO
      : ENTREGAS_DA_RODADA.ENVIO;
  const vaiEnviar = entrega === ENTREGAS_DA_RODADA.ENVIO;

  const gravou = await portas.registrarDecisao(tenantId, {
    ...rodada,
    estado: vaiEnviar ? ESTADOS_DA_RODADA.ENVIANDO : ESTADOS_DA_RODADA.CONCLUIDA,
    modoIa: conversa.modoIa,
    decisao: decidida.decisao,
    motivo: decidida.motivo,
    entrega,
    resposta,
    contextoVersao: decidida.contextoVersao,
    modelo: decidida.modelo,
    custoCentavos: decidida.custoCentavos,
  });

  // Outra execução retomou a rodada (posse vencida): ela decide e entrega.
  if (!gravou) {
    return ignorar(MOTIVOS_PARA_IGNORAR.RODADA_JA_FEITA, ids);
  }

  const base = {
    rodadaId: rodada.rodadaId,
    decisao: decidida.decisao,
    entrega,
    ...(portas.teste ? { resposta } : {}),
  };
  const comTeste = (resultado) =>
    portas.teste ? { ...resultado, envioSimulado: capturado?.envio ?? null } : resultado;

  if (transbordar) {
    await portas.transbordar({
      tenantId,
      conversaId: conversa.id,
      rodadaId: rodada.rodadaId,
      motivo: decidida.motivo,
    });

    return comTeste({ resultado: 'concluida', motivo: decidida.motivo, ...base });
  }

  if (!vaiEnviar) {
    await portas.guardarRascunho({ tenantId, conversaId: conversa.id, rodadaId: rodada.rodadaId });

    return comTeste({ resultado: 'concluida', motivo: decidida.motivo, ...base });
  }

  const envio = await enviarResposta(portas, {
    tenantId,
    conversaId: conversa.id,
    rodadaId: rodada.rodadaId,
    texto: /** @type {string} */ (resposta),
  });

  return comTeste({ motivo: decidida.motivo, ...base, ...envio });
}
