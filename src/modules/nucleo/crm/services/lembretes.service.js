/**
 * @file SERVICE: lembretes de tarefas do CRM por e-mail (M6.2) e por WhatsApp (M6.3) —
 * configuração do e-mail para respostas, CRUD de regras por tipo de tarefa, histórico de envios,
 * descadastro por link assinado e job periódico idempotente por `(regra, tarefa, data)`.
 */
import { ORIGEM_DA_CONFIGURACAO } from '#core/assistente/constants.js';
import { PROPOSITO_LINK } from '#core/email/constants.js';
import { assinarLink, lerLink, linkDoFront, linksConfigurados } from '#core/email/links.js';
import { enviarEmail, smtpConfigurado } from '#core/email/smtp.js';
import { erroDeValidacao, erroNaoEncontrado } from '#core/errors/app-error.js';
import { criarNotificacoes } from '#core/notificacoes/notificacoes.js';
import { listarTenantsAtivosDoModulo } from '#core/tenant/module-access.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import {
  enviarTemplateDeLembrete,
  estadoDasMensagens,
  listarTemplatesDeLembrete,
} from '../adapters/atendimento-lembretes.api.js';
import {
  atualizarEnvioLembrete,
  atualizarRegraLembrete,
  buscarConfigLembretes,
  buscarElegiveisParaEnvio,
  buscarEnviosParaConferir,
  buscarRegraLembretePorId,
  criarRegraLembrete,
  excluirRegraLembrete,
  listarEnviosDaAtividade,
  listarRegrasLembretes,
  recuperarEnviosPresos,
  registrarFalhaDaEntrega,
  registrarOptOutEmailPublico,
  reservarEnvioLembrete,
  salvarConfigLembretes,
} from '../adapters/crm-lembretes.repository.js';
import { listarDonosAtivosDoTenant } from '../adapters/usuarios.repository.js';
import {
  CANAIS_LEMBRETE,
  ESTADO_ENVIO_LEMBRETE,
  JANELA_DA_CONFERENCIA_MS,
  LEMBRETES,
  MODULO_CRM,
  MOTIVO_LEMBRETE,
  NOTIFICACAO_LEMBRETE,
  OPCOES_ANTECEDENCIA_LEMBRETE,
  OPCOES_CANAL_LEMBRETE,
  OPCOES_VALOR_DO_TEMPLATE_LEMBRETE,
  PADRAO_UUID,
  TIPOS_LISTA,
  VARIAVEIS_LEMBRETE,
} from '../constants.js';
import { registrarSemDerrubar, sanitizarCabecalho } from './email-do-tenant.js';
import { enderecoSeRecebe } from './emails-endereco.service.js';
import { ehDoDominio, enderecoDeResposta } from './emails-regras.js';
import { obterSchemaCampos } from './field-schema.service.js';
import {
  formatarDataEHoraNoFuso,
  renderizarEmailLembrete,
  renderizarTextoLembrete,
} from './lembretes-texto.service.js';

/**
 * @typedef {import('../adapters/crm-lembretes.repository.js').RegraLembreteLinha} RegraLembreteLinha
 * @typedef {import('../adapters/crm-lembretes.repository.js').EnvioLembreteLinha} EnvioLembreteLinha
 * @typedef {import('../adapters/crm-lembretes.repository.js').ElegivelLembreteLinha} ElegivelLembreteLinha
 */

/** @param {RegraLembreteLinha} linha */
function formatarRegra(linha) {
  return {
    id: linha.id,
    tipoAtividade: linha.tipo_atividade,
    canal: linha.canal,
    antecedenciaMinutos: linha.antecedencia_minutos,
    assunto: linha.assunto,
    texto: linha.texto,
    ativo: linha.ativo,
    templateId: linha.template_id ?? null,
    variaveis: linha.variaveis_template ?? {},
    origem: linha.origem,
    textoOriginal: linha.texto_original,
    criadoEm: linha.created_at,
    atualizadoEm: linha.updated_at,
  };
}

/** @param {EnvioLembreteLinha} linha */
function formatarEnvio(linha) {
  return {
    id: linha.id,
    regraId: linha.regra_id,
    canal: linha.canal,
    antecedenciaMinutos: linha.antecedencia_minutos,
    agendadaPara: linha.agendada_para,
    destinatario: linha.destinatario,
    estado: linha.estado,
    // O texto cru do SMTP (`erro`) fica só no banco: pode citar a infraestrutura da Matiz.
    motivo: linha.motivo,
    enviadoEm: linha.enviado_em,
    criadoEm: linha.created_at,
  };
}

/**
 * @param {string} tenantId
 * @param {string} tipoAtividade
 * @param {string} [tipoAtual]
 */
