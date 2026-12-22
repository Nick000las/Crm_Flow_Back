/**
 * @file Configuração dos avisos da lista de espera pelo dono (S3-B02): avisos ligados, quantos
 * interessados por vez, a janela de resposta, a validade da entrada e o template de utilidade
 * aprovado na Meta (nome, idioma e variáveis tipadas).
 */
import { tenantAtivo } from '#modules/nucleo/atendimento/lembretes/services/lembretes.service.js';

import {
  gravarConfiguracao,
  haCanalWhatsappAtivo,
  lerConfiguracao,
} from '../adapters/lista-de-espera.repository.js';
import {
  LIMITES_DA_LISTA_DE_ESPERA as L,
  TEMPLATE_SUGERIDO_DA_LISTA_DE_ESPERA,
  VARIAVEIS_DO_AVISO,
} from '../constants.js';
import { paraAConfiguracao } from '../regras.js';

/**
 * A configuração do tenant (sem linha: o padrão).
 *
 * @param {string} tenantId
 * @returns {Promise<import('../regras.js').ConfiguracaoDaListaDeEspera & { configurada: boolean }>}
 */
export async function carregarConfiguracaoDaListaDeEspera(tenantId) {
  const linha = await lerConfiguracao(tenantId);

  return { ...paraAConfiguracao(linha), configurada: Boolean(linha) };
}

/**
 * O que a tela precisa: a configuração, os limites, as variáveis e o template sugerido para a Meta.
 *
 * @param {string} tenantId
 */
export async function obterConfiguracaoDaListaDeEspera(tenantId) {
  const lida = await carregarConfiguracaoDaListaDeEspera(tenantId);

  return {
    configurada: lida.configurada,
    configuracao: {
      avisosAtivos: lida.avisosAtivos,
      lote: lida.lote,
      janelaRespostaMinutos: lida.janelaRespostaMinutos,
      validadeDias: lida.validadeDias,
      template: lida.template,
    },
    opcoes: {
      lote: { minimo: L.LOTE_MINIMO, maximo: L.LOTE_MAXIMO },
      janelaRespostaMinutos: { minimo: L.JANELA_MINIMA_MIN, maximo: L.JANELA_MAXIMA_MIN },
      validadeDias: { minimo: L.VALIDADE_MINIMA_DIAS, maximo: L.VALIDADE_MAXIMA_DIAS },
      variaveis: VARIAVEIS_DO_AVISO,
    },
    templateSugerido: TEMPLATE_SUGERIDO_DA_LISTA_DE_ESPERA,
  };
}

/**
 * Grava a configuração inteira (o corpo já passou pelo Zod).
 *
 * @param {string} tenantId
 * @param {import('zod').infer<typeof import('../schemas/lista-de-espera.schema.js').configuracaoDaListaDeEsperaSchema>} corpo
 * @param {string} usuarioId
 */
export async function definirConfiguracaoDaListaDeEspera(tenantId, corpo, usuarioId) {
  await gravarConfiguracao(tenantId, { ...corpo, usuarioId });

  return obterConfiguracaoDaListaDeEspera(tenantId);
}

/**
 * C14 v1.5 (lado do atendimento): o que a página pública do link de autoagendamento precisa saber
 * para oferecer a lista de espera sem prometer um aviso que não sai. Só fatos do tenant, nunca da
 * pessoa: `avisosPodemSair` exige o atendimento e a agenda contratados com o canal de WhatsApp
 * (flag e canal ativo) e os avisos ligados pelo dono; `comTemplate` diz se o dono gravou o
 * template para avisar fora da janela de 24 h. `validadeDias` é a validade que o dono escolheu.
 *
 * @param {string} tenantId
 * @returns {Promise<{ avisosPodemSair: boolean, comTemplate: boolean, validadeDias: number }>}
 */
export async function situacaoDaListaDeEsperaParaOLink(tenantId) {
  const [configuracao, ativo, canal] = await Promise.all([
    carregarConfiguracaoDaListaDeEspera(tenantId),
    tenantAtivo(tenantId),
    haCanalWhatsappAtivo(tenantId),
  ]);

  return {
    avisosPodemSair: Boolean(configuracao.avisosAtivos && ativo && canal),
    comTemplate: Boolean(configuracao.template),
    validadeDias: configuracao.validadeDias,
  };
}
