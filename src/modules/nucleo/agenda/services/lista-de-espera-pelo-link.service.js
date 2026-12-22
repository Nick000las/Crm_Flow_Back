/**
 * @file SERVICE: a lista de espera pela página pública do link de autoagendamento (S3-B01 com
 * S3-B02; C14 v1.5), sem login. Quando a semana não tem horário livre, a página oferece entrar na
 * lista com o serviço, o profissional ou a unidade do escopo do link, os dias e a parte do dia. A
 * entrada passa pelo mesmo `entrarNaListaDeEspera` do bot, com origem `link`.
 *
 * Mesma superfície hostil da reserva pela página, com as mesmas regras:
 *
 * - Link que não abre (desligado, revogado, módulo ou flag desligados, tenant suspenso): o mesmo
 *   404 da página. Desligar o link desliga a lista por ele.
 * - A página só oferece a lista quando um aviso pode sair (atendimento e agenda contratados,
 *   canal de WhatsApp ativo e avisos ligados pelo dono); sem isso, o pedido recebe 409 genérico.
 * - A pessoa é casada pelo telefone como na reserva, sem revelar se já existia: o sucesso é sempre
 *   `{ naLista: true }`, seja entrada nova, repetida, igual a uma ativa ou campo-isca.
 * - No máximo `ESPERAS_ATIVAS_POR_TELEFONE` entradas ativas pela página por pessoa, sob a trava da
 *   pessoa (a corrida não fura o limite); o limite geral da pessoa e o telefone ambíguo dão a
 *   mesma recusa genérica.
 * - Contato bloqueado e opt-out não são revelados: a entrada é gravada como qualquer outra e o
 *   atendimento não avisa (a regra dos avisos do S3-B02).
 */
import { AppError } from '#core/errors/app-error.js';
import { obterApiPublica } from '#core/registry/modules.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import {
  buscarEntradaPorChave,
  comTravaDaPessoaNaEspera,
  contarAtivasDaPessoaPelaOrigem,
} from '../adapters/agenda-lista-de-espera.repository.js';
import { TIPOS_RECURSO } from '../constants.js';
import {
  AVISO_DA_LISTA_DE_ESPERA,
  COMO_FUNCIONA_A_LISTA_DE_ESPERA,
  ESCOPOS_DO_LINK,
  LIMITES_DO_LINK as L,
} from '../constants/link-de-agendamento.js';
import {
  LIMITES_DA_ESPERA,
  MOTIVOS_DA_ESPERA,
  ORIGENS_DA_ESPERA,
  PERIODOS_DA_ESPERA,
} from '../constants/lista-de-espera.js';
import {
  catalogoDoLink,
  pessoaDoTelefone,
  resolverLinkPublico,
} from './agendamento-publico.service.js';
import { entrarNaListaDeEspera } from './lista-de-espera.service.js';

/** Quem avisa da vaga (o módulo dos avisos do S3-B02). */
const MODULO_ATENDIMENTO = 'atendimento';

/** Campos de data que o visitante corrige (o resto do 400 vira recusa genérica). */
const CAMPOS_DAS_DATAS = Object.freeze(['dataDe', 'dataAte']);

/** @returns {Record<string, (...args: any[]) => Promise<any>>} */
const apiDoAtendimento = () => /** @type {any} */ (obterApiPublica(MODULO_ATENDIMENTO));

/** Limite por telefone, limite geral da pessoa ou telefone ambíguo: a mesma recusa. */
export const erroEsperaRecusada = () =>
  new AppError({
    statusCode: HTTP_STATUS.CONFLICT,
    code: ERROR_CODES.RESOURCE_CONFLICT,
    message:
      'Não conseguimos pôr você na lista de espera pela página. Fale com a gente pelo WhatsApp.',
  });

/** A empresa não avisa pela lista agora (avisos desligados, sem WhatsApp ou sem atendimento). */
export const erroEsperaIndisponivel = () =>
  new AppError({
    statusCode: HTTP_STATUS.CONFLICT,
    code: ERROR_CODES.RESOURCE_CONFLICT,
    message:
      'A lista de espera não está disponível por aqui agora. Fale com a gente pelo WhatsApp.',
  });

/** Serviço ou profissional fora do escopo do link (ou que deixou de atender): escolher de novo. */
const erroEscolhaDaEspera = () =>
  new AppError({
    statusCode: HTTP_STATUS.CONFLICT,
    code: ERROR_CODES.RESOURCE_CONFLICT,
    message: 'Esse serviço ou profissional não está disponível por aqui. Escolha outro.',
    fields: { servicoId: ['Esse serviço ou profissional não está disponível por aqui.'] },
  });