async function validarTipoDeAtividade(tenantId, tipoAtividade, tipoAtual) {
  const { listas } = await obterSchemaCampos(tenantId);
  const opcao = (listas[TIPOS_LISTA.TIPO_ATIVIDADE] ?? []).find(
    (item) => item.key === tipoAtividade,
  );

  if (!opcao) {
    throw erroDeValidacao('tipoAtividade', `"${tipoAtividade}" não é um tipo de tarefa`);
  }

  if (!opcao.ativo && tipoAtividade !== tipoAtual) {
    throw erroDeValidacao('tipoAtividade', `O tipo "${opcao.label}" está desativado`);
  }
}

/**
 * O template da regra de WhatsApp tem de servir agora (aprovado, categoria aceita, canal ativo) e
 * toda variável dele precisa de um valor: o da regra ou o campo do CRM do próprio template.
 *
 * @param {string} tenantId
 * @param {string | null} templateId
 * @param {Record<string, string>} variaveis  posição → nome | data | hora | empresa_tenant
 */
async function validarTemplateDaRegra(tenantId, templateId, variaveis) {
  const templates = await listarTemplatesDeLembrete(tenantId);
  const template = templates.find(({ id }) => id === templateId);

  if (!template) {
    throw erroDeValidacao(
      'templateId',
      'Escolha um template aprovado, de categoria aceita e de um canal ativo',
    );
  }

  const informadas = Object.keys(variaveis).map(Number);
  const extras = informadas.filter((posicao) => !template.posicoes.includes(posicao));

  if (extras.length > 0) {
    throw erroDeValidacao('variaveis', `O template não tem a variável ${extras.join(', ')}`);
  }

  const cobertas = new Set([...informadas, ...template.posicoesComCampo]);
  const faltando = template.posicoes.filter((posicao) => !cobertas.has(posicao));

  if (faltando.length > 0) {
    throw erroDeValidacao('variaveis', `Defina o valor da variável ${faltando.join(', ')}`);
  }
}

/** @param {string} tenantId */
async function exigirEmailRespostaConfigurado(tenantId) {
  const config = await buscarConfigLembretes(tenantId);

  if (!config?.email_resposta) {
    throw erroDeValidacao(
      'ativo',
      'Configure o e-mail para respostas antes de ativar uma regra de lembrete por e-mail',
    );
  }
}

/** @param {string} tenantId */
export async function obterConfiguracoesDeLembretes(tenantId, { incluirTemplates = true } = {}) {
  const [config, regras, templates] = await Promise.all([
    buscarConfigLembretes(tenantId),
    listarRegrasLembretes(tenantId),
    incluirTemplates ? listarTemplatesDeLembrete(tenantId) : [],
  ]);

  return {
    emailResposta: config?.email_resposta ?? null,
    regras: regras.map(formatarRegra),
    opcoes: {
      canais: OPCOES_CANAL_LEMBRETE,
      antecedencias: OPCOES_ANTECEDENCIA_LEMBRETE,
      variaveis: VARIAVEIS_LEMBRETE,
      templates,
      valoresDeVariavel: OPCOES_VALOR_DO_TEMPLATE_LEMBRETE,
    },
  };
}

/**
 * @param {string} tenantId
 * @param {{ emailResposta: string | null }} input
 * @param {string} [dominioDeEntrada]  o endereço da própria plataforma daria laço com a cópia (M6.4)
 */
export async function salvarEmailRespostaDeLembretes(tenantId, { emailResposta }, dominioDeEntrada) {
  if (ehDoDominio(emailResposta, dominioDeEntrada)) {
    throw erroDeValidacao('emailResposta', 'Use um e-mail seu, não o endereço da plataforma');
  }

  const salva = await salvarConfigLembretes(tenantId, { emailResposta });

  return { emailResposta: salva.email_resposta };
}

export const erroDeLimiteDeLembretes = () =>
  erroDeValidacao(
    'tipoAtividade',
    `Cada tipo de tarefa aceita no máximo ${LEMBRETES.MAX_REGRAS_POR_TIPO} regras de lembrete`,
  );

/**
 * O que a regra nova depende da empresa (além do schema). O teto por tipo é do repositório.
 *
 * @param {string} tenantId
 * @param {{ tipoAtividade: string, canal: string, ativo: boolean, templateId?: string,
 *   variaveis?: Record<string, string> }} input
 */
export async function conferirLembreteNovo(tenantId, input) {
  await validarTipoDeAtividade(tenantId, input.tipoAtividade);

  if (input.canal === CANAIS_LEMBRETE.WHATSAPP) {
    await validarTemplateDaRegra(tenantId, input.templateId ?? null, input.variaveis ?? {});
  } else if (input.ativo) {
    await exigirEmailRespostaConfigurado(tenantId);
  }
}

