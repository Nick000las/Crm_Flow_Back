/**
 * @file Funções puras do orquestrador (S1-C01): monta as mensagens que vão ao modelo (base do
 * negócio, pessoa, catálogo e histórico) e valida a decisão estruturada que ele devolve.
 */
import { z } from 'zod';

import {
  DECISOES_DO_BOT,
  LIMITES_DA_RODADA,
  MARCADOR_SEM_TEXTO,
  PAPEIS_DA_IA,
} from './constants.js';
import { ORIENTACAO_DE_ENTRADA } from './entrada-do-cliente.js';
import { linhasDasPoliticas } from './politicas/prompt.js';
import { blocoDasRegras } from './regras/regras-de-resposta.js';

/**
 * As regras de resposta finas (tom, recusa, promessas, anti-loop: S1-C07, C08, C11) entram
 * aqui depois, sem mudar o formato da decisão. Nada deste arquivo vai para log.
 *
 * @typedef {import('../conhecimento/contexto.service.js').ContextoDoNegocio} ContextoDoNegocio
 * @typedef {{ direcao: 'entrada' | 'saida', tipo?: string | null, texto: string | null }} MensagemDoHistorico
 * @typedef {{ campos: Record<string, unknown>, situacao?: string | null } | null} PessoaDaRodada
 * @typedef {{ nome: string, descricao: string | null,
 *   preco: { centavos: number, aPartirDe: boolean } | null }} ItemDoCatalogoDaRodada
 * @typedef {{ decisao: string, resposta: string | null, motivoDoModelo?: string }} DecisaoValidada
 */

const CENTAVOS_POR_REAL = 100;
const CASAS_DO_PRECO = 2;

const TONS = Object.freeze({
  formal: 'formal e cordial',
  neutro: 'cordial e direto',
  descontraido: 'leve e descontraído, sem perder o respeito',
});

const FORMATO_DA_RESPOSTA = [
  'Responda SOMENTE com um objeto JSON, sem texto fora dele, no formato:',
  '{"decisao": "responder" | "perguntar" | "transbordar", "resposta": "texto para o cliente"}',
  '- "responder": você tem a informação na base acima; "resposta" é a mensagem ao cliente.',
  '- "perguntar": a mensagem é ambígua ou falta um dado; "resposta" é uma pergunta curta.',
  '- "transbordar": o cliente pediu uma pessoa, o assunto não está na base, há risco ou',
  '  reclamação; "resposta" pode ser vazia.',
  'Nunca invente preço, prazo, desconto ou promessa que não esteja na base.',
].join('\n');

/** Corta texto longo sem quebrar o resto do prompt. @param {string} texto */
const cortar = (texto) =>
  texto.length > LIMITES_DA_RODADA.CARACTERES_POR_MENSAGEM
    ? `${texto.slice(0, LIMITES_DA_RODADA.CARACTERES_POR_MENSAGEM)}…`
    : texto;

/** @param {{ centavos: number, aPartirDe: boolean } | null} preco */
function precoLegivel(preco) {
  if (!preco) {
    return 'sob consulta';
  }

  const reais = (preco.centavos / CENTAVOS_POR_REAL).toFixed(CASAS_DO_PRECO).replace('.', ',');

  return preco.aPartirDe ? `a partir de R$ ${reais}` : `R$ ${reais}`;
}

/**
 * @param {ContextoDoNegocio} contexto
 * @param {{ disponivel: boolean, proximaAbertura: string | null }} humano
 */
function blocoDoNegocio(contexto, humano) {
  const { persona, empresa, instrucoes, faq, dadosFixos } = contexto;
  const linhas = [
    `Você é ${persona.nomeAssistente}, assistente virtual de atendimento${empresa.nome ? ` da empresa ${empresa.nome}` : ''} pelo WhatsApp.`,
    `Tom: ${TONS[persona.tom] ?? TONS.neutro}. ${persona.usarEmoji ? 'Pode usar emoji com moderação.' : 'Não use emoji.'}`,
    'Respostas curtas, em português do Brasil, uma mensagem por vez.',
  ];

  if (instrucoes) {
    linhas.push('', 'Instruções do dono do negócio:', instrucoes);
  }

  if (dadosFixos.length > 0) {
    linhas.push('', 'Dados do negócio:', ...dadosFixos.map((d) => `- ${d.rotulo}: ${d.valor}`));
  }

  if (faq.length > 0) {
    linhas.push(
      '',
      'Perguntas frequentes:',
      ...faq.map((item) => `P: ${item.pergunta}\nR: ${item.resposta}`),
    );
  }

  linhas.push(
    '',
    humano.disponivel
      ? 'Há atendente humano disponível agora.'
      : `Não há atendente humano agora${humano.proximaAbertura ? `; a equipe volta em ${humano.proximaAbertura}` : ''}.`,
  );

  return linhas;
}

/** @param {PessoaDaRodada} pessoa */
function blocoDaPessoa(pessoa) {
  if (!pessoa) {
    return [];
  }

  const campos = Object.entries(pessoa.campos ?? {}).filter(
    ([, valor]) => valor !== null && valor !== undefined && valor !== '',
  );

  if (campos.length === 0) {
    return [];
  }

  return [
    '',
    'Dados do cliente no CRM (use só para personalizar, nunca repita dado sensível):',
    ...campos.map(([chave, valor]) => `- ${chave}: ${cortar(String(valor))}`),
  ];
}

