/**
 * @file Serviço de envio de mensagens (S1-A02, C9): valida pelo adaptador do canal, grava a
 * mensagem de saída antes da rede e envia com posse atômica, guardando `external_id` ou o erro.
 */
import { AppError, erroDeValidacao, erroNaoEncontrado } from '#core/errors/app-error.js';
import { obterAdaptador } from '#modules/nucleo/atendimento/canais/adaptadores.js';
import { CLASSES_DO_ERRO } from '#modules/nucleo/atendimento/canais/constants.js';
import { ErroDoCanal } from '#modules/nucleo/atendimento/canais/erro-do-canal.js';
import { conferirArquivoDaMidia } from '#modules/nucleo/atendimento/canais/mensagem-de-saida.js';
import { MODULO_ATENDIMENTO } from '#modules/nucleo/atendimento/constants.js';
import { podeVerConversa } from '#modules/nucleo/atendimento/inbox/visibilidade.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';
import { uuidSchema } from '#shared/validators/index.js';

import {
  buscarArquivoDeSaida,
  buscarConversaParaEnvio,
  concluirEnvio,
  devolverParaPendente,
  inserirMensagemDeSaida,
  lerEstadoDoEnvio,
  marcarEnvioComoFalho,
  tomarPosseDoEnvio,
} from '../adapters/envio.repository.js';
import { ARQUIVO_DISPONIVEL, MENSAGENS_DO_ENVIO } from '../constants.js';
import {
  arquivosDaMensagem,
  conteudoLegivel,
  normalizarMensagem,
  tipoGravado,
} from '../mensagem.js';

/**
 * Contrato C9 (`docs/bot/contratos.md`), regras do envio:
 *
 * - O inbox, o bot e os templates só enviam por aqui; aqui só se fala com o
 *   canal pelo adaptador (`obterAdaptador(canais.tipo)`).
 * - `tenantId`, canal e destinatário saem da conversa gravada, nunca do
 *   corpo da requisição.
 * - `validar` roda antes de gravar (erro vira 400) e de novo dentro do
 *   `enviar` do adaptador.
 * - A mensagem é gravada `pendente` ANTES da rede; o id da linha é a
 *   `referencia` (chave de idempotência). `processarEnvio` é o passo que a
 *   fila de envio (S1-A03) vai chamar com `{ tenantId, mensagemId }`: toma
 *   posse (`pendente` → `enviando`) e só então chama o adaptador.
 * - Resultado: `enviado` com `external_id`; `definitivo` → `falhou` com o
 *   código do C9; `transitorio` → volta a `pendente` (a fila repete);
 *   `incerto` → fica `enviando` (a fila resolve pelo webhook ou marca
 *   `resultado_incerto`). Sem a fila (até o S1-A03), nada se repete sozinho.
 * - Log: tenant, mensagem e código. Nunca destinatário, texto ou legenda.
 *
 * @typedef {import('#modules/nucleo/atendimento/canais/mensagem-de-saida.js').MensagemDeSaida} MensagemDeSaida
 *
 * @typedef {object} ResultadoDoEnvio
 * @property {string} mensagemId
 * @property {string | null} envioEstado  `ESTADOS_DO_ENVIO`
 * @property {string | null} statusEntrega
 * @property {string | null} externalId
 * @property {string | null} erroCodigo  código do C9
 * @property {number} [tentarAposMs]  só no `transitorio`, quando o canal indica
 */

const PREFIXO_DO_LOG = '[atendimento:envio]';

/** Código do C9 recusado antes de gravar → mensagem da resposta 400. */
const MENSAGEM_DO_CODIGO = Object.freeze({
  mensagem_invalida: MENSAGENS_DO_ENVIO.MENSAGEM_INVALIDA,
  nao_suportado: MENSAGENS_DO_ENVIO.NAO_SUPORTADO,
  midia_invalida: MENSAGENS_DO_ENVIO.MIDIA_INVALIDA,
});

/**
 * O adaptador do canal da conversa. Tipo sem adaptador é erro de
 * configuração: 503 (C9).
 *
 * @param {string} canalTipo
 */
