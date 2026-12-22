/**
 * @file SERVICE: o e-mail que chega (M6.4). O webhook só guarda o aviso; o worker busca o
 * e-mail, acha a empresa pelo endereço, grava no lead ou na triagem, avisa, copia o DONO e
 * guarda os anexos. A manutenção cuida do que ficou pela metade e do que venceu.
 */
import { codigoDoErro } from '#core/anonimizacao/regras.js';
import { excluirPorIds, guardarArquivo } from '#core/armazenamento/armazenamento.js';
import {
  ESTADOS_DO_ARQUIVO,
  MOTIVOS_DE_INDISPONIVEL,
  RECUSAS,
  TETO_POR_ARQUIVO_BYTES,
  TIPOS_ACEITOS,
} from '#core/armazenamento/constants.js';
import { htmlParaTexto } from '#core/email/conteudo-recebido.js';
import {
  ANEXO_GRANDE,
  assinaturaDoWebhookValida,
  clienteDeRecebimento,
  recebimentoConfigurado,
} from '#core/email/recebimento.js';
import { enviarEmail, smtpConfigurado } from '#core/email/smtp.js';
import { AppError, erroDeValidacao } from '#core/errors/app-error.js';
import { criarNotificacoes } from '#core/notificacoes/notificacoes.js';
import { featureAtiva } from '#core/tenant/feature-flags.js';
import { moduloAtivo } from '#core/tenant/module-access.js';
import { tenantLiberado } from '#core/tenant/status-acesso.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';
import { dataEHoraLocal } from '#shared/validators/index.js';

import {
  apagarAnexos,
  apagarTriagemAntiga,
  buscarAnexosPendentes,
  buscarAnexosSoltos,
  buscarParaAvisar,
  concluirAnexo,
  concluirCopia,
  falharEnviosPresos,
  gravarRecebido,
  registrarAnexos,
  reservarCopias,
} from '../adapters/crm-emails.repository.js';
import {
  apagarEntradasAntigas,
  buscarDadosDeEnvio,
  buscarTenantsDosEnderecos,
  concluirEntrada,
  desistirDosAnexos,
  falharEntrada,
  inserirEntrada,
  reservarEntrada,
  tenantsComEmailPorManter,
} from '../adapters/crm-emails-entrada.repository.js';
import { listarDonosAtivosDoTenant } from '../adapters/usuarios.repository.js';
import {
  CABECALHO_DA_COPIA,
  CRM_FEATURES,
  DIRECAO_EMAIL,
  EMAILS_ENTRADA,
  ESTADO_COPIA,
  LIMITES_EMAIL,
  MANUTENCAO_EMAILS,
  MODULO_CRM,
  MOTIVO_ANEXO,
  NOTIFICACAO_EMAIL,
} from '../constants.js';
import { renderizarHtmlDoTenant, sanitizarCabecalho } from './email-do-tenant.js';
import { veEmailsDoLead } from './emails.service.js';
import {
  ehAutomatica,
  ehCopiaDaPlataforma,
  ehDoDominio,
  enderecosDaPlataforma,
  idDaMensagem,
  limpar,
  respondeA,
} from './emails-regras.js';

const EVENTO_RECEBIDO = 'email.received';
const DMARC_PASSOU = 'pass';
const DMARC_REPROVOU = 'fail';
const PROVEDOR_ID_MAX = 200;

/**
 * @typedef {import('#core/email/recebimento.js').ClienteDeRecebimento} ClienteDeRecebimento
 * @typedef {import('#core/email/recebimento.js').EmailRecebido} EmailRecebido
 * @typedef {Parameters<typeof enviarEmail>[0] & { FRONTEND_URL?: string, RESEND_API_KEY?: string,
 *   RESEND_WEBHOOK_SECRET?: string, EMAIL_DOMINIO_ENTRADA?: string }} Config
 */

/**
 * O aviso do provedor: confere a assinatura e guarda o id. O que não é e-mail recebido é aceito
 * e ignorado, senão o provedor insistiria.
 *
 * @param {{ corpo: unknown, cabecalhos: Record<string, unknown>, segredo: string }} aviso
 */
