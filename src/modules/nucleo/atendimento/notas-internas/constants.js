/**
 * @file Constantes das notas internas e da menção a colega (S2-G03, INB-06 e INB-07). Espelham os
 * CHECKs da migration 0196.
 *
 * Nota interna NÃO é mensagem: mora em `notas_internas`, sem canal, sem direção e sem id da Meta.
 * Nada do envio, do bot nem do webhook a lê, então ela nunca chega ao cliente.
 */

/** Limites (texto e menções espelham a 0196; o trecho é o que vai no sino). */
export const LIMITES_DAS_NOTAS = Object.freeze({
  TEXTO_MAXIMO: 2000,
  MENCOES_MAXIMO: 10,
  NOTAS_POR_LEITURA: 200,
  TRECHO_DA_NOTIFICACAO: 140,
});

/** `notificacoes.tipo` da menção: o sino abre a conversa por `dados.conversaId`. */
export const TIPO_DE_NOTIFICACAO_DA_MENCAO = 'mencao_na_nota';

/** Mensagens públicas (a tela mostra como vêm). */
export const MENSAGENS_DAS_NOTAS = Object.freeze({
  CONVERSA_NAO_ENCONTRADA: 'Conversa não encontrada',
  NOTA_NAO_ENCONTRADA: 'Nota não encontrada',
  SO_O_AUTOR: 'Só quem escreveu a nota pode editá-la',
  NOTA_MUDOU: 'A nota mudou desde que você a abriu. Confira o texto atual',
  MENCAO_INVALIDA: 'Só dá para mencionar colegas ativos que veem esta conversa',
  TITULO_DA_MENCAO: (autor) => `${autor} mencionou você em uma nota`,
  AUTOR_SEM_NOME: 'Um colega',
});