function adaptadorDoCanal(canalTipo) {
  try {
    return obterAdaptador(canalTipo);
  } catch (erro) {
    if (!(erro instanceof ErroDoCanal)) {
      throw erro;
    }

    console.error(`${PREFIXO_DO_LOG} canal sem adaptador: ${erro.codigo}`);

    throw new AppError({
      statusCode: HTTP_STATUS.SERVICE_UNAVAILABLE,
      code: ERROR_CODES.EXTERNAL_SERVICE_UNAVAILABLE,
      message: MENSAGENS_DO_ENVIO.CANAL_NAO_SUPORTADO,
    });
  }
}

/**
 * `ErroDoCanal` local (antes de gravar) → 400 com o campo, sem o valor.
 *
 * @param {ErroDoCanal} erro
 */
function erroDeValidacaoDoCanal(erro) {
  const mensagem = MENSAGEM_DO_CODIGO[erro.codigo] ?? MENSAGENS_DO_ENVIO.MENSAGEM_INVALIDA;

  return erroDeValidacao(erro.campo ?? 'mensagem', mensagem, erro.codigo);
}

/**
 * Roda uma validação do canal; `ErroDoCanal` vira 400.
 *
 * @param {() => void} validacao
 */
function validarComOCanal(validacao) {
  try {
    validacao();
  } catch (erro) {
    if (erro instanceof ErroDoCanal) {
      throw erroDeValidacaoDoCanal(erro);
    }

    throw erro;
  }
}

/**
 * Cada arquivo da mensagem tem de ser do tenant (RLS), do módulo
 * `atendimento`, estar disponível e caber nos `limites` do canal. Falha
 * antes de gravar: 400 `midia_invalida`.
 *
 * @param {string} tenantId
 * @param {MensagemDeSaida} mensagem
 * @param {import('#modules/nucleo/atendimento/canais/whatsapp.canal.js').AdaptadorDeCanal} adaptador
 */
async function conferirArquivos(tenantId, mensagem, adaptador) {
  for (const { midia, arquivoId } of arquivosDaMensagem(mensagem)) {
    const arquivo = await buscarArquivoDeSaida(tenantId, arquivoId);

    if (
      !arquivo ||
      arquivo.modulo !== MODULO_ATENDIMENTO ||
      arquivo.estado !== ARQUIVO_DISPONIVEL
    ) {
      throw erroDeValidacao('arquivoId', MENSAGENS_DO_ENVIO.MIDIA_INVALIDA, 'midia_invalida');
    }

    validarComOCanal(() => conferirArquivoDaMidia(midia, arquivo, adaptador.limites));
  }
}

/**
 * Valida e grava a mensagem de saída `pendente` (ainda sem rede). É o passo
 * que precede o envio; a fila (S1-A03) vai enfileirar o id devolvido.
 *
 * @param {{
 *   tenantId: string,
 *   conversaId: string,
 *   mensagem: unknown,
 *   tipoEnvio: string,
 *   usuarioId?: string | null,
 *   leitor?: import('#modules/nucleo/atendimento/inbox/visibilidade.js').Leitor,
 * }} pedido
 *   `leitor`: quando vem de uma pessoa (inbox), a conversa tem de ser visível
 *   a ela (EQP-06); invisível responde 404, como inexistente.
 * @returns {Promise<{ mensagemId: string }>}
 */
export async function registrarMensagemDeSaida(pedido) {
  const { tenantId, conversaId, tipoEnvio, usuarioId = null, leitor } = pedido;

  if (!uuidSchema.safeParse(conversaId).success) {
    throw erroNaoEncontrado(MENSAGENS_DO_ENVIO.CONVERSA_NAO_ENCONTRADA);
  }

  const conversa = await buscarConversaParaEnvio(tenantId, conversaId);

  if (!conversa || (leitor && !podeVerConversa(leitor, conversa))) {
    throw erroNaoEncontrado(MENSAGENS_DO_ENVIO.CONVERSA_NAO_ENCONTRADA);
  }

  const adaptador = adaptadorDoCanal(conversa.canalTipo);

  validarComOCanal(() => adaptador.validar(/** @type {MensagemDeSaida} */ (pedido.mensagem)));

  const mensagem = normalizarMensagem(/** @type {MensagemDeSaida} */ (pedido.mensagem));

  await conferirArquivos(tenantId, mensagem, adaptador);

  const gravada = await inserirMensagemDeSaida(tenantId, {
    conversaId: conversa.id,
    canalId: conversa.canalId,
    usuarioId,
    tipo: tipoGravado(mensagem),
    tipoEnvio,
    conteudo: conteudoLegivel(mensagem),
    conteudoSaida: mensagem,
    arquivoId: arquivosDaMensagem(mensagem)[0]?.arquivoId ?? null,
  });

  return { mensagemId: gravada.id };
}

