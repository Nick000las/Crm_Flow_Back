/**
 * @file Leituras do inbox (S1-E01, INB-01 e INB-02): a lista de conversas que o leitor vê, o
 * cabeçalho de uma conversa e as mensagens dela, paginadas por cursor, com o status de entrega.
 * Aplica a regra de quem vê (EQP-06, `visibilidade.js`); o nome da pessoa vinculada vem só pela
 * API pública do CRM. Não grava nada.
 * @layer service
 */
import { AppError, erroNaoEncontrado } from '#core/errors/app-error.js';
import { obterApiPublica } from '#core/registry/modules.js';
import {
  ANONIMIZACAO_DO_CONTATO,
  DEPENDENCIAS_DO_CRM,
  DIRECOES_DA_MENSAGEM,
  TIPOS_DA_MENSAGEM,
  TIPOS_DE_ENVIO,
} from '#modules/nucleo/atendimento/constants.js';
import { ARQUIVO_DISPONIVEL } from '#modules/nucleo/atendimento/envio/constants.js';
import { motivoDoErro } from '#modules/nucleo/atendimento/envio/motivo-do-erro.js';
import { janelaDaConversaGravada } from '#modules/nucleo/atendimento/envio/services/janela.service.js';
import { listarEtiquetasDasConversas } from '#modules/nucleo/atendimento/etiquetas/adapters/etiquetas.repository.js';
import { slaDasConversas } from '#modules/nucleo/atendimento/sla/services/selo.service.js';
import { HTTP_STATUS } from '#shared/constants/index.js';

import {
  buscarConversaDoInbox,
  buscarMensagensQueCasam,
  contarConversasDoInbox,
  listarConversasDoInbox,
  listarMensagensDaConversa,
} from '../adapters/inbox.repository.js';
import { buscarResponsavelDaConversa } from '../adapters/tempo-real.repository.js';
import { montarTrecho, prepararBusca } from '../busca.js';
import {
  AUTORES_DA_MENSAGEM,
  CHAVES_DAS_CONTAGENS,
  ESCOPOS_DA_LISTA,
  ORIGENS_DA_BUSCA,
  PAGINACAO_DO_INBOX,
  PESSOAS_DA_BUSCA,
  PESSOAS_POR_CONSULTA_AO_CRM,
  RESUMO_DA_ULTIMA_MENSAGEM,
} from '../constants.js';
import { escreverCursor, lerCursor } from '../cursor.js';
import { ehGestao, podeVerConversa } from '../visibilidade.js';

/**
 * Quem lê: o usuário logado (MASTER, DONO ou OPERADOR; o BOT não tem login).
 *
 * @typedef {{ tenantId: string, userId: string, role: string }} Leitor
 */

/** Origem do ator humano no C2 do CRM (`ORIGENS_ATOR.USUARIO`). */
const ORIGEM_HUMANA = 'usuario';

const MENSAGEM_CONVERSA_NAO_ENCONTRADA = 'Conversa não encontrada';

/** Chave do campo de telefone da pessoa no CRM (`listarCamposLegiveis`). */
const CAMPO_TELEFONE_DO_CRM = 'telefone';

/** @returns {ReturnType<typeof obterApiPublica>} */
const apiDoCrm = () => obterApiPublica(DEPENDENCIAS_DO_CRM.MODULO);

/** @param {Leitor} leitor */
const leitorDaVisibilidade = (leitor) => ({ usuarioId: leitor.userId, papel: leitor.role });

/**
 * O recorte da lista pelo responsável, cruzando o escopo pedido com o que o papel vê (EQP-06):
 *
 * | escopo     | gestão (DONO, MASTER) | OPERADOR               |
 * | ---------- | --------------------- | ---------------------- |
 * | `todas`    | todas                 | as suas e as sem dono  |
 * | `minhas`   | as suas               | as suas                |
 * | `sem_dono` | as sem dono           | as sem dono            |
 *
 * @param {Leitor} leitor
 * @param {string} escopo
 * @returns {import('../adapters/inbox.repository.js').RecorteDeResponsavel}
 */
