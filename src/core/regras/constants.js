/**
 * @file Constantes das regras versionadas por tenant (M8.1 da sprint de negócio).
 */

/** Limites por tenant (decisão do dono, 21/12/2026). */
export const LIMITES_DE_REGRAS = Object.freeze({
  REGRAS_POR_TENANT: 100,
  VERSOES_POR_REGRA: 50,
  NOME: 80,
  DADOS_BYTES: 32_768,
  DADOS_PROFUNDIDADE: 8,
  VERSAO_MAXIMA: 2_147_483_647,
  TIPO: 80,
  TEXTO_ORIGINAL: 2000,
});

/** Quem escreveu o rascunho (`regra_tenant.origem`): com o texto do cliente, o assistente. */
export const ORIGEM_DA_REGRA = Object.freeze({
  DONO: 'dono',
  ASSISTENTE: 'assistente',
});

export const MENSAGENS_DE_REGRAS = Object.freeze({
  NAO_ENCONTRADA: 'Regra não encontrada',
  VERSAO_NAO_ENCONTRADA: 'Versão não encontrada',
  TIPO_DESCONHECIDO: 'Tipo de regra desconhecido',
  DADOS_INVALIDOS: 'Os dados da regra não são válidos para este tipo',
  NOME_DUPLICADO: 'Já existe uma regra com esse nome',
  DADOS_GRANDES: 'Os dados da regra são grandes ou aninhados demais',
  RASCUNHO_PENDENTE:
    'Há uma alteração pendente nesta regra: ative ou descarte antes de restaurar uma versão',
  SEM_RASCUNHO: 'A regra não tem alteração pendente para ativar',
  CONFIRMACAO_OBRIGATORIA:
    'Esta regra mexe com dinheiro: confirme a prévia (previaHash) para ativá-la',
  CONFLITO: 'Já existe uma regra ativa com os mesmos limites',
  PREVIA_DESATUALIZADA: 'A regra mudou depois da prévia: veja a prévia de novo e confirme',
  LIMITE_DE_REGRAS: `O limite é de ${LIMITES_DE_REGRAS.REGRAS_POR_TENANT} regras por empresa`,
  LIMITE_DE_VERSOES: `O limite é de ${LIMITES_DE_REGRAS.VERSOES_POR_REGRA} versões por regra`,
});
