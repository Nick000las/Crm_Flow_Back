/**
 * @file Constantes de domínio, flags, canais, filas e limites do módulo de atendimento.
 */
import { ROLES } from '#shared/constants/index.js';

/**
 * Constantes do módulo Atendimento. Os valores fechados espelham os CHECKs das
 * migrations 0070 e 0072: mudar um é mudar o outro.
 */

export const MODULO_ATENDIMENTO = 'atendimento';

/**
 * Catálogo das feature flags do Atendimento. Todas nascem desligadas: o MASTER
 * liga o módulo (`tenant_modules`) e cada flag por tenant.
 */
export const ATENDIMENTO_FEATURES = Object.freeze({
  CANAL_WHATSAPP: 'atendimento.canal_whatsapp',
  MIDIA: 'atendimento.midia',
  IA: 'atendimento.ia',
  /** Inbox da equipe (S1-E01); sem ela, o socket `/atendimento` recusa (C12, D-C12-5). */
  INBOX: 'atendimento.inbox',
});

/** Tipos de canal (`canais.tipo`). */
export const TIPOS_DE_CANAL = Object.freeze({
  WHATSAPP: 'whatsapp',
});

/** `canais.estado`. */
export const ESTADOS_DO_CANAL = Object.freeze({
  ATIVO: 'ativo',
  INATIVO: 'inativo',
  ERRO: 'erro',
});

/** `conversas.status`. */
export const STATUS_DA_CONVERSA = Object.freeze({
  ABERTA: 'aberta',
  PAUSADA: 'pausada',
  RESOLVIDA: 'resolvida',
});

/** `conversas.modo_ia`; o padrão do banco é `shadow`. */
export const MODOS_DA_IA = Object.freeze({
  SHADOW: 'shadow',
  AUTOPILOT: 'autopilot',
  DESATIVADO: 'desativado',
});

/** `mensagens.direcao`. */
export const DIRECOES_DA_MENSAGEM = Object.freeze({
  ENTRADA: 'entrada',
  SAIDA: 'saida',
});

/**
 * `mensagens.tipo`. `outro` é o que o atendimento ainda não trata (figurinha,
 * localização, contato, reação, botões...): grava sem conteúdo, com o tipo da
 * Meta em `tipo_externo` (0072).
 */
export const TIPOS_DA_MENSAGEM = Object.freeze({
  TEXTO: 'texto',
  IMAGEM: 'imagem',
  AUDIO: 'audio',
  VIDEO: 'video',
  DOCUMENTO: 'documento',
  TEMPLATE: 'template',
  OUTRO: 'outro',
});

/** `mensagens.tipo_envio`: quem mandou a mensagem de saída. */
export const TIPOS_DE_ENVIO = Object.freeze({
  MANUAL: 'manual',
  IA: 'ia',
  AUTOMACAO: 'automacao',
  TEMPLATE_HSM: 'template_hsm',
});

/** `mensagens.status_entrega`. */
export const STATUS_DE_ENTREGA = Object.freeze({
  ENVIADO: 'enviado',
  ENTREGUE: 'entregue',
  LIDO: 'lido',
  FALHOU: 'falhou',
});

/**
 * O que o Atendimento espera do CRM para o Assistente funcionar. As chaves
 * são as do contrato do CRM (`crm`, `crm.assistente`); ficam aqui porque o
 * Atendimento não importa nada do CRM.
 */
export const DEPENDENCIAS_DO_CRM = Object.freeze({
  MODULO: 'crm',
  FEATURE_ASSISTENTE: 'crm.assistente',
  /** O resumo da conversa vira atividade na ficha (S1-B10): sem a flag, nem gasta IA. */
  FEATURE_ATIVIDADES: 'crm.atividades',
});

/**
 * Webhook do WhatsApp (C8, B6). A rota final é `/webhooks/atendimento/whatsapp`
 * (o app põe `/webhooks/<key>`).
 */