/**
 * A situação da lista do tenant pelo atendimento, ou `null` se a página não deve oferecer a lista
 * (nenhum aviso sairia). Erro do atendimento vale como não oferecer: nunca promete sem saber.
 *
 * @param {string} tenantId
 * @returns {Promise<{ comTemplate: boolean, validadeDias: number } | null>}
 */
async function situacaoDaLista(tenantId) {
  try {
    const situacao = await apiDoAtendimento().situacaoDaListaDeEsperaParaOLink(tenantId);

    return situacao?.avisosPodemSair
      ? { comTemplate: Boolean(situacao.comTemplate), validadeDias: situacao.validadeDias }
      : null;
  } catch {
    return null;
  }
}

/**
 * Os profissionais que a página oferece na lista: os do escopo que atendem algum serviço, sem as
 * unidades. No link de um profissional, nenhum (é sempre ele).
 *
 * @param {import('./agendamento-publico.service.js').LinkRow} link
 * @param {import('./agendamento-publico.service.js').CatalogoDoLink} catalogo
 */
function profissionaisDaLista(link, catalogo) {
  if (link.escopo === ESCOPOS_DO_LINK.PROFISSIONAL) {
    return [];
  }

  return catalogo.recursos
    .filter((recurso) => recurso.tipo !== TIPOS_RECURSO.UNIDADE)
    .map((recurso) => ({ id: recurso.id, nome: recurso.nome, servicoIds: recurso.servicoIds }));
}

/**
 * O bloco `listaDeEspera` do `GET /public/agendar/:token`, ou `null` quando a página não oferece a
 * lista. O texto de "como funciona" depende só do tenant (com ou sem o template do dono), nunca
 * da pessoa.
 *
 * @param {string} tenantId
 * @param {import('./agendamento-publico.service.js').LinkRow} link
 * @param {import('./agendamento-publico.service.js').CatalogoDoLink} catalogo
 */
export async function listaDeEsperaDaPagina(tenantId, link, catalogo) {
  const situacao = await situacaoDaLista(tenantId);

  if (!situacao || catalogo.servicos.length === 0) {
    return null;
  }

  return {
    periodos: Object.values(PERIODOS_DA_ESPERA),
    diasMaximo: LIMITES_DA_ESPERA.DIAS_DO_PERIODO,
    profissionais: profissionaisDaLista(link, catalogo),
    comoFunciona: situacao.comTemplate
      ? COMO_FUNCIONA_A_LISTA_DE_ESPERA.COM_TEMPLATE
      : COMO_FUNCIONA_A_LISTA_DE_ESPERA.SEM_TEMPLATE,
    aviso: { versao: AVISO_DA_LISTA_DE_ESPERA.VERSAO, texto: AVISO_DA_LISTA_DE_ESPERA.TEXTO },
  };
}

/**
 * O alvo da entrada pelo escopo do link: o serviço tem de estar no catálogo do link; o
 * profissional, se veio, tem de ser do escopo e atender o serviço. No link de unidade, a unidade
 * é a do link; no de profissional, o profissional é sempre o do link.
 *
 * @param {import('./agendamento-publico.service.js').LinkRow} link
 * @param {import('./agendamento-publico.service.js').CatalogoDoLink} catalogo
 * @param {{ servicoId: string, recursoId?: string | null }} corpo
 * @returns {{ servicoId: string, recursoId: string | null, unidadeId: string | null }}
 */
export function alvoDaEsperaNoEscopo(link, catalogo, corpo) {
  const servico = catalogo.servicos.find((item) => item.id === corpo.servicoId);
  const pedido =
    link.escopo === ESCOPOS_DO_LINK.PROFISSIONAL ? link.recurso_id : (corpo.recursoId ?? null);

  if (!servico) {
    throw erroEscolhaDaEspera();
  }

  if (corpo.recursoId && pedido !== corpo.recursoId) {
    throw erroEscolhaDaEspera();
  }

  const unidadeDoLink = link.escopo === ESCOPOS_DO_LINK.UNIDADE ? link.recurso_id : null;

  if (!pedido || pedido === unidadeDoLink) {
    return { servicoId: servico.id, recursoId: null, unidadeId: unidadeDoLink };
  }

  const recurso = catalogo.recursos.find((item) => item.id === pedido);

  if (!recurso?.servicoIds.includes(servico.id)) {
    throw erroEscolhaDaEspera();
  }

  if (recurso.tipo === TIPOS_RECURSO.UNIDADE) {
    return { servicoId: servico.id, recursoId: null, unidadeId: recurso.id };
  }

  return { servicoId: servico.id, recursoId: recurso.id, unidadeId: unidadeDoLink };
}

