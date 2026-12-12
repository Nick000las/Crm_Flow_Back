/**
 * @file Catálogo dos eventos da conversa no outbox do C1 (S2-E01, CRM-12): tipos, entidade,
 * versão, autores da mensagem e origens das mudanças. Espelha a migration 0111.
 */

/**
 * `atendimento_event.tipo`. Lidos pelos consumidores de `#core/eventos` (automações e
 * métricas). O payload de cada um está em `eventos/schemas/eventos.schema.js`: só ids, chaves
 * fixas e a versão, nunca texto da conversa.
 */
export const EVENTOS_DA_CONVERSA = Object.freeze({
  /** Conversa nova (o cliente escreveu e não havia conversa não resolvida do contato). */
  ABERTA: 'conversa.aberta',
  /** Mensagem do cliente gravada. */
  MENSAGEM_RECEBIDA: 'mensagem.recebida',
  /** Mensagem da empresa gravada para envio (atendente, bot ou automação). */
  MENSAGEM_ENVIADA: 'mensagem.enviada',
  /** O responsável mudou (atribuir, pegar para si, transferir). */
  ATRIBUIDA: 'conversa.atribuida',
  /** A conversa foi encerrada (inatividade ou anonimização do titular). */
  RESOLVIDA: 'conversa.resolvida',
  /** O bot passou a conversa para humano. */
  TRANSBORDO: 'conversa.transbordo',
  /** O bot ficou calado na conversa (pausa com prazo ou anti-loop). */
  BOT_PAUSADO: 'conversa.bot_pausado',
  /** A conversa voltou ao bot (uma pessoa devolveu ou a pausa venceu). */
  BOT_DEVOLVIDO: 'conversa.bot_devolvido',
  /** A pessoa do CRM foi ligada à conversa. */
  PESSOA_VINCULADA: 'conversa.pessoa_vinculada',
  /** A intenção do cliente mudou (classificada pelo bot). */
  INTENCAO_DEFINIDA: 'conversa.intencao_definida',
  /** Uma ferramenta do bot executou (sozinha ou aprovada por uma pessoa; S2-A01, C13). */
  FERRAMENTA_EXECUTADA: 'conversa.ferramenta_executada',
  /** Uma etiqueta do catálogo foi posta na conversa (pessoa ou bot; S2-A07, INB-20). */
  ETIQUETADA: 'conversa.etiquetada',
  /** Uma etiqueta foi tirada da conversa (S2-A07, INB-20). */
  ETIQUETA_REMOVIDA: 'conversa.etiqueta_removida',
});

/** `atendimento_event.entidade`: todo evento é da conversa; a mensagem vai no payload. */
export const ENTIDADE_DO_EVENTO = 'conversa';

/**
 * Versão do payload, em todo evento (`payload.versao`). Mudança que quebra quem consome (tirar
 * ou mudar o sentido de uma chave) sobe a versão; chave nova opcional não sobe.
 */
export const VERSAO_DOS_EVENTOS = '1';

/** Quem escreveu a mensagem (`payload.autor`). */
export const AUTORES_DA_MENSAGEM = Object.freeze({
  CLIENTE: 'cliente',
  ATENDENTE: 'atendente',
  /** A IA e os textos automáticos (boas-vindas, plano B, inatividade). */
  BOT: 'bot',
});

/** O que causou a mudança (`payload.origem`). */
export const ORIGENS_DO_EVENTO = Object.freeze({
  /** Uma pessoa da equipe, pela tela. */
  PESSOA: 'pessoa',
  /** O anti-loop calou o bot (S1-C11). */
  ANTI_LOOP: 'anti_loop',
  /** A pausa com prazo venceu e o modo de antes voltou (S1-D07). */
  FIM_DA_PAUSA: 'fim_da_pausa',
  /** Encerramento por inatividade do cliente (S1-C09). */
  INATIVIDADE: 'inatividade',
  /** A pessoa foi anonimizada no CRM (C4). */
  ANONIMIZACAO: 'anonimizacao',
  /** O canal achou ou criou a pessoa pela mensagem (S1-B01). */
  CANAL: 'canal',
  /** O bot, pela ferramenta `etiquetar` (S2-A07). */
  BOT: 'bot',
});

/** Tamanho máximo de uma chave fixa do payload (códigos de motivo, gatilho, intenção). */
export const TAMANHO_MAXIMO_DO_CODIGO = 60;
