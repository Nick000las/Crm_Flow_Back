/**
 * @file Os arquivos ativos da biblioteca para o prompt (S2-D01): lê os ativos do tenant e monta o
 * bloco "Arquivos que você pode enviar". Só é chamado quando a ferramenta `enviar_arquivo` foi
 * oferecida ao modelo.
 * @layer service
 */
import { listarAtivosParaOPrompt } from '#modules/nucleo/atendimento/arquivos-enviaveis/adapters/arquivos-enviaveis.repository.js';
import { LIMITES_NO_PROMPT } from '#modules/nucleo/atendimento/arquivos-enviaveis/constants.js';

import {
  blocoDosArquivos,
  NOME_DA_FERRAMENTA_ENVIAR_ARQUIVO,
} from '../arquivos/prompt-dos-arquivos.js';

/**
 * Alguma das ferramentas oferecidas envia arquivo? (só então o bloco entra no prompt).
 *
 * @param {readonly string[]} nomes
 */
export function precisaDosArquivosEnviaveis(nomes) {
  return (nomes ?? []).includes(NOME_DA_FERRAMENTA_ENVIAR_ARQUIVO);
}

/**
 * O bloco do prompt com os arquivos ativos, ou `null` sem nenhum. Lança no erro de leitura
 * (quem chama segue sem o bloco, e a ferramenta não consegue escolher nada).
 *
 * @param {string} tenantId
 * @returns {Promise<string | null>}
 */
export async function lerArquivosEnviaveis(tenantId) {
  const itens = await listarAtivosParaOPrompt(tenantId, LIMITES_NO_PROMPT.ITENS);

  return blocoDosArquivos(itens);
}