export async function receberAvisoDeEmail({ corpo, cabecalhos, segredo }) {
  if (!assinaturaDoWebhookValida({ corpo, cabecalhos, segredo })) {
    throw new AppError({
      statusCode: HTTP_STATUS.UNAUTHORIZED,
      code: ERROR_CODES.WEBHOOK_SIGNATURE_INVALID,
      message: 'Assinatura do webhook inválida',
    });
  }

  let evento;

  try {
    evento = JSON.parse(String(corpo));
  } catch {
    throw erroDeValidacao('corpo', 'O corpo não é um JSON válido');
  }

  const id = evento?.data?.email_id;

  if (evento?.type !== EVENTO_RECEBIDO || typeof id !== 'string' || id.length > PROVEDOR_ID_MAX) {
    return { recebido: false };
  }

  await inserirEntrada(id, new Date());

  return { recebido: true };
}

/**
 * As empresas dos endereços, cada uma uma vez, com o código da resposta se houver.
 *
 * @param {{ endereco: string, codigo: string | null }[]} enderecos
 * @returns {Promise<Map<string, string | null>>} tenant → código
 */
async function empresasDosEnderecos(enderecos) {
  const donos = await buscarTenantsDosEnderecos(enderecos.map(({ endereco }) => endereco));
  /** @type {Map<string, string | null>} */
  const empresas = new Map();

  for (const { endereco, tenant_id: tenantId } of donos) {
    const codigo =
      enderecos.find((item) => item.endereco === endereco && item.codigo)?.codigo ?? null;

    empresas.set(tenantId, codigo ?? empresas.get(tenantId) ?? null);
  }

  return empresas;
}

/**
 * O sino: quem cuida do lead e pode ler o e-mail; sem ninguém, os DONOs. O assunto não entra: a
 * permissão pode mudar depois. A triagem avisa o DONO uma vez por dia.
 *
 * @param {string} tenantId
 * @param {string} emailId
 * @param {Date} agora
 */
async function avisarNoSino(tenantId, emailId, agora) {
  const email = await buscarParaAvisar(tenantId, emailId);

  if (!email || email.automatica || email.direcao !== DIRECAO_EMAIL.ENTRADA) {
    return;
  }

  const { RECEBIDO, TRIAGEM, ROTA_LEAD, ROTA_TRIAGEM } = NOTIFICACAO_EMAIL;
  let aviso;

  if (email.lead_id) {
    aviso = {
      tipo: RECEBIDO,
      titulo: `Novo e-mail de ${email.lead_nome}`,
      corpo: 'Abra o lead para ler e responder.',
      dados: { rota: `${ROTA_LEAD}/${email.lead_id}`, leadId: email.lead_id, emailId },
      chaveDedup: `${RECEBIDO}:${emailId}`,
    };
  } else {
    const { fusoHorario } = await buscarDadosDeEnvio(tenantId);

    aviso = {
      tipo: TRIAGEM,
      titulo: 'Há e-mails sem lead na triagem',
      corpo: 'Ligue cada um a um lead ou descarte.',
      dados: { rota: ROTA_TRIAGEM },
      chaveDedup: `${TRIAGEM}:${dataEHoraLocal(agora, fusoHorario).data}`,
    };
  }

  const podem = [];

  for (const { id, papel } of email.usuarios) {
    if (await veEmailsDoLead(tenantId, /** @type {string} */ (email.lead_id), papel)) {
      podem.push(id);
    }
  }

  const usuarios = podem.length > 0 ? podem : await listarDonosAtivosDoTenant(tenantId);

  await criarNotificacoes(
    tenantId,
    usuarios.map((usuarioId) => ({ usuarioId, modulo: MODULO_CRM, ...aviso })),
  );
}

