/**
 * @file Constantes da busca híbrida na base de conhecimento (S2-C03, C11 v2): limites da
 * consulta, da fusão dos rankings (RRF), do bloco no prompt, do cache e os modos da busca.
 * Os valores fechados espelham os CHECKs da migration 0160: mudar um é mudar o outro.
 */

/** Limites da pergunta que vira consulta e de quando a busca nem roda. */
export const CONSULTA = Object.freeze({
  /** A pergunta normalizada é cortada aqui (custo do embedding e da busca textual). */
  CARACTERES_MAXIMOS: 300,
  /** Menos que isso (sem acento, sem pontuação): pergunta trivial, sem busca. */
  CARACTERES_MINIMOS: 6,
  /** Termos da busca textual (OR entre eles). */
  TERMOS_MAXIMOS: 12,
  /** Termo com menos letras não entra na busca textual (o dicionário português já tira as palavras vazias). */
  TERMO_MINIMO: 3,
});

/**
 * Mensagens que não perguntam nada: saudação, confirmação, agradecimento. Comparadas com o texto
 * normalizado inteiro (sem acento, minúsculo, sem pontuação).
 */
export const MENSAGENS_TRIVIAIS = Object.freeze(
  new Set([
    'oi',
    'ola',
    'oie',
    'opa',
    'ok',
    'okay',
    'sim',
    'nao',
    'blz',
    'beleza',
    'certo',
    'combinado',
    'entendi',
    'obrigado',
    'obrigada',
    'obg',
    'valeu',
    'vlw',
    'show',
    'perfeito',
    'otimo',
    'bom dia',
    'boa tarde',
    'boa noite',
    'tudo bem',
    'tudo bom',
    'oi tudo bem',
    'ola tudo bem',
    'ok obrigado',
    'ok obrigada',
    'muito obrigado',
    'muito obrigada',
    'tchau',
    'ate logo',
    'ate mais',
  ]),
);

/** Fusão dos dois rankings (Reciprocal Rank Fusion) e ajustes de preferência. */
export const FUSAO = Object.freeze({
  /** Constante do RRF (Cormack et al., 2009): pontuação = soma de peso / (K + posição). */
  K: 60,
  PESO_VETOR: 1,
  PESO_TEXTO: 1,
  /** Candidatos de cada ranking antes da fusão. */
  CANDIDATOS_POR_RANKING: 20,
  /** Documento marcado como FAQ ou política (decisão 1 dos ajustes): preferido. */
  FATOR_CATEGORIA_PREFERIDA: 1.2,
  /** Trecho que parece tabela de preço: rebaixado (o RAG não é fonte de preço). */
  FATOR_TABELA_DE_PRECO: 0.5,
  CASAS_DA_PONTUACAO: 4,
  BASE_DECIMAL: 10,
  /** HNSW: candidatos varridos por busca (o padrão do pgvector é 40). */
  EF_SEARCH: 100,
});

/** Categorias do documento (`documentos_conhecimento.categoria`, 0160). */
export const CATEGORIAS_DO_DOCUMENTO = Object.freeze({
  FAQ: 'faq',
  POLITICA: 'politica',
  GERAL: 'geral',
});

/** As que a busca prefere (decisão 1: o RAG é fonte de FAQ e política). */
export const CATEGORIAS_PREFERIDAS = Object.freeze([
  CATEGORIAS_DO_DOCUMENTO.FAQ,
  CATEGORIAS_DO_DOCUMENTO.POLITICA,
]);

/** Heurística da tabela de preço: tantos valores em reais no trecho, ou tal fração das linhas. */
export const TABELA_DE_PRECO = Object.freeze({
  VALORES_MINIMOS: 3,
  FRACAO_DAS_LINHAS: 0.3,
  LINHAS_MINIMAS: 3,
});

/** O que vai ao prompt (medido no C6: ver docs/produto/atendimento.md). */
export const BLOCO = Object.freeze({
  /** Top-k: trechos no prompt. */
  TRECHOS: 4,
  /** Cada trecho é cortado aqui (o trecho do S2-C01 tem até ~2.000 caracteres). */
  CARACTERES_POR_TRECHO: 900,
  /** Teto do bloco inteiro em tokens estimados (o trecho que estoura não entra). */
  TOKENS_MAXIMOS: 1_000,
  /** Mesma estimativa da divisão em trechos (S2-C01). */
  CARACTERES_POR_TOKEN: 4,
  TITULO_MAXIMO: 80,
  ABRE: '<base_de_conhecimento>',
  FECHA: '</base_de_conhecimento>',
});

/** Cache curto (Redis compartilhado; `Map` por processo em dev e teste). */
export const CACHE_DA_BUSCA = Object.freeze({
  PREFIXO: 'atendimento:conhecimento',
  /** Embedding da pergunta por (tenant, texto normalizado). */
  VETOR_TTL_S: 600,
  /** "O tenant tem documento ativo?": sem documento, nem banco nem provedor por rodada. */
  ATIVOS_TTL_S: 60,
  /** Embeddings indisponíveis (sem chave, IA barrada): só texto por este tempo, sem nova tentativa. */
  SEM_VETOR_TTL_S: 60,
  /** O vetor guardado com menos casas (o JSON fica ~3 vezes menor; o ranking não muda). */
  CASAS_DO_VETOR: 6,
});

/** Como a busca rodou (vai para a auditoria da rodada). */
export const MODOS_DA_BUSCA = Object.freeze({
  HIBRIDA: 'hibrida',
  /** Sem vetor da pergunta (sem chave, IA barrada ou provedor fora): só a busca textual. */
  TEXTO: 'texto',
  /** Não buscou: pergunta trivial ou vazia, ou o tenant não tem documento ativo. */
  PULADA: 'pulada',
});

/** Por que a busca pulou ou degradou (lista fechada; vai para log e auditoria, nunca texto). */
export const MOTIVOS_DA_BUSCA = Object.freeze({
  SEM_PERGUNTA: 'sem_pergunta',
  PERGUNTA_TRIVIAL: 'pergunta_trivial',
  SEM_DOCUMENTOS: 'sem_documentos',
  /** Sem `IA_MODELO_EMBEDDINGS` ou chave (`OPENAI_API_KEY` ausente). */
  EMBEDDINGS_NAO_CONFIGURADOS: 'embeddings_nao_configurados',
  /** `podeUsarIA` barrou (teto do mês, flag). */
  IA_BLOQUEADA: 'ia_bloqueada',
  FALHA_NOS_EMBEDDINGS: 'falha_nos_embeddings',
});

/** Prefixo dos logs (só ids, modos e códigos; nunca pergunta nem texto de documento). */
export const PREFIXO_DO_LOG = '[atendimento] conhecimento:';
