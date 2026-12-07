/**
 * @file Adaptador de canal do WhatsApp oficial (Cloud API da Meta, C9): capacidades, limites,
 * validação, envio, "lida" e "digitando", com os erros da Meta traduzidos para o C9.
 */
import { loadEnv } from '#core/config/env.js';
import { featureAtiva } from '#core/tenant/feature-flags.js';
import { moduloAtivo } from '#core/tenant/module-access.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { uuidSchema } from '#shared/validators/index.js';

import { buscarCanalParaEnvio } from '../adapters/canais.repository.js';
import {
  criarTemplatePelaGraph,
  editarTemplatePelaGraph,
  enviarMensagemPelaGraph,
  ErroDaGraph,
  subirMidiaPelaGraph,
} from '../adapters/graph-api.provider.js';
import {
  ANONIMIZACAO_DO_CONTATO,
  ATENDIMENTO_FEATURES,
  ESTADOS_DO_CANAL,
  MODULO_ATENDIMENTO,
  TIPOS_DE_CANAL,
} from '../constants.js';
import { decifrarTokenDoCanal } from '../services/canal-token.service.js';
import { lerArquivoDeSaida } from './arquivo-de-saida.js';
import {
  CAPACIDADES_DO_WHATSAPP,
  CLASSES_DO_ERRO,
  CLOUD_API,
  CODIGOS_DA_META,
  CODIGOS_DO_CANAL,
  FAIXAS_DA_META,
  LIMITES_DO_WHATSAPP,
  SUBTIPOS_DE_BOTAO_DE_TEMPLATE,
  TIPOS_DE_MIDIA_DE_SAIDA,
  TIPOS_DE_SAIDA,
} from './constants.js';
import { ErroDoCanal, erroDoCanal } from './erro-do-canal.js';
import { conferirArquivoDaMidia, validarMensagem } from './mensagem-de-saida.js';

/**
 * Contrato C9 (`docs/bot/contratos.md`). Regras que este arquivo garante:
 *
 * - O canal é lido pelo tenant do pedido (RLS) e o token é decifrado só aqui,
 *   a cada chamada; ele nunca sai em log, erro ou retorno.
 * - Tudo o que dá para saber antes da rede (mensagem, canal, estado, módulo,
 *   flag, destinatário anonimizado, arquivo) falha sem chamar a Meta.
 * - A `referencia` (id da linha em `mensagens`) vai à Meta em
 *   `biz_opaque_callback_data` e volta nos `statuses[]` do webhook: é o que
 *   resolve o envio `incerto` (regra de idempotência do C9). O adaptador não
 *   repete nada: repetir é da fila (S1-A03).
 * - `marcarComoLida` e `indicarDigitando` registram a falha (só códigos) e
 *   seguem; só `token_invalido` e `conta_restrita` são relançados (S1-A07).
 * - Log: tenant, canal e código. Nunca `para`, texto, legenda ou variáveis.
 *
 * @typedef {{
 *   templates: boolean, janela24h: boolean, botoes: boolean, listas: boolean,
 *   digitando: boolean, statusEntrega: boolean, midiaSaida: boolean,
 * }} Capacidades
 * @typedef {{
 *   textoMax: number, legendaMax: number, botoesMax: number, tituloBotaoMax: number,
 *   itensListaMax: number, secoesListaMax: number, tituloItemMax: number, descricaoItemMax: number,
 *   midiaMaxBytes: Record<'imagem'|'audio'|'video'|'documento', number>,
 *   mimesSaida: Record<'imagem'|'audio'|'video'|'documento', readonly string[]>,
 * }} Limites
 * @typedef {import('./mensagem-de-saida.js').MensagemDeSaida} MensagemDeSaida
 * @typedef {{
 *   tipo: string,
 *   capacidades: Readonly<Capacidades>,
 *   limites: Readonly<Limites>,
 *   validar: (mensagem: MensagemDeSaida) => void,
 *   enviar: (pedido: { tenantId: string, canalId: string, para: string, mensagem: MensagemDeSaida, referencia: string }) => Promise<{ externalId: string }>,
 *   marcarComoLida: (pedido: { tenantId: string, canalId: string, externalId: string }) => Promise<void>,
 *   indicarDigitando: (pedido: { tenantId: string, canalId: string, para: string, externalId: string }) => Promise<void>,
 *   criarTemplate?: (pedido: { tenantId: string, canalId: string, template: object, metaTemplateId?: string | null }) => Promise<{ metaTemplateId: string, status: string | null, categoria: string | null }>,
 * }} AdaptadorDeCanal
 */

