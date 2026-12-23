/**
 * @file Cadastro das rotinas do bot pelo dono (S2-A02, RESP-05): lista, cria, edita com trava de
 * versão, ativa e desativa, apaga, lê o histórico e monta a prévia do que o bot recebe. Confere
 * os limites por tenant, o título único e as ferramentas contra o catálogo do motor (C13); o SQL
 * é do repository.
 * @layer service
 */
import { AppError, erroDeValidacao, erroNaoEncontrado } from '#core/errors/app-error.js';
import { obterFerramenta } from '#modules/nucleo/atendimento/ferramentas/catalogo.js';
import { AUTONOMIAS } from '#modules/nucleo/atendimento/ferramentas/constants.js';
import { menorAutonomia } from '#modules/nucleo/atendimento/ferramentas/definicao.js';
import { listarConfiguracaoDeFerramentas } from '#modules/nucleo/atendimento/ferramentas/services/configuracao.service.js';
import { ferramentasParaOModelo } from '#modules/nucleo/atendimento/ferramentas/services/executor.service.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import {
  apagarRotina,
  atualizarRotina,
  buscarRotina,
  buscarRotinaNaTransacao,
  comTransacaoDasRotinas,
  contarRotinas,
  definirRotinaAtiva,
  inserirRotina,
  listarRotinas,
  listarRotinasAtivas,
  listarVersoes,
  registrarVersao,
  tituloEmUso,
} from '../adapters/rotinas.repository.js';
import { ACOES_DA_VERSAO, CONFLITOS_DA_ROTINA, LIMITES_DAS_ROTINAS } from '../constants.js';
import { lerInterativas, LIMITES_DAS_INTERATIVAS, semCodigo } from '../interativas.js';
import {
  blocoDaLista,
  blocoDoDetalhe,
  comCodigos,
  estimarTokens,
  ferramentasDaRotina,
} from '../prompt.js';

/**
 * Regras (S2-A02 e sprint-2, seção 9):
 *
 * - Só o DONO chega aqui (rota). O tenant vem do token, nunca do corpo.
 * - Rotina nova nasce desativada: nenhuma rotina vem ligada por padrão (AJ04/CFG-03).
 * - Até 30 rotinas por tenant e 10 ativas (a lista curta vai em toda rodada); título único sem
 *   diferenciar maiúsculas. Contados sob a trava do tenant (`comTransacaoDasRotinas`).
 * - Ferramentas só do catálogo do motor; a autonomia da rotina fica limitada ao teto da
 *   ferramenta. A rotina nunca amplia permissão: no bot vale a menor entre ela, a do tenant e o
 *   modo da conversa.
 * - Editar exige a versão lida (trava otimista) e sobe a versão; ativar e desativar não. Cada
 *   mudança grava o retrato no histórico.
 *
 * @typedef {import('../adapters/rotinas.repository.js').LinhaDaRotina} LinhaDaRotina
 * @typedef {import('../adapters/rotinas.repository.js').ConteudoDaRotina} ConteudoDaRotina
 */

const L = LIMITES_DAS_ROTINAS;

/** O que a tela recebe para mostrar os contadores e os limites. */
const LIMITES_NA_RESPOSTA = Object.freeze({
  rotinas: L.ROTINAS,
  ativas: L.ATIVAS,
  titulo: L.TITULO,
  tituloMinimo: L.TITULO_MINIMO,
  quandoUsar: L.QUANDO_USAR,
  quandoUsarMinimo: L.QUANDO_USAR_MINIMO,
  passos: L.PASSOS,
  passosMinimo: L.PASSOS_MINIMO,
  quandoTermina: L.QUANDO_TERMINA,
  ferramentas: L.FERRAMENTAS,
  interativas: Object.freeze({
    porRotina: LIMITES_DAS_INTERATIVAS.POR_ROTINA,
    corpo: LIMITES_DAS_INTERATIVAS.CORPO,
    botoes: LIMITES_DAS_INTERATIVAS.BOTOES,
    tituloDoBotao: LIMITES_DAS_INTERATIVAS.TITULO_DO_BOTAO,
    itens: LIMITES_DAS_INTERATIVAS.ITENS,
    tituloDoItem: LIMITES_DAS_INTERATIVAS.TITULO_DO_ITEM,
    descricaoDoItem: LIMITES_DAS_INTERATIVAS.DESCRICAO_DO_ITEM,
    rotuloDaLista: LIMITES_DAS_INTERATIVAS.ROTULO_DA_LISTA,
  }),
});