export function recorteDoLeitor(leitor, escopo) {
  if (escopo === ESCOPOS_DA_LISTA.MINHAS) {
    return { todos: false, usuarioId: leitor.userId, semDono: false };
  }

  if (escopo === ESCOPOS_DA_LISTA.SEM_DONO) {
    return { todos: false, usuarioId: null, semDono: true };
  }

  if (ehGestao(leitor.role)) {
    return { todos: true, usuarioId: null, semDono: false };
  }

  return { todos: false, usuarioId: leitor.userId, semDono: true };
}

/**
 * O telefone do contato em E.164, a partir do `wa_id` (só dígitos, com DDI). Contato
 * anonimizado (C4) não tem telefone. O CRM não mascara telefone por papel; o campo segue a
 * permissão por campo do CRM quando ela chega pela API pública (ver `telefoneVisivel`).
 *
 * @param {string} identificadorExterno
 * @returns {string | null}
 */
export function telefoneDoContato(identificadorExterno) {
  if (!identificadorExterno || identificadorExterno.startsWith(ANONIMIZACAO_DO_CONTATO.PREFIXO)) {
    return null;
  }

  return identificadorExterno.startsWith('+') ? identificadorExterno : `+${identificadorExterno}`;
}

/** @param {Leitor} leitor */
const atorDoLeitor = (leitor) => ({
  tenantId: leitor.tenantId,
  usuarioId: leitor.userId,
  papel: leitor.role,
  origem: ORIGEM_HUMANA,
});

/**
 * O papel do leitor vê o telefone das pessoas no CRM? Enquanto a API pública não expõe os
 * campos legíveis (`listarCamposLegiveis`, S1-F03), vale o que o CRM faz hoje: sim. Quando ela
 * existir, telefone oculto ao papel no CRM também sai `null` no inbox.
 *
 * @param {Leitor} leitor
 * @returns {Promise<boolean>}
 */
async function telefoneVisivel(leitor) {
  const api = apiDoCrm();

  if (typeof api.listarCamposLegiveis !== 'function') {
    return true;
  }

  try {
    const { campos } = await api.listarCamposLegiveis(atorDoLeitor(leitor));

    return campos.some((campo) => campo.chave === CAMPO_TELEFONE_DO_CRM);
  } catch (erro) {
    if (!crmRecusou(erro)) {
      throw erro;
    }

    return true;
  }
}

/**
 * O CRM recusou o leitor (403: CRM não contratado para o tenant ou ator recusado). A leitura do
 * inbox segue sem o dado do CRM, em vez de falhar.
 *
 * @param {unknown} erro
 */
const crmRecusou = (erro) => erro instanceof AppError && erro.statusCode === HTTP_STATUS.FORBIDDEN;

/**
 * Nome e situação das pessoas vinculadas, pela API pública do CRM, em lotes do limite dela.
 * Pessoa que o CRM não devolve ao leitor (lixeira, anonimizada, pipeline oculto) fica sem nome.
 * CRM indisponível para o tenant (403): a lista sai sem nomes, em vez de falhar.
 *
 * @param {Leitor} leitor
 * @param {string[]} pessoaIds
 * @returns {Promise<Map<string, { nome: string | null, situacao: string }>>}
 */
async function pessoasDoCrm(leitor, pessoaIds) {
  const ids = [...new Set(pessoaIds)];
  const porId = new Map();

  if (ids.length === 0) {
    return porId;
  }

  const lotes = [];

  for (let inicio = 0; inicio < ids.length; inicio += PESSOAS_POR_CONSULTA_AO_CRM) {
    lotes.push(ids.slice(inicio, inicio + PESSOAS_POR_CONSULTA_AO_CRM));
  }

  try {
    const respostas = await Promise.all(
      lotes.map((lote) =>
        apiDoCrm().buscarPessoasParaVinculo(atorDoLeitor(leitor), {
          ids: lote,
          limite: lote.length,
        }),
      ),
    );

    for (const { itens } of respostas) {
      for (const item of itens) {
        porId.set(item.pessoaId, { nome: item.nome, situacao: item.situacao });
      }
    }
  } catch (erro) {
    if (!crmRecusou(erro)) {
      throw erro;
    }
  }

  return porId;
}

