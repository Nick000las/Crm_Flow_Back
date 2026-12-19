/**
 * @file Template pronto para enviar (S1-F03, C10): lista os aprovados e monta a mensagem do C9 com
 * as variáveis preenchidas pelo CRM. Não envia e não grava nada.
 */
import { AppError, erroNaoEncontrado } from '#core/errors/app-error.js';
import { TIPOS_DE_SAIDA } from '#modules/nucleo/atendimento/canais/constants.js';
import { buscarConversaParaEnvio } from '#modules/nucleo/atendimento/envio/adapters/envio.repository.js';
import {
  MENSAGENS_DO_MARKETING,
  MOTIVO_CRM_INDISPONIVEL,
  MOTIVO_SEM_PESSOA,
} from '#modules/nucleo/atendimento/envio/constants.js';
import { podeVerConversa } from '#modules/nucleo/atendimento/inbox/visibilidade.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';
import { uuidSchema } from '#shared/validators/index.js';

import { buscarTemplate, listarTemplates } from '../adapters/templates.repository.js';
import {
  BOTAO_NA_META,
  CATEGORIAS_ACEITAS,
  CATEGORIAS_DO_TEMPLATE,
  ESTADOS_DO_TEMPLATE,
  MOTIVOS_DO_PREPARO,
  TIPOS_DE_BOTAO,
} from '../constants.js';
import { posicoesDasVariaveis } from '../validacao.js';
import { limparTexto, valorEmTexto } from '../variaveis.js';
import { apiDoCrm, atorBotDoTenant, listarCamposDoTemplate } from './campos.service.js';

/**
 * @typedef {import('../adapters/templates.repository.js').TemplateDoCanal} TemplateDoCanal
 * @typedef {{ tenantId: string, usuarioId: string, papel: string, origem?: string }} Ator
 */

export const SUFIXO_DE_URL_DINAMICA = '{{1}}';

const SITUACAO_ANONIMIZADA = 'anonimizada';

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
 * Templates aprovados do canal, no formato do C10 (com o texto, para a prévia, e o `subType` de
 * cada botão).
 *
 * @param {string} tenantId
 * @param {{ canalId: string, categoria?: string }} filtros
 */
export async function listarTemplatesAprovados(tenantId, { canalId, categoria }) {
  const templates = await listarTemplates(tenantId, {
    canalId,
    estado: ESTADOS_DO_TEMPLATE.APROVADO,
  });

  return templates
    .filter((template) => !categoria || template.categoria === categoria)
    .map((template) => ({
      id: template.id,
      canalId: template.canalId,
      nome: template.nome,
      idioma: template.idioma,
      categoria: template.categoria,
      status: template.estado,
      motivoRejeicao: template.motivoRejeicao,
      cabecalho: template.cabecalho,
      corpo: template.corpo,
      rodape: template.rodape,
      variaveis: template.variaveis.map(({ posicao, campo }) => ({
        posicao,
        campo: campo ?? null,
      })),
      botoes: template.botoes.map((botao, indice) => ({
        ...botao,
        indice,
        subType: BOTAO_NA_META[botao.tipo]?.subType ?? null,
      })),
      atualizadoEm: template.atualizadoEm.toISOString(),
    }));
}

/**
 * A conversa do envio: do tenant, visível a quem envia (pessoa) e no canal do template.
 *
 * @param {Ator} ator
 * @param {string} conversaId
 * @param {TemplateDoCanal} template
 * @param {boolean} ehBot
 */
async function conversaDoEnvio(ator, conversaId, template, ehBot) {
  const conversa = uuidSchema.safeParse(conversaId).success
    ? await buscarConversaParaEnvio(ator.tenantId, conversaId)
    : null;
  const leitor = { usuarioId: ator.usuarioId, papel: ator.papel };

  if (!conversa || (!ehBot && !podeVerConversa(leitor, conversa))) {
    throw erroNaoEncontrado('Conversa não encontrada');
  }

  if (conversa.canalId !== template.canalId) {
    throw recusa(MOTIVOS_DO_PREPARO.CANAL_DIFERENTE, 'O template é de outro canal.');
  }

  return conversa;
}

/**
 * T4 (C7): marketing só para quem pode receber; na dúvida, não sai. O envio confere de novo.
 *
 * @param {string} tenantId
 * @param {string | null} pessoaId
 */
