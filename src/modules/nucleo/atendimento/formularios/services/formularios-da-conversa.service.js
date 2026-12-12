/**
 * @file Serviço do envio de formulário (anamnese) pela conversa (S2-E02, CRM-08). O link vem do
 * CRM pela API pública (C3: `gerarLinkFormulario`); o texto sai pelo envio normal (C9), como
 * mensagem de texto, sem template. A situação de cada envio é lida do CRM na consulta.
 */
import { AppError, erroDeConflito, erroNaoEncontrado } from '#core/errors/app-error.js';
import { obterApiPublica } from '#core/registry/modules.js';
import { TIPOS_DE_SAIDA } from '#modules/nucleo/atendimento/canais/constants.js';
import { DEPENDENCIAS_DO_CRM, TIPOS_DE_ENVIO } from '#modules/nucleo/atendimento/constants.js';
import { buscarConversaParaEnvio } from '#modules/nucleo/atendimento/envio/adapters/envio.repository.js';
import {
  CODIGO_DA_JANELA_FECHADA,
  MENSAGENS_DO_ENVIO,
} from '#modules/nucleo/atendimento/envio/constants.js';
import { janelaEstaAberta } from '#modules/nucleo/atendimento/envio/janela.js';
import { enviarMensagem } from '#modules/nucleo/atendimento/envio/services/envio.service.js';
import { janelaDaConversaGravada } from '#modules/nucleo/atendimento/envio/services/janela.service.js';
import { podeVerConversa } from '#modules/nucleo/atendimento/inbox/visibilidade.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import {
  apagarReserva,
  concluirEnvio,
  listarEnviosDaConversa,
  reservarEnvio,
} from '../adapters/envio-formulario.repository.js';
import { situacaoDoEnvio, SITUACOES_DO_FORMULARIO, textoDoConvite } from '../regras.js';

/**
 * Quem chama com o ator do CRM (C2): `origem` do usuário logado. Literal, igual ao
 * `ORIGENS_ATOR.USUARIO` do CRM, para não importar constantes de outro módulo.
 */
const ORIGEM_USUARIO = 'usuario';

const PREFIXO_DO_LOG = '[atendimento:formularios]';

/** Quantos envios a conversa mostra (os mais novos). */
export const LIMITE_DE_ENVIOS_NA_CONVERSA = 20;

const MENSAGENS = Object.freeze({
  SEM_PESSOA: 'Esta conversa ainda não tem uma pessoa do CRM. Vincule a pessoa antes de enviar.',
  EM_ANDAMENTO: 'Já há um envio deste formulário para esta conversa em andamento. Aguarde.',
  CRM_INDISPONIVEL: 'O CRM não está disponível para gerar o link do formulário.',
  NAO_SAIU: 'A mensagem não saiu pelo canal. Tente de novo.',
});

/** A API do CRM (C3). Sem ela, o envio não tem link: 503. */
function apiDoCrm() {
  try {
    return obterApiPublica(DEPENDENCIAS_DO_CRM.MODULO);
  } catch {
    throw new AppError({
      statusCode: HTTP_STATUS.SERVICE_UNAVAILABLE,
      code: ERROR_CODES.EXTERNAL_SERVICE_UNAVAILABLE,
      message: MENSAGENS.CRM_INDISPONIVEL,
    });
  }
}

/**
 * Conversa que o leitor vê e tem pessoa ligada, ou erro (404 se não vê; 422 se não tem pessoa).
 *
 * @param {string} tenantId
 * @param {string} conversaId
 * @param {{ usuarioId: string, papel: string }} leitor
 */
async function conversaVisivelComPessoa(tenantId, conversaId, leitor) {
  const conversa = await buscarConversaParaEnvio(tenantId, conversaId);

  if (!conversa || !podeVerConversa(leitor, conversa)) {
    throw erroNaoEncontrado(MENSAGENS_DO_ENVIO.CONVERSA_NAO_ENCONTRADA);
  }

  if (!conversa.pessoaId) {
    throw erroDeConflito('conversa', MENSAGENS.SEM_PESSOA);
  }

  return conversa;
}

/**
 * Janela de 24 h: fora dela o texto livre não sai. Confere antes de gerar o link, para não criar
 * link à toa. 422 `JANELA_FECHADA`, igual ao envio.
 *
 * @param {Date | string | null} janelaExpiraEm
 */
