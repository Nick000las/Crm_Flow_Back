/**
 * @file Regras puras dos lembretes da agenda (S2-B06 e S2-B07): o horário do envio dentro do
 * expediente (nunca de madrugada), os textos, a mensagem de template com variáveis tipadas, o id
 * do botão, a espera da nova tentativa e a anamnese que vale para a reserva. Sem banco, sem rede e
 * sem relógio próprio (o `agora` vem de fora).
 */
import { haHumanoDisponivel } from '../conhecimento/horario.js';
import {
  ANTECEDENCIAS_DO_LEMBRETE,
  BOTOES_DO_LEMBRETE,
  HORARIO_PADRAO_DE_ENVIO,
  HORAS_DA_ANTECEDENCIA,
  LIMITES_DOS_LEMBRETES as L,
  PREFIXO_DO_BOTAO,
  SITUACOES_DA_ANAMNESE,
  TIPOS_DE_LEMBRETE,
  VARIAVEIS_DO_TEMPLATE as V,
} from './constants.js';

const MS_POR_MINUTO = 60_000;
const MS_POR_HORA = 3_600_000;
const DOIS = 2;
const DIAS_NA_SEMANA = 7;
const TAMANHO_DA_VARIAVEL = 200;
const TODOS_OS_DIAS = Array.from({ length: DIAS_NA_SEMANA }, (_, dia) => dia);

/**
 * @typedef {import('../conhecimento/horario.js').HorarioDeAtendimento} HorarioDeAtendimento
 *
 * @typedef {{ nome: string, idioma: string, variaveis: string[], comBotoes: boolean }} TemplateDoTenant
 *
 * @typedef {object} ConfiguracaoDosLembretes
 * @property {string} lembrete  `24h` | `2h` | `desligado`
 * @property {boolean} confirmacaoAtiva
 * @property {{ confirmacao: TemplateDoTenant | null, lembrete: TemplateDoTenant | null, anamnese: TemplateDoTenant | null }} templates
 * @property {{ formularioId: string, antecedenciaHoras: number } | null} anamnesePadrao
 * @property {string | null} configuradoPorId
 *
 * @typedef {object} ContextoDaMensagem
 * @property {string | null} nome  nome da pessoa (só o primeiro vai ao texto)
 * @property {string | null} servico
 * @property {string | null} profissional
 * @property {string} data  `AAAA-MM-DD`
 * @property {string} hora  `HH:MM`
 * @property {string} [link]
 * @property {string | null} [endereco]  da unidade
 * @property {string | null} [linkDoMapa]
 * @property {string | null} [instrucoesDePreparo]  do serviço
 */

/** A configuração de quem nunca configurou. A confirmação do tenant novo vem ligada pelo banco. */
export function configuracaoPadrao() {
  return {
    lembrete: ANTECEDENCIAS_DO_LEMBRETE.DESLIGADO,
    confirmacaoAtiva: false,
    templates: { confirmacao: null, lembrete: null, anamnese: null },
    anamnesePadrao: null,
    configuradoPorId: null,
  };
}

/**
 * Horas do lembrete da reserva, ou `null` se o dono desligou.
 *
 * @param {{ lembrete: string }} configuracao
 * @returns {number | null}
 */
export function horasDoLembrete(configuracao) {
  return (
    HORAS_DA_ANTECEDENCIA[
      /** @type {keyof typeof HORAS_DA_ANTECEDENCIA} */ (configuracao.lembrete)
    ] ?? null
  );
}

/**
 * Os lembretes que o dono ligou: `[tipo, horas antes]`, o mais distante primeiro. Com as duas
 * antecedências, cada uma é um tipo (e, portanto, uma trava de idempotência) próprio.
 *
 * @param {{ lembrete: string }} configuracao
 * @returns {[string, number][]}
 */