/** @param {ItemDoCatalogoDaRodada[]} catalogo */
function blocoDoCatalogo(catalogo) {
  if (catalogo.length === 0) {
    return [];
  }

  return [
    '',
    'Produtos e serviços (o que não está aqui não tem preço prometido):',
    ...catalogo.map(
      (item) =>
        `- ${item.nome} (${precoLegivel(item.preco)})${item.descricao ? `: ${item.descricao}` : ''}`,
    ),
  ];
}

/**
 * Texto de uma mensagem do histórico; sem texto, um marcador pelo tipo.
 *
 * @param {MensagemDoHistorico} mensagem
 */
export function textoDoHistorico(mensagem) {
  if (mensagem.texto && mensagem.texto.trim()) {
    return cortar(mensagem.texto.trim());
  }

  return (
    MARCADOR_SEM_TEXTO[/** @type {keyof typeof MARCADOR_SEM_TEXTO} */ (mensagem.tipo)] ??
    MARCADOR_SEM_TEXTO.outro
  );
}

/**
 * As mensagens do pedido ao modelo: uma de sistema (negócio, pessoa, catálogo e formato) e o
 * histórico da conversa em ordem (cliente = `user`, empresa = `assistant`).
 *
 * As políticas (S2-AJ05) entram depois das regras, em linhas curtas; sem política ligada, o prompt
 * sai idêntico ao de antes.
 *
 * @param {{
 *   contexto: ContextoDoNegocio,
 *   humano: { disponivel: boolean, proximaAbertura: string | null },
 *   pessoa: PessoaDaRodada,
 *   catalogo: ItemDoCatalogoDaRodada[],
 *   historico: MensagemDoHistorico[],
 *   politicas?: Parameters<typeof linhasDasPoliticas>[0],
 * }} entrada
 * @returns {{ role: string, content: string }[]}
 */
export function montarMensagensParaIA({
  contexto,
  humano,
  pessoa,
  catalogo,
  historico,
  politicas = null,
}) {
  const linhasDePoliticas = linhasDasPoliticas(politicas);
  const sistema = [
    ...blocoDoNegocio(contexto, humano),
    ...blocoDaPessoa(pessoa),
    ...blocoDoCatalogo(catalogo),
    ...blocoDasRegras({ contexto, pessoa }),
    ...(linhasDePoliticas.length > 0 ? [''] : []),
    ...linhasDePoliticas,
    '',
    FORMATO_DA_RESPOSTA,
    ...ORIENTACAO_DE_ENTRADA,
  ].join('\n');

  return [
    { role: PAPEIS_DA_IA.SISTEMA, content: sistema },
    ...historico.slice(-LIMITES_DA_RODADA.HISTORICO).map((mensagem) => ({
      role: mensagem.direcao === 'entrada' ? PAPEIS_DA_IA.USUARIO : PAPEIS_DA_IA.ASSISTENTE,
      content: textoDoHistorico(mensagem),
    })),
  ];
}

const respostaDoModeloSchema = z
  .object({
    decisao: z.enum([
      DECISOES_DO_BOT.RESPONDER,
      DECISOES_DO_BOT.PERGUNTAR,
      DECISOES_DO_BOT.TRANSBORDAR,
    ]),
    resposta: z.string().nullish(),
  })
  .passthrough();

/**
 * Tira a cerca de código (```json ... ```) que alguns modelos põem em volta do JSON.
 *
 * @param {string} texto
 */
export function semCerca(texto) {
  const cercado = /^```(?:json)?\s*([\s\S]*?)\s*```$/iu.exec(texto.trim());

  return cercado ? cercado[1] : texto.trim();
}

/**
 * Valida o que o modelo devolveu. Só passa um JSON com `decisao` conhecida e, para responder
 * ou perguntar, uma `resposta` não vazia de até 4.096 caracteres (o texto do WhatsApp).
 * Qualquer outra coisa devolve `null`: quem chama transborda, e nada quebrado chega ao cliente.
 *
 * @param {unknown} texto
 * @returns {DecisaoValidada | null}
 */
export function interpretarDecisao(texto) {
  if (typeof texto !== 'string' || !texto.trim()) {
    return null;
  }

  let json;

  try {
    json = JSON.parse(semCerca(texto));
  } catch {
    return null;
  }

  const lido = respostaDoModeloSchema.safeParse(json);

  if (!lido.success) {
    return null;
  }

  const { decisao } = lido.data;
  const resposta = lido.data.resposta?.trim() || null;

  if (resposta && resposta.length > LIMITES_DA_RODADA.RESPOSTA_MAX) {
    return null;
  }

  if (decisao !== DECISOES_DO_BOT.TRANSBORDAR && !resposta) {
    return null;
  }

  const { motivo } = lido.data;

  // `motivo` opcional do modelo (ex.: `sem_informacao`, S1-C07); quem lê confere a lista.
  return typeof motivo === 'string' && motivo
    ? { decisao, resposta, motivoDoModelo: motivo }
    : { decisao, resposta };
}