const PREFIXO_DO_LOG = '[atendimento:canal]';

/** `mensagem.midia` → `type` da Cloud API. */
const TIPO_DA_MIDIA_NA_META = Object.freeze({
  [TIPOS_DE_MIDIA_DE_SAIDA.IMAGEM]: 'image',
  [TIPOS_DE_MIDIA_DE_SAIDA.AUDIO]: 'audio',
  [TIPOS_DE_MIDIA_DE_SAIDA.VIDEO]: 'video',
  [TIPOS_DE_MIDIA_DE_SAIDA.DOCUMENTO]: 'document',
});

/** Erros de `marcarComoLida`/`indicarDigitando` que não podem ser engolidos. */
const ERROS_QUE_SOBEM = Object.freeze(['token_invalido', 'conta_restrita']);

/** @type {string | null} */
let graphUrlEmCache = null;

/** Base da Graph (`WHATSAPP_GRAPH_URL`), lida uma vez. */
function graphUrl() {
  graphUrlEmCache ??= loadEnv().WHATSAPP_GRAPH_URL;

  return graphUrlEmCache;
}

// ---------------------------------------------------------------------------
// Erros da Meta → códigos do C9 (função pura, também para o webhook, C8)
// ---------------------------------------------------------------------------

/**
 * @param {number | undefined} codigoMeta
 * @returns {import('./erro-do-canal.js').CodigoDoCanal | null}
 */
function codigoDaTabelaDaMeta(codigoMeta) {
  if (!Number.isInteger(codigoMeta)) {
    return null;
  }

  const direto = CODIGOS_DA_META[/** @type {number} */ (codigoMeta)];

  if (direto) {
    return /** @type {import('./erro-do-canal.js').CodigoDoCanal} */ (direto);
  }

  const faixa = FAIXAS_DA_META.find(
    ({ de, ate }) => /** @type {number} */ (codigoMeta) >= de && codigoMeta <= ate,
  );

  return faixa ? /** @type {import('./erro-do-canal.js').CodigoDoCanal} */ (faixa.codigo) : null;
}

/**
 * Código da Meta fora da tabela: segue o status HTTP (429, 401, 5xx); o resto
 * (4xx ou sem status, como no webhook) é `mensagem_invalida`.
 *
 * @param {number | undefined} status
 * @returns {import('./erro-do-canal.js').CodigoDoCanal}
 */
function codigoDoStatusHttp(status) {
  if (status === HTTP_STATUS.TOO_MANY_REQUESTS) {
    return 'limite_taxa';
  }

  if (status === HTTP_STATUS.UNAUTHORIZED) {
    return 'token_invalido';
  }

  if (typeof status === 'number' && status >= HTTP_STATUS.INTERNAL_SERVER_ERROR) {
    return 'indisponivel';
  }

  return 'mensagem_invalida';
}

/** @param {unknown} valor */
function inteiroOuIndefinido(valor) {
  const numero = typeof valor === 'string' && valor.trim() !== '' ? Number(valor) : valor;

  return typeof numero === 'number' && Number.isInteger(numero) ? numero : undefined;
}

/**
 * Tradução pura de uma resposta de erro da Meta para o C9. Serve para a
 * resposta HTTP do envio (`status` + corpo `{ error: { code } }`) e para o
 * `statuses[].errors[0]` do webhook (só `erro`, sem `status`).
 *
 * @param {{ status?: number, erro?: { code?: unknown } | null }} respostaDaMeta
 * @returns {{ codigo: import('./erro-do-canal.js').CodigoDoCanal, classe: string, codigoExterno: string }}
 */
