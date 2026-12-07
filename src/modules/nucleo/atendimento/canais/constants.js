/**
 * @file Constantes do adaptador de canal (C9): códigos de erro, tipos de mensagem de saída e
 * limites e códigos da Cloud API do WhatsApp oficial.
 */

/**
 * Constantes da pasta `canais/` (C9). Ficam aqui, e não em `../constants.js`,
 * para o S1-A01 não mexer no arquivo comum do módulo; podem subir para lá
 * quando outra tarefa precisar delas.
 */

/** Classe do erro do canal: o que a fila de envio (S1-A03) faz com ele. */
export const CLASSES_DO_ERRO = Object.freeze({
  /** Com certeza não saiu: pode repetir. */
  TRANSITORIO: 'transitorio',
  /** Repetir não adianta. */
  DEFINITIVO: 'definitivo',
  /** Pode ter chegado à Meta: não se repete às cegas. */
  INCERTO: 'incerto',
});

/** Lista fechada de códigos do C9, cada um com a sua classe (tabela do contrato). */
export const CODIGOS_DO_CANAL = Object.freeze({
  rede: CLASSES_DO_ERRO.TRANSITORIO,
  indisponivel: CLASSES_DO_ERRO.INCERTO,
  limite_taxa: CLASSES_DO_ERRO.TRANSITORIO,
  token_invalido: CLASSES_DO_ERRO.DEFINITIVO,
  conta_restrita: CLASSES_DO_ERRO.DEFINITIVO,
  canal_inativo: CLASSES_DO_ERRO.DEFINITIVO,
  canal_nao_encontrado: CLASSES_DO_ERRO.DEFINITIVO,
  canal_nao_suportado: CLASSES_DO_ERRO.DEFINITIVO,
  fora_da_janela: CLASSES_DO_ERRO.DEFINITIVO,
  destinatario_invalido: CLASSES_DO_ERRO.DEFINITIVO,
  marketing_recusado: CLASSES_DO_ERRO.DEFINITIVO,
  limite_da_meta: CLASSES_DO_ERRO.DEFINITIVO,
  template_invalido: CLASSES_DO_ERRO.DEFINITIVO,
  midia_invalida: CLASSES_DO_ERRO.DEFINITIVO,
  mensagem_invalida: CLASSES_DO_ERRO.DEFINITIVO,
  nao_suportado: CLASSES_DO_ERRO.DEFINITIVO,
  resultado_incerto: CLASSES_DO_ERRO.DEFINITIVO,
});

/** `mensagem.tipo` da mensagem de saída (C9). */
export const TIPOS_DE_SAIDA = Object.freeze({
  TEXTO: 'texto',
  BOTOES: 'botoes',
  LISTA: 'lista',
  MIDIA: 'midia',
  TEMPLATE: 'template',
});

/** `mensagem.midia` da mensagem de mídia. */
export const TIPOS_DE_MIDIA_DE_SAIDA = Object.freeze({
  IMAGEM: 'imagem',
  AUDIO: 'audio',
  VIDEO: 'video',
  DOCUMENTO: 'documento',
});

/** Capacidade que o canal precisa ter para cada tipo; `texto` todo canal tem. */
export const CAPACIDADE_DO_TIPO = Object.freeze({
  [TIPOS_DE_SAIDA.BOTOES]: 'botoes',
  [TIPOS_DE_SAIDA.LISTA]: 'listas',
  [TIPOS_DE_SAIDA.MIDIA]: 'midiaSaida',
  [TIPOS_DE_SAIDA.TEMPLATE]: 'templates',
});

/** `sub_type` do botão de template que leva parâmetro no envio (telefone não leva). */
export const SUBTIPOS_DE_BOTAO_DE_TEMPLATE = Object.freeze({
  URL: 'url',
  RESPOSTA_RAPIDA: 'quick_reply',
});

const MB = 1024 * 1024;

/**
 * Teto do C5 para qualquer arquivo (16 MB). Repetido aqui como número para
 * `limites` ficar legível; o teste confere que bate com
 * `TETO_POR_ARQUIVO_BYTES` do core.
 */
export const TETO_DO_ARMAZENAMENTO_BYTES = 16 * MB;

/**
 * Limites da Cloud API (WhatsApp oficial), conferidos na documentação pública
 * da Meta em 06/12/2026 (mensagens de texto, interativas, mídia e templates).
 * Os campos do typedef `Limites` do C9 vêm primeiro; os seguintes são os
 * limites a mais que o `validar` aplica (cabeçalho, rodapé, ids).
 */