/**
 * @param {string} tenantId
 * @param {string} mensagemId
 * @param {ErroDoCanal} erro
 */
function registrarNoLog(tenantId, mensagemId, erro) {
  const externo = erro.codigoExterno ? ` (${erro.codigoExterno})` : '';

  console.warn(
    `${PREFIXO_DO_LOG} envio da mensagem ${mensagemId} (tenant ${tenantId}): ${erro.classe} ${erro.codigo}${externo}`,
  );
}

/**
 * O estado gravado agora, no formato do resultado.
 *
 * @param {string} tenantId
 * @param {string} mensagemId
 * @returns {Promise<ResultadoDoEnvio>}
 */
async function resultadoGravado(tenantId, mensagemId) {
  const estado = await lerEstadoDoEnvio(tenantId, mensagemId);

  return {
    mensagemId,
    envioEstado: estado?.envioEstado ?? null,
    statusEntrega: estado?.statusEntrega ?? null,
    externalId: estado?.externalId ?? null,
    erroCodigo: estado?.erroCodigo ?? null,
  };
}

/**
 * Aplica o erro do canal à mensagem, pela classe (regras 4 e 5 do C9).
 *
 * @param {string} tenantId
 * @param {string} mensagemId
 * @param {ErroDoCanal} erro
 * @returns {Promise<ResultadoDoEnvio>}
 */
async function tratarErroDoCanal(tenantId, mensagemId, erro) {
  registrarNoLog(tenantId, mensagemId, erro);

  if (erro.classe === CLASSES_DO_ERRO.DEFINITIVO) {
    await marcarEnvioComoFalho(tenantId, mensagemId, {
      erroCodigo: erro.codigo,
      erroExterno: erro.codigoExterno ?? null,
    });
  } else if (erro.classe === CLASSES_DO_ERRO.TRANSITORIO) {
    await devolverParaPendente(tenantId, mensagemId);
  }

  // `incerto`: fica `enviando`; não se repete às cegas.
  const resultado = await resultadoGravado(tenantId, mensagemId);

  if (erro.classe === CLASSES_DO_ERRO.TRANSITORIO && erro.tentarAposMs !== undefined) {
    return { ...resultado, tentarAposMs: erro.tentarAposMs };
  }

  return resultado;
}

/**
 * Envia uma mensagem já gravada (o job da fila do S1-A03 chama só isto).
 * Sem posse (outra execução pegou, já terminou ou não existe), não chama o
 * adaptador e devolve o estado gravado.
 *
 * Erro que não é do canal (bug, banco fora) relança e deixa a mensagem
 * `enviando`: não se sabe se saiu.
 *
 * @param {{ tenantId: string, mensagemId: string }} pedido
 * @returns {Promise<ResultadoDoEnvio>}
 */
export async function processarEnvio({ tenantId, mensagemId }) {
  const posse = await tomarPosseDoEnvio(tenantId, mensagemId);

  if (!posse) {
    return resultadoGravado(tenantId, mensagemId);
  }

  try {
    const adaptador = obterAdaptador(posse.canalTipo);
    const { externalId } = await adaptador.enviar({
      tenantId,
      canalId: posse.canalId,
      para: posse.para,
      mensagem: posse.mensagem,
      referencia: posse.mensagemId,
    });

    await concluirEnvio(tenantId, posse.mensagemId, externalId);
  } catch (erro) {
    if (!(erro instanceof ErroDoCanal)) {
      throw erro;
    }

    return tratarErroDoCanal(tenantId, posse.mensagemId, erro);
  }

  return resultadoGravado(tenantId, posse.mensagemId);
}

/**
 * Grava e envia na hora (até o S1-A03 trocar o envio direto pela fila).
 *
 * @param {Parameters<typeof registrarMensagemDeSaida>[0]} pedido
 * @returns {Promise<ResultadoDoEnvio>}
 */
export async function enviarMensagem(pedido) {
  const { mensagemId } = await registrarMensagemDeSaida(pedido);

  return processarEnvio({ tenantId: pedido.tenantId, mensagemId });
}