/** Por que o anexo nem é baixado. @param {{ mime: string, tamanho: number }} anexo @param {number} indice */
function recusaDoAnexo({ mime, tamanho }, indice) {
  if (indice >= LIMITES_EMAIL.ANEXOS) {
    return MOTIVO_ANEXO.LIMITE_DE_ANEXOS;
  }

  if (!Object.hasOwn(TIPOS_ACEITOS, mime)) {
    return RECUSAS.TIPO_NAO_ACEITO;
  }

  return tamanho > TETO_POR_ARQUIVO_BYTES ? RECUSAS.ACIMA_DO_TETO : null;
}

/**
 * Baixa e guarda um anexo. Recusa do conteúdo é resultado; falha de rede ou do armazenamento
 * lança, para tentar de novo.
 *
 * @param {string} tenantId
 * @param {import('#core/email/recebimento.js').AnexoRecebido} anexo
 * @param {ClienteDeRecebimento} cliente
 * @returns {Promise<{ arquivoId: string, tamanho: number } | { motivo: string }>}
 */
async function guardarAnexo(tenantId, { url, mime }, cliente) {
  let guardado;
  let buffer;

  try {
    buffer = await cliente.baixarAnexo(url, TETO_POR_ARQUIVO_BYTES);
    guardado = await guardarArquivo({ tenantId, modulo: MODULO_CRM, mime, buffer });
  } catch (erro) {
    const { code, details } = /** @type {{ code?: string, details?: { motivo?: string } }} */ (
      erro
    );

    if (code === ANEXO_GRANDE) {
      return { motivo: RECUSAS.ACIMA_DO_TETO };
    }

    if (code === ERROR_CODES.VALIDATION_ERROR) {
      return { motivo: details?.motivo ?? RECUSAS.TIPO_NAO_ACEITO };
    }

    throw erro;
  }

  if (guardado.estado !== ESTADOS_DO_ARQUIVO.DISPONIVEL) {
    // A linha indisponível não serve para nada aqui: quem guarda o motivo é o anexo.
    await excluirPorIds({ tenantId, ids: [guardado.arquivoId] });

    if (guardado.motivo === MOTIVOS_DE_INDISPONIVEL.FALHA_PROVEDOR) {
      throw Object.assign(new Error('Armazenamento indisponível'), { code: guardado.motivo });
    }

    // Sem espaço ou sem provedor: insistir só baixaria tudo de novo.
    return { motivo: /** @type {string} */ (guardado.motivo) };
  }

  return { arquivoId: guardado.arquivoId, tamanho: buffer.length };
}

/**
 * Baixa os anexos que faltam. Um que falha não impede os outros; no fim, a falha sobe para a fila
 * tentar de novo.
 *
 * @param {{ tenantId: string, emailId: string, anexos: import('#core/email/recebimento.js').AnexoRecebido[],
 *   cliente: ClienteDeRecebimento }} pedido
 */
async function guardarAnexos({ tenantId, emailId, anexos, cliente }) {
  const porId = new Map(anexos.map((anexo) => [anexo.id, anexo]));
  let falha;

  for (const { id, provedor_id: provedorId } of await buscarAnexosPendentes(tenantId, emailId)) {
    const anexo = porId.get(provedorId);
    let resultado;

    try {
      resultado = anexo
        ? await guardarAnexo(tenantId, { ...anexo, mime: mimeDe(anexo) }, cliente)
        : { motivo: MOTIVO_ANEXO.FALHA_AO_BAIXAR };
    } catch (erro) {
      falha = erro;
      continue;
    }

    let gravou = 0;

    try {
      gravou = await concluirAnexo(tenantId, id, resultado);
    } finally {
      // Sem a linha que aponta para ele, o arquivo ficaria solto no armazenamento.
      if (!gravou && 'arquivoId' in resultado) {
        await excluirPorIds({ tenantId, ids: [resultado.arquivoId] });
      }
    }
  }

  if (falha) {
    throw falha;
  }
}

/** `application/pdf; name=x` → `application/pdf`. @param {{ mime: string }} anexo */
const mimeDe = ({ mime }) => mime.split(';')[0].trim().toLowerCase();

