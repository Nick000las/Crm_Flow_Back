/**
 * @file A única porta do tempo real da conversa (C12) para quem está fora do inbox: o
 * `avisarConversa`, os tipos e códigos aceitos e o encerramento da conexão de publicação.
 */
export { CODIGOS_DE_AVISO, TIPOS_DE_AVISO } from './constants.js';
export { avisarConversa, encerrarAvisos } from './services/avisos.service.js';
