/**
 * @file Constantes do orquestrador da resposta do bot (S1-C01): fila, estados e decisões da
 * rodada (espelham os CHECKs da migration 0077), motivos, limites do contexto e o formato da
 * resposta que o modelo tem de devolver.
 */

/** Fila do bot: um job por mensagem recebida, depois da gravação (nunca dentro do webhook). */
export const FILA_DO_BOT = Object.freeze({
  NOME: 'atendimento-bot',
  JOB: 'responder-mensagem',
  /** `jobId` = `bot_<tenant>_<mensagem>` (o BullMQ não aceita `:`). */
  PREFIXO_DO_JOB: 'bot_',
  /** Fim do `jobId` do pedido feito pela transcrição pronta do áudio. */
  SUFIXO_DA_TRANSCRICAO: '_transcricao',
  /** Só a falha transitória da IA (ou do banco) repete; a rodada no banco garante uma resposta. */
  TENTATIVAS: 3,
  ESPERA_INICIAL_MS: 3_000,
  TIMEOUT_ENFILEIRAR_MS: 3_000,
  MANTER_CONCLUIDOS: 1_000,
  MANTER_FALHOS: 5_000,
  CONCORRENCIA: 4,
  /**
   * Espera antes de responder (S1-C02, ENT-03). O cliente escreve picado: cada mensagem tem o
   * seu job atrasado e só a última com texto responde (`mensagem_superada` nas outras), com o
   * histórico todo. É o padrão: o dono configura por tenant (2 a 30 s, `config_bot`, 0103) e,
   * sem configuração ou com o banco fora, vale este.
   */
  ESPERA_PARA_AGRUPAR_MS: 8_000,
  /** Fim do `jobId` da rodada adiada à espera da transcrição: `_aguarda_<n>` (R-27). */
  SUFIXO_DA_ESPERA: '_aguarda_',
});

/**
 * Texto e áudio na mesma rajada (R-27): a rodada não responde enquanto a conversa tem áudio
 * recebido há pouco e ainda sem transcrição; ela se adia e confere de novo. Passado o teto (ou
 * marcada a falha da transcrição), responde só com o que tem texto. O teto vale pela idade do
 * áudio no banco; o número de adiamentos é a trava de segurança se o relógio não ajudar.
 */
export const ESPERA_DA_TRANSCRICAO = Object.freeze({
  /** Idade máxima do áudio pendente que ainda segura a rodada. */
  TETO_SEGUNDOS: 60,
  /** Intervalo entre uma conferência e a seguinte. */
  INTERVALO_MS: 5_000,
  /** Adiamentos por mensagem, no máximo (o teto dividido pelo intervalo, com folga). */
  MAX_ADIAMENTOS: 15,
});

/** `rodadas_bot.estado` (0077). */
export const ESTADOS_DA_RODADA = Object.freeze({
  PROCESSANDO: 'processando',
  ENVIANDO: 'enviando',
  CONCLUIDA: 'concluida',
  FALHOU: 'falhou',
});

/** `rodadas_bot.decisao` (0077): o que o modelo decidiu (ou o transbordo de segurança). */
export const DECISOES_DO_BOT = Object.freeze({
  RESPONDER: 'responder',
  PERGUNTAR: 'perguntar',
  TRANSBORDAR: 'transbordar',
});

/** `rodadas_bot.entrega` (0077). */
export const ENTREGAS_DA_RODADA = Object.freeze({
  /** Autopilot: vai ao cliente pelo envio normal (`tipo_envio = 'ia'`). */
  ENVIO: 'envio',
  /** Modo `shadow`: fica para a aprovação humana (S1-D01). */
  RASCUNHO: 'rascunho',
  /** Transbordo: nada sai pelo bot nesta rodada. */
  NENHUMA: 'nenhuma',
  /**
   * Modo observação (S2-A08, SOM-09): o bot pensou a resposta (gravada para a auditoria), mas
   * nada saiu nem foi feito. Não conta como "o bot já falou" nem como transbordo pendente.
   */
  OBSERVACAO: 'observacao',
});

/**
 * `rodadas_bot.motivo`: códigos fixos (nunca texto do modelo). Os de transbordo
 * dizem por que a rodada não respondeu; `decisao_do_modelo` é a decisão normal.
 */
