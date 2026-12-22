/**
 * @file SERVICE: e-mail do lead visto da tela (M6.4): os e-mails de um lead, o envio pela
 * plataforma, a triagem do DONO, os anexos e o endereço da empresa.
 */
import { randomUUID } from 'node:crypto';

import { codigoDoErro } from '#core/anonimizacao/regras.js';
import { urlAssinada } from '#core/armazenamento/armazenamento.js';
import { semCitacao } from '#core/email/conteudo-recebido.js';
import { recebimentoConfigurado } from '#core/email/recebimento.js';
import { enviarEmail, smtpConfigurado } from '#core/email/smtp.js';
import {
  AppError,
  erroDeConflito,
  erroDeValidacao,
  erroNaoEncontrado,
} from '#core/errors/app-error.js';
import { exigirTenantLiberado } from '#core/tenant/status-acesso.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import {
  buscarAnexo,
  buscarEmail,
  concluirEnvio,
  contarEnviadosDesde,
  descartarDaTriagem,
  listarEmailsDoLead,
  listarTriagem,
  reservarEnvio,
  trocarEndereco,
  vincularDaTriagem,
} from '../adapters/crm-emails.repository.js';
import { buscarDadosDeEnvio } from '../adapters/crm-emails-entrada.repository.js';
import { LIMITES_EMAIL, MODULO_CRM, MOTIVO_EMAIL } from '../constants.js';
import {
  registrarSemDerrubar,
  renderizarHtmlDoTenant,
  sanitizarCabecalho,
} from './email-do-tenant.js';
import { garantirEndereco } from './emails-endereco.service.js';
import { enderecoDeResposta, inicioDoDia } from './emails-regras.js';
import { contatoNaBusca, obterSchemaDoPapel } from './permissoes.service.js';
import { pessoasVisiveis } from './visibilidade-pipeline.service.js';

/**
 * @typedef {Parameters<typeof enviarEmail>[0] & Parameters<typeof recebimentoConfigurado>[0]} Config
 * @typedef {{ pagina: number, tamanho: number }} Pagina
 */

/** @param {import('../adapters/crm-emails.repository.js').EmailLinha} linha */
function formatarEmail(linha) {
  return {
    id: linha.id,
    direcao: linha.direcao,
    estado: linha.estado,
    motivo: linha.motivo,
    remetente: linha.remetente,
    remetenteNome: linha.remetente_nome,
    destinatario: linha.destinatario,
    assunto: linha.assunto,
    texto: linha.texto,
    resposta: linha.texto && semCitacao(linha.texto),
    outroRemetente: linha.outro_remetente,
    automatica: linha.automatica,
    emRespostaA: linha.em_resposta_a,
    autor: linha.autor_id ? { id: linha.autor_id, nome: linha.autor_nome } : null,
    anexos: linha.anexos,
    criadoEm: linha.created_at,
  };
}

/** @param {Pagina} pagina */
const recorte = ({ pagina, tamanho }) => ({ limite: tamanho, offset: (pagina - 1) * tamanho });

/** @param {string} tenantId @param {string} papel */
const veCampoEmail = async (tenantId, papel) =>
  contatoNaBusca(await obterSchemaDoPapel(tenantId, papel)).email;

/** Quem não vê o campo e-mail do lead não lê nem escreve e-mails. @param {string} tenantId @param {string} papel */
async function exigirCampoEmail(tenantId, papel) {
  if (!(await veCampoEmail(tenantId, papel))) {
    throw new AppError({
      statusCode: HTTP_STATUS.FORBIDDEN,
      code: ERROR_CODES.FORBIDDEN,
      message: 'Seu perfil não vê o e-mail dos leads',
    });
  }
}

/** @param {Config} config */
const envioDisponivel = (config) => recebimentoConfigurado(config) && smtpConfigurado(config);

/** @param {string} tenantId @param {Config} config */
export async function obterConfiguracaoDeEmail(tenantId, config) {
  const { nome, fusoHorario, limiteEmailsDia } = await buscarDadosDeEnvio(tenantId);
  const recebe = recebimentoConfigurado(config);

  return {
    endereco: recebe
      ? `${await garantirEndereco(tenantId, nome)}@${config.EMAIL_DOMINIO_ENTRADA}`
      : null,
    recebimentoDisponivel: recebe,
    envioDisponivel: envioDisponivel(config),
    limiteDiario: limiteEmailsDia,
    enviadosHoje: await contarEnviadosDesde(tenantId, inicioDoDia(new Date(), fusoHorario)),
  };
}