export function lembretesDaConfiguracao(configuracao) {
  const horas = horasDoLembrete(configuracao);

  if (horas === null) {
    return [];
  }

  return configuracao.lembrete === ANTECEDENCIAS_DO_LEMBRETE.AS_DUAS
    ? [
        [TIPOS_DE_LEMBRETE.LEMBRETE, horas],
        [TIPOS_DE_LEMBRETE.LEMBRETE_2H, L.HORAS_DO_SEGUNDO_LEMBRETE],
      ]
    : [[TIPOS_DE_LEMBRETE.LEMBRETE, horas]];
}

/** `lembrete` é uma das opções? @param {unknown} valor */
export const antecedenciaValida = (valor) =>
  Object.values(ANTECEDENCIAS_DO_LEMBRETE).includes(/** @type {any} */ (valor));

/**
 * O horário em que o envio é permitido: o de atendimento do tenant (S1-G05) e, sem ele, o padrão
 * (08:00 às 20:00 todos os dias), no fuso do negócio. Nunca de madrugada.
 *
 * @param {HorarioDeAtendimento | null | undefined} horario
 * @param {string} fuso
 * @returns {HorarioDeAtendimento}
 */
export function horarioDeEnvio(horario, fuso) {
  if (horario && horario.semana.some((dia) => dia.intervalos.length > 0)) {
    return horario;
  }

  return {
    fuso,
    semana: TODOS_OS_DIAS.map((dia) => ({ dia, intervalos: [{ ...HORARIO_PADRAO_DE_ENVIO }] })),
    feriados: [],
  };
}

/**
 * O primeiro instante em que o lembrete pode sair. O ideal é `inicio - antecedência`. Se cair fora
 * do horário de envio, vale o próximo minuto aberto depois dele, desde que falte pelo menos a
 * margem para a reserva; senão, o último minuto aberto antes dele (a véspera, no fim do expediente).
 * `null` se não achar (horário sem nenhum intervalo útil).
 *
 * @param {{ inicio: Date, horas: number, horario: HorarioDeAtendimento }} pedido
 * @returns {Date | null}
 */
export function momentoDoEnvio({ inicio, horas, horario }) {
  const ideal = new Date(inicio.getTime() - horas * MS_POR_HORA);
  const passo = L.PASSO_DA_BUSCA_MIN * MS_POR_MINUTO;
  const aberto = (/** @type {number} */ ms) => haHumanoDisponivel(horario, new Date(ms)).disponivel;

  if (aberto(ideal.getTime())) {
    return ideal;
  }

  const limite = inicio.getTime() - L.MARGEM_ANTES_DA_RESERVA_MIN * MS_POR_MINUTO;

  for (let ms = ideal.getTime() + passo; ms <= limite; ms += passo) {
    if (aberto(ms)) {
      return new Date(ms);
    }
  }

  const piso = ideal.getTime() - L.RECUO_MAXIMO_H * MS_POR_HORA;

  for (let ms = ideal.getTime() - passo; ms >= piso; ms -= passo) {
    if (aberto(ms)) {
      return new Date(ms);
    }
  }

  return null;
}

/**
 * Já é hora? Depois do momento do envio e antes de a reserva começar.
 *
 * @param {{ momento: Date | null, inicio: Date, agora: Date }} pedido
 */
export function estaNaHora({ momento, inicio, agora }) {
  return momento !== null && agora >= momento && agora < inicio;
}

/**
 * Espera antes da tentativa seguinte, depois da `n`-ésima falha: 2 min, 4, 8...
 *
 * @param {number} tentativas  já feitas (1 ou mais)
 * @param {Date} agora
 */
export function proximaTentativa(tentativas, agora) {
  const espera = L.ESPERA_BASE_MS * DOIS ** Math.max(0, tentativas - 1);

  return new Date(agora.getTime() + espera);
}

// ---------------------------------------------------------------------------
// Textos
// ---------------------------------------------------------------------------

const MARCAS = /[\n\r\t]+/gu;

