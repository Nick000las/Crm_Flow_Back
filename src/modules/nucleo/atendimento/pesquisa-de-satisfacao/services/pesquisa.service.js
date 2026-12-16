/**
 * @file A pesquisa de satisfação após o atendimento (S2-F04): manda a pergunta quando a conversa é
 * resolvida (opt-in do dono, só na janela de 24 h), capta a nota na entrada, mostra a nota no
 * painel da conversa e o resumo do período, e lê e grava a configuração (só DONO).
 * @layer service
 */
import {
  lerConfiguracao,
  obterConfiguracao,
  salvarConfiguracao,
} from '#core/configuracao-tenant/configuracao-tenant.service.js';
import { AppError, erroNaoEncontrado } from '#core/errors/app-error.js';
import { obterApiPublica } from '#core/registry/modules.js';
import {
  DEPENDENCIAS_DO_CRM,
  STATUS_DA_CONVERSA,
  TIPOS_DA_MENSAGEM,
  TIPOS_DE_ENVIO,
} from '#modules/nucleo/atendimento/constants.js';
import { buscarConversaParaEnvio } from '#modules/nucleo/atendimento/envio/adapters/envio.repository.js';
import { janelaEstaAberta } from '#modules/nucleo/atendimento/envio/janela.js';
import { enviarMensagem } from '#modules/nucleo/atendimento/envio/services/envio.service.js';
import { janelaDaConversaGravada } from '#modules/nucleo/atendimento/envio/services/janela.service.js';
import { podeVerConversa } from '#modules/nucleo/atendimento/inbox/visibilidade.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import {
  contarPesquisasDoPeriodo,
  fecharSemEnvio,
  lerConversaDaPesquisa,
  lerPesquisaDaConversa,
  marcarEnviada,
  reservarPesquisa,
  responderPesquisaDoContato,
} from '../adapters/pesquisas.repository.js';
import { configuracaoDoValor } from '../configuracao.js';
import {
  CHAVE_DA_PESQUISA,
  MENSAGENS_DA_PESQUISA,
  MS_POR_DIA,
  ORIGEM_SEM_PESQUISA,
  PERIODO_PADRAO,
  PRAZOS_DA_PESQUISA,
  PREFIXO_DO_LOG,
  SITUACOES_DA_PESQUISA as S,
} from '../constants.js';
import { notaDaMensagem, resumoDoPeriodo, situacaoVisivel } from '../nota.js';

/** Só o código do erro, para log: nunca a mensagem. @param {unknown} erro */
function codigoDoErro(erro) {
  if (erro instanceof AppError) {
    return erro.code;
  }

  const { name, code } = /** @type {{ name?: unknown, code?: unknown }} */ (erro ?? {});

  return [name, code].filter((parte) => typeof parte === 'string' && parte).join('/') || 'erro';
}

/** A configuração que vale para o tenant (desligada se fora do esquema). @param {string} tenantId */
export async function configuracaoDoTenant(tenantId) {
  return configuracaoDoValor(await lerConfiguracao(tenantId, CHAVE_DA_PESQUISA));
}

/** A API do CRM, se o módulo está registrado e a publica (C3). */
function apiDoCrm() {
  try {
    return obterApiPublica(DEPENDENCIAS_DO_CRM.MODULO);
  } catch {
    return null;
  }
}

/**
 * A pessoa pediu para não receber mensagens (C7) ou foi anonimizada? Sem pessoa ou com o CRM fora:
 * não (a pergunta é mensagem de serviço, dentro da janela que o próprio cliente abriu).
 *
 * @param {string} tenantId
 * @param {string | null} pessoaId
 */
async function pessoaRecusaMensagens(tenantId, pessoaId) {
  const api = apiDoCrm();

  if (!pessoaId || typeof api?.podeReceberMarketing !== 'function') {
    return false;
  }

  try {
    const { permitido, motivo } = await api.podeReceberMarketing(tenantId, pessoaId);

    return !permitido && (motivo === 'opt_out' || motivo === 'anonimizada');
  } catch {
    return false;
  }
}