export function codigoDoCanal({ status, erro } = {}) {
  const codigoMeta = inteiroOuIndefinido(erro?.code);
  const codigo = codigoDaTabelaDaMeta(codigoMeta) ?? codigoDoStatusHttp(status);
  const codigoExterno =
    codigoMeta === undefined
      ? `${CLOUD_API.PREFIXO_HTTP}${status ?? 'desconhecido'}`
      : `${CLOUD_API.PREFIXO_META}${codigoMeta}`;

  return { codigo, classe: CODIGOS_DO_CANAL[codigo], codigoExterno };
}

/**
 * `ErroDaGraph` (provider) → `ErroDoCanal`. Falha de conexão antes do envio é
 * `rede`; timeout, conexão cortada e corpo ilegível são `indisponivel`.
 *
 * @param {unknown} erro
 * @returns {ErroDoCanal}
 */
export function erroDoCanalDaGraph(erro) {
  if (erro instanceof ErroDoCanal) {
    return erro;
  }

  if (!(erro instanceof ErroDaGraph)) {
    return erroDoCanal('indisponivel', { codigoExterno: 'erro_inesperado' });
  }

  const { status, codigoMeta, tentarAposMs, antesDoEnvio, corpoIlegivel } = erro.detalhes;

  if (status === undefined && !corpoIlegivel) {
    return erroDoCanal(antesDoEnvio ? 'rede' : 'indisponivel', { codigoExterno: erro.codigo });
  }

  if (corpoIlegivel) {
    return erroDoCanal('indisponivel', { codigoExterno: erro.codigo });
  }

  const traduzido = codigoDoCanal({ status, erro: { code: codigoMeta } });

  return new ErroDoCanal({
    codigo: traduzido.codigo,
    codigoExterno: traduzido.codigoExterno,
    tentarAposMs,
  });
}

/**
 * Falha no upload da mídia: a mensagem ainda não foi pedida, então o que
 * seria `incerto` vira `rede` (transitorio) e pode repetir.
 *
 * @param {unknown} erro
 */
function erroDoUpload(erro) {
  const traduzido = erroDoCanalDaGraph(erro);
  const codigoExterno = `${CLOUD_API.PREFIXO_UPLOAD}${traduzido.codigoExterno ?? traduzido.codigo}`;

  if (traduzido.classe === CLASSES_DO_ERRO.INCERTO) {
    return erroDoCanal('rede', { codigoExterno });
  }

  return new ErroDoCanal({
    codigo: traduzido.codigo,
    codigoExterno,
    tentarAposMs: traduzido.tentarAposMs,
  });
}

// ---------------------------------------------------------------------------
// Corpo da Cloud API (funções puras)
// ---------------------------------------------------------------------------

/**
 * Cabeçalho, corpo e rodapé das interativas (só o que veio).
 *
 * @param {{ texto: string, cabecalho?: string, rodape?: string }} mensagem
 */
function partesInterativas({ texto, cabecalho, rodape }) {
  return {
    ...(cabecalho ? { header: { type: 'text', text: cabecalho } } : {}),
    body: { text: texto },
    ...(rodape ? { footer: { text: rodape } } : {}),
  };
}

/**
 * @param {Extract<MensagemDeSaida, { tipo: 'template' }>} mensagem
 * @param {Map<string, string>} midias
 */
function componentesDoTemplate({ componentes }, midias) {
  const lista = [];
  const { cabecalho, corpo, botoes } = componentes;

  if (cabecalho?.tipo === 'texto') {
    lista.push({ type: 'header', parameters: [{ type: 'text', text: cabecalho.valor }] });
  } else if (cabecalho?.tipo === 'midia') {
    const tipo = TIPO_DA_MIDIA_NA_META[cabecalho.midia];

    lista.push({
      type: 'header',
      parameters: [{ type: tipo, [tipo]: { id: midias.get(cabecalho.arquivoId) } }],
    });
  }

  if (corpo?.length) {
    lista.push({
      type: 'body',
      parameters: corpo.map((valor) => ({ type: 'text', text: valor })),
    });
  }

  for (const botao of botoes ?? []) {
    // O `subType` vem do C10; sem ele, é link dinâmico. Resposta rápida leva `payload`.
    const subTipo = botao.subType ?? SUBTIPOS_DE_BOTAO_DE_TEMPLATE.URL;

    lista.push({
      type: 'button',
      sub_type: subTipo,
      index: String(botao.indice),
      parameters: [
        subTipo === SUBTIPOS_DE_BOTAO_DE_TEMPLATE.RESPOSTA_RAPIDA
          ? { type: 'payload', payload: botao.valor }
          : { type: 'text', text: botao.valor },
      ],
    });
  }

  return lista;
}