/**
 * @param {string} tenantId
 * @param {{
 *   tipoAtividade: string, canal: string, antecedenciaMinutos: number, ativo: boolean,
 *   assunto?: string, texto?: string,
 *   templateId?: string, variaveis?: Record<string, string>, textoOriginal?: string,
 * }} input  e-mail: `assunto` e `texto`; WhatsApp: `templateId` e `variaveis`
 */
export async function criarRegraDeLembrete(tenantId, input) {
  const whatsapp = input.canal === CANAIS_LEMBRETE.WHATSAPP;

  await conferirLembreteNovo(tenantId, input);

  const { regra, limiteAtingido } = await criarRegraLembrete(tenantId, {
    tipoAtividade: input.tipoAtividade,
    canal: input.canal,
    antecedenciaMinutos: input.antecedenciaMinutos,
    ativo: input.ativo,
    assunto: whatsapp ? null : (input.assunto ?? null),
    texto: whatsapp ? null : (input.texto ?? null),
    templateId: whatsapp ? (input.templateId ?? null) : null,
    variaveisTemplate: whatsapp ? (input.variaveis ?? {}) : {},
    // Só o assistente manda o texto: é ele que diz quem criou a regra.
    origem: input.textoOriginal ? ORIGEM_DA_CONFIGURACAO.ASSISTENTE : ORIGEM_DA_CONFIGURACAO.DONO,
    textoOriginal: input.textoOriginal ?? null,
  });

  if (limiteAtingido) {
    throw erroDeLimiteDeLembretes();
  }

  return formatarRegra(/** @type {RegraLembreteLinha} */ (regra));
}

/**
 * @typedef {{
 *   tipoAtividade?: string, antecedenciaMinutos?: number,
 *   assunto?: string, texto?: string, ativo?: boolean,
 *   templateId?: string, variaveis?: Record<string, string>, textoOriginal?: string,
 * }} AlteracaoDeLembrete
 */

/**
 * O que a alteração depende da regra atual e da empresa (além do schema).
 *
 * @param {string} tenantId
 * @param {string} regraId
 * @param {AlteracaoDeLembrete} input
 */
export async function conferirAlteracaoDeLembrete(tenantId, regraId, input) {
  const atual = await buscarRegraLembretePorId(tenantId, regraId);

  if (!atual) {
    throw erroNaoEncontrado('Regra de lembrete não encontrada');
  }

  const whatsapp = atual.canal === CANAIS_LEMBRETE.WHATSAPP;
  const { variaveis } = input;
  const camposDoOutroCanal = whatsapp
    ? ['assunto', 'texto'].filter((campo) => input[campo] !== undefined)
    : ['templateId', 'variaveis'].filter((campo) => input[campo] !== undefined);

  if (camposDoOutroCanal.length > 0) {
    throw erroDeValidacao(
      camposDoOutroCanal[0],
      `Este campo não vale para regra de ${whatsapp ? 'WhatsApp' : 'e-mail'}`,
    );
  }

  if (input.tipoAtividade !== undefined) {
    await validarTipoDeAtividade(tenantId, input.tipoAtividade, atual.tipo_atividade);
  }

  // Só ativar exige o e-mail para respostas; editar a regra já ativa não (sem ele, o envio
  // falha com esse motivo, como decidido).
  const vaiAtivar = input.ativo === true && !atual.ativo;

  if (vaiAtivar && !whatsapp) {
    await exigirEmailRespostaConfigurado(tenantId);
  }

  // O template pode ter deixado de servir desde que a regra foi criada: mexer nele ou voltar a
  // ativá-la confere tudo de novo.
  if (whatsapp && (vaiAtivar || input.templateId !== undefined || variaveis !== undefined)) {
    await validarTemplateDaRegra(
      tenantId,
      input.templateId ?? atual.template_id,
      variaveis ?? atual.variaveis_template ?? {},
    );
  }
}

/**
 * @param {string} tenantId
 * @param {string} regraId
 * @param {AlteracaoDeLembrete} input
 */
export async function atualizarRegraDeLembrete(tenantId, regraId, input) {
  await conferirAlteracaoDeLembrete(tenantId, regraId, input);

  const { variaveis, ...demais } = input;
  const { regra, limiteAtingido } = await atualizarRegraLembrete(tenantId, regraId, {
    ...demais,
    ...(variaveis === undefined ? {} : { variaveisTemplate: variaveis }),
  });

  if (limiteAtingido) {
    throw erroDeLimiteDeLembretes();
  }

  if (!regra) {
    throw erroNaoEncontrado('Regra de lembrete não encontrada');
  }

  return formatarRegra(regra);
}

/**
 * @param {string} tenantId
 * @param {string} regraId
 */
export async function removerRegraDeLembrete(tenantId, regraId) {
  if (!(await excluirRegraLembrete(tenantId, regraId))) {
    throw erroNaoEncontrado('Regra de lembrete não encontrada');
  }

  return { removido: true };
}