/**
 * A cópia ao "e-mail para respostas" do DONO. Responder a ela vai direto ao cliente.
 *
 * @param {string} tenantId
 * @param {Config} config
 * @param {Date} agora
 */
async function enviarCopias(tenantId, config, agora) {
  if (!smtpConfigurado(config) || !(await tenantLiberado(tenantId))) {
    return;
  }

  const copias = await reservarCopias(tenantId, {
    agora,
    tentadaAntesDe: new Date(agora.getTime() - MANUTENCAO_EMAILS.COPIA_ESPERA_MS),
  });

  if (copias.length === 0) {
    return;
  }

  const { nome } = await buscarDadosDeEnvio(tenantId);

  for (const copia of copias) {
    // O DONO tirou o endereço, ou pôs um que voltaria para cá, depois de o e-mail chegar.
    if (!copia.email_resposta || ehDoDominio(copia.email_resposta, config.EMAIL_DOMINIO_ENTRADA)) {
      await concluirCopia(tenantId, copia.id, ESTADO_COPIA.FALHOU);
      continue;
    }

    const assunto = copia.assunto ?? 'Sem assunto';
    const link =
      config.FRONTEND_URL && new URL(`/crm/leads/${copia.lead_id}`, config.FRONTEND_URL).toString();
    const texto = [
      `${copia.lead_nome} escreveu${copia.remetente_nome ? ` (${copia.remetente_nome}, ${copia.remetente})` : ` (${copia.remetente})`}:`,
      copia.texto ?? '(sem texto)',
      copia.anexos > 0 && `Anexos: ${copia.anexos}. Abra o lead para ver.`,
      link && `Abrir o lead: ${link}`,
      'Se você responder por aqui, a resposta vai direto ao cliente e não fica registrada no lead. Para registrar, responda pela plataforma ou ponha o endereço da empresa em cópia.',
    ]
      .filter(Boolean)
      .join('\n\n');

    try {
      await enviarEmail(config, {
        para: copia.email_resposta,
        assunto: sanitizarCabecalho(assunto),
        texto,
        html: renderizarHtmlDoTenant({ assunto, texto, nomeTenant: nome }),
        remetenteNome: sanitizarCabecalho(nome),
        replyTo: copia.responder_para ?? copia.remetente,
        cabecalhos: { 'Auto-Submitted': 'auto-forwarded', [CABECALHO_DA_COPIA]: '1' },
      });
    } catch (erro) {
      console.error(`[emails] cópia ${copia.id} falhou: ${codigoDoErro(erro)}`);

      if (copia.copia_tentativas >= MANUTENCAO_EMAILS.COPIA_TENTATIVAS) {
        await concluirCopia(tenantId, copia.id, ESTADO_COPIA.FALHOU);
      }

      continue;
    }

    await concluirCopia(tenantId, copia.id, ESTADO_COPIA.ENVIADA);
  }
}

/**
 * Um e-mail numa empresa. Tudo aqui pode repetir: a nova tentativa continua de onde parou.
 *
 * @param {{ tenantId: string, codigo: string | null, provedorId: string, email: EmailRecebido,
 *   cliente: ClienteDeRecebimento, config: Config, agora: Date, repetida: boolean }} pedido
 */