/**
 * 409 com `details.codigo` (a tela decide o que mostrar pelo código).
 *
 * @param {string} codigo
 * @param {string} mensagem
 * @param {string} [campo]
 */
export function conflito(codigo, mensagem, campo) {
  return new AppError({
    statusCode: HTTP_STATUS.CONFLICT,
    code: ERROR_CODES.RESOURCE_CONFLICT,
    message: mensagem,
    ...(campo ? { fields: { [campo]: [mensagem] } } : {}),
    details: { codigo },
  });
}

export const naoEncontrada = () =>
  erroNaoEncontrado('Rotina não encontrada. Ela pode ter sido apagada');

/** @param {unknown} valor */
function listaDeFerramentas(valor) {
  return Array.isArray(valor)
    ? valor
        .filter((item) => item && typeof item.nome === 'string')
        .map((item) => ({ nome: item.nome, autonomia: item.autonomia }))
    : [];
}

/**
 * A rotina como a rota devolve.
 *
 * @param {LinhaDaRotina} linha
 */
export function paraResposta(linha) {
  return {
    id: linha.id,
    titulo: linha.titulo,
    quandoUsar: linha.quandoUsar,
    passos: linha.passos,
    quandoTermina: linha.quandoTermina ?? null,
    aoTerminar: linha.aoTerminar,
    ferramentas: listaDeFerramentas(linha.ferramentas),
    interativas: lerInterativas(linha.interativas),
    ativa: linha.ativa,
    // A tela abre o desenho em vez do texto quando a rotina tem um.
    temFluxo: Boolean(linha.grafo),
    versao: linha.versao,
    criadaEm: linha.criadaEm,
    atualizadaEm: linha.atualizadaEm,
    atualizadoPor: linha.atualizadoPorId
      ? { id: linha.atualizadoPorId, nome: linha.atualizadoPorNome ?? null }
      : null,
  };
}

/**
 * Confere as ferramentas contra o catálogo e limita a autonomia de cada uma ao teto dela.
 * Ferramenta que não existe: 400 no campo `ferramentas`.
 *
 * @param {{ nome: string, autonomia: string }[]} ferramentas
 */
export function conferirFerramentas(ferramentas) {
  return ferramentas.map((item) => {
    const ferramenta = obterFerramenta(item.nome);

    if (!ferramenta) {
      throw erroDeValidacao(
        'ferramentas',
        `A ferramenta "${item.nome}" não existe mais. Tire-a da lista e salve de novo`,
      );
    }

    return {
      nome: item.nome,
      autonomia: menorAutonomia(item.autonomia, ferramenta.autonomiaMaxima),
    };
  });
}

/**
 * O conteúdo validado pelo schema, pronto para gravar.
 *
 * @param {ConteudoDaRotina} conteudo
 * @returns {ConteudoDaRotina}
 */
export function conteudoParaGravar(conteudo) {
  return {
    titulo: conteudo.titulo,
    quandoUsar: conteudo.quandoUsar,
    passos: conteudo.passos,
    quandoTermina: conteudo.quandoTermina ?? null,
    aoTerminar: conteudo.aoTerminar,
    ferramentas: conferirFerramentas(conteudo.ferramentas ?? []),
    // Sem o campo (cliente antigo): na criação vira `[]`; na edição o repository mantém as atuais.
    ...(conteudo.interativas ? { interativas: conteudo.interativas.map(semCodigo) } : {}),
  };
}

/**
 * GET: todas as rotinas do tenant e os limites.
 *
 * @param {string} tenantId
 */
export async function listarRotinasDoTenant(tenantId) {
  const linhas = await listarRotinas(tenantId);

  return { itens: linhas.map(paraResposta), limites: LIMITES_NA_RESPOSTA };
}