/**
 * Histórico de envios de lembrete de uma tarefa (visível para quem vê a pessoa).
 *
 * @param {string} tenantId
 * @param {string} leadId
 * @param {string} atividadeId
 */
export async function listarHistoricoDeLembretes(tenantId, leadId, atividadeId) {
  const linhas = await listarEnviosDaAtividade(tenantId, leadId, atividadeId);

  if (!linhas) {
    throw erroNaoEncontrado('Atividade não encontrada');
  }

  return linhas.map(formatarEnvio);
}

/**
 * Descadastro público de e-mail por contato via link assinado (idempotente;
 * nunca revela se o token/contato existe).
 *
 * @param {string} token
 */
export async function descadastrarEmailPorLink(token) {
  const payload = lerLink(PROPOSITO_LINK.CRM_LEMBRETE_DESCADASTRO, token);

  if (!payload) {
    return { descadastrado: true };
  }

  const [tenantId, leadId, ...resto] = payload.split(':');

  if (resto.length === 0 && PADRAO_UUID.test(tenantId ?? '') && PADRAO_UUID.test(leadId ?? '')) {
    await registrarOptOutEmailPublico(tenantId, leadId);
  }

  return { descadastrado: true };
}

/** @param {unknown} erro */
function textoDoErro(erro) {
  const { message, cause } = /** @type {{ message?: string, cause?: { message?: string } }} */ (
    erro ?? {}
  );

  return (
    [message, cause?.message].filter(Boolean).join(': ').slice(0, LEMBRETES.ERRO_MAX) ||
    'Falha ao enviar e-mail'
  );
}

/** @param {string} motivo */
function descricaoDaFalha(motivo) {
  const descricoes = {
    [MOTIVO_LEMBRETE.SEM_EMAIL]: 'O contato não tem e-mail cadastrado.',
    [MOTIVO_LEMBRETE.SEM_EMAIL_RESPOSTA]:
      'Configure o e-mail para respostas nas configurações de lembretes.',
    [MOTIVO_LEMBRETE.ERRO_SMTP]: 'Não foi possível entregar o e-mail pelo servidor SMTP.',
    [MOTIVO_LEMBRETE.SEM_TELEFONE]: 'O contato não tem um telefone válido cadastrado.',
    [MOTIVO_LEMBRETE.TEMPLATE_INDISPONIVEL]: 'O template do WhatsApp não está mais disponível.',
    [MOTIVO_LEMBRETE.CANAL_INDISPONIVEL]: 'O canal de WhatsApp não está ativo.',
    [MOTIVO_LEMBRETE.SEM_VALOR]: 'Faltou um valor para preencher o template.',
    [MOTIVO_LEMBRETE.CONTATO_DE_OUTRA_PESSOA]:
      'O número já está ligado a outra pessoa no WhatsApp.',
    [MOTIVO_LEMBRETE.ERRO_WHATSAPP]: 'Não foi possível entregar o lembrete pelo WhatsApp.',
  };

  return descricoes[motivo] ?? 'Não foi possível enviar o lembrete.';
}

/**
 * Notifica o autor ativo da tarefa; sem autor ativo (bot, importação ou
 * usuário removido/inativo), notifica todos os DONOs ativos do tenant.
 *
 * @param {string} tenantId
 * @param {ElegivelLembreteLinha} item
 * @param {string} envioId
 * @param {string} motivo
 */
async function notificarFalhaDeLembrete(tenantId, item, envioId, motivo) {
  const destinatarios = item.autor_ativo_id
    ? [item.autor_ativo_id]
    : await listarDonosAtivosDoTenant(tenantId);

  if (destinatarios.length === 0) {
    return;
  }

  const { MODULO, TIPO, ROTA } = NOTIFICACAO_LEMBRETE;
  const titulo = `Lembrete não enviado: ${item.atividade_titulo}`;
  const corpo = `${item.lead_nome} — ${descricaoDaFalha(motivo)}`;

  await criarNotificacoes(
    tenantId,
    destinatarios.map((usuarioId) => ({
      usuarioId,
      modulo: MODULO,
      tipo: TIPO,
      titulo,
      corpo,
      dados: {
        rota: `${ROTA}/${item.lead_id}`,
        leadId: item.lead_id,
        atividadeId: item.atividade_id,
        envioId,
        motivo,
      },
      chaveDedup: `${TIPO}:${envioId}`,
    })),
  );
}

/** @param {ElegivelLembreteLinha} item */
const chaveDaTarefa = (item) => `${item.atividade_id}:${new Date(item.agendada_para).getTime()}`;