/** @type {Record<string, (mensagem: any, midias: Map<string, string>) => object>} */
const CONTEUDO_POR_TIPO = Object.freeze({
  [TIPOS_DE_SAIDA.TEXTO]: (mensagem) => ({
    type: 'text',
    text: { body: mensagem.texto, preview_url: mensagem.previaDeLink === true },
  }),
  [TIPOS_DE_SAIDA.BOTOES]: (mensagem) => ({
    type: 'interactive',
    interactive: {
      type: 'button',
      ...partesInterativas(mensagem),
      action: {
        buttons: mensagem.botoes.map(({ id, titulo }) => ({
          type: 'reply',
          reply: { id, title: titulo },
        })),
      },
    },
  }),
  [TIPOS_DE_SAIDA.LISTA]: (mensagem) => ({
    type: 'interactive',
    interactive: {
      type: 'list',
      ...partesInterativas(mensagem),
      action: {
        button: mensagem.rotuloDoBotao,
        sections: mensagem.secoes.map((secao) => ({
          ...(secao.titulo ? { title: secao.titulo } : {}),
          rows: secao.itens.map((item) => ({
            id: item.id,
            title: item.titulo,
            ...(item.descricao ? { description: item.descricao } : {}),
          })),
        })),
      },
    },
  }),
  [TIPOS_DE_SAIDA.MIDIA]: (mensagem, midias) => {
    const tipo = TIPO_DA_MIDIA_NA_META[mensagem.midia];

    return {
      type: tipo,
      [tipo]: {
        id: midias.get(mensagem.arquivoId),
        ...(mensagem.legenda ? { caption: mensagem.legenda } : {}),
        ...(mensagem.nomeDoArquivo ? { filename: mensagem.nomeDoArquivo } : {}),
      },
    };
  },
  [TIPOS_DE_SAIDA.TEMPLATE]: (mensagem, midias) => ({
    type: 'template',
    template: {
      name: mensagem.nome,
      language: { code: mensagem.idioma },
      components: componentesDoTemplate(mensagem, midias),
    },
  }),
});

/**
 * Corpo do POST `/{phone_number_id}/messages` para uma mensagem já validada.
 * `midias` liga o `arquivoId` do C5 ao `id` da mídia já subida à Meta.
 *
 * @param {{ para: string, mensagem: MensagemDeSaida, referencia: string, midias?: Map<string, string> }} dados
 */
export function montarCorpo({ para, mensagem, referencia, midias = new Map() }) {
  return {
    messaging_product: CLOUD_API.PRODUTO,
    recipient_type: CLOUD_API.TIPO_DE_DESTINATARIO,
    to: para,
    ...(mensagem.respondendoA ? { context: { message_id: mensagem.respondendoA } } : {}),
    ...CONTEUDO_POR_TIPO[mensagem.tipo](mensagem, midias),
    biz_opaque_callback_data: referencia,
  };
}

// ---------------------------------------------------------------------------
// Canal, token e mídia (antes da rede da Meta)
// ---------------------------------------------------------------------------

/**
 * O canal do tenant, pronto para falar com a Meta: confere existência (RLS),
 * tipo, estado, módulo e flag e decifra o token.
 *
 * @param {string} tenantId
 * @param {string} canalId
 * @returns {Promise<{ phoneNumberId: string, wabaId: string | null, token: string }>}
 */
