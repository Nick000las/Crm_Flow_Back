/**
 * @file Lembrete de tarefa por WhatsApp (M6.3): o CRM pede, o atendimento abre o contato e a
 * conversa de saída da pessoa (ou reaproveita os que existem) e envia o template aprovado pelo
 * mesmo caminho do C9. A resposta da pessoa cai na conversa aberta e segue o fluxo normal.
 */
import { AppError } from '#core/errors/app-error.js';
import { TIPOS_DE_ENVIO } from '#modules/nucleo/atendimento/constants.js';
import { buscarTemplate, listarTemplates } from '#modules/nucleo/atendimento/templates/adapters/templates.repository.js';
import {
  CATEGORIAS_ACEITAS,
  ESTADOS_DO_TEMPLATE,
  MOTIVOS_DO_PREPARO,
  TIPOS_DE_BOTAO,
} from '#modules/nucleo/atendimento/templates/constants.js';
import {
  prepararEnvioDeTemplate,
  SUFIXO_DE_URL_DINAMICA,
} from '#modules/nucleo/atendimento/templates/services/preparo.service.js';
import { posicoesDasVariaveis } from '#modules/nucleo/atendimento/templates/validacao.js';
import { limparTexto } from '#modules/nucleo/atendimento/templates/variaveis.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import {
  abrirConversaDeSaida,
  lerEstadoDasMensagens,
  listarCanaisAtivos,
} from '../adapters/lembrete-contato.repository.js';
import { MOTIVOS_DO_LEMBRETE } from '../constants.js';
import { enviarMensagem } from './envio.service.js';

const MIN_DIGITOS = 10;  
const MAX_DIGITOS = 15;  
const DIGITOS_NACIONAIS = [MIN_DIGITOS, MIN_DIGITOS + 1];
const DDI_BRASIL = '55';

/**
 * @param {string} motivo
 * @param {string} message
 * @param {Record<string, unknown>} [extras]
 */
const recusa = (motivo, message, extras = {}) =>
  new AppError({
    statusCode: HTTP_STATUS.CONFLICT,
    code: ERROR_CODES.RESOURCE_CONFLICT,
    message,
    details: { motivo, ...extras },
  });

/**
 * O `wa_id` (só dígitos, com DDI) do telefone do CRM. Sem DDI e com 10 ou 11 dígitos: Brasil.
 *
 * @param {string | null | undefined} telefone
 * @returns {string | null}
 */
function waIdDoTelefone(telefone) {
  const texto = String(telefone ?? '').trim();
  const digitos = texto.replaceAll(/\D/g, '');
  // Com `+` o número já traz o DDI (inclusive o estrangeiro); sem ele, 10 ou 11 dígitos (zero de
  // tronco descartado) são do Brasil.
  const nacional = texto.startsWith('+') ? digitos : digitos.replace(/^0+/, '');
  const completo =
    !texto.startsWith('+') && DIGITOS_NACIONAIS.includes(nacional.length)
      ? `${DDI_BRASIL}${nacional}`
      : nacional;

  return completo.length >= MIN_DIGITOS && completo.length <= MAX_DIGITOS ? completo : null;
}

/** @param {{ estado: string, categoria: string } | null} template */
const templateServe = (template) =>
  Boolean(
    template &&
      template.estado === ESTADOS_DO_TEMPLATE.APROVADO &&
      CATEGORIAS_ACEITAS.includes(template.categoria) &&
      // O link dinâmico pede um valor que o sistema não tem: o envio falharia sempre.
      !template.botoes?.some(
        ({ tipo, url }) => tipo === TIPOS_DE_BOTAO.URL && url?.endsWith(SUFIXO_DE_URL_DINAMICA),
      ),
  );

/**
 * Os templates que servem ao lembrete: aprovados, de categoria aceita, em canal ativo.
 *
 * @param {string} tenantId
 */