/** `details.motivo` da recusa do atendimento → motivo do histórico. */
const MOTIVO_DA_RECUSA_DO_ATENDIMENTO = Object.freeze({
  telefone_invalido: MOTIVO_LEMBRETE.SEM_TELEFONE,
  template_indisponivel: MOTIVO_LEMBRETE.TEMPLATE_INDISPONIVEL,
  template_nao_aprovado: MOTIVO_LEMBRETE.TEMPLATE_INDISPONIVEL,
  categoria_nao_suportada: MOTIVO_LEMBRETE.TEMPLATE_INDISPONIVEL,
  canal_indisponivel: MOTIVO_LEMBRETE.CANAL_INDISPONIVEL,
  canal_diferente: MOTIVO_LEMBRETE.CANAL_INDISPONIVEL,
  variavel_sem_valor: MOTIVO_LEMBRETE.SEM_VALOR,
  botao_sem_valor: MOTIVO_LEMBRETE.SEM_VALOR,
  contato_de_outra_pessoa: MOTIVO_LEMBRETE.CONTATO_DE_OUTRA_PESSOA,
});

/**
 * O motivo do histórico para a recusa do atendimento. `null`: a recusa foi de marketing (opt-out
 * ou pessoa que não recebe), que não é falha a avisar.
 *
 * @param {unknown} erro
 * @returns {string | null}
 */
function motivoDaRecusa(erro) {
  const { code, statusCode, details } = /** @type {{ code?: string, statusCode?: number,
   *   details?: { motivo?: string } }} */ (erro ?? {});

  // Só o opt-out e quem não recebe marketing são exclusão; CRM fora do ar ou envio sem pessoa é falha.
  if (code === ERROR_CODES.MARKETING_RECUSADO) {
    return details?.motivo === 'sem_pessoa' || details?.motivo === 'crm_indisponivel'
      ? MOTIVO_LEMBRETE.ERRO_WHATSAPP
      : null;
  }

  return (
    MOTIVO_DA_RECUSA_DO_ATENDIMENTO[details?.motivo ?? ''] ??
    (statusCode === HTTP_STATUS.NOT_FOUND ? MOTIVO_LEMBRETE.TEMPLATE_INDISPONIVEL : undefined) ??
    MOTIVO_LEMBRETE.ERRO_WHATSAPP
  );
}

/**
 * @typedef {{
 *   tenant: { tenantId: string, nome: string, fusoHorario: string },
 *   config: Parameters<typeof enviarEmail>[0] & Parameters<typeof enderecoSeRecebe>[1] & { FRONTEND_URL?: string },
 *   enviar: typeof enviarEmail,
 *   enviarWhatsapp: typeof enviarTemplateDeLembrete,
 *   frontendUrl: string,
 *   emailResposta: string | null,
 *   enderecoDeEntrada: string | null,
 *   agora: Date,
 * }} ContextoDoEnvio
 * @typedef {'enviados' | 'falhas' | 'ignorados'} Desfecho
 */

/**
 * @param {ContextoDoEnvio} contexto
 * @param {ElegivelLembreteLinha} item
 * @param {{ id: string }} reserva
 * @param {string} motivo
 * @param {string} erro
 * @returns {Promise<Desfecho>}
 */
async function registrarFalhaDoEnvio({ tenant }, item, reserva, motivo, erro) {
  await registrarSemDerrubar(
    () =>
      atualizarEnvioLembrete(tenant.tenantId, reserva.id, {
        estado: ESTADO_ENVIO_LEMBRETE.FALHOU,
        motivo,
        erro,
      }),
    `[lembretes] ${reserva.id}`,
  );

  await notificarFalhaDeLembrete(tenant.tenantId, item, reserva.id, motivo);

  return 'falhas';
}

/**
 * @param {ContextoDoEnvio} contexto
 * @param {{ id: string }} reserva
 * @param {string} motivo
 * @returns {Promise<Desfecho>}
 */
async function registrarIgnoradoDoEnvio({ tenant }, reserva, motivo) {
  await atualizarEnvioLembrete(tenant.tenantId, reserva.id, {
    estado: ESTADO_ENVIO_LEMBRETE.IGNORADO,
    motivo,
  });

  return 'ignorados';
}

/**
 * O que a regra pode colocar no template: o primeiro nome, a data e a hora no fuso do tenant e o
 * nome do tenant.
 *
 * @param {ContextoDoEnvio} contexto
 * @param {ElegivelLembreteLinha} item
 */
function variaveisDoLembrete({ tenant }, item) {
  const { data, hora } = formatarDataEHoraNoFuso(item.agendada_para, tenant.fusoHorario);

  return {
    nome: item.lead_primeiro_nome || item.lead_nome,
    data,
    hora,
    empresaTenant: tenant.nome,
  };
}

/**
 * Lembrete por e-mail de uma reserva já feita (M6.2).
 *
 * @param {ContextoDoEnvio} contexto
 * @param {ElegivelLembreteLinha} item
 * @param {NonNullable<Awaited<ReturnType<typeof reservarEnvioLembrete>>>} reserva
 * @returns {Promise<Desfecho>}
 */