/** Texto de variável: sem quebra de linha nem tabulação (regra da Meta) e curto. @param {string} t */
const umaLinha = (t) =>
  t
    .replace(MARCAS, ' ')
    .replace(/\s{2,}/gu, ' ')
    .trim()
    .slice(0, TAMANHO_DA_VARIAVEL);

/** @param {string | null | undefined} nome */
export function primeiroNome(nome) {
  const [primeiro] = String(nome ?? '')
    .trim()
    .split(/\s+/u);

  return primeiro ? umaLinha(primeiro) : '';
}

/**
 * Data para o cliente: `qua, 04/03/2026`.
 *
 * @param {string} data  `AAAA-MM-DD`
 */
export function dataParaOCliente(data) {
  const [ano, mes, dia] = data.split('-').map(Number);
  const semana = new Intl.DateTimeFormat('pt-BR', { weekday: 'short', timeZone: 'UTC' })
    .format(new Date(Date.UTC(ano, mes - 1, dia)))
    .replace('.', '');
  const doisDigitos = (/** @type {number} */ n) => String(n).padStart(DOIS, '0');

  return `${semana}, ${doisDigitos(dia)}/${doisDigitos(mes)}/${ano}`;
}

/** @param {ContextoDaMensagem} contexto */
function saudacao(contexto) {
  const nome = primeiroNome(contexto.nome);

  return nome ? `Olá, ${nome}!` : 'Olá!';
}

/** O que foi marcado, para o texto: "Consulta com Dra. Ana, qua, 04/03/2026 às 14:00". @param {ContextoDaMensagem} contexto */
function oQueFoiMarcado(contexto) {
  const servico = contexto.servico ? umaLinha(contexto.servico) : 'atendimento';
  const profissional = contexto.profissional ? ` com ${umaLinha(contexto.profissional)}` : '';

  return `${servico}${profissional}, ${dataParaOCliente(contexto.data)} às ${contexto.hora}`;
}