/**
 * Conversa resolvida (`conversa.resolvida` do C1): com a pesquisa ligada, reserva UMA pesquisa
 * para a conversa e manda a pergunta, só com a janela de 24 h aberta. Idempotente: a conversa que
 * já tem pesquisa não manda de novo (nem quando o envio anterior falhou). Fora da janela, nada sai
 * (sem template): fica `janela_fechada`. Erro do envio fecha como `falhou` e não volta a tentar.
 *
 * @param {string} tenantId
 * @param {{ conversaId: string, origem?: string | null }} resolucao
 * @param {{ agora?: Date }} [opcoes]
 * @returns {Promise<{ resultado: string }>}
 */
export async function enviarPesquisaDaConversa(
  tenantId,
  { conversaId, origem },
  { agora = new Date() } = {},
) {
  if (origem === ORIGEM_SEM_PESQUISA) {
    return { resultado: 'ignorada' };
  }

  const { ativo, texto } = await configuracaoDoTenant(tenantId);

  if (!ativo) {
    return { resultado: 'desligada' };
  }

  const conversa = await lerConversaDaPesquisa(tenantId, conversaId);

  if (!conversa || conversa.status !== STATUS_DA_CONVERSA.RESOLVIDA) {
    return { resultado: 'ignorada' };
  }

  const pesquisaId = await reservarPesquisa(tenantId, {
    conversaId,
    contatoId: conversa.contatoId,
  });

  if (!pesquisaId) {
    return { resultado: 'repetida' };
  }

  const fechar = async (situacao) => {
    await fecharSemEnvio(tenantId, { pesquisaId, situacao });

    return { resultado: situacao };
  };

  if (!janelaEstaAberta(janelaDaConversaGravada(conversa.janelaExpiraEm), agora)) {
    return fechar(S.JANELA_FECHADA);
  }

  if (await pessoaRecusaMensagens(tenantId, conversa.pessoaId)) {
    return fechar(S.OPT_OUT);
  }

  try {
    const envio = await enviarMensagem({
      tenantId,
      conversaId,
      mensagem: { tipo: 'texto', texto },
      // Como a confirmação do opt-out: `automacao`, sem autor.
      tipoEnvio: TIPOS_DE_ENVIO.AUTOMACAO,
      usuarioId: null,
    });

    if (envio.foraDaFila || !envio.mensagemId) {
      return fechar(S.FALHOU);
    }

    await marcarEnviada(tenantId, { pesquisaId, mensagemId: envio.mensagemId, enviadaEm: agora });

    return { resultado: S.ABERTA };
  } catch (erro) {
    const janela = erro instanceof AppError && erro.code === ERROR_CODES.JANELA_FECHADA;

    console.warn(
      `${PREFIXO_DO_LOG} pergunta não enviada: conversa ${conversaId} (tenant ${tenantId}): ${codigoDoErro(erro)}`,
    );

    return fechar(janela ? S.JANELA_FECHADA : S.FALHOU);
  }
}

/**
 * Handler do consumidor do C1 (`conversa.resolvida`).
 *
 * @param {import('#core/types/module.js').EventoCRM} evento
 * @param {{ tenantId: string }} ctx
 */
export async function tratarConversaResolvida(evento, { tenantId }) {
  await enviarPesquisaDaConversa(tenantId, {
    conversaId: evento.entidade.id,
    origem: evento.chaves?.origem ?? null,
  });
}

/**
 * Na entrada (antes de gravar a mensagem): com a pesquisa ligada, a mensagem que é só a nota (de
 * 1 a 5, em até 24 h do envio, com pesquisa aberta do contato) grava a nota e fecha a pesquisa;
 * a entrada então NÃO grava a mensagem, não aciona o bot nem cria pessoa. Qualquer outra mensagem
 * fecha a pesquisa aberta sem nota e segue normal (`null`). Nenhum texto do cliente é guardado.
 *
 * Nunca lança: qualquer erro vai ao log e a mensagem segue o fluxo normal (na dúvida, nunca se
 * engole uma mensagem do cliente).
 *
 * @param {string} tenantId
 * @param {{
 *   canalId: string, waId: string, externalId: string, tipo: string, conteudo: string | null,
 *   recebidaEm: Date,
 * }} mensagem
 * @returns {Promise<'nota' | 'repetida' | null>}
 */