export const LIMITES_DO_WHATSAPP = Object.freeze({
  textoMax: 4096,
  legendaMax: 1024,
  botoesMax: 3,
  tituloBotaoMax: 20,
  itensListaMax: 10,
  secoesListaMax: 10,
  tituloItemMax: 24,
  descricaoItemMax: 72,
  midiaMaxBytes: Object.freeze({
    imagem: 5 * MB,
    audio: 16 * MB,
    video: 16 * MB,
    // A Meta aceita até 100 MB; o C5 guarda até 16 MB e é ele que manda.
    documento: TETO_DO_ARMAZENAMENTO_BYTES,
  }),
  // Interseção do que a Meta envia com o que o C5 guarda.
  mimesSaida: Object.freeze({
    imagem: Object.freeze(['image/jpeg', 'image/png']),
    audio: Object.freeze(['audio/aac', 'audio/amr', 'audio/mpeg', 'audio/mp4', 'audio/ogg']),
    video: Object.freeze(['video/mp4', 'video/3gpp']),
    documento: Object.freeze(['application/pdf']),
  }),
  corpoInterativoMax: 1024,
  cabecalhoMax: 60,
  rodapeMax: 60,
  rotuloDoBotaoListaMax: 20,
  tituloSecaoMax: 24,
  idBotaoMax: 256,
  idItemMax: 200,
  nomeDoArquivoMax: 240,
  /** `biz_opaque_callback_data`: até 512 caracteres. */
  referenciaMax: 512,
  /** Índice do botão de template (0 a 9). */
  indiceBotaoTemplateMax: 9,
});

/** Capacidades do WhatsApp oficial (Cloud API). */
export const CAPACIDADES_DO_WHATSAPP = Object.freeze({
  templates: true,
  janela24h: true,
  botoes: true,
  listas: true,
  digitando: true,
  statusEntrega: true,
  midiaSaida: true,
});

/** Partes fixas da Cloud API usadas pelo adaptador. */
export const CLOUD_API = Object.freeze({
  PRODUTO: 'whatsapp',
  TIPO_DE_DESTINATARIO: 'individual',
  STATUS_LIDA: 'read',
  DIGITANDO: Object.freeze({ type: 'text' }),
  /** Prefixo do `codigoExterno` vindo do corpo de erro da Meta. */
  PREFIXO_META: 'meta:',
  /** Prefixo do `codigoExterno` vindo só do status HTTP. */
  PREFIXO_HTTP: 'http_',
  /** Prefixo do `codigoExterno` quando a falha foi no upload da mídia. */
  PREFIXO_UPLOAD: 'upload:',
  /** Separa o `error_subcode` da Meta no `codigoExterno` de template (`meta:100:2388023`). */
  SEPARADOR_DO_SUBCODIGO: ':',
});

/**
 * Código de erro da Meta (`error.code`) → código do C9. Códigos conferidos
 * na lista pública de erros da Cloud API em 06/12/2026. Faixas (como
 * `200`–`299`) ficam em `FAIXAS_DA_META`.
 */
export const CODIGOS_DA_META = Object.freeze({
  // indisponivel (incerto): erro desconhecido / serviço da Meta fora.
  1: 'indisponivel',
  2: 'indisponivel',
  131000: 'indisponivel',
  // limite_taxa (transitorio): app, conta, throughput e par remetente-destinatário.
  4: 'limite_taxa',
  80007: 'limite_taxa',
  130429: 'limite_taxa',
  131056: 'limite_taxa',
  // token_invalido (definitivo): token e permissão.
  0: 'token_invalido',
  10: 'token_invalido',
  190: 'token_invalido',
  // conta_restrita (definitivo): bloqueio, pagamento, número não registrado.
  368: 'conta_restrita',
  131031: 'conta_restrita',
  131042: 'conta_restrita',
  133010: 'conta_restrita',
  // fora_da_janela (definitivo): rede de segurança do S1-A08.
  131047: 'fora_da_janela',
  // destinatario_invalido (definitivo).
  131021: 'destinatario_invalido',
  131026: 'destinatario_invalido',
  131030: 'destinatario_invalido',
  // marketing_recusado (definitivo).
  131049: 'marketing_recusado',
  131050: 'marketing_recusado',
  // limite_da_meta (definitivo): qualidade/spam.
  131048: 'limite_da_meta',
  // template_invalido (definitivo).
  132000: 'template_invalido',
  132001: 'template_invalido',
  132005: 'template_invalido',
  132007: 'template_invalido',
  132012: 'template_invalido',
  132015: 'template_invalido',
  132016: 'template_invalido',
  // midia_invalida (definitivo).
  131053: 'midia_invalida',
  // mensagem_invalida (definitivo): indica bug nosso.
  100: 'mensagem_invalida',
  131008: 'mensagem_invalida',
  131009: 'mensagem_invalida',
  131051: 'mensagem_invalida',
});

/** Faixas de código da Meta (inclusivas) → código do C9. */
export const FAIXAS_DA_META = Object.freeze([
  // 200–299: permissões da API.
  Object.freeze({ de: 200, ate: 299, codigo: 'token_invalido' }),
]);

/** Códigos do C9 que significam canal desconectado (OPS-06): o canal vai para `erro`. */
export const CODIGOS_QUE_DESCONECTAM = Object.freeze(['token_invalido', 'conta_restrita']);

/** Notificação do sino quando o canal vai para `erro`. */
export const NOTIFICACAO_CANAL_COM_ERRO = Object.freeze({
  TIPO: 'canal_com_erro',
  TITULO: 'Canal desconectado',
});