async function enviarLembreteDeEmail(contexto, item, reserva) {
  const { tenant, config, enviar, frontendUrl, emailResposta, enderecoDeEntrada } = contexto;

  if (reserva.email_opt_out_at) {
    return registrarIgnoradoDoEnvio(contexto, reserva, MOTIVO_LEMBRETE.OPT_OUT_EMAIL);
  }

  if (!reserva.lead_email) {
    return registrarFalhaDoEnvio(
      contexto,
      item,
      reserva,
      MOTIVO_LEMBRETE.SEM_EMAIL,
      'Contato sem e-mail cadastrado',
    );
  }

  if (!emailResposta) {
    return registrarFalhaDoEnvio(
      contexto,
      item,
      reserva,
      MOTIVO_LEMBRETE.SEM_EMAIL_RESPOSTA,
      'E-mail para respostas não configurado',
    );
  }

  const variaveis = variaveisDoLembrete(contexto, item);
  // O texto da regra agora (da reserva), não o do lote: o DONO pode ter editado.
  const assunto = sanitizarCabecalho(
    renderizarTextoLembrete(/** @type {string} */ (reserva.assunto), variaveis),
  );
  const corpo = renderizarTextoLembrete(/** @type {string} */ (reserva.texto), variaveis);
  const token = assinarLink(
    PROPOSITO_LINK.CRM_LEMBRETE_DESCADASTRO,
    `${tenant.tenantId}:${item.lead_id}`,
  );
  const descadastroUrl = linkDoFront(LEMBRETES.CAMINHO_DESCADASTRO_FRONT, token, {
    FRONTEND_URL: frontendUrl,
  });
  const { texto, html, cabecalhos } = renderizarEmailLembrete({
    assunto,
    texto: corpo,
    nomeTenant: tenant.nome,
    descadastroUrl,
  });

  try {
    await enviar(config, {
      para: reserva.lead_email,
      assunto,
      texto,
      html,
      remetenteNome: sanitizarCabecalho(tenant.nome),
      // M6.4: a resposta volta ao lead pela plataforma, que copia o e-mail para respostas.
      replyTo: enderecoDeEntrada
        ? enderecoDeResposta(
            enderecoDeEntrada,
            reserva.id,
            /** @type {string} */ (config.EMAIL_DOMINIO_ENTRADA),
          )
        : emailResposta,
      cabecalhos,
    });
  } catch (erro) {
    return registrarFalhaDoEnvio(
      contexto,
      item,
      reserva,
      MOTIVO_LEMBRETE.ERRO_SMTP,
      textoDoErro(erro),
    );
  }

  // O e-mail já saiu: falha ao gravar no banco não conta como erro SMTP.
  await registrarSemDerrubar(
    () =>
      atualizarEnvioLembrete(tenant.tenantId, reserva.id, {
        estado: ESTADO_ENVIO_LEMBRETE.ENVIADO,
        enviadoEm: contexto.agora,
      }),
    `[lembretes] ${reserva.id}`,
  );

  return 'enviados';
}

/**
 * Lembrete por WhatsApp de uma reserva já feita (M6.3): o atendimento abre a conversa e envia o
 * template aprovado. O opt-out de marketing bloqueia (sem sino); o de e-mail não.
 *
 * @param {ContextoDoEnvio} contexto
 * @param {ElegivelLembreteLinha} item
 * @param {NonNullable<Awaited<ReturnType<typeof reservarEnvioLembrete>>>} reserva
 * @returns {Promise<Desfecho>}
 */
async function enviarLembreteDeWhatsapp(contexto, item, reserva) {
  const { tenant, enviarWhatsapp, agora } = contexto;

  if (reserva.marketing_opt_out_at) {
    return registrarIgnoradoDoEnvio(contexto, reserva, MOTIVO_LEMBRETE.OPT_OUT_MARKETING);
  }

  if (!reserva.lead_telefone) {
    return registrarFalhaDoEnvio(
      contexto,
      item,
      reserva,
      MOTIVO_LEMBRETE.SEM_TELEFONE,
      'Contato sem telefone cadastrado',
    );
  }

  if (!reserva.template_id) {
    return registrarFalhaDoEnvio(
      contexto,
      item,
      reserva,
      MOTIVO_LEMBRETE.TEMPLATE_INDISPONIVEL,
      'Regra sem template',
    );
  }

  const origem = variaveisDoLembrete(contexto, item);
  const valores = Object.fromEntries(
    Object.entries(reserva.variaveis_template ?? {})
      .map(([posicao, chave]) => [posicao, { ...origem, empresa_tenant: origem.empresaTenant }[chave]])
      .filter(([, valor]) => valor),
  );
  let resultado;

  try {
    resultado = await enviarWhatsapp(tenant.tenantId, {
      pessoaId: item.lead_id,
      telefone: reserva.lead_telefone,
      templateId: reserva.template_id,
      valores,
    });
  } catch (erro) {
    const motivo = motivoDaRecusa(erro);

    if (!motivo) {
      return registrarIgnoradoDoEnvio(contexto, reserva, MOTIVO_LEMBRETE.OPT_OUT_MARKETING);
    }

    return registrarFalhaDoEnvio(contexto, item, reserva, motivo, textoDoErro(erro));
  }

  // A mensagem já está na fila do atendimento: falha ao gravar aqui não a desfaz.
  await registrarSemDerrubar(
    () =>
      atualizarEnvioLembrete(tenant.tenantId, reserva.id, {
        estado: ESTADO_ENVIO_LEMBRETE.ENVIADO,
        enviadoEm: agora,
        mensagemId: resultado.mensagemId,
      }),
    `[lembretes] ${reserva.id}`,
  );

  return 'enviados';
}

