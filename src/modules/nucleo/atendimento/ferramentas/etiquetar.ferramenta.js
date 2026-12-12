/**
 * @file Ferramenta `etiquetar` do bot (S2-A07, INB-20, C13): põe na conversa uma etiqueta que JÁ
 * EXISTE no catálogo do tenant. O bot nunca cria etiqueta: nome inexistente ou etiqueta
 * desativada é recusado (`entrada_invalida` no campo `etiqueta`). Reversível e idempotente
 * (repetir não duplica nem publica de novo), por isso pode chegar a "Faz sozinho"; o padrão é
 * pedir aprovação. É etiqueta de CONVERSA, não tag da pessoa (essa é a ferramenta do CRM).
 */
import { z } from 'zod';

import { ATENDIMENTO_FEATURES, MODULO_ATENDIMENTO } from '../constants.js';
import { LIMITES_DAS_ETIQUETAS, RESULTADOS_DA_ETIQUETA } from '../etiquetas/constants.js';
import { etiquetarPeloBot } from '../etiquetas/services/etiquetas.service.js';
import { AUTONOMIAS, CODIGOS_DA_FERRAMENTA } from './constants.js';
import { ErroDeFerramenta } from './erros.js';

export const NOME_DA_FERRAMENTA_ETIQUETAR = 'etiquetar';

const entrada = z.object({
  etiqueta: z
    .string()
    .trim()
    .min(1)
    .max(LIMITES_DAS_ETIQUETAS.NOME_MAXIMO)
    .describe(
      'nome exato de uma etiqueta que já existe no catálogo da empresa; nunca invente uma etiqueta nova',
    ),
});

const saida = z.object({
  etiquetaId: z.string().uuid(),
  etiqueta: z.string(),
  alterou: z.boolean(),
});

/** @type {import('./definicao.js').DefinicaoDeFerramenta} */
const etiquetar = {
  nome: NOME_DA_FERRAMENTA_ETIQUETAR,
  descricao:
    'Põe uma etiqueta da empresa nesta conversa para a equipe organizar o atendimento ' +
    '(por exemplo, "Reclamação"). Só aceita etiquetas que já existem; se o assunto não ' +
    'combina com nenhuma, não use a ferramenta.',
  entrada,
  saida,
  modulo: MODULO_ATENDIMENTO,
  feature: ATENDIMENTO_FEATURES.INBOX,
  acaoC2: null,
  autonomiaPadrao: AUTONOMIAS.SOMBRA,
  autonomiaMaxima: AUTONOMIAS.AUTONOMO,
  reversivel: true,
  idempotente: true,
  async executar({ tenantId, conversaId, entrada: dados }) {
    const { resultado, etiqueta } = await etiquetarPeloBot({
      tenantId,
      conversaId,
      nome: String(dados.etiqueta),
    });

    // Nome que não está no catálogo, ou etiqueta desativada: recusa, nunca cria.
    if (
      resultado === RESULTADOS_DA_ETIQUETA.SEM_ETIQUETA ||
      resultado === RESULTADOS_DA_ETIQUETA.DESATIVADA
    ) {
      throw new ErroDeFerramenta(CODIGOS_DA_FERRAMENTA.ENTRADA_INVALIDA, { campos: ['etiqueta'] });
    }

    if (
      resultado !== RESULTADOS_DA_ETIQUETA.APLICADA &&
      resultado !== RESULTADOS_DA_ETIQUETA.JA_ESTAVA
    ) {
      // Conversa que sumiu ou já no limite de etiquetas: falha sem efeito.
      throw new ErroDeFerramenta(CODIGOS_DA_FERRAMENTA.FALHA_NA_EXECUCAO);
    }

    return {
      etiquetaId: etiqueta.id,
      etiqueta: etiqueta.nome,
      alterou: resultado === RESULTADOS_DA_ETIQUETA.APLICADA,
    };
  },
  resumoParaHumano: (dados) => `Pôr a etiqueta "${dados.etiqueta}" nesta conversa`,
};

export default etiquetar;