export const MOTIVOS_DA_RODADA = Object.freeze({
  DECISAO_DO_MODELO: 'decisao_do_modelo',
  RESPOSTA_INVALIDA: 'resposta_invalida',
  SEM_IA: 'sem_ia',
  IA_FALHOU: 'ia_falhou',
  CONTEXTO_INDISPONIVEL: 'contexto_indisponivel',
  /**
   * Enquanto a IA pensava, a conversa saiu do bot (humano, transbordo, pausa, modo trocado ou
   * conversa resolvida): a rodada fica `falhou`, sem decisão e sem entrega.
   */
  CONVERSA_MUDOU: 'conversa_mudou',
  /**
   * S3-A07 (SOM-04): o cliente pediu (ou a resposta tocaria) uma ação ou um assunto que o dono
   * deixou em "Bloqueado": o bot não responde nem executa e passa a conversa para a equipe. O nome
   * da ação vai no `termo` do transbordo e em `fontes.acaoBloqueada` da rodada.
   */
  ACAO_BLOQUEADA: 'acao_bloqueada',
});

/** Por que a mensagem não abriu rodada (só log e retorno; nada gravado). */
export const MOTIVOS_PARA_IGNORAR = Object.freeze({
  MENSAGEM_AUSENTE: 'mensagem_ausente',
  /** S2-G08: o contato foi bloqueado pela equipe; o bot e as automações não respondem. */
  CONTATO_BLOQUEADO: 'contato_bloqueado',
  NAO_E_ENTRADA: 'nao_e_entrada',
  SEM_TEXTO: 'sem_texto',
  CONVERSA_RESOLVIDA: 'conversa_resolvida',
  IA_DESLIGADA: 'ia_desligada',
  BOT_DESLIGADO: 'bot_desligado',
  BOT_PAUSADO: 'bot_pausado',
  CONVERSA_COM_HUMANO: 'conversa_com_humano',
  JANELA_FECHADA: 'janela_fechada',
  MENSAGEM_SUPERADA: 'mensagem_superada',
  /**
   * Outra rodada da conversa foi aberta depois que esta mensagem chegou (e leu o histórico com
   * ela): a rajada já tem a sua resposta (R-27).
   */
  RAJADA_JA_RESPONDIDA: 'rajada_ja_respondida',
  /** Há áudio recente sem transcrição: a rodada foi adiada para responder com ele (R-27). */
  AGUARDANDO_TRANSCRICAO: 'aguardando_transcricao',
  RODADA_JA_FEITA: 'rodada_ja_feita',
});

/** Limites da rodada. */
export const LIMITES_DA_RODADA = Object.freeze({
  /** Mensagens da conversa que vão ao modelo (as mais recentes). */
  HISTORICO: 20,
  /** Caracteres por mensagem do histórico (texto longo é cortado). */
  CARACTERES_POR_MENSAGEM: 2_000,
  /** Teto de tokens da resposta do modelo (JSON com uma mensagem curta). */
  MAX_TOKENS: 600,
  /** Texto do WhatsApp (`LIMITES_DO_WHATSAPP.textoMax`). */
  RESPOSTA_MAX: 4_096,
  /** Itens do catálogo no contexto. */
  CATALOGO: 50,
  /**
   * Posse da rodada: passado este prazo sem gravar, outra execução retoma.
   * Acima do timeout da IA (30 s) com folga para ler o contexto.
   */
  POSSE_SEGUNDOS: 120,
});

/** Texto que representa no histórico a mensagem sem texto (mídia sem legenda, figurinha...). */
export const MARCADOR_SEM_TEXTO = Object.freeze({
  imagem: '[imagem]',
  audio: '[áudio]',
  video: '[vídeo]',
  documento: '[documento]',
  template: '[mensagem de modelo]',
  interativo: '[mensagem com opções]',
  figurinha: '[figurinha]',
  outro: '[mensagem não suportada]',
});

/** `messages[].type` da Meta (`mensagens.tipo_externo`, 0072) que o bot trata à parte (ENT-12). */
export const TIPOS_EXTERNOS_DA_META = Object.freeze({
  FIGURINHA: 'sticker',
  REACAO: 'reaction',
});

/**
 * `conversas.intencao` (0078, ENT-08): lista fechada, espelha o CHECK. O que o modelo devolver
 * fora dela vira `outro`.
 */
export const INTENCOES_DO_CLIENTE = Object.freeze({
  SAUDACAO: 'saudacao',
  DUVIDA: 'duvida',
  ORCAMENTO: 'orcamento',
  AGENDAMENTO: 'agendamento',
  COMPRA: 'compra',
  SUPORTE: 'suporte',
  RECLAMACAO: 'reclamacao',
  CANCELAMENTO: 'cancelamento',
  FALAR_COM_PESSOA: 'falar_com_pessoa',
  AGRADECIMENTO: 'agradecimento',
  OUTRO: 'outro',
});

/** Papéis das mensagens enviadas ao modelo (API compatível com a OpenAI). */
export const PAPEIS_DA_IA = Object.freeze({
  SISTEMA: 'system',
  USUARIO: 'user',
  ASSISTENTE: 'assistant',
});

/** Nome do id da conversa no modo teste (não existe no banco). */
export const CONVERSA_DE_TESTE = 'teste';
