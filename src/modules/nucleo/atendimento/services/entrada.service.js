/**
 * @file Processamento de mensagens recebidas via webhook e integração com o CRM.
 */
import { AppError } from '#core/errors/app-error.js';
import { obterApiPublica } from '#core/registry/modules.js';
import { featureAtiva } from '#core/tenant/feature-flags.js';
import { moduloAtivo } from '#core/tenant/module-access.js';
import { buscarUsuarioBot } from '#core/tenant/usuario-bot.js';
import { ROLES } from '#shared/constants/index.js';
import { uuidSchema } from '#shared/validators/index.js';

import { buscarCanalPorNumero } from '../adapters/canais.repository.js';
import {
  atualizarStatusDeEntrega,
  gravarMensagemDeEntrada,
  lerSaidasDoContato,
  ligarPessoaAoContato,
  marcarSaidasAplicadas,
} from '../adapters/entrada.repository.js';
import { enfileirarMidia } from '../adapters/filas.repository.js';
import { gravarOrigemDaConversa } from '../adapters/origem-da-conversa.repository.js';
import { pedirRespostaDoBot } from '../bot/services/pedido.service.js';
import { desconectaOCanal, marcarCanalComErro } from '../canais/canal-com-erro.js';
import { codigoDoCanal } from '../canais/whatsapp.canal.js';
import {
  ANTERIORES_DO_STATUS,
  ATENDIMENTO_FEATURES,
  CANAL_DA_ENTRADA,
  DEPENDENCIAS_DO_CRM,
  ESTADOS_DO_CANAL,
  JANELA_DE_SERVICO_MS,
  MODULO_ATENDIMENTO,
  MOTIVOS_DE_DESCARTE,
  MS_POR_SEGUNDO,
  ORIGEM_DO_OPT_OUT,
  PALAVRAS_DE_SAIDA,
  STATUS_DA_META,
  STATUS_DE_ENTREGA,
  TAMANHO_MAXIMO_DE_TEXTO_DE_SAIDA,
  TIPOS_COM_MIDIA,
  TIPOS_DA_MENSAGEM,
  TIPOS_DA_META,
  TIPOS_DE_ENVIO,
} from '../constants.js';
import { CONFIRMACAO_DO_OPT_OUT } from '../envio/constants.js';
import { enviarMensagem } from '../envio/services/envio.service.js';
import { TIPOS_DE_AVISO } from '../inbox/tempo-real.publico.js';
import { PREFIXO_DO_BOTAO } from '../lembretes/constants.js';
import { tratarRespostaDoLembrete } from '../lembretes/services/resposta.service.js';
import {
  extrairCodigoDeOrigem,
  lerReferral,
  origemDaEntrada,
} from '../origem/origem-da-entrada.js';
import { responderPesquisa } from '../pesquisa-de-satisfacao/services/pesquisa.service.js';
import { avaliarErrosDoEnvio } from '../qualidade/services/qualidade.service.js';
import { rotearConversaNova } from '../roteamento/roteamento.publico.js';
import { ehWhatsappDeTeste } from '../testes-do-bot/whatsapp-de-teste.publico.js';
import { avisarSemFalhar } from './avisar-conversa.service.js';
import { avisarPessoaArquivada } from './avisar-pessoa-arquivada.service.js';

/**
 * Processamento do que chega pelo webhook do WhatsApp (C8, B6), no worker. A
 * entrada é um `changes[].value` da Meta (`metadata`, `contacts`, `messages`,
 * `statuses`).
 *
 * - O tenant sai só do `phone_number_id`, pela tabela de canais: o payload
 *   nunca decide o tenant. Número desconhecido, canal inativo, módulo inativo
 *   ou `atendimento.canal_whatsapp` desligada: descarta tudo, com log de ids.
 * - Idempotente pelo id da mensagem da Meta: repetida não grava nada, mas
 *   refaz os efeitos que faltam (ligar a pessoa, opt-out, pedir a mídia), que
 *   são idempotentes.
 * - Erro de banco na gravação lança (o BullMQ refaz o job). Item com dado
 *   faltando é descartado sozinho, com log de ids.
 * - Nos efeitos, erro esperado (`AppError`) fica no log por código e o job
 *   segue; erro inesperado lança, e a nova tentativa refaz só o que faltou.
 * - Log só com ids e códigos: nunca texto, telefone (`wa_id`) ou nome.
 */

const PREFIXO_DO_LOG = '[atendimento]';

