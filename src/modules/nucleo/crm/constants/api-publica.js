/**
 * @file API pública do CRM para o atendimento (C3 e C7, docs/bot/contratos.md). Os textos e valores aqui são os do contrato: o atendimento dep…
 */
import { ACOES_DUPLICIDADE } from './duplicidade.js';
import { ORIGENS_REGISTRO } from './lgpd.js';

/**
 * API pública do CRM para o atendimento (C3 e C7, docs/bot/contratos.md).
 * Os textos e valores aqui são os do contrato: o atendimento depende deles.
 */

/** Canal da conversa → origem do registro da pessoa criada por ele. */
export const ORIGEM_DO_CANAL = Object.freeze({
  whatsapp: ORIGENS_REGISTRO.WHATSAPP,
  instagram: ORIGENS_REGISTRO.INSTAGRAM,
});

/** `canal` de `identificarOuCriarPessoa` e `origem` de `registrarOptOut`. */
export const CANAIS_DO_ATENDIMENTO = Object.freeze(Object.keys(ORIGEM_DO_CANAL));

/**
 * Na criação pelo canal, telefone e nome entram só com `pessoa.criar`, sem
 * olhar a permissão por campo (decisão do dono, 28/11/2026). O resto segue a
 * permissão por campo.
 */
export const CAMPOS_DA_CRIACAO_PELO_CANAL = Object.freeze(['nome', 'telefone']);

/**
 * A regra de duplicidade (M7) que decide quando o telefone acha mais de uma
 * pessoa: a do próprio telefone (`CAMPOS_DUPLICIDADE`).
 */
export const CAMPO_DE_DUPLICIDADE_DO_CANAL = 'telefone';

/**
 * `duplicidade.acao` quando o telefone acha mais de uma pessoa e não há regra
 * de duplicidade ligada: volta a mais antiga e os candidatos, só para informar
 * (decisão do dono, 28/11/2026).
 */
export const ACAO_INFORMAR_DUPLICIDADE = 'informar';

/** `duplicidade.acao` do contrato → a ação da regra (M7). */
export const ACAO_DE_DUPLICIDADE_NO_CONTRATO = Object.freeze({
  [ACOES_DUPLICIDADE.AVISAR]: 'avisar',
  [ACOES_DUPLICIDADE.BLOQUEAR]: 'bloquear',
});

/**
 * `situacao` de `lerContextoPessoa`. Na lixeira, a pessoa não existe (404).
 * O `cicloDeVida` é o estágio do FC4 (`CICLOS_DE_VIDA`).
 */
export const SITUACOES_DA_PESSOA_NA_API = Object.freeze({
  ATIVA: 'ativa',
  ARQUIVADA: 'arquivada',
  ANONIMIZADA: 'anonimizada',
});

/** `motivo` de `podeReceberMarketing`. A lixeira conta como arquivada. */
export const MOTIVOS_SEM_MARKETING = Object.freeze({
  OPT_OUT: 'opt_out',
  ANONIMIZADA: 'anonimizada',
  ARQUIVADA: 'arquivada',
});

/**
 * Chaves que `atualizarCamposPessoa` recusa, com a função que faz isso. Cada
 * uma tem ação própria: tag (`tag.alterar`), status (`oportunidade.mover`,
 * `ganhar`, `perder`) e opt-out (direito do titular). `ignorarDuplicados`: o
 * Assistente nunca passa por cima do aviso de duplicidade.
 */
export const CHAVES_FORA_DA_EDICAO_PELA_API = Object.freeze({
  tags: 'Use adicionarTags ou removerTags para alterar as tags',
  status: 'Use moverOportunidade para mudar o status',
  funilEstagioId: 'Use moverOportunidade para mudar o status',
  optOutMarketing: 'Use registrarOptOut para registrar o opt-out',
  ignorarDuplicados: 'O Assistente não ignora o aviso de duplicidade',
});

export const MENSAGENS_API_PUBLICA = Object.freeze({
  PESSOA_ARQUIVADA: 'A pessoa está arquivada: desarquive para alterá-la',
  TAGS_DESCONHECIDAS: 'Tags que não existem nesta conta',
  ATOR_INVALIDO: 'Ator inválido',
  REVISE_OS_CAMPOS: 'Revise os campos destacados',
  TELEFONE_OBRIGATORIO: 'Informe o telefone: por enquanto, a pessoa é identificada só por ele',
  TELEFONE_INVALIDO: 'Informe um telefone com DDD ou com + e o código do país',
  TELEFONE_OCUPADO: 'Outra conversa está identificando este telefone. Tente de novo.',
  SOMENTE_EQUIPE_VINCULA: 'Só quem está na equipe pode buscar pessoas para vincular a conversa',
});

/** S1-E06: busca para vínculo manual. Limites do contrato C3 v2. */
export const BUSCA_PARA_VINCULO = Object.freeze({
  BUSCA_MIN_LENGTH: 2,
  LIMITE_MINIMO: 1,
  LIMITE_PADRAO: 10,
  LIMITE_MAXIMO: 20,
  IDS_MAXIMO: 20,
});

/**
 * Trava por (tenant, chave do telefone) em `identificarOuCriarPessoa`: duas
 * mensagens do mesmo número ao mesmo tempo criam uma pessoa só. Quem segura a
 * trava tem até `DURACAO_MS` para buscar e criar; quem espera tenta de novo a
 * cada `INTERVALO_MS`, sem segurar conexão, até `TENTATIVAS` vezes.
 */
export const TRAVA_DO_TELEFONE = Object.freeze({
  PREFIXO: 'crm-telefone',
  DURACAO_MS: 30_000,
  INTERVALO_MS: 100,
  TENTATIVAS: 300,
});