export const WEBHOOK_WHATSAPP = Object.freeze({
  ROTA: '/whatsapp',
  CABECALHO_ASSINATURA: 'x-hub-signature-256',
  PREFIXO_ASSINATURA: 'sha256=',
  /** `object` do corpo que interessa; o resto responde 200 e é ignorado. */
  OBJETO: 'whatsapp_business_account',
  /** `entry[].changes[].field` que vira job. */
  CAMPO_MENSAGENS: 'messages',
  MODO_VERIFICACAO: 'subscribe',
});

/** Fila do que chega pelo webhook: um job por `changes[].value` da Meta. */
export const FILA_DE_ENTRADA = Object.freeze({
  NOME: 'atendimento-entrada',
  JOB: 'whatsapp-value',
  /** O processamento é idempotente (id da mensagem da Meta): pode repetir. */
  TENTATIVAS: 5,
  ESPERA_INICIAL_MS: 2_000,
  /** Quanto o servidor espera o Redis aceitar o job antes de responder 503. */
  TIMEOUT_ENFILEIRAR_MS: 3_000,
  MANTER_CONCLUIDOS: 1_000,
  MANTER_FALHOS: 5_000,
  CONCORRENCIA: 4,
});

/** Fila do download de mídia: um job por mensagem com mídia. */
export const FILA_DE_MIDIA = Object.freeze({
  NOME: 'atendimento-midia',
  JOB: 'baixar-midia',
  TENTATIVAS: 3,
  ESPERA_INICIAL_MS: 5_000,
  MANTER_CONCLUIDOS: 1_000,
  MANTER_FALHOS: 5_000,
  CONCORRENCIA: 2,
});

/** Chamadas à Graph API da Meta (metadados e download da mídia). */
export const GRAPH_API = Object.freeze({
  TIMEOUT_MS: 15_000,
  PROTOCOLO_ACEITO: 'https:',
});

/** Janela de serviço da Meta: 24 h depois da última mensagem do cliente. */
export const JANELA_DE_SERVICO_MS = 24 * 60 * 60 * 1_000;

/** O `timestamp` da Meta vem em segundos. */
export const MS_POR_SEGUNDO = 1_000;

/** Tipo da mensagem na Meta → `mensagens.tipo`. O que não está aqui vira `outro`. */
export const TIPOS_DA_META = Object.freeze({
  text: TIPOS_DA_MENSAGEM.TEXTO,
  image: TIPOS_DA_MENSAGEM.IMAGEM,
  audio: TIPOS_DA_MENSAGEM.AUDIO,
  video: TIPOS_DA_MENSAGEM.VIDEO,
  document: TIPOS_DA_MENSAGEM.DOCUMENTO,
});

/** Tipos que trazem mídia para baixar. */
export const TIPOS_COM_MIDIA = Object.freeze([
  TIPOS_DA_MENSAGEM.IMAGEM,
  TIPOS_DA_MENSAGEM.AUDIO,
  TIPOS_DA_MENSAGEM.VIDEO,
  TIPOS_DA_MENSAGEM.DOCUMENTO,
]);

/** `statuses[].status` da Meta → `mensagens.status_entrega`. */
export const STATUS_DA_META = Object.freeze({
  sent: STATUS_DE_ENTREGA.ENVIADO,
  delivered: STATUS_DE_ENTREGA.ENTREGUE,
  read: STATUS_DE_ENTREGA.LIDO,
  failed: STATUS_DE_ENTREGA.FALHOU,
});

/**
 * De onde cada status pode vir: nunca regride (enviado < entregue < lido) e
 * `falhou` só entra se a mensagem ainda não foi lida. `enviado` é o padrão
 * do banco, então nunca é destino.
 */