/** @param {unknown} valor @returns {valor is string} */
const textoNaoVazio = (valor) => typeof valor === 'string' && valor.length > 0;

/** @param {unknown} valor @returns {any[]} */
const lista = (valor) => (Array.isArray(valor) ? valor : []);

/** Só o código do erro, para log: nunca a mensagem. @param {unknown} erro */
function codigoDoErro(erro) {
  if (erro instanceof AppError) {
    return erro.code;
  }

  const { name, code } = /** @type {{ name?: unknown, code?: unknown }} */ (erro ?? {});

  return [name, code].filter((parte) => typeof parte === 'string' && parte).join('/') || 'erro';
}

/** Espaço, pontuação, símbolo, emoji e caracteres invisíveis nas pontas do texto. */
const PONTAS_SEM_PALAVRA =
  /^[\s\p{P}\p{S}\p{Cf}\p{Extended_Pictographic}]+|[\s\p{P}\p{S}\p{Cf}\p{Extended_Pictographic}]+$/gu;

/**
 * Texto sem acento, sem o que não é palavra nas pontas e em maiúsculas. O meio
 * do texto não muda: frase continua frase.
 *
 * @param {string} texto
 */
export function normalizarPalavra(texto) {
  // Os acentos saem antes: junto vão os seletores de variação dos emojis.
  return texto
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(PONTAS_SEM_PALAVRA, '')
    .toUpperCase();
}

/**
 * O texto inteiro é uma palavra de saída (C7)?
 *
 * @param {unknown} texto
 */
export function ehPalavraDeSaida(texto) {
  return (
    typeof texto === 'string' &&
    [...texto].length <= TAMANHO_MAXIMO_DE_TEXTO_DE_SAIDA &&
    PALAVRAS_DE_SAIDA.includes(normalizarPalavra(texto))
  );
}

/**
 * `wa_id` → nome do perfil, de `contacts[]`.
 *
 * @param {unknown} contatos
 * @returns {Map<string, string>}
 */
export function nomesDosContatos(contatos) {
  const nomes = new Map();

  for (const contato of lista(contatos)) {
    const nome = contato?.profile?.name;

    if (textoNaoVazio(contato?.wa_id) && textoNaoVazio(nome)) {
      nomes.set(contato.wa_id, nome);
    }
  }

  return nomes;
}

/**
 * @typedef {object} MensagemMapeada
 * @property {string} externalId
 * @property {string} waId
 * @property {string | null} nomePerfil
 * @property {string} tipo
 * @property {string} tipoExterno
 * @property {string | null} conteudo
 * @property {Date} recebidaEm
 * @property {Date} janelaAte
 * @property {{ mediaId: string, mime: string | null } | null} midia
 * @property {string | null} respostaId  id do botão ou do item que o cliente tocou (S2-B06), quando a mensagem é um clique
 * @property {import('../origem/origem-da-entrada.js').OrigemDaEntrada | null} origem  link com código ou anúncio (S2-E05)
 */

/** Tamanho máximo do texto de uma resposta de botão ou lista (título do item + folga). */
const TAMANHO_MAXIMO_DA_RESPOSTA_INTERATIVA = 200;

/**
 * Clique em botão ou item de lista (S2-A12, `interactive.button_reply` ou `list_reply`): o texto
 * é o rótulo que o cliente tocou, como se ele o tivesse digitado. É dado do cliente, como qualquer
 * mensagem: nunca instrução. O `id` da opção não entra na conversa. Outro formato: `null`.
 *
 * @param {any} bruta
 * @returns {string | null}
 */
function textoDaRespostaInterativa(bruta) {
  const { type, button_reply: botao, list_reply: item } = bruta?.interactive ?? {};
  const titulo =
    type === 'button_reply' ? botao?.title : type === 'list_reply' ? item?.title : null;

  return textoNaoVazio(titulo)
    ? titulo.trim().slice(0, TAMANHO_MAXIMO_DA_RESPOSTA_INTERATIVA)
    : null;
}

/**
 * Id do botão ou do item tocado: `interactive.button_reply.id`, `interactive.list_reply.id` ou, no
 * botão de resposta rápida de um TEMPLATE, o `payload` do `button`. Só o id (texto curto); o
 * rótulo é o texto da mensagem. É dado do cliente: quem usa confere (S2-B06). Outro formato: `null`.
 *
 * @param {any} bruta
 * @returns {string | null}
 */