function conferirJanelaAberta(janelaExpiraEm) {
  const abertaAte = janelaDaConversaGravada(janelaExpiraEm);

  if (janelaEstaAberta(abertaAte)) {
    return;
  }

  throw new AppError({
    statusCode: HTTP_STATUS.UNPROCESSABLE_ENTITY,
    code: ERROR_CODES.JANELA_FECHADA,
    message: MENSAGENS_DO_ENVIO.JANELA_FECHADA,
    details: {
      codigo: CODIGO_DA_JANELA_FECHADA,
      janelaAbertaAte: abertaAte?.toISOString() ?? null,
    },
  });
}

/**
 * @typedef {{
 *   id: string,
 *   formulario: { id: string, nome: string } | null,
 *   situacao: 'enviada' | 'preenchida' | 'expirada' | null,
 *   enviadaEm: Date,
 *   preenchidaEm: Date | null,
 *   expiraEm: Date | null,
 *   mensagemId: string,
 * }} EnvioDaConversa
 */

/**
 * Monta a linha que a tela mostra a partir do envio gravado e da situação do CRM.
 *
 * @param {{ id: string, formulario_id: string, mensagem_id: string | null, link_id: string | null, created_at: Date }} linha
 * @param {Map<string, any>} situacoes  por id do link
 * @param {boolean} crmDisponivel
 * @returns {EnvioDaConversa}
 */
function paraTela(linha, situacoes, crmDisponivel) {
  const situacao = linha.link_id ? situacoes.get(linha.link_id) : undefined;

  return {
    id: linha.id,
    formulario: situacao?.formulario ?? null,
    situacao: crmDisponivel ? situacaoDoEnvio(situacao ?? null) : null,
    enviadaEm: linha.created_at,
    preenchidaEm: situacao?.respondidoEm ?? null,
    expiraEm: situacao?.expiraEm ?? null,
    mensagemId: /** @type {string} */ (linha.mensagem_id),
  };
}

/**
 * Situações dos links de um lote (uma ida ao CRM). Sem CRM, mapa vazio e `crmDisponivel` falso.
 *
 * @param {string} tenantId
 * @param {string[]} linkIds
 */
async function situacoesDosLinks(tenantId, linkIds) {
  if (linkIds.length === 0) {
    return { situacoes: new Map(), crmDisponivel: true };
  }

  let api;

  try {
    api = apiDoCrm();
  } catch {
    return { situacoes: new Map(), crmDisponivel: false };
  }

  const lidas = await api.lerSituacaoDosLinksFormulario(tenantId, linkIds);

  return {
    situacoes: new Map(lidas.map((situacao) => [situacao.id, situacao])),
    crmDisponivel: true,
  };
}

/**
 * Envia o formulário pela conversa. Quem não vê a conversa recebe 404. Dentro de 10 min, o mesmo
 * formulário na mesma conversa não sai de novo: volta o envio anterior (`reaproveitado`), seja
 * qual for a situação dele. Se o canal recusar a mensagem, a reserva é desfeita e o erro sobe.
 *
 * @param {{
 *   tenantId: string,
 *   conversaId: string,
 *   formularioId: string,
 *   leitor: { usuarioId: string, papel: string },
 * }} pedido
 * @returns {Promise<{ envio: EnvioDaConversa, reaproveitado: boolean }>}
 */
export async function enviarFormularioPelaConversa({ tenantId, conversaId, formularioId, leitor }) {
  const conversa = await conversaVisivelComPessoa(tenantId, conversaId, leitor);

  conferirJanelaAberta(conversa.janelaExpiraEm);

  const reserva = await reservarEnvio(tenantId, {
    conversaId,
    formularioId,
    usuarioId: leitor.usuarioId,
  });

  if (reserva.tipo === 'em_andamento') {
    throw erroDeConflito('formulario', MENSAGENS.EM_ANDAMENTO);
  }

  if (reserva.tipo === 'recente') {
    const linha = reserva.envio;
    const { situacoes, crmDisponivel } = await situacoesDosLinks(tenantId, [linha.link_id]);

    return { envio: paraTela(linha, situacoes, crmDisponivel), reaproveitado: true };
  }

  return enviarNovoConvite(tenantId, conversa, { formularioId, envioId: reserva.id, leitor });
}