/**
 * S1-E08: a oportunidade aberta mais recente de cada pessoa, pela API pública do CRM, em lotes
 * do limite dela (uma consulta por lote, nunca por conversa). Sem a função, CRM recusando o
 * leitor (403) ou pessoa sem oportunidade: `null`.
 *
 * @param {Leitor} leitor
 * @param {string[]} pessoaIds
 * @returns {Promise<Map<string, object | null>>}
 */
async function oportunidadesDoCrm(leitor, pessoaIds) {
  const ids = [...new Set(pessoaIds)];
  const porId = new Map();
  const api = apiDoCrm();

  if (ids.length === 0 || typeof api.resumirOportunidadesAbertas !== 'function') {
    return porId;
  }

  const lotes = [];

  for (let inicio = 0; inicio < ids.length; inicio += PESSOAS_POR_CONSULTA_AO_CRM) {
    lotes.push(ids.slice(inicio, inicio + PESSOAS_POR_CONSULTA_AO_CRM));
  }

  try {
    const respostas = await Promise.all(
      lotes.map((lote) => api.resumirOportunidadesAbertas(atorDoLeitor(leitor), lote)),
    );

    for (const resumos of respostas) {
      for (const [pessoaId, resumo] of Object.entries(resumos)) {
        porId.set(pessoaId, resumo);
      }
    }
  } catch (erro) {
    if (!crmRecusou(erro)) {
      throw erro;
    }
  }

  return porId;
}

/**
 * S2-G04: as pessoas do CRM cujo nome (ou outro dado que o CRM busca, já filtrado pela permissão
 * por campo do papel) casa com o texto. Só entram as que o CRM devolve COM nome ao leitor. CRM
 * recusando o leitor (403) ou sem a função: nenhuma pessoa, e a busca segue só pelo inbox.
 *
 * @param {Leitor} leitor
 * @param {string} texto
 * @returns {Promise<string[]>}
 */
async function pessoaIdsDaBusca(leitor, texto) {
  try {
    const { itens } = await apiDoCrm().buscarPessoasParaVinculo(atorDoLeitor(leitor), {
      busca: texto,
      limite: PESSOAS_DA_BUSCA,
    });

    return itens.filter((item) => item.nome).map((item) => item.pessoaId);
  } catch (erro) {
    if (!crmRecusou(erro)) {
      throw erro;
    }

    return [];
  }
}

/**
 * S2-G04: de onde veio o acerto e o trecho destacado (segmentos, nunca HTML). A mensagem tem
 * prioridade; depois o nome do perfil, o telefone e o nome da pessoa do CRM.
 *
 * @param {any} conversa  o item já no formato da resposta
 * @param {{ termos: string[], digitos: string | null }} busca
 * @param {{ mensagemId: string, texto: string } | undefined} mensagem
 */
function acertoDaBusca(conversa, busca, mensagem) {
  const { termos, digitos } = busca;

  if (mensagem) {
    const trecho = montarTrecho(mensagem.texto, termos);

    if (trecho.achou) {
      return {
        origem: ORIGENS_DA_BUSCA.MENSAGEM,
        mensagemId: mensagem.mensagemId,
        segmentos: trecho.segmentos,
      };
    }
  }

  const perfil = montarTrecho(conversa.contato.nomePerfil, termos);

  if (perfil.achou) {
    return { origem: ORIGENS_DA_BUSCA.CONTATO, mensagemId: null, segmentos: perfil.segmentos };
  }

  const telefone = digitos ? montarTrecho(conversa.contato.telefone, [digitos]) : null;

  if (telefone?.achou) {
    return { origem: ORIGENS_DA_BUSCA.TELEFONE, mensagemId: null, segmentos: telefone.segmentos };
  }

  return {
    origem: ORIGENS_DA_BUSCA.PESSOA,
    mensagemId: null,
    segmentos: montarTrecho(conversa.pessoa?.nome, termos).segmentos,
  };
}