async function abrirCanal(tenantId, canalId) {
  if (!uuidSchema.safeParse(tenantId).success || !uuidSchema.safeParse(canalId).success) {
    throw erroDoCanal('canal_nao_encontrado');
  }

  const canal = await buscarCanalParaEnvio(tenantId, canalId);

  if (!canal) {
    throw erroDoCanal('canal_nao_encontrado');
  }

  if (canal.tipo !== TIPOS_DE_CANAL.WHATSAPP) {
    throw erroDoCanal('canal_nao_suportado', { codigoExterno: 'tipo_do_canal' });
  }

  if (canal.estado !== ESTADOS_DO_CANAL.ATIVO) {
    throw erroDoCanal('canal_inativo', { codigoExterno: `estado_${canal.estado}` });
  }

  if (!(await moduloAtivo(tenantId, MODULO_ATENDIMENTO))) {
    throw erroDoCanal('canal_inativo', { codigoExterno: 'modulo_inativo' });
  }

  if (!(await featureAtiva(tenantId, ATENDIMENTO_FEATURES.CANAL_WHATSAPP))) {
    throw erroDoCanal('canal_inativo', { codigoExterno: 'flag_canal_whatsapp_desligada' });
  }

  return {
    phoneNumberId: canal.phoneNumberId,
    wabaId: canal.wabaId ?? null,
    token: decifrarToken(canal.tokenCifrado),
  };
}

/**
 * Sem token gravado ou token que não decifra (chave trocada, valor
 * adulterado): `token_invalido`. Sem `CANAL_TOKEN_KEY` no servidor é erro de
 * configuração: `canal_nao_suportado` (log e 503, como o contrato pede).
 *
 * @param {string | null} tokenCifrado
 */
function decifrarToken(tokenCifrado) {
  if (!tokenCifrado) {
    throw erroDoCanal('token_invalido', { codigoExterno: 'canal_sem_token' });
  }

  try {
    return decifrarTokenDoCanal(tokenCifrado);
  } catch (erro) {
    const semChave =
      /** @type {{ statusCode?: number }} */ (erro)?.statusCode === HTTP_STATUS.SERVICE_UNAVAILABLE;

    throw semChave
      ? erroDoCanal('canal_nao_suportado', { codigoExterno: 'sem_chave_do_token' })
      : erroDoCanal('token_invalido', { codigoExterno: 'token_ilegivel' });
  }
}

/**
 * As mídias da mensagem (`[tipo, arquivoId]`), na ordem de envio.
 *
 * @param {MensagemDeSaida} mensagem
 * @returns {[import('./mensagem-de-saida.js').TipoDeMidia, string][]}
 */
function midiasDaMensagem(mensagem) {
  if (mensagem.tipo === TIPOS_DE_SAIDA.MIDIA) {
    return [[mensagem.midia, mensagem.arquivoId]];
  }

  const cabecalho =
    mensagem.tipo === TIPOS_DE_SAIDA.TEMPLATE ? mensagem.componentes.cabecalho : null;

  return cabecalho?.tipo === 'midia' ? [[cabecalho.midia, cabecalho.arquivoId]] : [];
}

/**
 * Lê cada arquivo do C5, confere contra os `limites` e sobe à Meta.
 *
 * @param {{ tenantId: string, phoneNumberId: string, token: string, mensagem: MensagemDeSaida }} dados
 * @returns {Promise<Map<string, string>>} `arquivoId` → id da mídia na Meta
 */
async function subirMidias({ tenantId, phoneNumberId, token, mensagem }) {
  const midias = new Map();

  for (const [midia, arquivoId] of midiasDaMensagem(mensagem)) {
    if (!uuidSchema.safeParse(arquivoId).success) {
      throw erroDoCanal('midia_invalida', { campo: 'arquivoId' });
    }

    const arquivo = await lerArquivoDeSaida({ tenantId, arquivoId });

    conferirArquivoDaMidia(midia, arquivo, LIMITES_DO_WHATSAPP);

    try {
      const { id } = await subirMidiaPelaGraph({
        graphUrl: graphUrl(),
        phoneNumberId,
        token,
        mime: arquivo.mime,
        nome: `${arquivoId}`,
        conteudo: arquivo.conteudo,
      });

      midias.set(arquivoId, id);
    } catch (erro) {
      throw erroDoUpload(erro);
    }
  }

  return midias;
}

// ---------------------------------------------------------------------------
// Interface do adaptador
// ---------------------------------------------------------------------------

/**
 * Pura, sem rede: lança `ErroDoCanal` `mensagem_invalida` ou `nao_suportado`.
 *
 * @param {MensagemDeSaida} mensagem
 */