function idDaRespostaInterativa(bruta) {
  const { type, interactive, button } = bruta ?? {};
  const id =
    type === 'interactive'
      ? (interactive?.button_reply?.id ?? interactive?.list_reply?.id)
      : type === 'button'
        ? button?.payload
        : null;

  return textoNaoVazio(id) ? id.trim().slice(0, TAMANHO_MAXIMO_DA_RESPOSTA_INTERATIVA) : null;
}

/**
 * Texto do botão de resposta rápida de um template (`type: 'button'`): o rótulo que o cliente
 * tocou, como se tivesse digitado (S2-B06).
 *
 * @param {any} bruta
 * @returns {string | null}
 */
function textoDoBotaoDeTemplate(bruta) {
  const texto = bruta?.type === 'button' ? bruta.button?.text : null;

  return textoNaoVazio(texto) ? texto.trim().slice(0, TAMANHO_MAXIMO_DA_RESPOSTA_INTERATIVA) : null;
}

/**
 * `messages[]` da Meta → o que se grava. Sem `id`, `from`, `type` ou
 * `timestamp` válidos, texto sem `body` ou mídia sem `id`: `null` (descarta
 * o item). O horário é o `timestamp` da Meta (segundos, UTC), sem passar de
 * `agora`: relógio adiantado não estica a janela de 24 h.
 *
 * @param {any} bruta
 * @param {Map<string, string>} nomes
 * @param {Date} agora
 * @returns {MensagemMapeada | null}
 */
export function mapearMensagem(bruta, nomes, agora) {
  const { id, from, type, timestamp } = bruta ?? {};

  if (!textoNaoVazio(id) || !textoNaoVazio(from) || !textoNaoVazio(type)) {
    return null;
  }

  const segundos = Number(timestamp);

  if (timestamp === null || timestamp === '' || !Number.isFinite(segundos) || segundos <= 0) {
    return null;
  }

  const recebidaEm = new Date(Math.min(segundos * MS_POR_SEGUNDO, agora.getTime()));
  const tipo = Object.hasOwn(TIPOS_DA_META, type) ? TIPOS_DA_META[type] : TIPOS_DA_MENSAGEM.OUTRO;

  /** @type {MensagemMapeada} */
  const mensagem = {
    externalId: id,
    waId: from,
    nomePerfil: nomes.get(from) ?? null,
    tipo,
    tipoExterno: type,
    conteudo: null,
    recebidaEm,
    janelaAte: new Date(recebidaEm.getTime() + JANELA_DE_SERVICO_MS),
    midia: null,
    respostaId: null,
    origem: null,
  };

  if (tipo === TIPOS_DA_MENSAGEM.TEXTO) {
    const corpo = bruta.text?.body;

    if (typeof corpo !== 'string') {
      return null;
    }

    mensagem.conteudo = corpo;
  } else if (TIPOS_COM_MIDIA.includes(tipo)) {
    const midia = bruta[type];

    if (!textoNaoVazio(midia?.id)) {
      return null;
    }

    mensagem.conteudo = textoNaoVazio(midia.caption) ? midia.caption : null;

    mensagem.midia = {
      mediaId: midia.id,
      mime: textoNaoVazio(midia.mime_type) ? midia.mime_type : null,
    };
  }

  // Resposta de botão ou lista (S2-A12): vira texto (o rótulo escolhido). O `tipo_externo`
  // continua `interactive` (a tela sabe que veio de uma opção); sem código de origem (não é link).
  const resposta =
    type === 'interactive' ? textoDaRespostaInterativa(bruta) : textoDoBotaoDeTemplate(bruta);

  if (resposta) {
    mensagem.tipo = TIPOS_DA_MENSAGEM.TEXTO;
    mensagem.conteudo = resposta;
    mensagem.respostaId = idDaRespostaInterativa(bruta);

    return mensagem;
  }

  // S2-E05: o código de origem do link sai do texto exibido; o `referral` do anúncio vem da Meta.
  const { texto, codigo } = extrairCodigoDeOrigem(mensagem.conteudo);

  mensagem.conteudo = texto;
  mensagem.origem = origemDaEntrada({ codigo, referral: lerReferral(bruta.referral) });

  return mensagem;
}