export const ANTERIORES_DO_STATUS = Object.freeze({
  [STATUS_DE_ENTREGA.ENVIADO]: Object.freeze([]),
  [STATUS_DE_ENTREGA.ENTREGUE]: Object.freeze([STATUS_DE_ENTREGA.ENVIADO]),
  [STATUS_DE_ENTREGA.LIDO]: Object.freeze([STATUS_DE_ENTREGA.ENVIADO, STATUS_DE_ENTREGA.ENTREGUE]),
  [STATUS_DE_ENTREGA.FALHOU]: Object.freeze([
    STATUS_DE_ENTREGA.ENVIADO,
    STATUS_DE_ENTREGA.ENTREGUE,
  ]),
});

/**
 * Palavras de saída (C7): o texto inteiro, sem espaço, pontuação, símbolo e
 * emoji nas pontas, sem acento e em maiúsculas, igual a uma delas grava o
 * opt-out de marketing.
 */
export const PALAVRAS_DE_SAIDA = Object.freeze(['PARAR', 'SAIR', 'STOP']);

/**
 * Maior texto (em caracteres) que pode ser palavra de saída. Vale na detecção e na busca das
 * pendentes no banco: o que se detecta é sempre o que se acha depois.
 */
export const TAMANHO_MAXIMO_DE_TEXTO_DE_SAIDA = 64;

/** `origem` do opt-out gravado pelo canal (contrato C7 do CRM). */
export const ORIGEM_DO_OPT_OUT = 'whatsapp';

/** `canal` de `identificarOuCriarPessoa` na entrada do WhatsApp (S1-B01). */
export const CANAL_DA_ENTRADA = 'whatsapp';

/** `mensagens.erro_codigo` gravado pelo atendimento. */
export const ERROS_DA_MENSAGEM = Object.freeze({
  MIDIA_INDISPONIVEL: 'midia_indisponivel',
});

/** Por que um `value` do webhook foi descartado (log, só código). */
export const MOTIVOS_DE_DESCARTE = Object.freeze({
  SEM_NUMERO: 'sem_phone_number_id',
  NUMERO_DESCONHECIDO: 'numero_desconhecido',
  CANAL_INATIVO: 'canal_inativo',
  MODULO_INATIVO: 'modulo_inativo',
  CANAL_WHATSAPP_DESLIGADO: 'flag_canal_whatsapp_desligada',
  ITEM_INVALIDO: 'item_invalido',
});

/** Pendências que o `reconciliar` relata (códigos, nunca dado pessoal). */
export const PENDENCIAS_DO_ATENDIMENTO = Object.freeze({
  CRM_INATIVO: 'crm_modulo_inativo',
  ASSISTENTE_DESLIGADO: 'crm_assistente_desligado',
  BOT_AUSENTE: 'usuario_bot_ausente',
});

/** Quem cadastra e mexe nos canais do tenant (`/atendimento/canais`). */
export const PAPEIS_DO_CADASTRO_DE_CANAIS = Object.freeze([ROLES.DONO, ROLES.MASTER]);

/** Limites dos campos do cadastro de canais (`canais`). */
export const LIMITES_DO_CANAL = Object.freeze({
  NOME_MAX: 100,
  PHONE_NUMBER_ID_MIN: 5,
  PHONE_NUMBER_ID_MAX: 30,
  NUMERO_EXIBICAO_MAX: 30,
  WABA_ID_MAX: 30,
  TOKEN_MIN: 20,
  TOKEN_MAX: 1_000,
});

/** Estados que a API aceita gravar: `erro` só o sistema grava. */
export const ESTADOS_GRAVAVEIS_DO_CANAL = Object.freeze([
  ESTADOS_DO_CANAL.ATIVO,
  ESTADOS_DO_CANAL.INATIVO,
]);

/** Código SQLSTATE de violação de unicidade (Postgres). */
export const SQLSTATE_UNICIDADE = '23505';

/**
 * Uso de IA (C6, B7). Valores fechados espelham a migration 0073.
 */
