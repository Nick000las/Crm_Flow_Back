/**
 * @file A configuração do comportamento do bot por tenant (S2-G09, chave S2-A18): irritação vira
 * transbordo, resposta citada, resposta longa dividida e o "ainda está aí?". Tudo nasce
 * desligado, em todo segmento. Só declara e valida; quem lê e grava é `#core/configuracao-tenant`
 * (com versão, autor e histórico).
 */
import { z } from 'zod';

import { AINDA_ESTA_AI, CHAVE_DO_COMPORTAMENTO } from './constants.js';

/**
 * @typedef {{
 *   irritacaoVaiParaHumano: boolean,
 *   responderCitando: boolean,
 *   dividirRespostaLonga: boolean,
 *   aindaEstaAi: { ligado: boolean, minutos: number, texto: string },
 * }} ComportamentoDoBot
 */

const ligadoOuDesligado = z.boolean({ invalid_type_error: 'Escolha ligado ou desligado' });

export const comportamentoSchema = z
  .object({
    irritacaoVaiParaHumano: ligadoOuDesligado,
    responderCitando: ligadoOuDesligado,
    dividirRespostaLonga: ligadoOuDesligado,
    aindaEstaAi: z
      .object({
        ligado: ligadoOuDesligado,
        minutos: z
          .number({ invalid_type_error: 'Informe os minutos em número' })
          .int('Use minutos inteiros')
          .min(AINDA_ESTA_AI.MINUTOS_MIN, `Espere pelo menos ${AINDA_ESTA_AI.MINUTOS_MIN} minutos`)
          .max(
            AINDA_ESTA_AI.MINUTOS_MAX,
            `Espere no máximo ${AINDA_ESTA_AI.MINUTOS_MAX} minutos (a janela do WhatsApp é de 24 h)`,
          ),
        // Vazio = o texto padrão.
        texto: z
          .string({ invalid_type_error: 'O texto deve ser um texto' })
          .trim()
          .max(AINDA_ESTA_AI.TEXTO_MAX, `O texto aceita até ${AINDA_ESTA_AI.TEXTO_MAX} caracteres`),
      })
      .strict(),
  })
  .strict();

/** @type {ComportamentoDoBot} */
export const PADRAO_DO_COMPORTAMENTO = Object.freeze({
  irritacaoVaiParaHumano: false,
  responderCitando: false,
  dividirRespostaLonga: false,
  aindaEstaAi: Object.freeze({ ligado: false, minutos: AINDA_ESTA_AI.MINUTOS_PADRAO, texto: '' }),
});

/** @type {import('#core/configuracao-tenant/registro.js').ChaveDeConfiguracao} */
export const CONFIGURACAO_DO_COMPORTAMENTO = {
  id: CHAVE_DO_COMPORTAMENTO,
  descricao:
    'Comportamento do bot: irritação do cliente vai para a equipe, resposta citada, resposta longa em mensagens curtas e o "ainda está aí?" (tudo desligado por padrão).',
  esquema: comportamentoSchema,
  versaoEsquema: 1,
  padroes: { generico: PADRAO_DO_COMPORTAMENTO },
};

/**
 * O valor lido. Fora do esquema: o padrão (tudo desligado), para nunca ligar nada sem querer.
 *
 * @param {unknown} valor
 * @returns {ComportamentoDoBot}
 */
export function comportamentoDoValor(valor) {
  const lido = comportamentoSchema.safeParse(valor);

  return lido.success ? lido.data : PADRAO_DO_COMPORTAMENTO;
}

/**
 * O texto do "ainda está aí?": o do dono ou o padrão.
 *
 * @param {ComportamentoDoBot} comportamento
 */
export function textoDoAindaEstaAi(comportamento) {
  return comportamento.aindaEstaAi.texto.trim() || AINDA_ESTA_AI.TEXTO_PADRAO;
}