async function receberNaEmpresa(pedido) {
  const { tenantId, codigo, provedorId, email, cliente, config, agora, repetida } = pedido;

  if (
    !(await moduloAtivo(tenantId, MODULO_CRM)) ||
    !(await featureAtiva(tenantId, CRM_FEATURES.EMAIL))
  ) {
    return;
  }

  const dominio = /** @type {string} */ (config.EMAIL_DOMINIO_ENTRADA);
  const liberado = await tenantLiberado(tenantId);
  const visiveis = [...email.para, ...email.cc];
  const gravado = await gravarRecebido(tenantId, {
    provedorId,
    remetente: limpar(email.remetente, LIMITES_EMAIL.EMAIL) ?? '',
    remetenteNome: limpar(email.remetenteNome, LIMITES_EMAIL.NOME),
    destinatario: limpar(visiveis.join(', '), LIMITES_EMAIL.EMAIL) ?? '',
    responderPara: limpar(email.responderPara, LIMITES_EMAIL.EMAIL),
    assunto: limpar(email.assunto, LIMITES_EMAIL.ASSUNTO),
    texto: limpar(
      email.texto?.trim()
        ? email.texto
        : htmlParaTexto((email.html ?? '').slice(0, LIMITES_EMAIL.HTML)),
      LIMITES_EMAIL.TEXTO,
    ),
    messageId: idDaMensagem(email.messageId),
    automatica: ehAutomatica(email.cabecalhos),
    dmarcPassou: email.dmarc.toLowerCase() === DMARC_PASSOU,
    dmarcReprovou: email.dmarc.toLowerCase() === DMARC_REPROVOU,
    codigo,
    respondeA: respondeA(email.cabecalhos),
    outrosDestinatarios: visiveis.filter((endereco) => !ehDoDominio(endereco, dominio)),
    comCopia: liberado,
    agora,
  });

  if (!gravado) {
    return;
  }

  const { id: emailId, novo } = gravado;
  const lista = await listarAnexosSemLancar(cliente, provedorId);

  const leadId = await registrarAnexos(
    tenantId,
    emailId,
    lista.anexos?.map((anexo, indice) => ({
      provedorId: anexo.id,
      nome: limpar(anexo.nome, LIMITES_EMAIL.NOME),
      mime: limpar(mimeDe(anexo), LIMITES_EMAIL.NOME),
      tamanho: anexo.tamanho,
      motivo: recusaDoAnexo({ mime: mimeDe(anexo), tamanho: anexo.tamanho }, indice),
    })) ?? null,
  );

  if (liberado) {
    // O que voltou à fila só pelos anexos já foi avisado.
    if (novo || repetida) {
      await avisarNoSino(tenantId, emailId, agora);
    }

    await enviarCopias(tenantId, config, agora);
  }

  // Só agora: sem a lista, o aviso e a cópia saem do mesmo jeito.
  if (!lista.anexos) {
    throw lista.erro;
  }

  // Na triagem, qualquer um encheria o armazenamento da plataforma: baixa quando for ligado.
  if (leadId) {
    await guardarAnexos({ tenantId, emailId, anexos: lista.anexos, cliente });
  }
}

/** @param {ClienteDeRecebimento} cliente @param {string} provedorId */
async function listarAnexosSemLancar(cliente, provedorId) {
  try {
    return { anexos: await cliente.listarAnexos(provedorId) };
  } catch (erro) {
    return { anexos: null, erro };
  }
}

/**
 * @param {{ id: string, provedor_id: string, tentativas: number }} entrada
 * @param {{ config: Config, cliente: ClienteDeRecebimento, agora: Date }} contexto
 */
async function processarEntrada(entrada, { config, cliente, agora }) {
  const email = await cliente.buscarEmail(entrada.provedor_id);

  if (ehCopiaDaPlataforma(email.cabecalhos)) {
    return;
  }

  // Em cópia oculta, o endereço só aparece no envelope (`recebidoPara`).
  const enderecos = enderecosDaPlataforma(
    [...email.para, ...email.cc, ...email.bcc, ...email.recebidoPara],
    /** @type {string} */ (config.EMAIL_DOMINIO_ENTRADA),
  );

  if (enderecos.length === 0) {
    return;
  }

  let falha;

  for (const [tenantId, codigo] of await empresasDosEnderecos(enderecos)) {
    try {
      await receberNaEmpresa({
        tenantId,
        codigo,
        provedorId: entrada.provedor_id,
        email,
        cliente,
        config,
        agora,
        repetida: entrada.tentativas > 1,
      });
    } catch (erro) {
      // O problema de uma empresa não atrasa a outra.
      falha = erro;
    }
  }

  if (falha) {
    throw falha;
  }
}

