/**
 * @file Copiloto do atendente (S2-G01 sugestão de resposta; S2-G02 melhorar texto e resumo da
 * conversa sob demanda). O atendente pede, a IA devolve um texto, e quem decide é ele: nada aqui
 * envia mensagem nem grava na conversa.
 * @layer service
 */
import { erroNaoEncontrado } from '#core/errors/app-error.js';
import { obterApiPublica } from '#core/registry/modules.js';
import { buscarUsuarioBot } from '#core/tenant/usuario-bot.js';
import { lerHistorico } from '#modules/nucleo/atendimento/bot/adapters/rodadas.repository.js';
import { LIMITES_DA_RODADA } from '#modules/nucleo/atendimento/bot/constants.js';
import {
  interpretarDecisao,
  montarMensagensParaIA,
} from '#modules/nucleo/atendimento/bot/decisao.js';
import {
  comPrecedencia,
  precedenciaDaRodada,
} from '#modules/nucleo/atendimento/bot/precedencia/da-rodada.js';
import * as protecao from '#modules/nucleo/atendimento/bot/protecao/prompt.js';
import {
  textoQueSairia,
  travarAfirmacoes,
} from '#modules/nucleo/atendimento/bot/trava-comercial/trava.js';
import { camposMarcadosPeloDono } from '#modules/nucleo/atendimento/bot/vendas/campos-marcados.js';
import { lerCamposDaExtracao } from '#modules/nucleo/atendimento/bot/vendas/services/vendas.service.js';
import {
  comConhecimento,
  conhecimentoDaRodada,
} from '#modules/nucleo/atendimento/conhecimento/busca-hibrida/busca-hibrida.publico.js';
import {
  haHumanoNoHorario,
  obterContextoDoNegocio,
} from '#modules/nucleo/atendimento/conhecimento/contexto.publico.js';
import { DEPENDENCIAS_DO_CRM } from '#modules/nucleo/atendimento/constants.js';
import {
  lerOrcamentoDaRodada,
  SEM_ORCAMENTO,
} from '#modules/nucleo/atendimento/ferramentas/services/orcamento-da-rodada.service.js';
import { lerTetoDeDesconto } from '#modules/nucleo/atendimento/ferramentas/services/valores.service.js';
import { podeVerConversa } from '#modules/nucleo/atendimento/inbox/visibilidade.js';
import { LIMITES_DO_RESUMO_DA_CONVERSA } from '#modules/nucleo/atendimento/resumo-da-conversa/constants.js';
import {
  pedidoDoResumoDaConversa,
  resumoDaIA,
  temFalaDoCliente,
} from '#modules/nucleo/atendimento/resumo-da-conversa/resumo.js';
import { gerarRespostaIA } from '#modules/nucleo/atendimento/services/ia.service.js';
import { ROLES } from '#shared/constants/index.js';

import { lerConversaDoCopiloto } from '../adapters/copiloto.repository.js';
import { LIMITES_DO_COPILOTO, MOTIVOS_DO_COPILOTO as MOTIVOS } from '../constants.js';
import {
  comLinhaDoRascunho,
  lerMelhoria,
  mensagensParaOResumo,
  numerosNovos,
  pedidoDaMelhoria,
  temDadoSensivel,
} from '../copiloto.js';

/**
 * Regras:
 *
 * - Quem pede: DONO e OPERADOR que veem a conversa (EQP-06); a que o leitor não vê é 404, como
 *   inexistente. MASTER não gasta a IA da empresa (a rota já barra).
 * - Tudo passa por `gerarRespostaIA` (C6): flag de IA, teto do mês e o custo em `uso_ia`. Barrado
 *   ou com falha do provedor: `{ disponivel: false, motivo }` com status 200; o inbox segue.
 * - A sugestão usa o mesmo caminho do bot: catálogo estruturado, busca híbrida (C11 v2),
 *   precedência (AJ08) e trava comercial (AJ09). Valor, prazo ou "incluso" sem fonte não vira
 *   sugestão (`sem_fonte`). Pessoa, histórico e resposta passam pelo mascaramento do C11.
 * - Melhorar texto: texto com dado sensível não vai ao provedor; a melhoria que traz número novo
 *   é descartada. Resumo: só a conversa, mascarada; não grava na ficha (o da ficha é o do S1-B10).
 * - Log só com ids e códigos; nunca o texto, o prompt nem a resposta.
 *
 * @typedef {{ tenantId: string, userId: string, role: string }} Leitor
 * @typedef {{ disponivel: false, motivo: string }} Indisponivel
 */