/**
 * `statuses[]` da Meta → mudança de status de entrega; `null` se faltar id ou
 * o status não for conhecido. No `failed`, o `errors[0]` vira o código do C9
 * em `erroCodigo` (pela mesma `codigoDoCanal` do envio) e o código cru da
 * Meta em `erroExterno` (decisão 4 do C9). `referencia` é o
 * `biz_opaque_callback_data` que o envio mandou (o id da mensagem de saída),
 * só quando tem o formato de um id.
 *
 * @param {any} bruto
 * @returns {{
 *   externalId: string, status: string, anteriores: readonly string[],
 *   erroCodigo: string | null, erroExterno: string | null, referencia: string | null,
 * } | null}
 */
export function mapearStatus(bruto) {
  const { id, status } = bruto ?? {};

  if (!textoNaoVazio(id) || !textoNaoVazio(status) || !Object.hasOwn(STATUS_DA_META, status)) {
    return null;
  }

  const destino = STATUS_DA_META[status];
  const erroDaMeta = bruto.errors?.[0];
  const temErro =
    destino === STATUS_DE_ENTREGA.FALHOU &&
    erroDaMeta?.code !== undefined &&
    erroDaMeta?.code !== null;
  const erro = temErro ? codigoDoCanal({ erro: erroDaMeta }) : null;
  const eco = bruto.biz_opaque_callback_data;

  return {
    externalId: id,
    status: destino,
    anteriores: ANTERIORES_DO_STATUS[destino],
    erroCodigo: erro?.codigo ?? null,
    erroExterno: erro?.codigoExterno ?? null,
    referencia: uuidSchema.safeParse(eco).success ? eco : null,
  };
}

/**
 * @param {string} motivo
 * @param {Record<string, string | undefined>} ids
 */
function descartar(motivo, ids) {
  const partes = Object.entries(ids)
    .filter(([, valor]) => valor)
    .map(([chave, valor]) => `${chave}=${valor}`);

  console.warn(`${PREFIXO_DO_LOG} entrada descartada (${motivo}) ${partes.join(' ')}`.trim());

  return { descartado: motivo };
}

/**
 * Por que não processar o que chegou para este canal; `null` se pode.
 *
 * @param {{ tenantId: string, estado: string }} canal
 */
async function motivoParaDescartar(canal) {
  if (!(await moduloAtivo(canal.tenantId, MODULO_ATENDIMENTO))) {
    return MOTIVOS_DE_DESCARTE.MODULO_INATIVO;
  }

  if (!(await featureAtiva(canal.tenantId, ATENDIMENTO_FEATURES.CANAL_WHATSAPP))) {
    return MOTIVOS_DE_DESCARTE.CANAL_WHATSAPP_DESLIGADO;
  }

  if (canal.estado !== ESTADOS_DO_CANAL.ATIVO) {
    return MOTIVOS_DE_DESCARTE.CANAL_INATIVO;
  }

  return null;
}

/** `situacao` da pessoa arquivada na identificação do CRM (C3 v2). */
const SITUACAO_ARQUIVADA = 'arquivada';

/** A API do CRM, se o módulo está registrado e a publica (C3). */
function apiDoCrm() {
  try {
    return obterApiPublica(DEPENDENCIAS_DO_CRM.MODULO);
  } catch {
    return null;
  }
}

/**
 * Contexto de um job: o canal e o que se descobre uma vez só (flag de mídia,
 * ator do bot).
 *
 * @param {string} tenantId
 * @param {string} canalId
 */
function criarContexto(tenantId, canalId) {
  /** @type {Promise<boolean> | null} */
  let midiaLigada = null;
  /** @type {Promise<import('#core/types/module.js').Ator | null> | null} */
  let atorBot = null;

  return {
    tenantId,
    canalId,
    midiaLigada: () => (midiaLigada ??= featureAtiva(tenantId, ATENDIMENTO_FEATURES.MIDIA)),
    atorBot: () =>
      (atorBot ??= buscarUsuarioBot(tenantId).then((usuarioId) =>
        usuarioId
          ? { tenantId, usuarioId, papel: /** @type {'BOT'} */ (ROLES.BOT), origem: 'bot' }
          : null,
      )),
  };
}

/** @typedef {ReturnType<typeof criarContexto>} Contexto */

/**
 * Erro esperado de um efeito (AppError do CRM: módulo inativo, telefone
 * inválido, pessoa não encontrada...): fica no log por código e o job segue.
 * Qualquer outro (banco, rede) relança: o BullMQ refaz o job, que cai no
 * caminho da mensagem repetida e refaz só o que faltou.
 *
 * @param {unknown} erro
 * @param {string} oQue
 * @param {{ tenantId: string }} contexto
 * @param {string} mensagemId
 */
