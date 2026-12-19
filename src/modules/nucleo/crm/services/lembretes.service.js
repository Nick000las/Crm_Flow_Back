/**
 * @file SERVICE: lembretes de tarefas do CRM por e-mail (M6.2) — configuração do e-mail para
 * respostas, CRUD de regras por tipo de tarefa, histórico de envios, descadastro por link
 * assinado e job periódico idempotente por `(regra, tarefa, data)`.
 */
import { PROPOSITO_LINK } from '#core/email/constants.js';
import { assinarLink, lerLink, linkDoFront, linksConfigurados } from '#core/email/links.js';
import { enviarEmail, smtpConfigurado } from '#core/email/smtp.js';
import { erroDeValidacao, erroNaoEncontrado } from '#core/errors/app-error.js';
import { criarNotificacoes } from '#core/notificacoes/notificacoes.js';
import { listarTenantsAtivosDoModulo } from '#core/tenant/module-access.js';

import {
  atualizarEnvioLembrete,
  atualizarRegraLembrete,
  buscarConfigLembretes,
  buscarElegiveisParaEnvio,
  buscarRegraLembretePorId,
  criarRegraLembrete,
  excluirRegraLembrete,
  listarEnviosDaAtividade,
  listarRegrasLembretes,
  recuperarEnviosPresos,
  registrarOptOutEmailPublico,
  reservarEnvioLembrete,
  salvarConfigLembretes,
} from '../adapters/crm-lembretes.repository.js';
import { listarDonosAtivosDoTenant } from '../adapters/usuarios.repository.js';
import {
  CANAIS_LEMBRETE,
  ESTADO_ENVIO_LEMBRETE,
  LEMBRETES,
  MODULO_CRM,
  MOTIVO_LEMBRETE,
  NOTIFICACAO_LEMBRETE,
  OPCOES_ANTECEDENCIA_LEMBRETE,
  OPCOES_CANAL_LEMBRETE,
  PADRAO_UUID,
  TIPOS_LISTA,
  VARIAVEIS_LEMBRETE,
} from '../constants.js';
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
export async function obterConfiguracoesDeLembretes(tenantId) {
  const [config, regras] = await Promise.all([
    buscarConfigLembretes(tenantId),
    listarRegrasLembretes(tenantId),
  ]);

  return {
    emailResposta: config?.email_resposta ?? null,
    regras: regras.map(formatarRegra),
    opcoes: {
      canais: OPCOES_CANAL_LEMBRETE,
      antecedencias: OPCOES_ANTECEDENCIA_LEMBRETE,
      variaveis: VARIAVEIS_LEMBRETE,
    },
  };
}

/**
 * @param {string} tenantId
 * @param {{ emailResposta: string | null }} input
 */
export async function salvarEmailRespostaDeLembretes(tenantId, { emailResposta }) {
  const salva = await salvarConfigLembretes(tenantId, { emailResposta });

  return { emailResposta: salva.email_resposta };
}

/**
 * @param {string} tenantId
 * @param {{
 *   tipoAtividade: string, canal: string, antecedenciaMinutos: number,
 *   assunto: string, texto: string, ativo: boolean,
 * }} input
 */
export async function criarRegraDeLembrete(tenantId, input) {
  await validarTipoDeAtividade(tenantId, input.tipoAtividade);

  if (input.ativo && input.canal === CANAIS_LEMBRETE.EMAIL) {
    await exigirEmailRespostaConfigurado(tenantId);
  }

  const { regra, limiteAtingido } = await criarRegraLembrete(tenantId, input);

  if (limiteAtingido) {
    throw erroDeValidacao(
      'tipoAtividade',
      `Cada tipo de tarefa aceita no máximo ${LEMBRETES.MAX_REGRAS_POR_TIPO} regras de lembrete`,
    );
  }

  return formatarRegra(/** @type {RegraLembreteLinha} */ (regra));
}

/**
 * @param {string} tenantId
 * @param {string} regraId
 * @param {{
 *   tipoAtividade?: string, antecedenciaMinutos?: number,
 *   assunto?: string, texto?: string, ativo?: boolean,
 * }} input
 */