const PREFIXO_DO_LOG = '[atendimento]';
const CONVERSA_NAO_ENCONTRADA = 'Conversa não encontrada';
const ENTRADA = 'entrada';

/** @param {string} motivo @returns {Indisponivel} */
const indisponivel = (motivo) => ({ disponivel: false, motivo });

/** @param {unknown} erro */
function codigoDoErro(erro) {
  const { codigo, code, name } = /** @type {Record<string, unknown>} */ (erro ?? {});

  for (const valor of [codigo, code, name]) {
    if (typeof valor === 'string' && valor) {
      return valor;
    }
  }

  return 'erro';
}

/**
 * Chama a IA sem derrubar quem pediu: a falha do provedor vira `null` (e um aviso no log).
 *
 * @param {string} tenantId
 * @param {string} conversaId
 * @param {string} oque
 * @param {() => Promise<any>} chamar
 */
async function semQuebrar(tenantId, conversaId, oque, chamar) {
  try {
    return await chamar();
  } catch (erro) {
    console.warn(
      `${PREFIXO_DO_LOG} copiloto (${oque}) falhou (tenant ${tenantId}, conversa ${conversaId}): ${codigoDoErro(erro)}`,
    );

    return null;
  }
}

/** @param {Leitor} leitor @param {string} conversaId */
async function conversaVisivel(leitor, conversaId) {
  const conversa = await lerConversaDoCopiloto(leitor.tenantId, conversaId);

  if (!conversa || !podeVerConversa({ usuarioId: leitor.userId, papel: leitor.role }, conversa)) {
    throw erroNaoEncontrado(CONVERSA_NAO_ENCONTRADA);
  }

  return conversa;
}

/** A API pública do CRM, se o módulo está registrado (C3). */
function apiDoCrm() {
  try {
    return /** @type {Record<string, (...args: any[]) => Promise<any>>} */ (
      obterApiPublica(DEPENDENCIAS_DO_CRM.MODULO)
    );
  } catch {
    return null;
  }
}

/**
 * Enriquecimento pelo CRM, só com os campos liberados ao BOT (a mesma visão do bot). Sem CRM,
 * sem pessoa ou com erro: `fallback`.
 *
 * @template T
 * @param {string} tenantId
 * @param {(api: Record<string, (...args: any[]) => Promise<any>>, ator: object) => Promise<T>} ler
 * @param {T} fallback
 * @returns {Promise<T>}
 */
async function pelaApiDoCrm(tenantId, ler, fallback) {
  const api = apiDoCrm();

  if (!api) {
    return fallback;
  }

  try {
    const usuarioId = await buscarUsuarioBot(tenantId);

    if (!usuarioId) {
      return fallback;
    }

    return await ler(api, { tenantId, usuarioId, papel: ROLES.BOT, origem: 'bot' });
  } catch {
    return fallback;
  }
}

/** @param {string} tenantId @param {string | null} leadId */
function lerPessoa(tenantId, leadId) {
  if (!leadId) {
    return Promise.resolve(null);
  }

  return pelaApiDoCrm(
    tenantId,
    async (api, ator) => {
      if (typeof api.lerContextoPessoa !== 'function') {
        return null;
      }

      const { campos, situacao } = await api.lerContextoPessoa(ator, leadId);

      return { campos: campos ?? {}, situacao: situacao ?? null };
    },
    null,
  );
}

/** @param {string} tenantId */
function lerCatalogo(tenantId) {
  return pelaApiDoCrm(
    tenantId,
    async (api, ator) => {
      if (typeof api.listarCatalogo !== 'function') {
        return [];
      }

      const { itens } = await api.listarCatalogo(ator, { limite: LIMITES_DA_RODADA.CATALOGO });

      return itens ?? [];
    },
    [],
  );
}