export const USO_IA = Object.freeze({
  /** `uso_ia.unidade`: tokens de conversa ou minutos de áudio (C6 v2). */
  UNIDADES: Object.freeze({ TOKENS: 'tokens', MINUTOS: 'minutos' }),
  /** `uso_ia.quantidade NUMERIC(14,4)`: minutos com até 4 casas. */
  CASAS_DA_QUANTIDADE: 4,
  /** Folga do ponto flutuante ao conferir as casas de `quantidade`. */
  TOLERANCIA_DAS_CASAS: 1e-6,
  /** Sem duração na resposta do provedor: registra no mínimo 1 segundo (em minutos). */
  SEGUNDOS_POR_MINUTO: 60,
  DURACAO_MINIMA_SEGUNDOS: 1,
  /** `uso_ia.modulo` de quem chama a IA pelo atendimento. */
  MODULO_PADRAO: MODULO_ATENDIMENTO,
  MODULO_MAX: 64,
  MODELO_MAX: 100,
  /** `custo_centavos NUMERIC(14,4)`: fração de centavo com 4 casas. */
  CASAS_DO_CUSTO: 4,
  /** O percentual é cortado (nunca arredondado para cima) nesta quantidade de casas. */
  CASAS_DO_PERCENTUAL: 2,
  /** Formato do mês pedido e do guardado em `aviso_ia.mes`. */
  FORMATO_DO_MES: /^\d{4}-(0[1-9]|1[0-2])$/,
  /** `config_ia.teto_mensal_centavos` é `INTEGER`. */
  TETO_MAXIMO_CENTAVOS: 2_147_483_647,
  BASE_DECIMAL: 10,
  CEM_POR_CENTO: 100,
});

/** Por que a IA não pode ser usada agora (`podeUsarIA`). */
export const MOTIVOS_DO_BLOQUEIO_DA_IA = Object.freeze({
  /** Módulo `atendimento` inativo ou flag `atendimento.ia` desligada. */
  IA_DESLIGADA: 'ia_desligada',
  /** Sem teto mensal definido pelo MASTER: a IA fica bloqueada. */
  TETO_NAO_DEFINIDO: 'teto_nao_definido',
  /** O gasto do mês chegou ao teto (ou o teto é 0). */
  TETO_MENSAL: 'teto_mensal',
});

/**
 * Tabela de preços da IA, versionada, nunca buscada na rede. Cada modelo
 * declara a sua `unidade`:
 *
 * - `tokens`: USD por 1 milhão de tokens (`entrada`, `entradaEmCache`, `saida`),
 *   conferidos nas páginas oficiais em 29/11/2026 (OpenAI:
 *   https://developers.openai.com/api/docs/pricing).
 * - `minutos`: USD por minuto de áudio (`porMinuto`). O preço do `whisper-1`
 *   (US$ 0,006/min, linha "Whisper" da seção Transcription) foi conferido na
 *   mesma página em 06/12/2026. A página não fala de arredondamento: medimos
 *   em segundos ÷ 60, com 4 casas.
 *
 * Mudou o preço ou entrou um modelo: nova `VERSAO` (cada linha de `uso_ia`
 * guarda a que usou). Os modelos da Groq no plano gratuito (testes) custam 0,
 * mas os tokens e os minutos são contados. Modelo fora desta tabela é recusado
 * pelo serviço de IA.
 */