/** @param {Date | null | undefined} data */
const iso = (data) => (data ? data.toISOString() : null);

/**
 * A linha do repository no formato da resposta.
 *
 * @param {any} linha
 * @param {{ pessoas: Map<string, { nome: string | null, situacao: string }>, oportunidades: Map<string, object | null>, comTelefone: boolean, etiquetas: Map<string, object[]> }} contexto
 */
function conversaDaResposta(linha, { pessoas, oportunidades, comTelefone, etiquetas, sla }) {
  const pessoa = linha.pessoaId ? pessoas.get(linha.pessoaId) : undefined;

  return {
    id: linha.id,
    status: linha.status,
    // S2-G05: a marcação da equipe (`nenhuma`, `pendente` ou `adiada`) e a data do adiamento.
    situacao: linha.situacao ?? 'nenhuma',
    adiadaAte: iso(linha.adiadaAte),
    modoIa: linha.modoIa,
    canal: { id: linha.canalId, nome: linha.canalNome, tipo: linha.canalTipo },
    contato: {
      id: linha.contatoId,
      nomePerfil: linha.nomePerfil ?? null,
      telefone: comTelefone ? telefoneDoContato(linha.identificadorExterno) : null,
    },
    pessoa: linha.pessoaId
      ? { id: linha.pessoaId, nome: pessoa?.nome ?? null, situacao: pessoa?.situacao ?? null }
      : null,
    oportunidade: (linha.pessoaId && oportunidades.get(linha.pessoaId)) || null,
    responsavel: linha.responsavelId
      ? { id: linha.responsavelId, nome: linha.responsavelNome ?? null }
      : null,
    // S3-C01: a fila da conversa (posta pelo roteamento); `null` sem fila.
    fila: linha.filaId ? { id: linha.filaId, nome: linha.filaNome ?? null } : null,
    ultimaMensagem: linha.ultimaId
      ? {
          id: linha.ultimaId,
          direcao: linha.ultimaDirecao,
          tipo: linha.ultimaTipo,
          resumo: linha.ultimaResumo ?? null,
          statusEntrega: statusDeSaida(linha.ultimaDirecao, linha.ultimaStatusEntrega),
          envioEstado: linha.ultimaEnvioEstado ?? null,
          em: iso(linha.ultimaEm),
        }
      : null,
    atividadeEm: iso(linha.atividadeEm),
    // S1-D04: a conversa aguarda humano desde quando e por quê (código fixo e termo configurado).
    transbordo: linha.aguardandoHumanoDesde
      ? {
          desde: iso(linha.aguardandoHumanoDesde),
          gatilho: linha.transbordoGatilho ?? null,
          motivo: linha.transbordoMotivo ?? null,
          termo: linha.transbordoTermo ?? null,
        }
      : null,
    // S1-D01: o rascunho do bot pendente (o texto vem de `GET .../rascunho`).
    rascunhoPendenteId: linha.rascunhoPendenteId ?? null,
    // S2-A07 (INB-20): as etiquetas da conversa, por nome (inclui as desativadas depois de postas).
    etiquetas: etiquetas.get(linha.id) ?? [],
    // S3-C04: os instantes do prazo de primeira resposta; `null` desligado ou sem espera.
    sla: sla.get(linha.id) ?? null,
  };
}

/**
 * Tiques só existem na mensagem de saída: a de entrada sai com `statusEntrega: null`.
 *
 * @param {string} direcao
 * @param {string | null} status
 */
const statusDeSaida = (direcao, status) =>
  direcao === DIRECOES_DA_MENSAGEM.SAIDA ? (status ?? null) : null;

/**
 * Completa as linhas com o que vem do CRM (nome da pessoa, oportunidade aberta, telefone visível ao papel).
 *
 * @param {Leitor} leitor
 * @param {any[]} linhas
 */