/** @template T @param {() => Promise<T>} ler @param {T} fallback */
const ouFallback = async (ler, fallback) => {
  try {
    return await ler();
  } catch {
    return fallback;
  }
};

/**
 * S2-G01: o rascunho da próxima resposta, para o campo de texto do inbox. Nunca envia.
 *
 * @param {Leitor} leitor
 * @param {string} conversaId
 * @returns {Promise<Indisponivel | { disponivel: true, texto: string, modelo: string,
 *   custoCentavos: number | null }>}
 */
export async function sugerirResposta(leitor, conversaId) {
  const { tenantId } = leitor;
  const conversa = await conversaVisivel(leitor, conversaId);
  const historico = await lerHistorico(tenantId, {
    conversaId,
    limite: LIMITES_DA_RODADA.HISTORICO,
  });
  const ultimaDoCliente = historico.findLast(
    (mensagem) => mensagem.direcao === ENTRADA && mensagem.texto?.trim(),
  );

  if (!ultimaDoCliente) {
    return indisponivel(MOTIVOS.SEM_FALA_DO_CLIENTE);
  }

  const contexto = await obterContextoDoNegocio(tenantId);
  const [pessoa, catalogo, liberados, teto, orcamento, conhecimentoBruto] = await Promise.all([
    lerPessoa(tenantId, conversa.leadId),
    lerCatalogo(tenantId),
    ouFallback(() => lerCamposDaExtracao(tenantId), []),
    ouFallback(() => lerTetoDeDesconto(tenantId), null),
    ouFallback(
      () => lerOrcamentoDaRodada(tenantId, { pessoaId: conversa.leadId, ferramentas: [] }),
      SEM_ORCAMENTO,
    ),
    conhecimentoDaRodada({ tenantId, texto: ultimaDoCliente.texto, comTrechos: true }),
  ]);
  const campos = camposMarcadosPeloDono(liberados, contexto.campos);
  const precedencia = precedenciaDaRodada({
    contexto,
    catalogo,
    rotina: null,
    orcamento: orcamento.precedencia,
    conhecimento: conhecimentoBruto,
    textoDoCliente: ultimaDoCliente.texto,
  });

  if (precedencia.transbordar) {
    return indisponivel(MOTIVOS.FONTES_DIVERGENTES);
  }

  const permitidos = protecao.documentosDaBase(contexto);
  const pessoaMascarada = protecao.mascararPessoa(pessoa);
  const mensagens = protecao.blindarMensagens(
    comLinhaDoRascunho(
      comPrecedencia(
        comConhecimento(
          montarMensagensParaIA({
            contexto,
            humano: haHumanoNoHorario(contexto.horario, new Date()),
            pessoa: pessoaMascarada,
            catalogo,
            historico,
          }),
          precedencia.conhecimento.bloco,
        ),
        precedencia.linhas,
      ),
    ),
    { permitidos },
  );
  const pedir = (/** @type {{ role: string, content: string }[]} */ pedido) =>
    gerarRespostaIA({
      tenantId,
      conversaId,
      mensagens: pedido,
      maxTokens: LIMITES_DA_RODADA.MAX_TOKENS,
    });
  const rodada = {
    contexto,
    catalogo,
    historico,
    campos,
    pessoa,
    tags: [],
    tetoDeDesconto: teto,
    primeiraResposta: false,
    documentos: precedencia.conhecimento.bloco ? [precedencia.conhecimento.bloco] : [],
    orcamento: orcamento.trava,
  };
  const resposta = await semQuebrar(tenantId, conversaId, 'sugestão', () => pedir(mensagens));

  if (!resposta) {
    return indisponivel(MOTIVOS.FALHOU);
  }

  if (resposta.semIA) {
    return indisponivel(MOTIVOS.SEM_IA);
  }

  const travada = await semQuebrar(tenantId, conversaId, 'trava', () =>
    travarAfirmacoes({ resposta, rodada, mensagens, pedir }),
  );

  if (!travada) {
    return indisponivel(MOTIVOS.FALHOU);
  }

  if (travada.transbordar) {
    return indisponivel(MOTIVOS.SEM_FONTE);
  }

  const final = travada.resposta;
  const texto = interpretarDecisao(final.texto) ? textoQueSairia(final.texto, rodada) : null;

  if (!texto) {
    return indisponivel(MOTIVOS.SEM_SUGESTAO);
  }

  return {
    disponivel: true,
    texto: String(protecao.mascararResposta(texto, permitidos)),
    modelo: final.modelo,
    custoCentavos: final.custoCentavos ?? null,
  };
}