/**
 * Confere as mensagens de WhatsApp que o atendimento aceitou na última hora: a fila pode falhar e
 * a Meta pode recusar depois. A falha vira `falhou` no histórico e toca o sino uma vez só.
 *
 * @param {ContextoDoEnvio} contexto
 * @returns {Promise<number>} falhas registradas agora
 */
async function conferirEntregasDeWhatsapp(contexto) {
  const { tenant, agora } = contexto;
  const envios = await buscarEnviosParaConferir(
    tenant.tenantId,
    new Date(agora.getTime() - JANELA_DA_CONFERENCIA_MS),
  );

  if (envios.length === 0) {
    return 0;
  }

  const estados = await estadoDasMensagens(
    tenant.tenantId,
    envios.map(({ mensagem_id: id }) => id),
  );
  const falhadas = new Set(
    estados.filter(({ estado }) => estado === ESTADO_ENVIO_LEMBRETE.FALHOU).map(({ id }) => id),
  );
  let falhas = 0;

  for (const envio of envios.filter(({ mensagem_id: id }) => falhadas.has(id))) {
    const registrou = await registrarFalhaDaEntrega(tenant.tenantId, envio.envio_id, {
      motivo: MOTIVO_LEMBRETE.ERRO_WHATSAPP,
      erro: 'O atendimento informou falha na entrega da mensagem',
    });

    if (registrou) {
      await notificarFalhaDeLembrete(
        tenant.tenantId,
        /** @type {ElegivelLembreteLinha} */ (/** @type {unknown} */ (envio)),
        envio.envio_id,
        MOTIVO_LEMBRETE.ERRO_WHATSAPP,
      );

      falhas += 1;
    }
  }

  return falhas;
}

/**
 * Processa os lembretes elegíveis de um tenant.
 *
 * @param {{ tenantId: string, nome: string, fusoHorario: string }} tenant
 * @param {{
 *   config: Parameters<typeof enviarEmail>[0] & { FRONTEND_URL?: string },
 *   enviar?: typeof enviarEmail,
 *   enviarWhatsapp?: typeof enviarTemplateDeLembrete,
 *   agora?: Date,
 * }} opcoes
 * @returns {Promise<{ enviados: number, falhas: number, ignorados: number }>}
 */