/**
 * Uma rodada da fila. Sem o provedor configurado, os avisos esperam.
 *
 * @param {{ config: Config, cliente?: ClienteDeRecebimento | null, agora?: Date, prefixoDoId?: string }} opcoes
 *   `agora` e `prefixoDoId`: só nos testes
 */
export async function processarEntradas({
  config,
  cliente = clienteDeRecebimento(config),
  agora: fixo,
  prefixoDoId,
}) {
  const relatorio = { processados: 0, falhas: 0 };

  if (!cliente || !recebimentoConfigurado(config)) {
    return relatorio;
  }

  for (let vez = 0; vez < EMAILS_ENTRADA.LOTE; vez += 1) {
    // A hora de cada aviso: numa rodada longa, a do começo encurtaria as reservas.
    const agora = fixo ?? new Date();
    const reservaAte = new Date(agora.getTime() + EMAILS_ENTRADA.RESERVA_MS);
    const entrada = await reservarEntrada({ agora, reservaAte, prefixoDoId });

    if (!entrada) {
      break;
    }

    try {
      await processarEntrada(entrada, { config, cliente, agora });
      await concluirEntrada({ id: entrada.id, reservaAte });
      relatorio.processados += 1;
    } catch (erro) {
      const espera = EMAILS_ENTRADA.ESPERAS_MS[entrada.tentativas - 1];
      // Só o código: a mensagem de um erro do banco pode trazer o conteúdo.
      const codigo = codigoDoErro(erro);

      console.error(`[emails] entrada ${entrada.id}, tentativa ${entrada.tentativas}: ${codigo}`);

      const falhou = await falharEntrada(
        { id: entrada.id, reservaAte },
        {
          erro: codigo,
          proximaEm: espera === undefined ? null : new Date(agora.getTime() + espera),
        },
      );

      if (falhou && espera === undefined) {
        await desistirDosAnexos(entrada.provedor_id);
      }

      relatorio.falhas += 1;
    }
  }

  return relatorio;
}

/** Apaga os arquivos dos anexos que perderam o e-mail. @param {string} tenantId */
async function apagarAnexosSoltos(tenantId) {
  const soltos = await buscarAnexosSoltos(tenantId);

  if (soltos.length === 0) {
    return;
  }

  // O armazenamento repete sozinho o que o provedor recusar (`exclusao_pendente`).
  await excluirPorIds({
    tenantId,
    ids: soltos.flatMap(({ arquivo_id: arquivoId }) => (arquivoId ? [arquivoId] : [])),
  });

  await apagarAnexos(
    tenantId,
    soltos.map(({ id }) => id),
  );
}

/**
 * Envio preso vira falha, a triagem apaga em 30 dias, o anexo sem e-mail some e a cópia que
 * faltou sai. Um tenant que falha não para os outros.
 *
 * @param {{ config: Config, agora?: Date, tenantIds?: string[] }} opcoes  `tenantIds`: só nos testes
 */
export async function manterEmails({ config, agora = new Date(), tenantIds }) {
  /** @param {number} ms */
  const antes = (ms) => new Date(agora.getTime() - ms);
  const enviandoAntesDe = antes(MANUTENCAO_EMAILS.ENVIO_PRESO_MS);
  const triagemAntesDe = antes(MANUTENCAO_EMAILS.RETENCAO_DA_TRIAGEM_MS);
  const relatorio = { falhas: [] };
  const tenants = await tenantsComEmailPorManter({ enviandoAntesDe, triagemAntesDe });

  for (const tenantId of tenants.filter((id) => !tenantIds || tenantIds.includes(id))) {
    try {
      await falharEnviosPresos(tenantId, enviandoAntesDe);
      await apagarTriagemAntiga(tenantId, triagemAntesDe);
      await apagarAnexosSoltos(tenantId);
      await enviarCopias(tenantId, config, agora);
    } catch (erro) {
      relatorio.falhas.push({ tenantId, erro: codigoDoErro(erro) });
    }
  }

  await apagarEntradasAntigas(antes(EMAILS_ENTRADA.RETENCAO_DO_AVISO_MS));

  return relatorio;
}