async function conversasDaResposta(leitor, linhas) {
  const pessoaIds = linhas.map((linha) => linha.pessoaId).filter(Boolean);
  const [pessoas, oportunidades, comTelefone, etiquetas, sla] = await Promise.all([
    pessoasDoCrm(leitor, pessoaIds),
    oportunidadesDoCrm(leitor, pessoaIds),
    telefoneVisivel(leitor),
    listarEtiquetasDasConversas(
      leitor.tenantId,
      linhas.map((linha) => linha.id),
    ),
    slaDasConversas(
      leitor.tenantId,
      linhas.map((linha) => linha.id),
    ),
  ]);

  return linhas.map((linha) =>
    conversaDaResposta(linha, { pessoas, oportunidades, comTelefone, etiquetas, sla }),
  );
}

/**
 * Separa a linha extra (pedida para saber se há próxima página) e escreve o cursor.
 *
 * @param {any[]} linhas
 * @param {number} limite
 * @param {string} ordem
 */
function pagina(linhas, limite, ordem) {
  const itens = linhas.slice(0, limite);
  const ultima = itens[itens.length - 1];
  const temMais = linhas.length > limite;

  return {
    itens,
    proximoCursor: temMais
      ? escreverCursor(ordem, { em: ultima.cursorEm, id: ultima.id, seq: ultima.seq })
      : null,
  };
}

/**
 * GET /atendimento/conversas: as conversas que o leitor vê, da atividade mais recente para a
 * mais antiga, com o recorte (`escopo`) e o status pedidos.
 *
 * O `recorte` (INB-03, `com_bot` ou `aguardando_humano`) soma-se ao escopo e ao status.
 *
 * `busca` (S2-G04) soma-se a tudo isso (escopo, papel, status, etiquetas): texto de mensagem,
 * nome/telefone do contato e pessoa do CRM; cada item volta com `busca` (origem e trecho). O texto
 * da busca nunca é registrado em log.
 *
 * @param {Leitor} leitor
 * @param {{ escopo: string, recorte?: string, status?: string[], etiquetas?: string[], etiquetasModo?: string, fila?: string, busca?: string, limite: number, cursor?: string }} filtro
 * @returns {Promise<{ itens: object[], proximoCursor: string | null }>}
 */
export async function listarConversas(leitor, filtro) {
  const posicao = lerCursor(filtro.cursor, PAGINACAO_DO_INBOX.ORDEM_DAS_CONVERSAS);
  const preparada = filtro.busca ? prepararBusca(filtro.busca) : null;
  const busca = preparada
    ? {
        ...preparada,
        pessoaIds: preparada.termos.length ? await pessoaIdsDaBusca(leitor, filtro.busca) : [],
        comTelefone: await telefoneVisivel(leitor),
      }
    : undefined;
  const linhas = await listarConversasDoInbox(leitor.tenantId, {
    recorte: recorteDoLeitor(leitor, filtro.escopo),
    recorteDoBot: filtro.recorte ?? null,
    status: filtro.status,
    situacao: filtro.situacao,
    etiquetas: filtro.etiquetas,
    etiquetasModo: filtro.etiquetasModo,
    fila: filtro.fila,
    busca,
    posicao,
    quantos: filtro.limite + 1,
    tamanhoDoResumo: RESUMO_DA_ULTIMA_MENSAGEM,
  });
  const { itens, proximoCursor } = pagina(
    linhas,
    filtro.limite,
    PAGINACAO_DO_INBOX.ORDEM_DAS_CONVERSAS,
  );

  // A consulta já recorta; a regra única confere de novo cada linha (defesa em profundidade).
  const visiveis = itens.filter((linha) =>
    podeVerConversa(leitorDaVisibilidade(leitor), { responsavelId: linha.responsavelId ?? null }),
  );

  const conversas = await conversasDaResposta(leitor, visiveis);

  if (!busca) {
    return { itens: conversas, proximoCursor };
  }

  const mensagens = busca.tsquery
    ? await buscarMensagensQueCasam(
        leitor.tenantId,
        conversas.map((conversa) => conversa.id),
        busca.tsquery,
      )
    : [];
  const porConversa = new Map(mensagens.map((mensagem) => [mensagem.conversaId, mensagem]));

  return {
    itens: conversas.map((conversa) => ({
      ...conversa,
      busca: acertoDaBusca(conversa, busca, porConversa.get(conversa.id)),
    })),
    proximoCursor,
  };
}

