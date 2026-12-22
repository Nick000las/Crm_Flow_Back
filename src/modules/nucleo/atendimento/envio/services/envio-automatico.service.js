/**
 * @file Envio de template por automação (S2-F01, C15 v1): o que o módulo `automacoes` chama pela
 * API pública do atendimento. Sai só TEMPLATE aprovado pela Meta (a única saída fora da janela de
 * 24 h), pela conversa da pessoa no canal do template, com o preparo do C10 (aprovação, canal,
 * variáveis, T4 de marketing) e o envio do C9 (fila, janela, adaptador, auditoria), como
 * `automacao`. Texto livre nunca sai por aqui. As travas da automação (opt-out de qualquer
 * categoria, limite por pessoa, laço) ficam no módulo `automacoes`.
 */
import { featureAtiva } from '#core/tenant/feature-flags.js';
import { moduloAtivo } from '#core/tenant/module-access.js';
import {
  ATENDIMENTO_FEATURES,
  MODULO_ATENDIMENTO,
  TIPOS_DE_ENVIO,
} from '#modules/nucleo/atendimento/constants.js';
import { janelaEstaAberta } from '#modules/nucleo/atendimento/envio/janela.js';
import { janelaDaConversaGravada } from '#modules/nucleo/atendimento/envio/services/janela.service.js';
import {
  MOTIVO_NUMERO_PAUSADO,
  TIPOS_DE_ENVIO_AUTOMATICO,
} from '#modules/nucleo/atendimento/qualidade/constants.js';
import { envioAutomaticoPausado } from '#modules/nucleo/atendimento/qualidade/services/qualidade.service.js';
import { CATEGORIAS_ACEITAS } from '#modules/nucleo/atendimento/templates/constants.js';
import {
  listarTemplatesAprovados,
  prepararEnvioDeTemplate,
} from '#modules/nucleo/atendimento/templates/templates.publico.js';

import {
  buscarConversaDaPessoaNoCanal,
  pessoaTemContatoBloqueado,
} from '../adapters/envio-automatico.repository.js';
import { ESTADOS_DO_ENVIO } from '../constants.js';
import { enviarMensagem } from './envio.service.js';

/** Por que a mensagem automática não saiu (código estável, gravado pela automação). */
export const MOTIVOS_DO_ENVIO_AUTOMATICO = Object.freeze({
  MODULO_DESLIGADO: 'modulo_desligado',
  TEMPLATE_NAO_APROVADO: 'template_nao_aprovado',
  SEM_CONVERSA: 'sem_conversa',
  ENVIO_FALHOU: 'envio_falhou',
  /** S3-D04: o número está com qualidade baixa ou muitos erros; nada fica represado. */
  NUMERO_PAUSADO: MOTIVO_NUMERO_PAUSADO,
});

/** Atendimento contratado e WhatsApp ligado. @param {string} tenantId */
async function envioLigado(tenantId) {
  const [modulo, whatsapp] = await Promise.all([
    moduloAtivo(tenantId, MODULO_ATENDIMENTO),
    featureAtiva(tenantId, ATENDIMENTO_FEATURES.CANAL_WHATSAPP),
  ]);

  return modulo && whatsapp;
}

/**
 * Os templates que uma automação pode mandar: aprovados e de categoria aceita, de qualquer canal
 * do tenant. Atendimento desligado: nenhum.
 *
 * @param {string} tenantId
 * @returns {Promise<{ id: string, canalId: string, nome: string, idioma: string, categoria: string, corpo: string }[]>}
 */
export async function listarTemplatesParaAutomacao(tenantId) {
  if (!(await envioLigado(tenantId))) {
    return [];
  }

  const templates = await listarTemplatesAprovados(tenantId, {});

  return templates
    .filter((template) => CATEGORIAS_ACEITAS.includes(template.categoria))
    .map(({ id, canalId, nome, idioma, categoria, corpo }) => ({
      id,
      canalId,
      nome,
      idioma,
      categoria,
      corpo,
    }));
}

/**
 * A pessoa tem contato bloqueado pela equipe (S2-G08)? A automação consulta antes de agir, para
 * não criar nem mandar nada para quem a equipe bloqueou (a equipe à mão segue).
 *
 * @param {string} tenantId
 * @param {string} pessoaId
 * @returns {Promise<boolean>}
 */