export async function atualizarRegraDeLembrete(tenantId, regraId, input) {
  const atual = await buscarRegraLembretePorId(tenantId, regraId);

  if (!atual) {
    throw erroNaoEncontrado('Regra de lembrete não encontrada');
  }

  if (input.tipoAtividade !== undefined) {
    await validarTipoDeAtividade(tenantId, input.tipoAtividade, atual.tipo_atividade);
  }

  // Só ativar exige o e-mail para respostas; editar a regra já ativa não (sem ele, o envio
  // falha com esse motivo, como decidido).
  const vaiAtivar = input.ativo === true && !atual.ativo;

  if (vaiAtivar && atual.canal === CANAIS_LEMBRETE.EMAIL) {
    await exigirEmailRespostaConfigurado(tenantId);
  }

  const { regra, limiteAtingido } = await atualizarRegraLembrete(tenantId, regraId, input);

  if (limiteAtingido) {
    throw erroDeValidacao(
      'tipoAtividade',
      `Cada tipo de tarefa aceita no máximo ${LEMBRETES.MAX_REGRAS_POR_TIPO} regras de lembrete`,
    );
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
  };

  return descricoes[motivo] ?? 'Não foi possível enviar o lembrete por e-mail.';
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

/** Remove quebras de linha de cabeçalhos de e-mail (`Subject`, `From`). @param {string} texto */
const sanitizarCabecalho = (texto) => texto.replace(/[\r\n]+/g, ' ').trim();

/**
 * Registra o resultado no banco sem derrubar o lote nem confundir falha de
 * banco com falha SMTP.
 *
 * @param {() => Promise<unknown>} registrar
 * @param {string} envioId
 */
async function registrarSemDerrubar(registrar, envioId) {
  try {
    await registrar();
  } catch (erro) {
    console.error(
      `[lembretes] não gravou o resultado do envio ${envioId}:`,
      /** @type {Error} */ (erro).message,
    );
  }
}

/** @param {ElegivelLembreteLinha} item */
const chaveDaTarefa = (item) => `${item.atividade_id}:${new Date(item.agendada_para).getTime()}`;

/**
 * Processa os lembretes elegíveis de um tenant.
 *
 * @param {{ tenantId: string, nome: string, fusoHorario: string }} tenant
 * @param {{
 *   config: Parameters<typeof enviarEmail>[0] & { FRONTEND_URL?: string },
 *   enviar?: typeof enviarEmail,
 *   agora?: Date,
 * }} opcoes
 * @returns {Promise<{ enviados: number, falhas: number, ignorados: number }>}
 */
export async function processarLembretesNoTenant(
  tenant,
  { config, enviar = enviarEmail, agora = new Date() },
) {
  const relatorio = { enviados: 0, falhas: 0, ignorados: 0 };
  const limitePreso = new Date(agora.getTime() - LEMBRETES.RESERVA_PRESO_MS);
  const presos = await recuperarEnviosPresos(
    tenant.tenantId,
    limitePreso,
    MOTIVO_LEMBRETE.ERRO_SMTP,
    'Envio interrompido antes da confirmação',
  );

  for (const preso of presos) {
    await notificarFalhaDeLembrete(
      tenant.tenantId,
      preso,
      preso.envio_id,
      MOTIVO_LEMBRETE.ERRO_SMTP,
    );

    relatorio.falhas += 1;
  }

  const elegiveis = await buscarElegiveisParaEnvio(tenant.tenantId, agora);

  if (elegiveis.length === 0) {
    return relatorio;
  }

  const frontendUrl = config?.FRONTEND_URL ?? process.env.FRONTEND_URL ?? '';

  // Sem o link de descadastro, nada sai. É configuração do servidor, não do tenant: não
  // reserva (o lembrete sai quando o ambiente for corrigido) nem avisa cada tarefa no sino.
  if (!linksConfigurados() || !frontendUrl) {
    console.warn(
      `[lembretes] tenant ${tenant.tenantId}: ${elegiveis.length} lembrete(s) parados sem EMAIL_TOKEN_KEY ou FRONTEND_URL`,
    );

    return relatorio;
  }

  const configLembretes = await buscarConfigLembretes(tenant.tenantId);
  const emailResposta = configLembretes?.email_resposta ?? null;
  // Por tarefa (e data), a regra da vez é a de menor antecedência entre as abertas
  // (decisão do dono, 19/12): os elegíveis vêm nessa ordem, e ela é a primeira do grupo.
  // As outras só viram superadas depois que a da vez reservou; se a da vez não reservou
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

    const emailAtual = reserva.lead_email;
    const optOutAtual = reserva.email_opt_out_at;

    if (optOutAtual) {
      await atualizarEnvioLembrete(tenant.tenantId, reserva.id, {
        estado: ESTADO_ENVIO_LEMBRETE.IGNORADO,
        motivo: MOTIVO_LEMBRETE.OPT_OUT_EMAIL,
      });

      relatorio.ignorados += 1;
      continue;
    }

    if (!emailAtual) {
      await atualizarEnvioLembrete(tenant.tenantId, reserva.id, {
        estado: ESTADO_ENVIO_LEMBRETE.FALHOU,
        motivo: MOTIVO_LEMBRETE.SEM_EMAIL,
        erro: 'Contato sem e-mail cadastrado',
      });

      await notificarFalhaDeLembrete(tenant.tenantId, item, reserva.id, MOTIVO_LEMBRETE.SEM_EMAIL);
      relatorio.falhas += 1;
      continue;
    }

    if (!emailResposta) {
      await atualizarEnvioLembrete(tenant.tenantId, reserva.id, {
        estado: ESTADO_ENVIO_LEMBRETE.FALHOU,
        motivo: MOTIVO_LEMBRETE.SEM_EMAIL_RESPOSTA,
        erro: 'E-mail para respostas não configurado',
      });

      await notificarFalhaDeLembrete(
        tenant.tenantId,
        item,
        reserva.id,
        MOTIVO_LEMBRETE.SEM_EMAIL_RESPOSTA,
      );

      relatorio.falhas += 1;
      continue;
    }

    const { data, hora } = formatarDataEHoraNoFuso(item.agendada_para, tenant.fusoHorario);
    const variaveis = {
      nome: item.lead_primeiro_nome || item.lead_nome,
      data,
      hora,
      empresaTenant: tenant.nome,
    };
    // O texto da regra agora (da reserva), não o do lote: o DONO pode ter editado.
    const assunto = sanitizarCabecalho(
      renderizarTextoLembrete(/** @type {string} */ (reserva.assunto), variaveis),
    );
    const corpo = renderizarTextoLembrete(/** @type {string} */ (reserva.texto), variaveis);
    const remetenteNome = sanitizarCabecalho(tenant.nome);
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
    let erroDoEnvio = null;

    try {
      await enviar(config, {
        para: emailAtual,
        assunto,
        texto,
        html,
        remetenteNome,
        replyTo: emailResposta,
        cabecalhos,
      });
    } catch (erro) {
      erroDoEnvio = erro;
    }

    if (!erroDoEnvio) {
      // O e-mail já saiu: falha ao gravar no banco não conta como erro SMTP.
      await registrarSemDerrubar(
        () =>
          atualizarEnvioLembrete(tenant.tenantId, reserva.id, {
            estado: ESTADO_ENVIO_LEMBRETE.ENVIADO,
            enviadoEm: agora,
          }),
        reserva.id,
      );

      relatorio.enviados += 1;
      continue;
    }

    await registrarSemDerrubar(
      () =>
        atualizarEnvioLembrete(tenant.tenantId, reserva.id, {
          estado: ESTADO_ENVIO_LEMBRETE.FALHOU,
          motivo: MOTIVO_LEMBRETE.ERRO_SMTP,
          erro: textoDoErro(erroDoEnvio),
        }),
      reserva.id,
    );

    await notificarFalhaDeLembrete(tenant.tenantId, item, reserva.id, MOTIVO_LEMBRETE.ERRO_SMTP);
    relatorio.falhas += 1;
  }

  return relatorio;
}

/**
 * Job periódico do worker do CRM: percorre os tenants ativos do CRM com
 * try/catch por tenant. Sem SMTP configurado (quando usando o remetente real),
 * não consome nada — igual à fila de e-mails da plataforma.
 *
 * @param {{
 *   config: Parameters<typeof enviarEmail>[0],
 *   enviar?: typeof enviarEmail,
 *   agora?: Date,
 *   tenantIds?: string[],
 * }} opcoes  `tenantIds`: filtra para um conjunto específico nos testes
 */
export async function processarLembretes({
  config,
  enviar = enviarEmail,
  agora = new Date(),
  tenantIds,
}) {
  const relatorio = { tenants: 0, enviados: 0, falhas: 0, ignorados: 0, erros: [] };

  if (enviar === enviarEmail && !smtpConfigurado(config)) {
    return relatorio;
  }

  const todos = await listarTenantsAtivosDoModulo(MODULO_CRM);
  const tenants = tenantIds ? todos.filter((item) => tenantIds.includes(item.tenantId)) : todos;

  relatorio.tenants = tenants.length;

  for (const tenant of tenants) {
    try {
      const parcial = await processarLembretesNoTenant(tenant, { config, enviar, agora });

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