/**
 * @param {string} tenantId
 * @param {string} endereco
 * @param {Config} config
 */
export async function trocarEnderecoDeEmail(tenantId, endereco, config) {
  const resultado = await trocarEndereco(tenantId, endereco);

  if (resultado === 'ocupado') {
    throw erroDeConflito('endereco', 'Este endereço já está em uso');
  }

  if (resultado === 'limite') {
    throw erroDeConflito(
      'endereco',
      `A empresa já usou ${LIMITES_EMAIL.ENDERECOS_POR_TENANT} endereços; volte a um deles`,
    );
  }

  return obterConfiguracaoDeEmail(tenantId, config);
}

/** @param {string} tenantId @param {string} leadId @param {Pagina} pagina @param {{ papel: string }} acesso */
export async function listarEmails(tenantId, leadId, pagina, { papel }) {
  await exigirCampoEmail(tenantId, papel);

  const resultado = await listarEmailsDoLead(tenantId, leadId, recorte(pagina));

  if (!resultado) {
    throw erroNaoEncontrado('Lead não encontrado');
  }

  return {
    itens: resultado.itens.map(formatarEmail),
    total: resultado.total,
    ...pagina,
    destinatario: resultado.lead.email,
    // Saiu dos lembretes: o e-mail escrito à mão ainda pode ir, com o aviso da tela.
    optOutEmail: resultado.lead.email_opt_out_at !== null,
  };
}

/** @param {string} tenantId @param {Pagina} pagina */
export async function listarEmailsDaTriagem(tenantId, pagina) {
  const { itens, total } = await listarTriagem(tenantId, recorte(pagina));

  return { itens: itens.map(formatarEmail), total, ...pagina };
}

/** @param {string} tenantId @param {string} emailId @param {string} leadId */
export async function vincularEmail(tenantId, emailId, leadId) {
  if (!(await vincularDaTriagem(tenantId, emailId, leadId))) {
    throw erroNaoEncontrado('E-mail ou lead não encontrado');
  }

  return formatarEmail(await buscarEmail(tenantId, emailId));
}

/** @param {string} tenantId @param {string} emailId */
export async function descartarEmail(tenantId, emailId) {
  if (!(await descartarDaTriagem(tenantId, emailId))) {
    throw erroNaoEncontrado('E-mail não encontrado');
  }

  return { removido: true };
}

/** @param {number} limite */
const RECUSAS_DO_ENVIO = (limite) => ({
  lead: () => erroNaoEncontrado('Lead não encontrado'),
  sem_email: () => erroDeValidacao('id', 'O lead não tem e-mail cadastrado'),
  resposta: () => erroDeValidacao('emRespostaA', 'O e-mail respondido não é deste lead'),
  chave: () => erroDeConflito('chave', 'Esta chave já foi usada em outro envio'),
  limite: () =>
    new AppError({
      statusCode: HTTP_STATUS.TOO_MANY_REQUESTS,
      code: ERROR_CODES.EMAIL_LIMITE_DIARIO,
      message: `A empresa chegou ao limite de ${limite} e-mails por dia`,
    }),
});

/**
 * Envia ao e-mail do lead, em nome da empresa. A resposta volta pelo endereço com o código deste
 * e-mail. Falha do SMTP é resultado (`falhou`), não erro: o texto não se perde.
 *
 * @param {string} tenantId
 * @param {string} leadId
 * @param {{ assunto: string, texto: string, chave: string, emRespostaA?: string }} input
 * @param {{ usuarioId: string, papel: string, config: Config }} contexto
 * @returns {Promise<{ criado: boolean, email: ReturnType<typeof formatarEmail> }>}
 */