function validar(mensagem) {
  validarMensagem(mensagem, {
    capacidades: CAPACIDADES_DO_WHATSAPP,
    limites: LIMITES_DO_WHATSAPP,
  });
}

/**
 * `para` e `referencia` antes da rede. Contato anonimizado (C4) →
 * `destinatario_invalido`.
 *
 * @param {{ para: unknown, referencia: unknown }} pedido
 */
function conferirPedidoDeEnvio({ para, referencia }) {
  if (typeof para !== 'string' || para.trim().length === 0) {
    throw erroDoCanal('destinatario_invalido', { campo: 'para' });
  }

  if (para.startsWith(ANONIMIZACAO_DO_CONTATO.PREFIXO)) {
    throw erroDoCanal('destinatario_invalido', { codigoExterno: 'contato_anonimizado' });
  }

  if (
    typeof referencia !== 'string' ||
    referencia.length === 0 ||
    referencia.length > LIMITES_DO_WHATSAPP.referenciaMax
  ) {
    throw erroDoCanal('mensagem_invalida', { campo: 'referencia' });
  }
}

/**
 * Envia uma mensagem. Ordem: valida (sem rede), confere o pedido, abre o
 * canal, sobe a mídia (se houver) e só então pede o envio à Meta.
 *
 * @param {{ tenantId: string, canalId: string, para: string, mensagem: MensagemDeSaida, referencia: string }} pedido
 * @returns {Promise<{ externalId: string }>}
 */
async function enviar({ tenantId, canalId, para, mensagem, referencia }) {
  validar(mensagem);
  conferirPedidoDeEnvio({ para, referencia });

  const { phoneNumberId, token } = await abrirCanal(tenantId, canalId);
  const midias = await subirMidias({ tenantId, phoneNumberId, token, mensagem });
  const corpo = montarCorpo({ para, mensagem, referencia, midias });

  let resposta;

  try {
    resposta = await enviarMensagemPelaGraph({ graphUrl: graphUrl(), phoneNumberId, token, corpo });
  } catch (erro) {
    throw erroDoCanalDaGraph(erro);
  }

  const externalId = resposta?.messages?.[0]?.id;

  // 2xx sem o id: a Meta pode ter aceitado; a fila trata como incerto.
  if (typeof externalId !== 'string' || externalId.length === 0) {
    throw erroDoCanal('indisponivel', { codigoExterno: 'sem_id_da_mensagem' });
  }

  return { externalId };
}

/**
 * "Lida" (e, com `digitando`, o indicador) de uma mensagem recebida. Falha é
 * logada com códigos e ignorada, menos `token_invalido` e `conta_restrita`.
 *
 * @param {{ tenantId: string, canalId: string, externalId: string, digitando: boolean, acao: string }} pedido
 */
async function avisarLeitura({ tenantId, canalId, externalId, digitando, acao }) {
  try {
    if (typeof externalId !== 'string' || externalId.length === 0) {
      throw erroDoCanal('mensagem_invalida', { campo: 'externalId' });
    }

    const { phoneNumberId, token } = await abrirCanal(tenantId, canalId);
    const corpo = {
      messaging_product: CLOUD_API.PRODUTO,
      status: CLOUD_API.STATUS_LIDA,
      message_id: externalId,
      ...(digitando ? { typing_indicator: CLOUD_API.DIGITANDO } : {}),
    };

    await enviarMensagemPelaGraph({ graphUrl: graphUrl(), phoneNumberId, token, corpo });
  } catch (falha) {
    const erro = erroDoCanalDaGraph(falha);

    if (ERROS_QUE_SOBEM.includes(erro.codigo)) {
      throw erro;
    }

    const externo = erro.codigoExterno ? ` (${erro.codigoExterno})` : '';

    console.warn(
      `${PREFIXO_DO_LOG} ${acao} falhou no canal ${canalId} (tenant ${tenantId}): ${erro.codigo}${externo}`,
    );
  }
}

/**
 * @param {{ tenantId: string, canalId: string, externalId: string }} pedido
 *   `externalId` de uma mensagem RECEBIDA
 */