/**
 * GET de uma rotina.
 *
 * @param {string} tenantId
 * @param {string} id
 */
export async function obterRotina(tenantId, id) {
  const linha = await buscarRotina(tenantId, id);

  if (!linha) {
    throw naoEncontrada();
  }

  return paraResposta(linha);
}

/**
 * POST: cria desativada, na versão 1.
 *
 * @param {string} tenantId
 * @param {{ conteudo: ConteudoDaRotina, usuarioId: string | null }} pedido
 */
export async function criarRotina(tenantId, { conteudo, usuarioId }) {
  const dados = conteudoParaGravar(conteudo);

  const linha = await comTransacaoDasRotinas(tenantId, async (tx) => {
    const { total } = await contarRotinas(tx, tenantId);

    if (total >= L.ROTINAS) {
      throw conflito(
        CONFLITOS_DA_ROTINA.LIMITE_DE_ROTINAS,
        `Você chegou a ${L.ROTINAS} rotinas. Apague uma que não usa para criar outra`,
      );
    }

    if (await tituloEmUso(tx, tenantId, { titulo: dados.titulo })) {
      throw conflito(
        CONFLITOS_DA_ROTINA.TITULO_REPETIDO,
        'Já existe uma rotina com este título. Escolha outro',
        'titulo',
      );
    }

    const id = await inserirRotina(tx, tenantId, { ...dados, usuarioId });

    await registrarVersao(tx, tenantId, { rotinaId: id, acao: ACOES_DA_VERSAO.CRIADA, usuarioId });

    return buscarRotinaNaTransacao(tx, tenantId, id);
  });

  return paraResposta(/** @type {LinhaDaRotina} */ (linha));
}

/**
 * PUT: troca o conteúdo com a versão lida e sobe a versão.
 *
 * @param {string} tenantId
 * @param {string} id
 * @param {{ conteudo: ConteudoDaRotina, versao: number, usuarioId: string | null }} pedido
 */
export async function editarRotina(tenantId, id, { conteudo, versao, usuarioId }) {
  const dados = conteudoParaGravar(conteudo);

  const linha = await comTransacaoDasRotinas(tenantId, async (tx) => {
    const atual = await buscarRotinaNaTransacao(tx, tenantId, id);

    if (!atual) {
      throw naoEncontrada();
    }

    if (atual.versao !== versao) {
      throw conflito(
        CONFLITOS_DA_ROTINA.VERSAO_DESATUALIZADA,
        'Alguém salvou esta rotina antes de você. Recarregue para ver a versão atual',
      );
    }

    if (await tituloEmUso(tx, tenantId, { titulo: dados.titulo, excetoId: id })) {
      throw conflito(
        CONFLITOS_DA_ROTINA.TITULO_REPETIDO,
        'Já existe uma rotina com este título. Escolha outro',
        'titulo',
      );
    }

    await atualizarRotina(tx, tenantId, id, { ...dados, versao, usuarioId });
    await registrarVersao(tx, tenantId, { rotinaId: id, acao: ACOES_DA_VERSAO.EDITADA, usuarioId });

    return buscarRotinaNaTransacao(tx, tenantId, id);
  });

  return paraResposta(/** @type {LinhaDaRotina} */ (linha));
}

/**
 * PUT `/ativa`: liga ou desliga. Ligar além do limite de ativas: 409. Pedir o estado que já
 * está não grava nada.
 *
 * @param {string} tenantId
 * @param {string} id
 * @param {{ ativa: boolean, usuarioId: string | null }} pedido
 */