export async function enviarEmailAoLead(tenantId, leadId, input, { usuarioId, papel, config }) {
  await exigirTenantLiberado(tenantId);
  await exigirCampoEmail(tenantId, papel);

  if (!envioDisponivel(config)) {
    throw new AppError({
      statusCode: HTTP_STATUS.SERVICE_UNAVAILABLE,
      code: ERROR_CODES.EMAIL_UNAVAILABLE,
      message: 'O envio de e-mail está temporariamente indisponível',
    });
  }

  const dominio = /** @type {string} */ (config.EMAIL_DOMINIO_ENTRADA);
  const { nome, fusoHorario, limiteEmailsDia } = await buscarDadosDeEnvio(tenantId);
  const endereco = await garantirEndereco(tenantId, nome);
  const id = randomUUID();
  const messageId = `<${id}@${dominio}>`;
  const reserva = await reservarEnvio(tenantId, {
    ...input,
    id,
    leadId,
    messageId,
    autorId: usuarioId,
    remetente: `${endereco}@${dominio}`,
    limite: limiteEmailsDia,
    desde: inicioDoDia(new Date(), fusoHorario),
  });

  if ('recusa' in reserva) {
    throw RECUSAS_DO_ENVIO(limiteEmailsDia)[reserva.recusa]();
  }

  if ('existente' in reserva) {
    return { criado: false, email: formatarEmail(await buscarEmail(tenantId, reserva.existente)) };
  }

  let motivo = null;

  try {
    await enviarEmail(config, {
      para: reserva.destinatario,
      assunto: sanitizarCabecalho(input.assunto),
      texto: `${input.texto}\n\n---\nEnviado em nome de ${nome}.`,
      html: renderizarHtmlDoTenant({ ...input, nomeTenant: nome }),
      remetenteNome: sanitizarCabecalho(nome),
      replyTo: enderecoDeResposta(endereco, id, dominio),
      messageId,
      cabecalhos: reserva.respondeA
        ? { 'In-Reply-To': reserva.respondeA, References: reserva.respondeA }
        : {},
    });
  } catch (erro) {
    motivo = MOTIVO_EMAIL.ERRO_SMTP;
    // Só o código: o texto do SMTP traz o endereço do cliente.
    console.error(`[emails] envio ${id} falhou: ${codigoDoErro(erro)}`);
  }

  await registrarSemDerrubar(
    () => concluirEnvio(tenantId, id, { motivo, agora: new Date() }),
    `[emails] ${id}`,
  );

  return { criado: true, email: formatarEmail(await buscarEmail(tenantId, id)) };
}

/**
 * Quem vê o lead e o campo e-mail vê os e-mails dele.
 *
 * @param {string} tenantId
 * @param {string} leadId
 * @param {string} papel
 */
export async function veEmailsDoLead(tenantId, leadId, papel) {
  return (
    (await veCampoEmail(tenantId, papel)) &&
    (await pessoasVisiveis(tenantId, [leadId], papel)).has(leadId)
  );
}

/**
 * Quem vê o e-mail vê o anexo; o da triagem, só o DONO.
 *
 * @param {{ tenantId: string, papel: string }} ator
 * @param {{ lead_id: string | null }} anexo
 */
async function podeVerAnexo({ tenantId, papel }, { lead_id: leadId }) {
  return leadId ? veEmailsDoLead(tenantId, leadId, papel) : papel === ROLES.DONO;
}

/**
 * Gancho `Module.autorizarArquivo` (C5) do CRM: os únicos arquivos dele são estes anexos.
 *
 * @type {NonNullable<import('#core/types/module.js').Module['autorizarArquivo']>}
 */
export async function autorizarArquivoDoCrm(ator, { modulo, tenantId, arquivoId }) {
  if (modulo !== MODULO_CRM || ator.origem !== 'usuario' || ator.tenantId !== tenantId) {
    return false;
  }

  const anexo = await buscarAnexo(tenantId, { arquivoId });

  return Boolean(anexo && (await podeVerAnexo({ tenantId, papel: String(ator.papel) }, anexo)));
}

/** @param {{ tenantId: string, usuarioId: string, papel: string }} ator @param {string} anexoId */
export async function linkDoAnexo(ator, anexoId) {
  const anexo = await buscarAnexo(ator.tenantId, { anexoId });

  // O mesmo 404 para o que não existe e o que esta pessoa não vê.
  if (!anexo || !(await podeVerAnexo(ator, anexo))) {
    throw erroNaoEncontrado('Anexo não encontrado');
  }

  return urlAssinada({
    tenantId: ator.tenantId,
    arquivoId: anexo.arquivo_id,
    ator: { ...ator, origem: 'usuario' },
  });
}