function marcarComoLida({ tenantId, canalId, externalId }) {
  return avisarLeitura({ tenantId, canalId, externalId, digitando: false, acao: 'marcarComoLida' });
}

/**
 * Na Cloud API o "digitando…" vai junto com o "lida" da mensagem recebida
 * (decisão 3 do C9): marca como lida e dura até a resposta ou cerca de 25 s.
 * `para` fica na assinatura do contrato, mas a Meta não precisa dele.
 *
 * @param {{ tenantId: string, canalId: string, para: string, externalId: string }} pedido
 */
function indicarDigitando({ tenantId, canalId, externalId }) {
  return avisarLeitura({
    tenantId,
    canalId,
    externalId,
    digitando: true,
    acao: 'indicarDigitando',
  });
}

/**
 * Erro da Graph na criação de template: o do C9 (`erroDoCanalDaGraph`) mais o `error_subcode`
 * da Meta no `codigoExterno` (`meta:100:2388023`), que é o que separa "nome repetido" de
 * "formato inválido". Só códigos, nunca o texto da Meta.
 *
 * @param {unknown} erro
 */
function erroDoTemplateDaGraph(erro) {
  const traduzido = erroDoCanalDaGraph(erro);
  const subcodigo = erro instanceof ErroDaGraph ? erro.detalhes.subcodigoMeta : undefined;

  if (subcodigo === undefined || !traduzido.codigoExterno?.startsWith(CLOUD_API.PREFIXO_META)) {
    return traduzido;
  }

  return new ErroDoCanal({
    codigo: traduzido.codigo,
    codigoExterno: `${traduzido.codigoExterno}${CLOUD_API.SEPARADOR_DO_SUBCODIGO}${subcodigo}`,
    tentarAposMs: traduzido.tentarAposMs,
  });
}

/**
 * Cria (ou, com `metaTemplateId`, reedita um rejeitado) o template na WABA do canal (S1-F01,
 * C10): `POST /{waba_id}/message_templates`. `template` já é o payload da Meta, montado e validado
 * por `templates/payload-da-meta.js`. O template é da WABA, não do número: canal sem `waba_id`
 * não chama a Meta. Devolve o `id` da Meta, o estado (`PENDING`, `APPROVED`...) e a categoria que
 * a Meta decidiu, porque é ela que vale para custo e opt-out.
 *
 * @param {{ tenantId: string, canalId: string, template: object, metaTemplateId?: string | null }} pedido
 * @returns {Promise<{ metaTemplateId: string, status: string | null, categoria: string | null }>}
 */
async function criarTemplate({ tenantId, canalId, template, metaTemplateId = null }) {
  const { wabaId, token } = await abrirCanal(tenantId, canalId);

  if (!wabaId) {
    throw erroDoCanal('canal_inativo', { codigoExterno: 'canal_sem_waba' });
  }

  let resposta;

  try {
    resposta = metaTemplateId
      ? await editarTemplatePelaGraph({
          graphUrl: graphUrl(),
          templateId: metaTemplateId,
          token,
          corpo: template,
        })
      : await criarTemplatePelaGraph({ graphUrl: graphUrl(), wabaId, token, corpo: template });
  } catch (erro) {
    throw erroDoTemplateDaGraph(erro);
  }

  const id = metaTemplateId ?? resposta?.id;

  // 2xx sem o id: a Meta pode ter criado; o service trata como incerto.
  if (typeof id !== 'string' || id.length === 0) {
    throw erroDoCanal('indisponivel', { codigoExterno: 'sem_id_do_template' });
  }

  return {
    metaTemplateId: id,
    status: typeof resposta?.status === 'string' ? resposta.status : null,
    categoria: typeof resposta?.category === 'string' ? resposta.category : null,
  };
}

/** @type {Readonly<AdaptadorDeCanal>} */
export const adaptadorWhatsApp = Object.freeze({
  tipo: TIPOS_DE_CANAL.WHATSAPP,
  capacidades: CAPACIDADES_DO_WHATSAPP,
  limites: LIMITES_DO_WHATSAPP,
  validar,
  enviar,
  marcarComoLida,
  indicarDigitando,
  criarTemplate,
});