async function conferirMarketing(tenantId, pessoaId) {
  /** @param {string} motivo */
  const recusar = (motivo) =>
    new AppError({
      statusCode: HTTP_STATUS.UNPROCESSABLE_ENTITY,
      code: ERROR_CODES.MARKETING_RECUSADO,
      message: MENSAGENS_DO_MARKETING.RECUSADO,
      details: { motivo },
    });

  if (!pessoaId) {
    throw recusar(MOTIVO_SEM_PESSOA);
  }

  const api = apiDoCrm();

  if (typeof api?.podeReceberMarketing !== 'function') {
    throw recusar(MOTIVO_CRM_INDISPONIVEL);
  }

  const { permitido, motivo } = await api.podeReceberMarketing(tenantId, pessoaId);

  if (!permitido) {
    throw recusar(motivo ?? MOTIVO_CRM_INDISPONIVEL);
  }
}

/**
 * Valores das variáveis ligadas a campo, lidos SEMPRE com o ator BOT. Sem pessoa, sem bot, pessoa
 * anonimizada ou recusa do CRM (403, 404): sem valor.
 *
 * @param {string} tenantId
 * @param {string | null} pessoaId
 * @param {TemplateDoCanal['variaveis']} variaveis
 * @returns {Promise<Map<number, string>>} posição → texto
 */
async function valoresDoCrm(tenantId, pessoaId, variaveis) {
  const ligadas = variaveis.filter((variavel) => variavel.campo);
  const valores = new Map();
  const api = apiDoCrm();

  if (!pessoaId || ligadas.length === 0 || typeof api?.lerContextoPessoa !== 'function') {
    return valores;
  }

  const ator = await atorBotDoTenant(tenantId);

  if (!ator) {
    return valores;
  }

  const campos = new Map((await listarCamposDoTemplate(tenantId)).map((c) => [c.chave, c]));
  let contexto;

  try {
    contexto = await api.lerContextoPessoa(ator, pessoaId, {
      campos: ligadas.map((variavel) => variavel.campo),
    });
  } catch (erro) {
    const semAcesso = [HTTP_STATUS.FORBIDDEN, HTTP_STATUS.NOT_FOUND];

    if (erro instanceof AppError && semAcesso.includes(erro.statusCode)) {
      return valores;
    }

    throw erro;
  }

  if (contexto.situacao === SITUACAO_ANONIMIZADA) {
    return valores;
  }

  for (const { posicao, campo } of ligadas) {
    const texto = valorEmTexto(campos.get(campo), contexto.campos[campo]);

    if (texto) {
      valores.set(posicao, texto);
    }
  }

  return valores;
}

/**
 * Parâmetros dos botões, com o `subType` de cada um (C9). Resposta rápida devolve o próprio texto
 * como `payload`; link dinâmico precisa do final da URL; telefone e link fixo não levam nada.
 *
 * @param {TemplateDoCanal['botoes']} botoes
 * @param {Record<string, string>} informados  índice → final da URL (só pessoa)
 */
function botoesDoEnvio(botoes, informados) {
  const faltando = [];
  const parametros = botoes.flatMap((botao, indice) => {
    const base = { indice, subType: BOTAO_NA_META[botao.tipo]?.subType };

    if (botao.tipo === TIPOS_DE_BOTAO.RESPOSTA_RAPIDA) {
      return [{ ...base, valor: botao.texto }];
    }

    if (botao.tipo !== TIPOS_DE_BOTAO.URL || !botao.url?.endsWith(SUFIXO_DE_URL_DINAMICA)) {
      return [];
    }

    const valor = limparTexto(informados[indice]);

    if (!valor) {
      faltando.push(indice);
    }

    return [{ ...base, valor }];
  });

  if (faltando.length > 0) {
    throw recusa(MOTIVOS_DO_PREPARO.BOTAO_SEM_VALOR, 'Informe o final do link do botão.', {
      botoes: faltando,
    });
  }

  return parametros;
}

/**
 * O texto final, para gravar na conversa e mostrar na prévia.
 *
 * @param {TemplateDoCanal} template
 * @param {Map<number, string>} valores
 */
