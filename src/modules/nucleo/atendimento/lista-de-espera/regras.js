/**
 * @file Regras puras dos avisos da lista de espera (S3-B02): a configuração lida do banco, o texto
 * do aviso e a mensagem de template. Sem banco, sem rede e sem relógio próprio.
 */
import { dataParaOCliente, mensagemDeTemplate, primeiroNome } from '../lembretes/regras.js';
import { CONFIGURACAO_PADRAO } from './constants.js';

const TAMANHO_DO_NOME = 120;

/**
 * @typedef {{ nome: string, idioma: string, variaveis: string[] }} TemplateDoAviso
 *
 * @typedef {object} ConfiguracaoDaListaDeEspera
 * @property {boolean} avisosAtivos
 * @property {number} lote
 * @property {number} janelaRespostaMinutos
 * @property {number} validadeDias
 * @property {TemplateDoAviso | null} template
 * @property {string | null} configuradoPorId
 *
 * @typedef {object} ContextoDoAviso
 * @property {string | null} nome
 * @property {string | null} servico
 * @property {string | null} profissional
 * @property {string} data  `AAAA-MM-DD`
 * @property {string} hora  `HH:MM`
 */

/**
 * A linha do banco como configuração; sem linha, o padrão.
 *
 * @param {any} linha
 * @returns {ConfiguracaoDaListaDeEspera}
 */
export function paraAConfiguracao(linha) {
  if (!linha) {
    return { ...CONFIGURACAO_PADRAO, configuradoPorId: null };
  }

  const template = linha.template;

  return {
    avisosAtivos: linha.avisos_ativos,
    lote: Number(linha.lote),
    janelaRespostaMinutos: linha.janela_resposta_minutos,
    validadeDias: linha.validade_dias,
    template:
      template && typeof template.nome === 'string'
        ? {
            nome: template.nome,
            idioma: template.idioma ?? 'pt_BR',
            variaveis: Array.isArray(template.variaveis) ? template.variaveis : [],
          }
        : null,
    configuradoPorId: linha.configurado_por_id ?? null,
  };
}

/** Nome de cadastro numa linha só, curto. @param {string | null | undefined} texto */
const umaLinha = (texto) =>
  String(texto ?? '')
    .replace(/[\n\r\t]+/gu, ' ')
    .replace(/\s{2,}/gu, ' ')
    .trim()
    .slice(0, TAMANHO_DO_NOME);

/**
 * O aviso em texto livre (dentro da janela de 24 h). Nunca promete o horário: só avisa e pede
 * resposta.
 *
 * @param {ContextoDoAviso} contexto
 */
export function textoDoAviso(contexto) {
  const nome = primeiroNome(contexto.nome);
  const servico = contexto.servico ? umaLinha(contexto.servico) : 'atendimento';
  const profissional = contexto.profissional ? ` com ${umaLinha(contexto.profissional)}` : '';

  return (
    `${nome ? `Olá, ${nome}!` : 'Olá!'} Abriu um horário na agenda: ${servico}${profissional}, ` +
    `${dataParaOCliente(contexto.data)} às ${contexto.hora}. Você estava na nossa lista de espera. ` +
    'Se quiser esse horário, responda por aqui. Ele só fica reservado depois da nossa confirmação.'
  );
}

/**
 * A mensagem de template (fora da janela de 24 h), com as variáveis na ordem do dono.
 *
 * @param {TemplateDoAviso} template
 * @param {ContextoDoAviso} contexto
 */
export function mensagemDoAviso(template, contexto) {
  return mensagemDeTemplate({
    template: { ...template, comBotoes: false },
    contexto,
  });
}