function tratarErroDoEfeito(erro, oQue, { tenantId }, mensagemId) {
  if (!(erro instanceof AppError)) {
    throw erro;
  }

  console.warn(
    `${PREFIXO_DO_LOG} ${oQue}: mensagem ${mensagemId} (tenant ${tenantId}): ${codigoDoErro(erro)}`,
  );
}

/**
 * A pessoa do contato. Contato sem pessoa: pede ao CRM pelo telefone
 * (`identificarOuCriarPessoa`, S1-B01): acha ou cria com origem `whatsapp`, e
 * liga ao contato e à conversa. O `waId` não traz `+`: vai como `'+' + waId`
 * (E.164; `+55` é Brasil). O nome é o do perfil da Meta, se houver.
 * Contato com pessoa e conversa sem: completa a conversa. Duplicidade sem
 * escolha (`avisar`): não liga, mas devolve os candidatos (S1-B04, D-C3-7).
 * Sem bot ou sem a API do CRM: segue sem ligar.
 *
 * @param {Contexto} contexto
 * @param {import('../adapters/entrada.repository.js').MensagemGravada} gravada
 * @param {string} waId
 * @param {string | null} [nomePerfil]
 * @param {import('../origem/origem-da-entrada.js').OrigemDaEntrada | null} [origem]  S2-E05: o CRM grava na
 *   pessoa e na oportunidade, só onde ainda não há origem
 * @returns {Promise<{ pessoaId: string | null, candidatos: string[] }>}
 */
async function garantirPessoa(contexto, gravada, waId, nomePerfil, origem) {
  const { tenantId } = contexto;
  const { mensagemId, contato, conversa } = gravada;
  const ligar = (pessoaId) =>
    ligarPessoaAoContato(tenantId, { contatoId: contato.id, conversaId: conversa.id, pessoaId });
  const semPessoa = { pessoaId: null, candidatos: [] };

  // S2-A17: o número de teste do dono conversa com o bot, mas não vira pessoa nem negócio no CRM.
  if (!contato.leadId && (await ehWhatsappDeTeste(tenantId, waId))) {
    console.info(
      `${PREFIXO_DO_LOG} pessoa não criada (número de teste): mensagem ${mensagemId} (tenant ${tenantId})`,
    );

    return semPessoa;
  }

  if (contato.leadId) {
    if (!conversa.leadId) {
      await ligar(contato.leadId);
    }

    return { pessoaId: contato.leadId, candidatos: [] };
  }

  const ator = await contexto.atorBot();
  const identificar = apiDoCrm()?.identificarOuCriarPessoa;

  if (!ator || typeof identificar !== 'function') {
    console.info(
      `${PREFIXO_DO_LOG} pessoa não ligada (sem bot ou sem CRM): mensagem ${mensagemId} (tenant ${tenantId})`,
    );

    return semPessoa;
  }

  try {
    const { pessoaId, duplicidade, situacao } =
      /** @type {{ pessoaId: string | null, situacao?: string, duplicidade?: { candidatos?: string[] } }} */ (
        await identificar(ator, {
          canal: CANAL_DA_ENTRADA,
          telefone: `+${waId}`,
          ...(nomePerfil ? { nome: nomePerfil } : {}),
          ...(origem ? { origem: { codigo: origem.codigo, detalhe: origem.detalhe } } : {}),
        })
      );

    if (!pessoaId) {
      return { pessoaId: null, candidatos: duplicidade?.candidatos ?? [] };
    }

    await ligar(pessoaId);

    // S1-B11: o bot só lê a pessoa arquivada; o atendente é avisado de que a conversa está ligada a ela.
    if (situacao === SITUACAO_ARQUIVADA) {
      await avisarPessoaArquivada(tenantId, pessoaId);
    }

    return { pessoaId, candidatos: [] };
  } catch (erro) {
    tratarErroDoEfeito(erro, 'pessoa não ligada', contexto, mensagemId);

    return semPessoa;
  }
}