const CONTROLES = /[^\P{Cc}\n]/gu;
/** Marcas do WhatsApp: asterisco, til, crase, sublinhado fora de palavra e citação na linha. */
const FORMATACAO = /[*~`]|(?<![\p{L}\p{N}])_+|_+(?![\p{L}\p{N}])|^[ \t]*>+[ \t]*/gmu;
const RETICENCIAS = '…';
const SEPARADOR = '\n\n';

/** Texto escrito pelo dono, sem formatação do WhatsApp. @param {string | null | undefined} texto */
export function textoSemFormatacao(texto) {
  return String(texto ?? '')
    .replace(/\r\n?/gu, '\n')
    .replace(/\t/gu, ' ')
    .replace(CONTROLES, '')
    .replace(FORMATACAO, '')
    .replace(/\n{3,}/gu, SEPARADOR)
    .trim();
}

/**
 * Acrescenta endereço, mapa e preparo ao texto livre, sem passar do limite do canal: endereço e
 * link entram inteiros ou não entram; o preparo é o que se corta. Só para texto dentro da janela:
 * template aprovado não muda.
 *
 * @param {string} texto
 * @param {ContextoDaMensagem} contexto
 * @param {number} limite  de caracteres da mensagem
 */
export function comOsDadosDoLocal(texto, contexto, limite) {
  const endereco = textoSemFormatacao(contexto.endereco).replace(/\s+/gu, ' ');
  const blocos = [
    endereco && `Endereço: ${endereco}`,
    contexto.linkDoMapa && `Mapa: ${contexto.linkDoMapa}`,
  ];
  let completo = texto;

  for (const bloco of blocos) {
    if (bloco && completo.length + SEPARADOR.length + bloco.length <= limite) {
      completo += `${SEPARADOR}${bloco}`;
    }
  }

  const preparo = textoSemFormatacao(contexto.instrucoesDePreparo);
  const titulo = `${SEPARADOR}Preparo: `;
  const sobra = limite - completo.length - titulo.length;

  if (!preparo || sobra <= RETICENCIAS.length) {
    return completo;
  }

  const cabe =
    preparo.length <= sobra
      ? preparo
      : `${preparo.slice(0, sobra - RETICENCIAS.length).trimEnd()}${RETICENCIAS}`;

  return `${completo}${titulo}${cabe}`;
}

/** Confirmação da reserva (texto livre, dentro da janela de 24 h). @param {ContextoDaMensagem} contexto */
export function textoDaConfirmacao(contexto) {
  return (
    `${saudacao(contexto)} Seu agendamento está confirmado: ${oQueFoiMarcado(contexto)}. ` +
    'Se precisar remarcar ou cancelar, é só responder por aqui.'
  );
}

/** Lembrete (corpo da mensagem com botões). @param {ContextoDaMensagem} contexto */
export function textoDoLembrete(contexto) {
  return (
    `${saudacao(contexto)} Lembrete do seu agendamento: ${oQueFoiMarcado(contexto)}. ` +
    'Você confirma a sua presença?'
  );
}

/** O segundo lembrete de quem já confirmou a presença: só avisa. @param {ContextoDaMensagem} contexto */
export function textoDoLembreteJaConfirmado(contexto) {
  return (
    `${saudacao(contexto)} Passando para lembrar do seu agendamento: ${oQueFoiMarcado(contexto)}. ` +
    'Se precisar remarcar, é só responder por aqui.'
  );
}

/**
 * Convite da anamnese. Só o link pessoal: nenhuma resposta nem dado de saúde na mensagem.
 *
 * @param {ContextoDaMensagem & { link: string, nomeDoFormulario?: string | null, validoAte?: string | null }} contexto
 */
export function textoDaAnamnese(contexto) {
  const formulario = contexto.nomeDoFormulario ? ` ${umaLinha(contexto.nomeDoFormulario)}` : '';
  const validade = contexto.validoAte ? `, válido até ${contexto.validoAte}` : '';

  return (
    `${saudacao(contexto)} Antes do seu agendamento (${oQueFoiMarcado(contexto)}), ` +
    `preencha o formulário${formulario} pelo seu link pessoal${validade}: ${contexto.link}`
  );
}

// ---------------------------------------------------------------------------
// Template com variáveis tipadas
// ---------------------------------------------------------------------------

/** O valor de cada tipo de variável, nunca vazio (a Meta recusa parâmetro em branco). */
const VALOR_DA_VARIAVEL = Object.freeze({
  [V.NOME]: (/** @type {ContextoDaMensagem} */ c) => primeiroNome(c.nome) || 'cliente',
  [V.DATA]: (c) => dataParaOCliente(c.data),
  [V.HORA]: (c) => c.hora,
  [V.SERVICO]: (c) => (c.servico ? umaLinha(c.servico) : 'atendimento'),
  [V.PROFISSIONAL]: (c) => (c.profissional ? umaLinha(c.profissional) : 'nossa equipe'),
  [V.LINK]: (c) => c.link ?? '',
});

/**
 * Valores do corpo do template, na ordem das variáveis que o dono configurou.
 *
 * @param {string[]} variaveis
 * @param {ContextoDaMensagem} contexto
 * @returns {string[]}
 */
export function valoresDoTemplate(variaveis, contexto) {
  return variaveis.map((tipo) => {
    const valor = VALOR_DA_VARIAVEL[tipo]?.(contexto) ?? '';

    if (!valor) {
      throw new Error(`variavel_sem_valor:${tipo}`);
    }

    return valor;
  });
}

/**
 * Id do botão: `lemb:<lembreteId>:<acao>`.
 *
 * @param {string} lembreteId
 * @param {{ acao: string }} botao
 */
export const idDoBotao = (lembreteId, botao) => `${PREFIXO_DO_BOTAO}${lembreteId}:${botao.acao}`;

const ID_DO_BOTAO = /^lemb:([0-9a-f-]{36}):(confirmar|remarcar)$/iu;

/**
 * Lê o id de um botão. `null` se não é de lembrete.
 *
 * @param {unknown} id
 * @returns {{ lembreteId: string, acao: 'confirmar' | 'remarcar' } | null}
 */
export function lerIdDoBotao(id) {
  const [, lembreteId, acao] = ID_DO_BOTAO.exec(typeof id === 'string' ? id : '') ?? [];

  return lembreteId ? { lembreteId, acao: /** @type {'confirmar' | 'remarcar'} */ (acao) } : null;
}

/**
 * Mensagem de template (C9) do tipo de lembrete: corpo na ordem das variáveis e, no lembrete, os
 * dois botões de resposta rápida com o id que volta pelo webhook.
 *
 * @param {{
 *   template: TemplateDoTenant,
 *   contexto: ContextoDaMensagem,
 *   lembreteId?: string,
 *   comBotoes?: boolean,
 * }} pedido
 */
export function mensagemDeTemplate({ template, contexto, lembreteId, comBotoes = false }) {
  const componentes = { corpo: valoresDoTemplate(template.variaveis, contexto) };

  if (comBotoes && template.comBotoes && lembreteId) {
    componentes.botoes = [BOTOES_DO_LEMBRETE.CONFIRMAR, BOTOES_DO_LEMBRETE.REMARCAR].map(
      (botao) => ({
        indice: botao.indice,
        valor: idDoBotao(lembreteId, botao),
        subType: 'quick_reply',
      }),
    );
  }

  return { tipo: 'template', nome: template.nome, idioma: template.idioma, componentes };
}

/**
 * Mensagem com os dois botões (dentro da janela de 24 h).
 *
 * @param {{ texto: string, lembreteId: string }} pedido
 */
export function mensagemComBotoes({ texto, lembreteId }) {
  return {
    tipo: 'botoes',
    texto,
    botoes: [BOTOES_DO_LEMBRETE.CONFIRMAR, BOTOES_DO_LEMBRETE.REMARCAR].map((botao) => ({
      id: idDoBotao(lembreteId, botao),
      titulo: botao.titulo,
    })),
  };
}

// ---------------------------------------------------------------------------
// Anamnese
// ---------------------------------------------------------------------------

/**
 * A anamnese que vale para o serviço da reserva: a do serviço (se ativa) vence a do tenant; o
 * serviço com a anamnese desligada não envia, mesmo com padrão no tenant.
 *
 * @param {{ anamnesePadrao: { formularioId: string, antecedenciaHoras: number } | null }} configuracao
 * @param {{ servicoId: string, formularioId: string, antecedenciaHoras: number, ativo: boolean }[]} porServico
 * @param {string | null} servicoId
 * @returns {{ formularioId: string, antecedenciaHoras: number } | null}
 */
export function anamneseDaReserva(configuracao, porServico, servicoId) {
  const doServico = servicoId ? porServico.find((item) => item.servicoId === servicoId) : undefined;

  if (doServico) {
    return doServico.ativo
      ? { formularioId: doServico.formularioId, antecedenciaHoras: doServico.antecedenciaHoras }
      : null;
  }

  return configuracao.anamnesePadrao;
}

/**
 * O que a ficha e a reserva mostram: pendente (configurada e ainda não saiu), enviada ou
 * preenchida. `null` quando a reserva não tem anamnese configurada.
 *
 * @param {{ configurada: boolean, enviadoEm: unknown, preenchida: boolean }} dados
 * @returns {'pendente' | 'enviada' | 'preenchida' | null}
 */
export function situacaoDaAnamnese({ configurada, enviadoEm, preenchida }) {
  if (preenchida) {
    return SITUACOES_DA_ANAMNESE.PREENCHIDA;
  }

  if (enviadoEm) {
    return SITUACOES_DA_ANAMNESE.ENVIADA;
  }

  return configurada ? SITUACOES_DA_ANAMNESE.PENDENTE : null;
}
