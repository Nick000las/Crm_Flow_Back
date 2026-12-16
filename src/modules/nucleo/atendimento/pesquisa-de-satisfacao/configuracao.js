/**
 * @file A configuração da pesquisa de satisfação por tenant (S2-A18): liga/desliga (desligada por
 * padrão, em todo segmento) e o texto da pergunta. Só declara e valida; quem lê e grava é
 * `#core/configuracao-tenant`.
 */
import { z } from 'zod';

import {
  CHAVE_DA_PESQUISA,
  LIMITES_DA_PESQUISA,
  MENSAGENS_DA_PESQUISA,
  TEXTO_PADRAO_DA_PESQUISA,
} from './constants.js';

/** @typedef {{ ativo: boolean, texto: string }} ConfiguracaoDaPesquisa */

export const pesquisaSchema = z
  .object({
    ativo: z.boolean({ invalid_type_error: 'Escolha ligar ou desligar' }),
    texto: z
      .string({ required_error: MENSAGENS_DA_PESQUISA.TEXTO_CURTO })
      .trim()
      .min(LIMITES_DA_PESQUISA.TEXTO_MINIMO, MENSAGENS_DA_PESQUISA.TEXTO_CURTO)
      .max(LIMITES_DA_PESQUISA.TEXTO_MAXIMO, MENSAGENS_DA_PESQUISA.TEXTO_LONGO),
  })
  .strict();

/** @type {ConfiguracaoDaPesquisa} */
export const PADRAO_DA_PESQUISA = Object.freeze({ ativo: false, texto: TEXTO_PADRAO_DA_PESQUISA });

/** @type {import('#core/configuracao-tenant/registro.js').ChaveDeConfiguracao} */
export const CONFIGURACAO_DA_PESQUISA = {
  id: CHAVE_DA_PESQUISA,
  descricao:
    'Pesquisa de satisfação depois do atendimento: liga/desliga (desligada por padrão) e o texto da pergunta de 1 a 5.',
  esquema: pesquisaSchema,
  versaoEsquema: 1,
  padroes: { generico: PADRAO_DA_PESQUISA },
};

/**
 * O valor lido. Fora do esquema: o padrão (desligada), para nunca mandar pergunta sem querer.
 *
 * @param {unknown} valor
 * @returns {ConfiguracaoDaPesquisa}
 */
export function configuracaoDoValor(valor) {
  const lido = pesquisaSchema.safeParse(valor);

  return lido.success ? lido.data : PADRAO_DA_PESQUISA;
}