export function pessoaComContatoBloqueado(tenantId, pessoaId) {
  return pessoaTemContatoBloqueado(tenantId, pessoaId);
}

/**
 * O que impede o envio automático deste template para qualquer pessoa (atendimento desligado,
 * template não aprovado ou número pausado), ou o template que pode sair.
 *
 * @param {string} tenantId
 * @param {string} templateId
 */
async function prontidaoDoTemplate(tenantId, templateId) {
  if (!(await envioLigado(tenantId))) {
    return { motivo: MOTIVOS_DO_ENVIO_AUTOMATICO.MODULO_DESLIGADO, template: null };
  }

  const template = (await listarTemplatesParaAutomacao(tenantId)).find(
    (item) => item.id === templateId,
  );

  if (!template) {
    return { motivo: MOTIVOS_DO_ENVIO_AUTOMATICO.TEMPLATE_NAO_APROVADO, template: null };
  }

  const pausado = await envioAutomaticoPausado(tenantId, {
    canalId: template.canalId,
    tipo: TIPOS_DE_ENVIO_AUTOMATICO.AUTOMACAO,
  });

  return { motivo: pausado ? MOTIVOS_DO_ENVIO_AUTOMATICO.NUMERO_PAUSADO : null, template };
}

/**
 * S3-D03: a automação consulta antes de reservar uma execução, para um impedimento passageiro não
 * gastar a vez de ninguém.
 *
 * @param {string} tenantId
 * @param {string} templateId
 * @returns {Promise<string | null>}  o motivo, ou `null` se pode sair
 */
export async function impedimentoDoTemplateAutomatico(tenantId, templateId) {
  return (await prontidaoDoTemplate(tenantId, templateId)).motivo;
}

/**
 * Manda um template aprovado para a pessoa, pela conversa dela no canal do template. Recusa de
 * regra do preparo (marketing para opt-out, variável sem valor, canal...) sobe como `AppError`
 * (4xx, com `details.motivo`); o resto do que impede o envio volta como `{ enviado: false, motivo }`.
 *
 * @param {{ tenantId: string, usuarioId: string, papel: string, origem: string }} ator  quem
 *   responde pela automação (o DONO que a configurou ou aprovou)
 * @param {{ pessoaId: string, templateId: string }} pedido
 * @param {{ agora?: Date }} [opcoes]
 * @returns {Promise<{ enviado: boolean, motivo: string | null, conversaId: string | null,
 *   mensagemId: string | null, janelaAberta: boolean | null }>}
 */
export async function enviarTemplateAutomatico(ator, { pessoaId, templateId }, opcoes = {}) {
  const { tenantId } = ator;
  const naoSaiu = (motivo, extra = {}) => ({
    enviado: false,
    motivo,
    conversaId: null,
    mensagemId: null,
    janelaAberta: null,
    ...extra,
  });

  const { motivo, template } = await prontidaoDoTemplate(tenantId, templateId);

  if (motivo || !template) {
    return naoSaiu(motivo);
  }

  const conversa = await buscarConversaDaPessoaNoCanal(tenantId, {
    pessoaId,
    canalId: template.canalId,
  });

  if (!conversa) {
    return naoSaiu(MOTIVOS_DO_ENVIO_AUTOMATICO.SEM_CONVERSA);
  }

  const janelaAberta = janelaEstaAberta(
    janelaDaConversaGravada(conversa.janelaExpiraEm),
    opcoes.agora ?? new Date(),
  );
  const { mensagem, textoRenderizado } = await prepararEnvioDeTemplate(ator, {
    templateId,
    conversaId: conversa.id,
    pessoaId,
  });
  const resultado = await enviarMensagem({
    tenantId,
    conversaId: conversa.id,
    mensagem,
    textoRenderizado,
    tipoEnvio: TIPOS_DE_ENVIO.AUTOMACAO,
    usuarioId: null,
  });
  const saiu =
    !(/** @type {any} */ (resultado).foraDaFila) &&
    resultado.envioEstado !== ESTADOS_DO_ENVIO.FALHOU;

  return {
    enviado: saiu,
    motivo: saiu ? null : MOTIVOS_DO_ENVIO_AUTOMATICO.ENVIO_FALHOU,
    conversaId: conversa.id,
    mensagemId: resultado.mensagemId ?? null,
    janelaAberta,
  };
}