/**
 * GET /atendimento/conversas/contagens (INB-03): as cinco contagens dos filtros, no recorte de quem
 * pede (EQP-06, `recorteDoLeitor` com o escopo `todas`). Uma consulta só.
 *
 * @param {Leitor} leitor
 * @returns {Promise<{ minhas: number, semDono: number, comBot: number, aguardandoHumano: number, aguardandoAprovacao: number, encerradas: number }>}
 */
export async function contarConversas(leitor) {
  const contagens = await contarConversasDoInbox(leitor.tenantId, {
    recorte: recorteDoLeitor(leitor, ESCOPOS_DA_LISTA.TODAS),
    usuarioId: leitor.userId,
  });

  return {
    [CHAVES_DAS_CONTAGENS.MINHAS]: contagens.minhas,
    [CHAVES_DAS_CONTAGENS.SEM_DONO]: contagens.semDono,
    [CHAVES_DAS_CONTAGENS.COM_BOT]: contagens.comBot,
    [CHAVES_DAS_CONTAGENS.AGUARDANDO_HUMANO]: contagens.aguardandoHumano,
    [CHAVES_DAS_CONTAGENS.AGUARDANDO_APROVACAO]: contagens.aguardandoAprovacao,
    [CHAVES_DAS_CONTAGENS.ENCERRADAS]: contagens.encerradas,
  };
}

/**
 * GET /atendimento/conversas/:conversaId: o cabeçalho da conversa. Inexistente, de outro
 * tenant ou invisível ao leitor: 404.
 *
 * @param {Leitor} leitor
 * @param {string} conversaId
 */
export async function obterConversa(leitor, conversaId) {
  const linha = await buscarConversaDoInbox(leitor.tenantId, conversaId, RESUMO_DA_ULTIMA_MENSAGEM);

  if (
    !linha ||
    !podeVerConversa(leitorDaVisibilidade(leitor), { responsavelId: linha.responsavelId ?? null })
  ) {
    throw erroNaoEncontrado(MENSAGEM_CONVERSA_NAO_ENCONTRADA);
  }

  const [conversa] = await conversasDaResposta(leitor, [linha]);

  return {
    ...conversa,
    criadaEm: iso(linha.criadaEm),
    // S1-A08: fim da janela de 24 h (pode já ter passado), ou `null` se o cliente nunca escreveu.
    janelaAbertaAte: iso(janelaDaConversaGravada(linha.janelaExpiraEm)),
  };
}

/**
 * Quem escreveu a mensagem: o cliente (entrada), o bot (`tipo_envio = 'ia'`, com o nome do
 * assistente, S1-G04), uma pessoa da equipe (`usuario_id`) ou o sistema (automação sem pessoa).
 *
 * @param {any} linha
 */
function autorDaMensagem(linha) {
  if (linha.direcao === DIRECOES_DA_MENSAGEM.ENTRADA) {
    return { tipo: AUTORES_DA_MENSAGEM.CLIENTE, usuarioId: null, nome: null };
  }

  if (linha.tipoEnvio === TIPOS_DE_ENVIO.IA) {
    return {
      tipo: AUTORES_DA_MENSAGEM.BOT,
      usuarioId: null,
      nome: linha.nomeDoAssistente ?? null,
    };
  }

  if (linha.usuarioId) {
    return {
      tipo: AUTORES_DA_MENSAGEM.ATENDENTE,
      usuarioId: linha.usuarioId,
      nome: linha.usuarioNome ?? null,
    };
  }

  return { tipo: AUTORES_DA_MENSAGEM.SISTEMA, usuarioId: null, nome: null };
}