export const PRECOS_IA = Object.freeze({
  VERSAO: '2026-12-11',
  CONFERIDO_EM: '2026-12-11',
  /** Reais por dólar, usado para converter o preço em centavos de real. */
  CAMBIO_REAIS_POR_DOLAR: 6,
  CENTAVOS_POR_REAL: 100,
  TOKENS_POR_UNIDADE_DE_PRECO: 1_000_000,
  MODELOS: Object.freeze({
    'gpt-4o-mini': Object.freeze({
      unidade: 'tokens',
      entrada: 0.15,
      entradaEmCache: 0.075,
      saida: 0.6,
    }),
    'openai/gpt-oss-20b': Object.freeze({
      unidade: 'tokens',
      entrada: 0,
      entradaEmCache: 0,
      saida: 0,
    }),
    'openai/gpt-oss-120b': Object.freeze({
      unidade: 'tokens',
      entrada: 0,
      entradaEmCache: 0,
      saida: 0,
    }),
    'llama-3.3-70b-versatile': Object.freeze({
      unidade: 'tokens',
      entrada: 0,
      entradaEmCache: 0,
      saida: 0,
    }),
    'llama-3.1-8b-instant': Object.freeze({
      unidade: 'tokens',
      entrada: 0,
      entradaEmCache: 0,
      saida: 0,
    }),
    // Produção (OpenAI): por minuto de áudio.
    'whisper-1': Object.freeze({ unidade: 'minutos', porMinuto: 0.006 }),
    // Groq, plano gratuito: só testes, com dado fictício.
    'whisper-large-v3-turbo': Object.freeze({ unidade: 'minutos', porMinuto: 0 }),
    // Embeddings da base de conhecimento (S2-C01, D-S2-5): US$ 0,02 por 1M tokens de entrada,
    // sem saída (a conferir na página oficial ao fechar a versão).
    'text-embedding-3-small': Object.freeze({
      unidade: 'tokens',
      entrada: 0.02,
      entradaEmCache: 0.02,
      saida: 0,
    }),
  }),
});

/** Provedor de IA compatível com a API da OpenAI (`IA_BASE_URL`, `IA_API_KEY`, `IA_MODELO`, `IA_MODELO_TRANSCRICAO`). */
export const IA_PROVEDOR = Object.freeze({
  CAMINHO: '/chat/completions',
  CAMINHO_TRANSCRICAO: '/audio/transcriptions',
  CAMINHO_EMBEDDINGS: '/embeddings',
  TIMEOUT_MS: 30_000,
});

/** Níveis do aviso de uso, em % do teto mensal. */
export const NIVEIS_DO_AVISO_DE_IA = Object.freeze({
  AVISO: 80,
  ESGOTADO: 100,
});

/** Notificação (sino) enviada ao DONO ao cruzar o nível. Textos aprovados pelo dono. */
export const AVISOS_DE_USO_IA = Object.freeze({
  MODULO: MODULO_ATENDIMENTO,
  TIPO_DO_NIVEL: Object.freeze({
    [NIVEIS_DO_AVISO_DE_IA.AVISO]: 'uso_ia_80',
    [NIVEIS_DO_AVISO_DE_IA.ESGOTADO]: 'uso_ia_100',
  }),
  TEXTOS: Object.freeze({
    [NIVEIS_DO_AVISO_DE_IA.AVISO]: Object.freeze({
      titulo: 'Uso de IA em 80% do limite do mês',
      corpo:
        'O assistente já usou 80% do limite de IA deste mês. Ao chegar a 100%, ele passa a funcionar sem IA até o mês virar ou a plataforma ajustar o limite.',
    }),
    [NIVEIS_DO_AVISO_DE_IA.ESGOTADO]: Object.freeze({
      titulo: 'Limite de IA do mês atingido',
      corpo:
        'O assistente atingiu o limite de IA deste mês e passou a funcionar sem IA. Ele volta no início do próximo mês ou quando a plataforma ajustar o limite.',
    }),
  }),
});

/** Quem consulta o uso de IA da própria empresa (`/atendimento/uso-ia`). */
export const PAPEIS_DO_USO_DE_IA = Object.freeze([ROLES.DONO, ROLES.MASTER]);

/**
 * Anonimização do titular (C4, B8): o `identificador_externo` do contato
 * anonimizado vira `anonimizado:<contatoId>`, um marcador neutro e único (a
 * UNIQUE do contato por canal continua valendo). O mesmo número escrevendo de
 * novo não acha este contato: nasce outro, e outra pessoa no CRM.
 */
export const ANONIMIZACAO_DO_CONTATO = Object.freeze({
  PREFIXO: 'anonimizado:',
});