/**
 * Gera o link (CRM), manda a mensagem e fecha a reserva. Qualquer falha antes de a mensagem sair
 * apaga a reserva, para tentar de novo. O atendente (E02) manda texto pelo envio normal; o envio
 * agendado antes da consulta (S2-B07) passa o ator do sistema, a forma da mensagem (texto ou
 * template) e o seu próprio `enviar`.
 *
 * @param {string} tenantId
 * @param {{ id: string, pessoaId: string | null }} conversa
 * @param {{
 *   formularioId: string,
 *   envioId: string,
 *   ator: { tenantId: string, usuarioId: string, papel: string, origem: string },
 *   montarMensagem: (convite: { nomeFormulario: string, url: string, expiraEm: Date }) => any,
 *   enviar: (mensagem: any) => Promise<any>,
 * }} dados
 */
async function gerarEEnviarConvite(
  tenantId,
  conversa,
  { formularioId, envioId, ator, montarMensagem, enviar },
) {
  const conversaId = conversa.id;

  try {
    const api = apiDoCrm();
    const { url, expiraEm, linkId } = await api.gerarLinkFormulario(
      ator,
      /** @type {string} */ (conversa.pessoaId),
      formularioId,
    );
    const [situacao] = await api.lerSituacaoDosLinksFormulario(tenantId, [linkId]);
    const nomeFormulario = situacao?.formulario.nome ?? 'de anamnese';

    const resultado = await enviar(montarMensagem({ nomeFormulario, url, expiraEm }));

    if (resultado.foraDaFila || resultado.envioEstado === 'falhou') {
      throw new AppError({
        statusCode: HTTP_STATUS.SERVICE_UNAVAILABLE,
        code: ERROR_CODES.EXTERNAL_SERVICE_UNAVAILABLE,
        message: MENSAGENS.NAO_SAIU,
        details: { erroCodigo: resultado.erroCodigo ?? null },
      });
    }

    await concluirEnvio(tenantId, envioId, { linkId, mensagemId: resultado.mensagemId });

    console.info(
      `${PREFIXO_DO_LOG} formulário ${formularioId} enviado (conversa ${conversaId}, link ${linkId}, por ${ator.usuarioId})`,
    );

    // O link acabou de sair: a situação é `enviada` por construção (não depende da leitura do CRM).
    const envio = {
      id: envioId,
      formulario: situacao?.formulario ?? { id: formularioId, nome: nomeFormulario },
      situacao: SITUACOES_DO_FORMULARIO.ENVIADA,
      enviadaEm: new Date(),
      preenchidaEm: null,
      expiraEm,
      mensagemId: resultado.mensagemId,
    };

    return { envio, reaproveitado: false, linkId };
  } catch (erro) {
    await apagarReserva(tenantId, envioId);

    throw erro;
  }
}

/**
 * Convite do atendente: texto pelo envio normal, como mensagem manual de quem está logado.
 *
 * @param {string} tenantId
 * @param {{ id: string, pessoaId: string | null }} conversa
 * @param {{ formularioId: string, envioId: string, leitor: { usuarioId: string, papel: string } }} dados
 */
async function enviarNovoConvite(tenantId, conversa, { formularioId, envioId, leitor }) {
  const { envio, reaproveitado } = await gerarEEnviarConvite(tenantId, conversa, {
    formularioId,
    envioId,
    ator: { tenantId, usuarioId: leitor.usuarioId, papel: leitor.papel, origem: ORIGEM_USUARIO },
    montarMensagem: (convite) => ({ tipo: TIPOS_DE_SAIDA.TEXTO, texto: textoDoConvite(convite) }),
    enviar: (mensagem) =>
      enviarMensagem({
        tenantId,
        conversaId: conversa.id,
        mensagem,
        tipoEnvio: TIPOS_DE_ENVIO.MANUAL,
        usuarioId: leitor.usuarioId,
        leitor,
      }),
  });

  return { envio, reaproveitado };
}