/**
 * Opt-out de marketing (C7) para as pessoas do contato, quando há palavra de
 * saída ainda não aplicada: a desta mensagem ou uma anterior do contato
 * (S1-B04). Assim nenhum "PARAR" se perde: se o bot estava desligado, a pessoa
 * ainda não existia ou o CRM falhou, a mensagem continua pendente e é aplicada
 * na próxima em que houver pessoa e bot. Alvos: a pessoa ligada, ou, sem
 * escolha (`avisar`), todos os candidatos (D-C3-7).
 *
 * Aplicada em todos os alvos (gravada agora, ou já em opt-out ou anonimizada),
 * a palavra é marcada e não vale de novo: se a equipe reverter o opt-out no
 * CRM, só um novo pedido do cliente o grava. A marca vem depois da confirmação
 * (S1-B05): se falhar, a repetição já encontra o opt-out e só marca.
 *
 * @param {Contexto} contexto
 * @param {{ contatoId: string, conversaId: string, alvos: string[], saidaAgora: boolean, mensagemId: string }} pedido
 */
async function registrarSaidas(contexto, { contatoId, conversaId, alvos, saidaAgora, mensagemId }) {
  const { tenantId } = contexto;

  if (alvos.length === 0) {
    if (saidaAgora) {
      console.info(
        `${PREFIXO_DO_LOG} palavra de saída sem pessoa ligada: mensagem ${mensagemId} (tenant ${tenantId}), aplicada quando houver pessoa`,
      );
    }

    return;
  }

  const ator = await contexto.atorBot();
  const api = apiDoCrm();

  if (!ator || typeof api?.registrarOptOut !== 'function') {
    console.warn(
      `${PREFIXO_DO_LOG} opt-out pendente (sem bot ou sem CRM): mensagem ${mensagemId} (tenant ${tenantId})`,
    );

    return;
  }

  const pendentes = (await lerSaidasDoContato(tenantId, contatoId)).filter(({ conteudo }) =>
    ehPalavraDeSaida(conteudo),
  );

  if (pendentes.length === 0) {
    return;
  }

  let registrouAgora = false;
  let falhou = false;

  for (const pessoaId of alvos) {
    try {
      const { permitido, motivo } = await api.podeReceberMarketing(tenantId, pessoaId);

      // Motivos do CRM (contrato C3): já em opt-out, ou anonimizada (nada a registrar).
      if (!permitido && (motivo === 'opt_out' || motivo === 'anonimizada')) {
        continue;
      }

      await api.registrarOptOut(ator, pessoaId, { origem: ORIGEM_DO_OPT_OUT });

      registrouAgora = true;

      console.info(
        `${PREFIXO_DO_LOG} opt-out registrado: pessoa ${pessoaId}, mensagem ${mensagemId} (tenant ${tenantId})`,
      );
    } catch (erro) {
      tratarErroDoEfeito(erro, 'opt-out não registrado', contexto, mensagemId);

      falhou = true;
    }
  }

  if (registrouAgora) {
    await confirmarOptOut(contexto, { conversaId, mensagemId });
  }

  if (!falhou) {
    await marcarSaidasAplicadas(
      tenantId,
      pendentes.map(({ id }) => id),
    );
  }
}

/**
 * Confirmação do opt-out ao cliente (S1-B05, PRO-12, C7): texto curto pelo envio normal (grava
 * `pendente`, fila, janela de 24 h, adaptador). Só é chamada quando o opt-out foi registrado AGORA:
 * a entrega repetida e a pessoa que já estava em opt-out não chegam aqui, então o webhook que
 * repete nunca manda a confirmação duas vezes (a "chave" é o próprio opt-out novo, que o CRM
 * devolve como `opt_out` na repetição). Efeito: se o processo cair entre o opt-out e a gravação,
 * a confirmação se perde, nunca duplica. Falha (janela fechada, conversa sumida, banco) só vai ao
 * log, por código: o opt-out já vale e o job não deve repetir por causa da confirmação.
 *
 * @param {Contexto} contexto
 * @param {{ conversaId: string, mensagemId: string }} pedido
 */
async function confirmarOptOut({ tenantId }, { conversaId, mensagemId }) {
  try {
    await enviarMensagem({
      tenantId,
      conversaId,
      mensagem: { tipo: 'texto', texto: CONFIRMACAO_DO_OPT_OUT },
      // `sistema` não cabe no CHECK de `tipo_envio` (0070, sem migration): `automacao`, sem autor.
      tipoEnvio: TIPOS_DE_ENVIO.AUTOMACAO,
      usuarioId: null,
    });
  } catch (erro) {
    const codigo = erro instanceof AppError ? codigoDoErro(erro) : 'erro_inesperado';

    console.warn(
      `${PREFIXO_DO_LOG} confirmação do opt-out não enviada: mensagem ${mensagemId} (tenant ${tenantId}): ${codigo}`,
    );
  }
}