export async function listarTemplatesParaLembrete(tenantId) {
  const [templates, canais] = await Promise.all([
    listarTemplates(tenantId, { estado: ESTADOS_DO_TEMPLATE.APROVADO }),
    listarCanaisAtivos(tenantId),
  ]);

  return templates
    .filter((template) => templateServe(template) && canais.has(template.canalId))
    .map((template) => ({
      id: template.id,
      canalId: template.canalId,
      nome: template.nome,
      categoria: template.categoria,
      corpo: template.corpo,
      posicoes: [...new Set(posicoesDasVariaveis(template.corpo))].toSorted((a, b) => a - b),
      posicoesComCampo: template.variaveis
        .filter(({ campo }) => campo)
        .map(({ posicao }) => posicao)
        .toSorted((a, b) => a - b),
    }));
}

/**
 * Envia o template do lembrete à pessoa. Nada é aberto antes de a recusa possível sem a conversa
 * (telefone, template, canal, valor do sistema faltando) ser conferida. Recusa: `AppError` com
 * `details.motivo` (`MOTIVOS_DO_LEMBRETE`, `MOTIVOS_DO_PREPARO` ou o do envio).
 *
 * @param {string} tenantId
 * @param {{ pessoaId: string, telefone: string | null, templateId: string,
 *   valores: Record<string, string> }} pedido  `valores`: posição → texto, vale mais que o CRM
 * @returns {Promise<{ conversaId: string, mensagemId: string, conversaAberta: boolean }>}
 */
export async function enviarTemplateDeLembrete(tenantId, pedido) {
  const { pessoaId, telefone, templateId, valores } = pedido;
  const waId = waIdDoTelefone(telefone);

  if (!waId) {
    throw recusa(MOTIVOS_DO_LEMBRETE.TELEFONE_INVALIDO, 'O telefone da pessoa não é válido.');
  }

  // Só a ausência do template é recusa; erro de banco sobe e o job trata como falha comum.
  const template = await buscarTemplate(tenantId, templateId).catch((erro) => {
    if (erro instanceof AppError && erro.statusCode === HTTP_STATUS.NOT_FOUND) {
      return null;
    }

    throw erro;
  });

  if (!template || !templateServe(template)) {
    throw recusa(MOTIVOS_DO_LEMBRETE.TEMPLATE_INDISPONIVEL, 'O template não está disponível.');
  }

  if (!(await listarCanaisAtivos(tenantId)).has(template.canalId)) {
    throw recusa(MOTIVOS_DO_LEMBRETE.CANAL_INDISPONIVEL, 'O canal do template não está ativo.');
  }

  const comCampo = new Set(template.variaveis.filter(({ campo }) => campo).map((v) => v.posicao));
  const semValor = [...new Set(posicoesDasVariaveis(template.corpo))]
    .filter((posicao) => !limparTexto(valores[posicao]) && !comCampo.has(posicao))
    .toSorted((a, b) => a - b);

  if (semValor.length > 0) {
    throw recusa(MOTIVOS_DO_PREPARO.SEM_VALOR, 'Há variável sem valor.', { posicoes: semValor });
  }

  const conversa = await abrirConversaDeSaida(tenantId, {
    canalId: template.canalId,
    pessoaId,
    waId,
  });

  if (conversa.conflito) {
    throw recusa(
      MOTIVOS_DO_LEMBRETE.CONTATO_DE_OUTRA_PESSOA,
      'O número já é de outra pessoa neste canal.',
    );
  }

  const { mensagem, textoRenderizado } = await prepararEnvioDeTemplate(
    { tenantId, usuarioId: '', papel: ROLES.BOT },
    { templateId, conversaId: conversa.conversaId, pessoaId, valoresDoSistema: valores },
  );

  const { mensagemId } = await enviarMensagem({
    tenantId,
    conversaId: conversa.conversaId,
    mensagem,
    textoRenderizado,
    tipoEnvio: TIPOS_DE_ENVIO.AUTOMACAO,
    usuarioId: null,
  });

  return { conversaId: conversa.conversaId, mensagemId, conversaAberta: conversa.aberta };
}

/**
 * O estado de envio de cada mensagem (`pendente`, `enviando`, `enviado` ou `falhou`; a falha que
 * a Meta informa depois conta como `falhou`).
 *
 * @param {string} tenantId
 * @param {string[]} ids
 */
export function estadoDasMensagens(tenantId, ids) {
  return ids.length > 0 ? lerEstadoDasMensagens(tenantId, ids) : Promise.resolve([]);
}