export async function responderPesquisa(tenantId, mensagem) {
  try {
    const { ativo } = await configuracaoDoTenant(tenantId);

    if (!ativo) {
      return null;
    }

    const nota =
      mensagem.tipo === TIPOS_DA_MENSAGEM.TEXTO ? notaDaMensagem(mensagem.conteudo) : null;

    return await responderPesquisaDoContato(tenantId, {
      canalId: mensagem.canalId,
      waId: mensagem.waId,
      externalId: mensagem.externalId,
      nota,
      recebidaEm: mensagem.recebidaEm,
      prazoMs: PRAZOS_DA_PESQUISA.RESPOSTA_MS,
      dobroMs: PRAZOS_DA_PESQUISA.NOTA_EM_DOBRO_MS,
    });
  } catch (erro) {
    console.warn(
      `${PREFIXO_DO_LOG} resposta não conferida: mensagem ${mensagem.externalId} (tenant ${tenantId}): ${codigoDoErro(erro)}`,
    );

    return null;
  }
}

/**
 * A pesquisa da conversa para o painel: situação (a aberta vencida aparece "expirada"), nota e
 * datas. A conversa precisa ser visível ao leitor (404 como inexistente). Sem pesquisa: `null`.
 *
 * @param {{ tenantId: string, conversaId: string, leitor: { usuarioId: string, papel: string } }} pedido
 * @param {{ agora?: Date }} [opcoes]
 */
export async function obterPesquisaDaConversa(
  { tenantId, conversaId, leitor },
  { agora = new Date() } = {},
) {
  const conversa = await buscarConversaParaEnvio(tenantId, conversaId);

  if (!conversa || !podeVerConversa(leitor, conversa)) {
    throw erroNaoEncontrado(MENSAGENS_DA_PESQUISA.CONVERSA_NAO_ENCONTRADA);
  }

  const pesquisa = await lerPesquisaDaConversa(tenantId, conversaId);

  if (!pesquisa) {
    return null;
  }

  return {
    situacao: situacaoVisivel(pesquisa, agora),
    nota: pesquisa.nota,
    enviadaEm: pesquisa.enviadaEm,
    respondidaEm: pesquisa.respondidaEm,
  };
}

/**
 * Média e contagem das pesquisas enviadas nos últimos `dias`.
 *
 * @param {string} tenantId
 * @param {{ dias?: number }} [periodo]
 * @param {{ agora?: Date }} [opcoes]
 */
export async function resumoDaPesquisa(
  tenantId,
  { dias = PERIODO_PADRAO } = {},
  { agora = new Date() } = {},
) {
  const desde = new Date(agora.getTime() - dias * MS_POR_DIA);
  const contagens = await contarPesquisasDoPeriodo(tenantId, desde);

  return { dias, desde, ...resumoDoPeriodo(contagens) };
}

/** A configuração para a tela: o que vale e a versão. @param {string} tenantId */
export async function obterConfiguracaoDaPesquisa(tenantId) {
  const atual = await obterConfiguracao(tenantId, CHAVE_DA_PESQUISA);
  const { ativo, texto } = configuracaoDoValor(atual.valor);

  return { ativo, texto, fonte: atual.fonte, versao: atual.versao };
}

/**
 * Grava uma versão nova (S2-A18). Só o DONO (conferido pela rota e pela camada A18).
 *
 * @param {import('#core/types/module.js').Ator} ator
 * @param {{ ativo: boolean, texto: string, versaoAtual?: number }} corpo
 */
export async function salvarConfiguracaoDaPesquisa(ator, { versaoAtual, ...valor }) {
  await salvarConfiguracao(
    ator.tenantId,
    CHAVE_DA_PESQUISA,
    valor,
    ator,
    versaoAtual === undefined ? {} : { versaoAtual },
  );

  return obterConfiguracaoDaPesquisa(ator.tenantId);
}