/**
 * A mídia da mensagem: só o id do arquivo (a leitura é pelo C5, que confere a permissão de
 * novo), o MIME, o nome (quando o envio o guardou) e se o arquivo está disponível. Nunca URL.
 *
 * @param {any} linha
 */
function midiaDaMensagem(linha) {
  if (!linha.arquivoId) {
    return null;
  }

  return {
    arquivoId: linha.arquivoId,
    mime: linha.arquivoMime ?? null,
    nome: linha.nomeDoArquivo ?? null,
    disponivel: linha.arquivoEstado === ARQUIVO_DISPONIVEL,
  };
}

/** @param {any} linha */
function mensagemDaResposta(linha) {
  return {
    id: linha.id,
    direcao: linha.direcao,
    tipo: linha.tipo,
    tipoExterno: linha.tipoExterno ?? null,
    conteudo: linha.conteudo ?? null,
    transcricao: linha.transcricao ?? null,
    // S2-D05 e S3-F04: o que o bot leu na foto (`imagem`) ou no PDF (`documento`), para a nota abaixo.
    leituraDaImagem: linha.leituraNota
      ? {
          tipo: linha.leituraTipo,
          nota: linha.leituraNota,
          origem: linha.leituraOrigem ?? 'imagem',
        }
      : null,
    template:
      linha.tipo === TIPOS_DA_MENSAGEM.TEMPLATE && linha.nomeDoTemplate
        ? { nome: linha.nomeDoTemplate }
        : null,
    midia: midiaDaMensagem(linha),
    // S2-D04: o PDF do orçamento que o bot enviou (o rótulo 'Orçamento nº X enviado').
    orcamentoEnviado: linha.orcamentoNumero ? { numero: Number(linha.orcamentoNumero) } : null,
    temFonte: Boolean(linha.temFonte),
    ofensiva: Boolean(linha.ofensivaEm),
    ofensivaEm: linha.ofensivaEm ?? null,
    autor: autorDaMensagem(linha),
    statusEntrega: statusDeSaida(linha.direcao, linha.statusEntrega),
    envioEstado: linha.envioEstado ?? null,
    erroCodigo: linha.erroCodigo ?? null,
    // S1-A05: o `erroCodigo` em português para o atendente, ou `null` sem erro.
    erroMotivo: motivoDoErro(linha.erroCodigo),
    respondendoA: linha.respondendoA ?? null,
    criadaEm: iso(linha.criadaEm),
    // R-28: ordem de gravação (BIGINT em texto); desempata `criadaEm` igual.
    seq: linha.seq ?? null,
  };
}

/**
 * GET /atendimento/conversas/:conversaId/mensagens: da mais nova para a mais antiga. Conversa
 * inexistente, de outro tenant ou invisível ao leitor: 404, antes de ler qualquer mensagem.
 *
 * @param {Leitor} leitor
 * @param {string} conversaId
 * @param {{ limite: number, cursor?: string }} filtro
 * @returns {Promise<{ itens: object[], proximoCursor: string | null }>}
 */
export async function listarMensagens(leitor, conversaId, filtro) {
  const posicao = lerCursor(filtro.cursor, PAGINACAO_DO_INBOX.ORDEM_DAS_MENSAGENS);
  const conversa = await buscarResponsavelDaConversa(leitor.tenantId, conversaId);

  if (!conversa || !podeVerConversa(leitorDaVisibilidade(leitor), conversa)) {
    throw erroNaoEncontrado(MENSAGEM_CONVERSA_NAO_ENCONTRADA);
  }

  const linhas = await listarMensagensDaConversa(leitor.tenantId, {
    conversaId,
    posicao,
    quantos: filtro.limite + 1,
  });
  const { itens, proximoCursor } = pagina(
    linhas,
    filtro.limite,
    PAGINACAO_DO_INBOX.ORDEM_DAS_MENSAGENS,
  );

  return { itens: itens.map(mensagemDaResposta), proximoCursor };
}
