/**
 * @file Os campos do CRM liberados ao Assistente (CFG-05), lidos pela API pública, e o recorte
 * do que o dono marcou para o bot coletar. Usado pelo contexto do C11 e pela configuração.
 * @layer service
 */
import { AppError } from '#core/errors/app-error.js';
import { obterApiPublica } from '#core/registry/modules.js';
import { featureAtiva } from '#core/tenant/feature-flags.js';
import { buscarUsuarioBot } from '#core/tenant/usuario-bot.js';
import { ROLES } from '#shared/constants/index.js';

import { DEPENDENCIAS_DO_CRM } from '../constants.js';
import { MOTIVOS_SEM_CAMPOS } from './constants.js';

/**
 * @typedef {{ chave: string, rotulo: string, tipo: string, sensivel: boolean,
 *   opcoes: string[] | null }} CampoLiberado
 * @typedef {{ chave: string, obrigatorio: boolean }} CampoConfigurado
 * @typedef {{ chave: string, rotulo: string, tipo: string, obrigatorio: boolean,
 *   opcoes: string[] | null }} CampoDoContexto
 * @typedef {{ motivo: string | null, podeGravar: boolean, campos: CampoLiberado[] }} CamposDoCrm
 */

/** @param {string} motivo @returns {CamposDoCrm} */
const semCampos = (motivo) => ({ motivo, podeGravar: false, campos: [] });

/** A API do CRM, se o módulo está registrado e publica a leitura (C3). */
function apiDoCrm() {
  try {
    const api = obterApiPublica(DEPENDENCIAS_DO_CRM.MODULO);

    return typeof api?.listarCamposColetaveis === 'function' ? api : null;
  } catch {
    return null;
  }
}

/**
 * O que o Assistente pode gravar hoje (a regra é do CRM). `motivo` diz por que não há o que
 * listar: CRM indisponível ou Assistente desligado. Erro de infraestrutura sobe.
 *
 * @param {string} tenantId
 * @returns {Promise<CamposDoCrm>}
 */
export async function lerCamposLiberadosAoBot(tenantId) {
  const api = apiDoCrm();

  if (!api) {
    return semCampos(MOTIVOS_SEM_CAMPOS.CRM_INDISPONIVEL);
  }

  const usuarioId = (await featureAtiva(tenantId, DEPENDENCIAS_DO_CRM.FEATURE_ASSISTENTE))
    ? await buscarUsuarioBot(tenantId)
    : null;

  if (!usuarioId) {
    return semCampos(MOTIVOS_SEM_CAMPOS.ASSISTENTE_DESLIGADO);
  }

  try {
    const { campos, podeGravar } = /** @type {Omit<CamposDoCrm, 'motivo'>} */ (
      await api.listarCamposColetaveis({
        tenantId,
        usuarioId,
        papel: ROLES.BOT,
        origem: 'bot',
      })
    );

    return { motivo: null, podeGravar, campos };
  } catch (erro) {
    // Esperado (CRM não contratado): sem campos. O resto é falha e sobe.
    if (erro instanceof AppError) {
      return semCampos(MOTIVOS_SEM_CAMPOS.CRM_INDISPONIVEL);
    }

    throw erro;
  }
}

/**
 * O que o bot coleta agora: o marcado pelo dono **e** ainda liberado no CRM, na ordem do CRM.
 * Sem a ação de editar pessoas, a gravação seria recusada: o bot não pede nada. Nunca lança
 * (CRM fora: lista vazia). Nada marcado: nem consulta o CRM.
 *
 * @param {string} tenantId
 * @param {CampoConfigurado[]} configurados
 * @returns {Promise<CampoDoContexto[]>}
 */
export async function camposQueOBotColeta(tenantId, configurados) {
  if (configurados.length === 0) {
    return [];
  }

  try {
    const { campos, podeGravar } = await lerCamposLiberadosAoBot(tenantId);

    if (!podeGravar) {
      return [];
    }

    const marcado = new Map(configurados.map((campo) => [campo.chave, campo.obrigatorio]));

    return campos
      .filter((campo) => marcado.has(campo.chave))
      .map(({ chave, rotulo, tipo, opcoes }) => ({
        chave,
        rotulo,
        tipo,
        obrigatorio: Boolean(marcado.get(chave)),
        opcoes,
      }));
  } catch {
    console.warn(`[atendimento] contexto sem os campos a coletar (tenant ${tenantId})`);

    return [];
  }
}