export async function processarLembretesNoTenant(
  tenant,
  { config, enviar = enviarEmail, enviarWhatsapp = enviarTemplateDeLembrete, agora = new Date() },
) {
  const relatorio = { enviados: 0, falhas: 0, ignorados: 0 };
  const limitePreso = new Date(agora.getTime() - LEMBRETES.RESERVA_PRESO_MS);
  const presos = await recuperarEnviosPresos(
    tenant.tenantId,
    limitePreso,
    { email: MOTIVO_LEMBRETE.ERRO_SMTP, whatsapp: MOTIVO_LEMBRETE.ERRO_WHATSAPP },
    'Envio interrompido antes da confirmação',
  );

  for (const preso of presos) {
    await notificarFalhaDeLembrete(
      tenant.tenantId,
      preso,
      preso.envio_id,
      preso.canal === CANAIS_LEMBRETE.WHATSAPP
        ? MOTIVO_LEMBRETE.ERRO_WHATSAPP
        : MOTIVO_LEMBRETE.ERRO_SMTP,
    );

    relatorio.falhas += 1;
  }

  const frontendUrl = config?.FRONTEND_URL ?? process.env.FRONTEND_URL ?? '';
  const contexto = /** @type {ContextoDoEnvio} */ ({
    tenant,
    config,
    enviar,
    enviarWhatsapp,
    frontendUrl,
    emailResposta: null,
    enderecoDeEntrada: null,
    agora,
  });

  relatorio.falhas += await conferirEntregasDeWhatsapp(contexto);

  const elegiveis = await buscarElegiveisParaEnvio(tenant.tenantId, agora);

  if (elegiveis.length === 0) {
    return relatorio;
  }

  // Sem o SMTP ou o link de descadastro, o e-mail não sai. É configuração do servidor, não do
  // tenant: não reserva (o lembrete sai quando o ambiente for corrigido) nem avisa cada tarefa
  // no sino. O WhatsApp não depende disso.
  const emailPronto =
    linksConfigurados() && Boolean(frontendUrl) && (enviar !== enviarEmail || smtpConfigurado(config));
  let paradosPorEmail = 0;

  contexto.emailResposta = (await buscarConfigLembretes(tenant.tenantId))?.email_resposta ?? null;
  contexto.enderecoDeEntrada = await enderecoSeRecebe(tenant, config);

  // Por tarefa (e data), a regra da vez é a de menor antecedência entre as abertas, de qualquer
  // canal (decisão do dono, 19/12 e 21/12): os elegíveis vêm nessa ordem, e ela é a primeira do
  // grupo. As outras só viram superadas depois que a da vez reservou; se a da vez não reservou
  // (outro processo, regra editada), elas esperam a próxima rodada, que já as vê como
  // `ja_superada` se a da vez tiver registro.
  /** @type {Set<string>} */
  const vistas = new Set();
  /** @type {Set<string>} */
  const comVezReservada = new Set();

  for (const item of elegiveis) {
    const tarefa = chaveDaTarefa(item);
    const daVez = !item.ja_superada && !vistas.has(tarefa);

    vistas.add(tarefa);

    if (!daVez && !item.ja_superada && !comVezReservada.has(tarefa)) {
      continue;
    }

    if (daVez && item.canal === CANAIS_LEMBRETE.EMAIL && !emailPronto) {
      paradosPorEmail += 1;
      continue;
    }

    const reserva = await reservarEnvioLembrete(tenant.tenantId, {
      atividadeId: item.atividade_id,
      leadId: item.lead_id,
      regraId: item.regra_id,
      canal: item.canal,
      antecedenciaMinutos: item.antecedencia_minutos,
      agendadaPara: item.agendada_para,
      agora,
    });

    // Outro processo já reservou, ou a tarefa/regra/contato mudou desde a leitura do lote.
    if (!reserva) {
      continue;
    }

    if (!daVez) {
      await atualizarEnvioLembrete(tenant.tenantId, reserva.id, {
        estado: ESTADO_ENVIO_LEMBRETE.IGNORADO,
        motivo: MOTIVO_LEMBRETE.SUPERADA,
      });

      relatorio.ignorados += 1;
      continue;
    }

    comVezReservada.add(tarefa);

    const desfecho =
      item.canal === CANAIS_LEMBRETE.WHATSAPP
        ? await enviarLembreteDeWhatsapp(contexto, item, reserva)
        : await enviarLembreteDeEmail(contexto, item, reserva);

    relatorio[desfecho] += 1;
  }

  if (paradosPorEmail > 0) {
    console.warn(
      `[lembretes] tenant ${tenant.tenantId}: ${paradosPorEmail} lembrete(s) de e-mail parados sem SMTP, EMAIL_TOKEN_KEY ou FRONTEND_URL`,
    );
  }

  return relatorio;
}

/**
 * Job periódico do worker do CRM: percorre os tenants ativos do CRM com
 * try/catch por tenant. Sem SMTP configurado (quando usando o remetente real),
 * os lembretes de e-mail não consomem nada (ficam para quando o ambiente for corrigido); o
 * WhatsApp segue.
 *
 * @param {{
 *   config: Parameters<typeof enviarEmail>[0],
 *   enviar?: typeof enviarEmail,
 *   enviarWhatsapp?: typeof enviarTemplateDeLembrete,
 *   agora?: Date,
 *   tenantIds?: string[],
 * }} opcoes  `tenantIds`: filtra para um conjunto específico nos testes
 */
export async function processarLembretes({
  config,
  enviar = enviarEmail,
  enviarWhatsapp = enviarTemplateDeLembrete,
  agora = new Date(),
  tenantIds,
}) {
  const relatorio = { tenants: 0, enviados: 0, falhas: 0, ignorados: 0, erros: [] };

  const todos = await listarTenantsAtivosDoModulo(MODULO_CRM);
  const tenants = tenantIds ? todos.filter((item) => tenantIds.includes(item.tenantId)) : todos;

  relatorio.tenants = tenants.length;

  for (const tenant of tenants) {
    try {
      const parcial = await processarLembretesNoTenant(tenant, {
        config,
        enviar,
        enviarWhatsapp,
        agora,
      });

      relatorio.enviados += parcial.enviados;
      relatorio.falhas += parcial.falhas;
      relatorio.ignorados += parcial.ignorados;
    } catch (erro) {
      relatorio.erros.push({
        tenantId: tenant.tenantId,
        erro: erro instanceof Error ? erro.message : String(erro),
      });
    }
  }

  return relatorio;
}