/**
 * S2-G02: o texto do atendente revisado (ortografia, clareza, tom), sem mudar o sentido.
 *
 * @param {Leitor} leitor
 * @param {string} conversaId
 * @param {string} texto
 * @returns {Promise<Indisponivel | { disponivel: true, texto: string, modelo: string,
 *   custoCentavos: number | null }>}
 */
export async function melhorarTexto(leitor, conversaId, texto) {
  await conversaVisivel(leitor, conversaId);

  if (temDadoSensivel(texto)) {
    return indisponivel(MOTIVOS.DADOS_SENSIVEIS);
  }

  const { tenantId } = leitor;
  const resposta = await semQuebrar(tenantId, conversaId, 'melhoria', () =>
    gerarRespostaIA({
      tenantId,
      conversaId,
      mensagens: pedidoDaMelhoria(texto),
      maxTokens: LIMITES_DO_COPILOTO.MAX_TOKENS_DA_MELHORIA,
    }),
  );

  if (!resposta) {
    return indisponivel(MOTIVOS.FALHOU);
  }

  if (resposta.semIA) {
    return indisponivel(MOTIVOS.SEM_IA);
  }

  const melhorado = lerMelhoria(resposta.texto);

  if (!melhorado) {
    return indisponivel(MOTIVOS.FALHOU);
  }

  if (numerosNovos(texto, melhorado).length > 0) {
    return indisponivel(MOTIVOS.ALTEROU_VALORES);
  }

  return {
    disponivel: true,
    texto: String(protecao.mascararResposta(melhorado, new Set())),
    modelo: resposta.modelo,
    custoCentavos: resposta.custoCentavos ?? null,
  };
}

/**
 * S2-G02: o resumo da conversa para quem vai atendê-la agora. Não grava na ficha da pessoa.
 *
 * @param {Leitor} leitor
 * @param {string} conversaId
 * @returns {Promise<Indisponivel | { disponivel: true, resumo: string, modelo: string,
 *   custoCentavos: number | null }>}
 */
export async function resumirConversa(leitor, conversaId) {
  await conversaVisivel(leitor, conversaId);

  const { tenantId } = leitor;
  const historico = await lerHistorico(tenantId, {
    conversaId,
    limite: LIMITES_DO_RESUMO_DA_CONVERSA.MENSAGENS,
  });
  const mensagens = mensagensParaOResumo(historico);

  if (!temFalaDoCliente(mensagens)) {
    return indisponivel(MOTIVOS.SEM_MENSAGENS);
  }

  const resposta = await semQuebrar(tenantId, conversaId, 'resumo', () =>
    gerarRespostaIA({
      tenantId,
      conversaId,
      mensagens: pedidoDoResumoDaConversa(mensagens),
      maxTokens: LIMITES_DO_COPILOTO.MAX_TOKENS_DO_RESUMO,
    }),
  );

  if (!resposta) {
    return indisponivel(MOTIVOS.FALHOU);
  }

  if (resposta.semIA) {
    return indisponivel(MOTIVOS.SEM_IA);
  }

  const resumo = resumoDaIA(resposta.texto);

  if (!resumo) {
    return indisponivel(MOTIVOS.FALHOU);
  }

  return {
    disponivel: true,
    resumo,
    modelo: resposta.modelo,
    custoCentavos: resposta.custoCentavos ?? null,
  };
}