export async function definirAtivaDaRotina(tenantId, id, { ativa, usuarioId }) {
  const linha = await comTransacaoDasRotinas(tenantId, async (tx) => {
    const atual = await buscarRotinaNaTransacao(tx, tenantId, id);

    if (!atual) {
      throw naoEncontrada();
    }

    if (atual.ativa === ativa) {
      return atual;
    }

    if (ativa) {
      const { ativas } = await contarRotinas(tx, tenantId);

      if (ativas >= L.ATIVAS) {
        throw conflito(
          CONFLITOS_DA_ROTINA.LIMITE_DE_ATIVAS,
          `Já há ${L.ATIVAS} rotinas ativas. Desative uma para ativar esta`,
        );
      }
    }

    await definirRotinaAtiva(tx, tenantId, id, { ativa, usuarioId });

    await registrarVersao(tx, tenantId, {
      rotinaId: id,
      acao: ativa ? ACOES_DA_VERSAO.ATIVADA : ACOES_DA_VERSAO.DESATIVADA,
      usuarioId,
    });

    return buscarRotinaNaTransacao(tx, tenantId, id);
  });

  return paraResposta(/** @type {LinhaDaRotina} */ (linha));
}

/**
 * DELETE: apaga a rotina e o histórico dela. A auditoria de uso fica, com o título.
 *
 * @param {string} tenantId
 * @param {string} id
 */
export async function apagarRotinaDoTenant(tenantId, id) {
  const apagou = await comTransacaoDasRotinas(tenantId, (tx) => apagarRotina(tx, tenantId, id));

  if (!apagou) {
    throw naoEncontrada();
  }

  return { id, removida: true };
}

/**
 * GET `/versoes`: o histórico da rotina (mais recente primeiro).
 *
 * @param {string} tenantId
 * @param {string} id
 */
export async function listarVersoesDaRotina(tenantId, id) {
  if (!(await buscarRotina(tenantId, id))) {
    throw naoEncontrada();
  }

  const linhas = await listarVersoes(tenantId, id, L.VERSOES_NA_LISTA);

  return {
    itens: linhas.map((linha) => ({
      versao: linha.versao,
      acao: linha.acao,
      titulo: linha.titulo,
      ativa: linha.ativa,
      por: linha.usuarioId ? { id: linha.usuarioId, nome: linha.usuarioNome ?? null } : null,
      em: linha.em,
    })),
  };
}

/**
 * POST `/previa`: o que o bot receberia com este rascunho ativo. A lista curta inclui as outras
 * ativas do tenant (o rascunho no lugar da versão salva); o detalhe é o desta rotina. As
 * ferramentas mostram a autonomia que vale (a menor entre rotina, tenant e teto) e se o modelo as
 * recebe hoje.
 *
 * @param {string} tenantId
 * @param {ConteudoDaRotina & { id?: string }} rascunho
 */
export async function previaDaRotina(tenantId, rascunho) {
  const dados = conteudoParaGravar(rascunho);
  const [ativas, configuracao, liberadas] = await Promise.all([
    listarRotinasAtivas(tenantId, L.ATIVAS),
    listarConfiguracaoDeFerramentas(tenantId),
    ferramentasParaOModelo(tenantId),
  ]);
  const esta = { id: rascunho.id ?? 'rascunho', versao: 0, ...dados };
  const outras = ativas
    .filter((rotina) => rotina.id !== rascunho.id)
    .slice(0, L.ATIVAS - 1)
    .map((rotina) => ({ ...rotina, ferramentas: listaDeFerramentas(rotina.ferramentas) }));
  const rotinas = comCodigos([...outras, esta]);
  const comCodigo = /** @type {any} */ (rotinas.at(-1));
  const oferecidas = ferramentasDaRotina(liberadas, esta).map((ferramenta) => ferramenta.nome);
  const lista = blocoDaLista(rotinas);
  const detalhe = blocoDoDetalhe(comCodigo, oferecidas);
  const doTenant = new Map(configuracao.itens.map((item) => [item.nome, item]));

  return {
    lista,
    detalhe,
    tokensEstimados: { lista: estimarTokens(lista), detalhe: estimarTokens(detalhe) },
    ferramentas: dados.ferramentas.map((item) => {
      const config = doTenant.get(item.nome);
      const autonomiaDoTenant = config?.autonomia ?? AUTONOMIAS.DESLIGADO;

      return {
        nome: item.nome,
        descricao: config?.descricao ?? '',
        autonomiaDoTenant,
        autonomiaNaRotina: item.autonomia,
        autonomiaEfetiva: menorAutonomia(item.autonomia, autonomiaDoTenant),
        disponivel: oferecidas.includes(item.nome),
      };
    }),
  };
}
