/**
 * @file Constantes das perguntas sem resposta (S2-C06, BC-07, MET-11): as situações e os sinais
 * espelham os CHECKs da migration 0178 (mudar um é mudar o outro), os limites de armazenamento, a
 * retenção e o limiar do agrupamento por semelhança.
 */
import { ROLES } from '#shared/constants/index.js';

export const PREFIXO_DO_LOG = '[atendimento][lacunas]';

/** Só o DONO vê e decide (como o resto da base de conhecimento). */
export const PAPEIS_DAS_LACUNAS = Object.freeze([ROLES.DONO]);

export const URL_BASE_DAS_LACUNAS = '/atendimento/conhecimento/lacunas';

/** `lacunas_de_conhecimento.situacao`. */
export const SITUACOES_DA_LACUNA = Object.freeze({
  ABERTA: 'aberta',
  IGNORADA: 'ignorada',
  RESOLVIDA: 'resolvida',
});

/** `lacunas_de_conhecimento_ocorrencias.sinal`: por que a rodada contou como falta de conteúdo. */
export const SINAIS_DA_LACUNA = Object.freeze({
  /** O bot transbordou com `"motivo": "sem_informacao"` (BC-05). */
  SEM_INFORMACAO: 'sem_informacao',
  /** O JSON da decisão trouxe `"sem_conteudo": true` (o bot disse que não tem a informação). */
  SEM_CONTEUDO: 'sem_conteudo',
});

/** Por que a rodada não virou ocorrência (retorno e log; nunca texto do cliente). */
export const MOTIVOS_DE_NAO_REGISTRAR = Object.freeze({
  SEM_BUSCA: 'sem_busca',
  ACHOU_TRECHO: 'achou_trecho',
  PERGUNTA_TRIVIAL: 'pergunta_trivial',
  SEM_SINAL: 'sem_sinal',
  SEM_RODADA: 'sem_rodada',
  JA_REGISTRADA: 'ja_registrada',
  IGNORADA: 'grupo_ignorado',
  LIMITE_DE_GRUPOS: 'limite_de_grupos',
});

export const LIMITES_DAS_LACUNAS = Object.freeze({
  /** Grupos por tenant (abertos, ignorados e resolvidos). Cheio: pergunta nova não entra. */
  GRUPOS_POR_TENANT: 300,
  /** Ocorrências guardadas por grupo (a mais antiga sai; `total` continua contando). */
  OCORRENCIAS_POR_GRUPO: 200,
  /** Tamanho da pergunta representativa (já mascarada). */
  PERGUNTA: 200,
  /** Termos guardados por grupo (a comparação usa estes). */
  TERMOS: 12,
  /** Linhas da lista do dono. */
  LISTA: 50,
  /** Sem nova ocorrência por este tempo, o grupo é apagado. */
  RETENCAO_DIAS: 90,
});

/** As duas janelas mostradas ao dono. */
export const JANELAS_EM_DIAS = Object.freeze({ CURTA: 7, LONGA: 30 });

export const MS_POR_DIA = 86_400_000;

/** Agrupamento: coeficiente de Jaccard entre os termos, a partir do qual duas perguntas são o mesmo assunto. */
export const AGRUPAMENTO = Object.freeze({
  LIMIAR_DE_JACCARD: 0.5,
  /** O termo é cortado neste tamanho: "aceita" e "aceitam", "entrega" e "entregas" viram o mesmo. */
  RAIZ_DO_TERMO: 6,
  TERMO_MINIMO: 3,
});

/** Um período entre rodadas do job de retenção: o do worker de atendimento (uma por dia). */
export const CODIGOS_DAS_LACUNAS = Object.freeze({
  NAO_ENCONTRADA: 'lacuna_nao_encontrada',
});

/** S3-F08: limites do documento criado a partir de uma pergunta. */
export const LIMITES_DO_DOCUMENTO_DA_LACUNA = Object.freeze({
  TITULO_MAXIMO: 120,
  TEXTO_MAXIMO: 20_000,
});

export const MENSAGEM_NAO_ENCONTRADA = 'Esta pergunta não está mais na lista.';