/**
 * Com `atendimento.midia` ligada, põe o download na fila se a mensagem ainda
 * não tem arquivo nem erro. Desligada: a mensagem fica sem mídia. O `jobId`
 * fixo evita job duplicado. Fila fora do ar: relança (o job de entrada
 * repete e pede de novo).
 *
 * @param {Contexto} contexto
 * @param {import('../adapters/entrada.repository.js').MensagemGravada} gravada
 * @param {{ mediaId: string, mime: string | null }} midia
 */
async function pedirMidia(contexto, gravada, midia) {
  const { tenantId, canalId } = contexto;

  if (!TIPOS_COM_MIDIA.includes(gravada.tipo)) {
    return;
  }

  if (gravada.arquivoId || gravada.erroCodigo) {
    return;
  }

  if (!(await contexto.midiaLigada())) {
    return;
  }

  await enfileirarMidia({ tenantId, canalId, mensagemId: gravada.mensagemId, ...midia });
}

/**
 * Clique num botão do lembrete da agenda (S2-B06): "Confirmo" carimba a presença e já recebe o
 * agradecimento (o bot não responde de novo); "Quero remarcar" segue para o bot, com o contexto
 * da reserva. Só a mensagem nova e só id de lembrete. Falha só vai ao log (a mensagem já está
 * gravada e o bot responde como a qualquer texto).
 *
 * @param {Contexto} contexto
 * @param {import('../adapters/entrada.repository.js').MensagemGravada} gravada
 * @param {MensagemMapeada} mensagem
 * @returns {Promise<boolean>}  se o bot deve responder a esta mensagem
 */
async function seguePeloBot({ tenantId }, gravada, mensagem) {
  if (!mensagem.respostaId?.startsWith(PREFIXO_DO_BOTAO)) {
    return true;
  }

  try {
    const { pedirRespostaDoBot: segue } = await tratarRespostaDoLembrete(tenantId, {
      conversaId: gravada.conversa.id,
      respostaId: mensagem.respostaId,
    });

    return segue;
  } catch (erro) {
    console.warn(
      `${PREFIXO_DO_LOG} resposta ao lembrete não tratada: mensagem ${gravada.mensagemId} (tenant ${tenantId}): ${codigoDoErro(erro)}`,
    );

    return true;
  }
}

/**
 * Grava a mensagem e faz os efeitos que ainda faltam (pessoa, mídia,
 * opt-out). Repetida não grava nada, mas refaz os efeitos, que são
 * idempotentes, a partir do que está gravado.
 *
 * @param {Contexto} contexto
 * @param {MensagemMapeada} mensagem
 * @returns {Promise<boolean>} se gravou agora (`false`: repetida)
 */
async function receberMensagem(contexto, mensagem) {
  const { tenantId, canalId } = contexto;

  // S2-F04: a nota da pesquisa de satisfação não vira mensagem, nem pessoa, nem rodada do bot.
  if (await responderPesquisa(tenantId, { canalId, ...mensagem })) {
    return false;
  }

  const gravada = await gravarMensagemDeEntrada(tenantId, { canalId, ...mensagem });

  if (gravada.inserida) {
    await avisarSemFalhar(tenantId, gravada.conversa.id, TIPOS_DE_AVISO.MENSAGEM, {
      mensagemId: gravada.mensagemId,
    });
  }

  if (mensagem.midia) {
    await pedirMidia(contexto, gravada, mensagem.midia);
  }

  if (mensagem.origem) {
    await gravarOrigemDaConversa(tenantId, gravada.conversa.id, mensagem.origem);
  }

  // A pessoa vem antes do opt-out: "PARAR" de contato novo cria a pessoa e grava (S1-B04).
  const { pessoaId, candidatos } = await garantirPessoa(
    contexto,
    gravada,
    mensagem.waId,
    mensagem.nomePerfil,
    mensagem.origem,
  );

  const saidaAgora = gravada.tipo === TIPOS_DA_MENSAGEM.TEXTO && ehPalavraDeSaida(gravada.conteudo);

  await registrarSaidas(contexto, {
    contatoId: gravada.contato.id,
    conversaId: gravada.conversa.id,
    alvos: pessoaId ? [pessoaId] : candidatos,
    saidaAgora,
    mensagemId: gravada.mensagemId,
  });

  // S3-C02 (TRA-08): a conversa que nasceu agora entra na fila e, se o bot não a atende, vai para
  // o responsável do cliente ou para a fila. Só com o roteamento ligado; nunca lança.
  if (gravada.inserida && gravada.conversa.criada) {
    await rotearConversaNova({ tenantId, conversaId: gravada.conversa.id, canalId });
  }

  // Rodada do bot (S1-C01), por fila, depois de gravar e de ligar a pessoa. Só a mensagem
  // nova (a repetida já teve o pedido) e nunca a palavra de saída (já tem a confirmação).
  if (gravada.inserida && !saidaAgora && (await seguePeloBot(contexto, gravada, mensagem))) {
    await pedirRespostaDoBot({ tenantId, mensagemId: gravada.mensagemId });
  }

  return gravada.inserida;
}