/**
 * Traduz o erro de `entrarNaListaDeEspera` para a página sem revelar nada da pessoa: o período
 * que já passou e as datas inválidas voltam no campo (dependem só do que foi digitado); o limite
 * da pessoa e o resto do 4xx viram a recusa genérica.
 *
 * @param {unknown} erro
 */
function erroParaAPagina(erro) {
  if (!(erro instanceof AppError) || erro.statusCode >= HTTP_STATUS.INTERNAL_SERVER_ERROR) {
    return erro;
  }

  const motivo = /** @type {any} */ (erro).details?.motivo;

  if (motivo === MOTIVOS_DA_ESPERA.PERIODO_PASSADO) {
    return new AppError({
      statusCode: HTTP_STATUS.BAD_REQUEST,
      code: ERROR_CODES.VALIDATION_ERROR,
      message: 'Esse período já passou',
      fields: { dataAte: ['Esse período já passou. Escolha outros dias.'] },
    });
  }

  const campos = /** @type {Record<string, string[]> | undefined} */ (
    /** @type {any} */ (erro).fields
  );

  if (
    erro.statusCode === HTTP_STATUS.BAD_REQUEST &&
    campos &&
    Object.keys(campos).length > 0 &&
    Object.keys(campos).every((campo) => CAMPOS_DAS_DATAS.includes(campo))
  ) {
    return erro;
  }

  return erroEsperaRecusada();
}

/**
 * @typedef {object} EsperaPublica
 * @property {string} servicoId
 * @property {string | null} [recursoId]
 * @property {string} dataDe
 * @property {string} dataAte
 * @property {string} periodo
 * @property {string} nome
 * @property {string} telefone
 * @property {true} aceite
 * @property {string} chave  uuid gerado pela página a cada tentativa (o duplo clique repete)
 * @property {string} [site]  o campo-isca
 */

/**
 * `POST /public/agendar/:token/lista-de-espera`. Sucesso é sempre `{ naLista: true }`.
 *
 * @param {unknown} token
 * @param {EsperaPublica} corpo
 * @param {{ agora?: Date }} [opcoes]
 * @returns {Promise<{ linkId: string, entradaId: string | null, isca: boolean }>}
 */
export async function entrarNaEsperaPeloLink(token, corpo, opcoes = {}) {
  const agora = opcoes.agora ?? new Date();
  const { tenantId, link } = await resolverLinkPublico(token);

  if (corpo.site) {
    return { linkId: link.id, entradaId: null, isca: true };
  }

  const situacao = await situacaoDaLista(tenantId);

  if (!situacao) {
    throw erroEsperaIndisponivel();
  }

  const alvo = alvoDaEsperaNoEscopo(link, await catalogoDoLink(tenantId, link), corpo);
  // O aceite vai na chave: o link, a versão do aviso aceito e a tentativa da página.
  const chave = `link:${link.id}:a${AVISO_DA_LISTA_DE_ESPERA.VERSAO}:${corpo.chave}`;
  const repetida = await buscarEntradaPorChave(tenantId, chave);

  if (repetida) {
    return { linkId: link.id, entradaId: repetida.id, isca: false };
  }

  const pessoaId = await pessoaDoTelefone(tenantId, corpo, erroEsperaRecusada);
  const resultado = await comTravaDaPessoaNaEspera(
    tenantId,
    pessoaId,
    L.TRAVA_DA_ESPERA,
    async () => {
      const ativas = await contarAtivasDaPessoaPelaOrigem(
        tenantId,
        pessoaId,
        ORIGENS_DA_ESPERA.LINK,
        agora,
      );

      if (ativas >= L.ESPERAS_ATIVAS_POR_TELEFONE) {
        throw erroEsperaRecusada();
      }

      try {
        return await entrarNaListaDeEspera(
          tenantId,
          {
            pessoaId,
            conversaId: null,
            ...alvo,
            dataDe: corpo.dataDe,
            dataAte: corpo.dataAte,
            periodo: corpo.periodo,
            origem: ORIGENS_DA_ESPERA.LINK,
            criadoPorId: null,
            chaveDeIdempotencia: chave,
            validadeDias: situacao.validadeDias,
          },
          { agora },
        );
      } catch (erro) {
        throw erroParaAPagina(erro);
      }
    },
  );

  if (!resultado.travado) {
    throw erroEsperaRecusada();
  }

  return { linkId: link.id, entradaId: resultado.valor.entrada.id, isca: false };
}