/**
 * S2-B07: envia o link de anamnese ANTES da consulta, sem usuário logado. Reusa a reserva sob
 * trava, o link pessoal de uso único do CRM e o registro do E02 (`conversa_formularios`, que
 * alimenta a situação enviada/preenchida). Quem chama decide a forma (texto dentro da janela de
 * 24 h, template fora dela) por `montarMensagem` e envia por `enviar` (injetável). A janela NÃO é
 * conferida aqui. Dentro de 10 min, o mesmo formulário na mesma conversa não sai de novo.
 *
 * @param {{
 *   tenantId: string,
 *   conversaId: string,
 *   formularioId: string,
 *   ator: { tenantId: string, usuarioId: string, papel: string, origem: string },
 *   montarMensagem: (convite: { nomeFormulario: string, url: string, expiraEm: Date }) => any,
 *   enviar: (mensagem: any) => Promise<any>,
 * }} pedido
 * @returns {Promise<{ reaproveitado: boolean, linkId: string | null, mensagemId: string | null }>}
 */
export async function enviarConviteAgendado({
  tenantId,
  conversaId,
  formularioId,
  ator,
  montarMensagem,
  enviar,
}) {
  const conversa = await buscarConversaParaEnvio(tenantId, conversaId);

  if (!conversa) {
    throw erroNaoEncontrado(MENSAGENS_DO_ENVIO.CONVERSA_NAO_ENCONTRADA);
  }

  if (!conversa.pessoaId) {
    throw erroDeConflito('conversa', MENSAGENS.SEM_PESSOA);
  }

  const reserva = await reservarEnvio(tenantId, {
    conversaId,
    formularioId,
    usuarioId: ator.usuarioId,
  });

  if (reserva.tipo === 'em_andamento') {
    throw erroDeConflito('formulario', MENSAGENS.EM_ANDAMENTO);
  }

  if (reserva.tipo === 'recente') {
    return {
      reaproveitado: true,
      linkId: reserva.envio.link_id,
      mensagemId: reserva.envio.mensagem_id,
    };
  }

  const { envio, linkId } = await gerarEEnviarConvite(tenantId, conversa, {
    formularioId,
    envioId: reserva.id,
    ator,
    montarMensagem,
    enviar,
  });

  return { reaproveitado: false, linkId, mensagemId: envio.mensagemId };
}

/**
 * Situação dos envios do formulário na conversa feitos a partir de `desde` (S2-B07: não reenviar a
 * anamnese que já foi preenchida, nem a que está no prazo). `null` se nenhum envio.
 *
 * @param {{ tenantId: string, conversaId: string, formularioId: string, desde: Date }} pedido
 * @returns {Promise<'preenchida' | 'enviada' | null>}
 */
export async function situacaoDoFormularioDesde({ tenantId, conversaId, formularioId, desde }) {
  const linhas = (
    await listarEnviosDaConversa(tenantId, conversaId, LIMITE_DE_ENVIOS_NA_CONVERSA)
  ).filter((linha) => linha.formulario_id === formularioId && new Date(linha.created_at) >= desde);
  const { situacoes } = await situacoesDosLinks(
    tenantId,
    linhas.map((linha) => linha.link_id).filter(Boolean),
  );
  const estados = linhas.map((linha) => paraTela(linha, situacoes, true).situacao);

  if (estados.includes(SITUACOES_DO_FORMULARIO.PREENCHIDA)) {
    return SITUACOES_DO_FORMULARIO.PREENCHIDA;
  }

  return estados.includes(SITUACOES_DO_FORMULARIO.ENVIADA) ? SITUACOES_DO_FORMULARIO.ENVIADA : null;
}

/**
 * Envios de formulário da conversa, do mais novo para o mais antigo, com a situação de cada um.
 *
 * @param {{ tenantId: string, conversaId: string, leitor: { usuarioId: string, papel: string } }} pedido
 * @returns {Promise<EnvioDaConversa[]>}
 */
export async function listarFormulariosDaConversa({ tenantId, conversaId, leitor }) {
  const conversa = await buscarConversaParaEnvio(tenantId, conversaId);

  if (!conversa || !podeVerConversa(leitor, conversa)) {
    throw erroNaoEncontrado(MENSAGENS_DO_ENVIO.CONVERSA_NAO_ENCONTRADA);
  }

  const linhas = await listarEnviosDaConversa(tenantId, conversaId, LIMITE_DE_ENVIOS_NA_CONVERSA);
  const linkIds = linhas.map((linha) => linha.link_id).filter(Boolean);
  const { situacoes, crmDisponivel } = await situacoesDosLinks(tenantId, linkIds);

  return linhas.map((linha) => paraTela(linha, situacoes, crmDisponivel));
}