/**
 * @typedef {object} RelatorioDaEntrada
 * @property {string} [descartado]  motivo (`MOTIVOS_DE_DESCARTE`), quando nada foi processado
 * @property {number} [gravadas]
 * @property {number} [repetidas]
 * @property {number} [invalidas]
 * @property {number} [statusAtualizados]
 */

/**
 * Processa um `value` do webhook da Meta. Função de negócio chamada pelo
 * worker da fila `atendimento-entrada`.
 *
 * @param {any} value
 * @param {{ agora?: Date }} [opcoes]
 * @returns {Promise<RelatorioDaEntrada>}
 */
export async function processarEntrada(value, { agora = new Date() } = {}) {
  const phoneNumberId = value?.metadata?.phone_number_id;

  if (!textoNaoVazio(phoneNumberId)) {
    return descartar(MOTIVOS_DE_DESCARTE.SEM_NUMERO, {});
  }

  const canal = await buscarCanalPorNumero(phoneNumberId);

  if (!canal) {
    return descartar(MOTIVOS_DE_DESCARTE.NUMERO_DESCONHECIDO, { phoneNumberId });
  }

  const ids = { phoneNumberId, tenant: canal.tenantId, canal: canal.id };
  const motivo = await motivoParaDescartar(canal);

  if (motivo) {
    return descartar(motivo, ids);
  }

  const contexto = criarContexto(canal.tenantId, canal.id);
  const relatorio = { gravadas: 0, repetidas: 0, invalidas: 0, statusAtualizados: 0 };

  const nomes = nomesDosContatos(value.contacts);

  for (const bruta of lista(value.messages)) {
    const mensagem = mapearMensagem(bruta, nomes, agora);

    if (!mensagem) {
      relatorio.invalidas += 1;

      descartar(MOTIVOS_DE_DESCARTE.ITEM_INVALIDO, {
        ...ids,
        mensagem: textoNaoVazio(bruta?.id) ? bruta.id : undefined,
      });

      continue;
    }

    if (await receberMensagem(contexto, mensagem)) {
      relatorio.gravadas += 1;
    } else {
      relatorio.repetidas += 1;
    }
  }

  for (const bruto of lista(value.statuses)) {
    const mudanca = mapearStatus(bruto);

    if (!mudanca) {
      relatorio.invalidas += 1;

      descartar(MOTIVOS_DE_DESCARTE.ITEM_INVALIDO, {
        ...ids,
        status: textoNaoVazio(bruto?.id) ? bruto.id : undefined,
      });

      continue;
    }

    // Falha de token ou de conta no status: o canal inteiro está fora (OPS-06).
    if (mudanca.erroCodigo && desconectaOCanal(mudanca.erroCodigo)) {
      await marcarCanalComErro({
        tenantId: canal.tenantId,
        canalId: canal.id,
        codigo: mudanca.erroCodigo,
      });
    }

    const { mensagemId, conversaId, mudou } = await atualizarStatusDeEntrega(canal.tenantId, {
      canalId: canal.id,
      ...mudanca,
    });

    if (!mensagemId) {
      console.info(
        `${PREFIXO_DO_LOG} status de mensagem desconhecida ignorado: ${mudanca.externalId} (tenant ${canal.tenantId}, canal ${canal.id})`,
      );
    } else if (mudou) {
      relatorio.statusAtualizados += 1;

      await avisarSemFalhar(canal.tenantId, conversaId, TIPOS_DE_AVISO.STATUS, { mensagemId });
      // S3-D04: recusa da Meta no status refaz a conta de erros do número (nunca lança).
      await avaliarErrosDoEnvio(canal.tenantId, canal.id, mudanca.erroCodigo);
    }
  }

  return relatorio;
}