function textoRenderizado({ cabecalho, corpo, rodape }, valores) {
  const preenchido = corpo.replace(/\{\{(\d+)\}\}/g, (_, n) => valores.get(Number(n)) ?? '');

  return [cabecalho, preenchido, rodape].filter(Boolean).join('\n\n');
}

/**
 * Monta a mensagem para o envio do C9. `valoresManuais` (posição → texto) e `valoresDosBotoes`
 * valem só para pessoa: com o BOT são ignorados, e variável sem valor impede o envio. O valor do CRM,
 * quando existe, vale mais que o manual. `valoresDoSistema` (posição → texto) é o contrário: só o
 * BOT (o sistema, como o lembrete de tarefa do M6.3) os passa, e valem mais que o campo do CRM.
 * A `categoria` vai sempre na mensagem (o envio recusa marketing por ela).
 *
 * @param {Ator} ator
 * @param {{ templateId: string, conversaId: string, pessoaId?: string | null,
 *   valoresManuais?: Record<string, string>, valoresDosBotoes?: Record<string, string>,
 *   valoresDoSistema?: Record<string, string> }} pedido
 */
export async function prepararEnvioDeTemplate(ator, pedido) {
  const {
    templateId,
    conversaId,
    pessoaId,
    valoresManuais = {},
    valoresDosBotoes = {},
    valoresDoSistema = {},
  } = pedido;
  const { tenantId } = ator;
  const ehBot = ator.papel === ROLES.BOT;
  const template = uuidSchema.safeParse(templateId).success
    ? await buscarTemplate(tenantId, templateId)
    : null;

  if (!template) {
    throw erroNaoEncontrado('Template não encontrado');
  }

  if (template.estado !== ESTADOS_DO_TEMPLATE.APROVADO) {
    throw recusa(
      MOTIVOS_DO_PREPARO.NAO_APROVADO,
      'Só template aprovado pela Meta pode ser enviado.',
    );
  }

  if (!CATEGORIAS_ACEITAS.includes(template.categoria)) {
    throw recusa(
      MOTIVOS_DO_PREPARO.CATEGORIA_NAO_SUPORTADA,
      'A categoria deste template não é aceita no envio.',
    );
  }

  const conversa = await conversaDoEnvio(ator, conversaId, template, ehBot);

  // A pessoa é a da conversa: dado de outra pessoa nunca entra na mensagem.
  if (pessoaId && pessoaId !== conversa.pessoaId) {
    throw recusa(MOTIVOS_DO_PREPARO.PESSOA_DIFERENTE, 'A pessoa não é a desta conversa.');
  }

  if (template.categoria === CATEGORIAS_DO_TEMPLATE.MARKETING) {
    await conferirMarketing(tenantId, conversa.pessoaId);
  }

  const posicoes = [...new Set(posicoesDasVariaveis(template.corpo))].toSorted((a, b) => a - b);
  const valores = await valoresDoCrm(tenantId, conversa.pessoaId, template.variaveis);

  for (const [posicao, texto] of ehBot ? Object.entries(valoresDoSistema) : []) {
    const limpo = limparTexto(texto);

    if (limpo) {
      valores.set(Number(posicao), limpo);
    }
  }

  for (const posicao of posicoes) {
    const manual = ehBot ? '' : limparTexto(valoresManuais[posicao]);

    if (!valores.has(posicao) && manual) {
      valores.set(posicao, manual);
    }
  }

  const semValor = posicoes.filter((posicao) => !valores.has(posicao));

  if (semValor.length > 0) {
    throw recusa(MOTIVOS_DO_PREPARO.SEM_VALOR, 'Há variável sem valor para esta pessoa.', {
      posicoes: semValor,
    });
  }

  const botoes = botoesDoEnvio(template.botoes, ehBot ? {} : valoresDosBotoes);

  return {
    mensagem: {
      tipo: TIPOS_DE_SAIDA.TEMPLATE,
      nome: template.nome,
      idioma: template.idioma,
      categoria: template.categoria,
      componentes: {
        ...(posicoes.length > 0 ? { corpo: posicoes.map((posicao) => valores.get(posicao)) } : {}),
        ...(botoes.length > 0 ? { botoes } : {}),
      },
    },
    categoria: template.categoria,
    textoRenderizado: textoRenderizado(template, valores),
  };
}
