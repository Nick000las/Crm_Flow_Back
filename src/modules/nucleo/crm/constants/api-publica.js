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

/**
 * S3-B01: origem do registro da pessoa criada pelo link público de autoagendamento da agenda
 * (a página é um formulário na web; `formulario` estava reservada para isso).
 */
export const ORIGEM_DO_AGENDAMENTO_PELO_LINK = ORIGENS_REGISTRO.FORMULARIO;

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
  status: 'Use moverOportunidade para mudar a etapa',
  funilEstagioId: 'Use moverOportunidade para mudar a etapa',
  optOutMarketing: 'Use registrarOptOut para registrar o opt-out',
  ignorarDuplicados: 'O Assistente não ignora o aviso de duplicidade',
});

/**
 * S1-B11: `details.motivo` do 409 de escrita recusada (C3 v2). O atendimento
 * distingue arquivada de anonimizada por aqui, sem ler texto.
 */
export const MOTIVOS_DE_RECUSA_DA_ESCRITA = Object.freeze({
  ARQUIVADA: 'pessoa_arquivada',
  ANONIMIZADA: 'pessoa_anonimizada',
});

/** `details.codigo` estável do 409 de pessoa arquivada. */
export const CODIGO_PESSOA_ARQUIVADA = 'PESSOA_ARQUIVADA';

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

/**
 * S1-B06 (CRM-02): por que um campo extraído da conversa não foi gravado por
 * `gravarCamposPeloBot`. `campo_nao_liberado` e `possivel_duplicidade` viram
 * pendência para o atendente (o valor volta junto); os outros só são recusados.
 */
export const MOTIVOS_CAMPO_DO_BOT = Object.freeze({
  CAMPO_NAO_LIBERADO: 'campo_nao_liberado',
  POSSIVEL_DUPLICIDADE: 'possivel_duplicidade',
  CAMPO_INEXISTENTE: 'campo_inexistente',
  CAMPO_FORA_DA_EXTRACAO: 'campo_fora_da_extracao',
  VALOR_INVALIDO: 'valor_invalido',
  /**
   * S2-AJ03 (`protegerPreenchidos`): o campo já tem outro valor que uma pessoa (ou o sistema)
   * gravou; o Assistente nunca sobrescreve. Pendência, com o valor extraído.
   */
  CAMPO_PREENCHIDO: 'campo_preenchido',
});

/**
 * S2-AJ03: o alvo da leitura de autoria (`lerAutoresDosCampos`) que representa a criação da
 * pessoa (o campo que nunca mudou foi escrito por quem a criou).
 */
export const ALVO_DA_CRIACAO = '(criacao)';

/**
 * Chaves que a extração nunca grava, mesmo liberadas ao BOT: as que têm função
 * própria na API (`CHAVES_FORA_DA_EDICAO_PELA_API`), o responsável (ação
 * própria) e os campos que o back calcula (score, primeiro nome).
 */
export const CHAVES_FORA_DA_EXTRACAO = Object.freeze([
  ...Object.keys(CHAVES_FORA_DA_EDICAO_PELA_API),
  'usuarioResponsavelId',
  'leadScore',
  'primeiroNome',
]);

/** Marca no histórico (`detalhes.origem`) da edição feita pela extração da conversa. */
export const ORIGEM_DA_EXTRACAO = 'extracao_da_conversa';

/**
 * S1-C04 (ENT-14): tipos de campo que `listarCamposDaExtracao` não oferece ao bot, mesmo
 * liberados: o valor é um id interno (usuário), que a conversa nunca traz.
 */
export const TIPOS_FORA_DA_PROPOSTA = Object.freeze(['usuario']);

/** Quantos campos uma chamada de `gravarCamposPeloBot` aceita (uma rodada do bot). */
export const CAMPOS_EXTRAIDOS_MAXIMO = 50;

/**
 * S1-B09 (CRM-05): as tags que `listarTagsDoBot` oferece ao bot (só ativas). O campo Tags tem de
 * estar liberado para edição na coluna BOT; acima do teto, as primeiras pela ordem da lista.
 */
export const TAGS_DO_BOT = Object.freeze({
  CAMPO: 'tags',
  MAXIMO: 100,
});

export const MENSAGENS_CAMPOS_DO_BOT = Object.freeze({
  SOMENTE_BOT: 'Só o Assistente grava campos extraídos da conversa',
  CAMPOS_OBRIGATORIOS: 'Informe ao menos um campo extraído',
  CAMPOS_EM_OBJETO: 'Informe os campos como um objeto { chave: valor }',
  CAMPO_INEXISTENTE: 'Campo que não existe nesta conta',
  CAMPO_FORA_DA_EXTRACAO: 'Este campo não é gravado pela extração da conversa',
  VALOR_VAZIO: 'O Assistente não limpa campos: informe um valor',
  VALOR_INVALIDO: 'Valor inválido para o tipo do campo',
  NAO_LIBERADO: 'Campo não liberado ao Assistente: fica para o atendente',
  POSSIVEL_DUPLICIDADE: 'Outra pessoa já tem este dado: fica para o atendente',
  CAMPO_PREENCHIDO: 'O campo já foi preenchido por uma pessoa: fica para o atendente',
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

/**
 * S1-B10: o resumo da conversa vira uma atividade concluída do tipo WhatsApp
 * (`tipo_atividade`, opção semeada). Sem coluna de referência (sem migration),
 * a idempotência vem da última linha das notas: `MARCA` + conversa (+ período).
 * O texto do resumo cabe em `LIMITES_ATIVIDADE.NOTAS` junto da marca.
 */
export const RESUMO_DA_CONVERSA = Object.freeze({
  TIPO_ATIVIDADE: 'whatsapp',
  TITULO: 'Resumo da conversa no WhatsApp',
  MARCA: 'Ref.: ',
  RESUMO_MAXIMO: 4800,
  PERIODO_MAXIMO: 64,
});

/** S1-E08: o CRM guarda o valor da oportunidade em reais, sem coluna de moeda. */
export const MOEDA_DA_OPORTUNIDADE = 'BRL';

/**
 * S2-E05: origem da primeira mensagem do canal (link com código ou anúncio). O formato do código é o
 * do marcador `[origem:codigo]` do atendimento (minúsculas, números, `-` e `_`; até 40 caracteres).
 */
export const FORMATO_DO_CODIGO_DE_ORIGEM = /^[a-z0-9][a-z0-9_-]{0,39}$/;

export const LIMITE_DO_DETALHE_DA_ORIGEM = 300;

/** Código que o atendimento manda para o anúncio Click-to-WhatsApp. */
export const CODIGO_DA_ORIGEM_ANUNCIO = 'anuncio';

/** Opção ativa da lista "Origem do lead" que o anúncio ocupa, se o tenant a tem. */
export const OPCAO_DE_ORIGEM_DO_ANUNCIO = 'trafego_pago';

/** S3-D05 (CRM-09): o desfecho de `statusPublicoDaPessoa`. */
export const SITUACOES_DO_STATUS_PUBLICO = Object.freeze({
  INFORMADO: 'informado',
  SEM_NEGOCIO: 'sem_negocio',
  VARIOS_NEGOCIOS: 'varios_negocios',
  SEM_TEXTO: 'sem_texto',
});
