/**
 * @file Constantes do envio de mensagens (S1-A02): estados do envio, tipo `interativo`, quem envia
 * pela rota do inbox e as mensagens de erro do serviço.
 */
import { ROLES } from '#shared/constants/index.js';

import { TIPOS_DE_MIDIA_DE_SAIDA, TIPOS_DE_SAIDA } from '../canais/constants.js';
import { TIPOS_DA_MENSAGEM } from '../constants.js';

/**
 * Ficam aqui, e não em `../constants.js`, para o S1-A02 não mexer no arquivo
 * comum do módulo. Os valores fechados espelham os CHECKs da migration 0074:
 * mudar um é mudar o outro.
 */

/** `mensagens.envio_estado` (0074, decisão 8 do C9). */
export const ESTADOS_DO_ENVIO = Object.freeze({
  /** Gravada e ainda não foi à Meta (ou voltou para repetir, S1-A03). */
  PENDENTE: 'pendente',
  /** Um processo tomou posse e chamou o adaptador. */
  ENVIANDO: 'enviando',
  /** A Meta devolveu o id (`external_id`). */
  ENVIADO: 'enviado',
  /** Falha definitiva: o código do C9 está em `erro_codigo`. */
  FALHOU: 'falhou',
});

/** `mensagens.tipo` dos botões e da lista (0074). */
export const TIPO_INTERATIVO = 'interativo';

/** `mensagem.tipo` (C9) → `mensagens.tipo`. Mídia usa o próprio `mensagem.midia`. */
export const TIPO_GRAVADO_DA_SAIDA = Object.freeze({
  [TIPOS_DE_SAIDA.TEXTO]: TIPOS_DA_MENSAGEM.TEXTO,
  [TIPOS_DE_SAIDA.BOTOES]: TIPO_INTERATIVO,
  [TIPOS_DE_SAIDA.LISTA]: TIPO_INTERATIVO,
  [TIPOS_DE_SAIDA.TEMPLATE]: TIPOS_DA_MENSAGEM.TEMPLATE,
});

/** `mensagem.midia` (C9) → `mensagens.tipo`. */
export const TIPO_GRAVADO_DA_MIDIA = Object.freeze({
  [TIPOS_DE_MIDIA_DE_SAIDA.IMAGEM]: TIPOS_DA_MENSAGEM.IMAGEM,
  [TIPOS_DE_MIDIA_DE_SAIDA.AUDIO]: TIPOS_DA_MENSAGEM.AUDIO,
  [TIPOS_DE_MIDIA_DE_SAIDA.VIDEO]: TIPOS_DA_MENSAGEM.VIDEO,
  [TIPOS_DE_MIDIA_DE_SAIDA.DOCUMENTO]: TIPOS_DA_MENSAGEM.DOCUMENTO,
});

/**
 * Tipos que a rota do inbox aceita. Template fica fora: entra pelo fluxo do
 * C10 (Dev A), que confere aprovação e variáveis antes de chamar o serviço.
 */
export const TIPOS_DA_ROTA_DE_ENVIO = Object.freeze([
  TIPOS_DE_SAIDA.TEXTO,
  TIPOS_DE_SAIDA.BOTOES,
  TIPOS_DE_SAIDA.LISTA,
  TIPOS_DE_SAIDA.MIDIA,
]);

/**
 * Quem envia pela rota do inbox. MASTER fica de fora: é a equipe da
 * plataforma, não fala com o cliente da empresa (e não é usuário do tenant,
 * então não caberia em `mensagens.usuario_id`).
 */
export const PAPEIS_DO_ENVIO = Object.freeze([ROLES.DONO, ROLES.OPERADOR]);

/** `arquivos.estado` do C5 que pode ser enviado. */
export const ARQUIVO_DISPONIVEL = 'disponivel';

/** Mensagens das respostas de erro do serviço de envio (só códigos no log). */
export const MENSAGENS_DO_ENVIO = Object.freeze({
  CONVERSA_NAO_ENCONTRADA: 'Conversa não encontrada',
  MENSAGEM_INVALIDA: 'A mensagem não está no formato aceito pelo canal',
  NAO_SUPORTADO: 'O canal desta conversa não aceita este tipo de mensagem',
  MIDIA_INVALIDA: 'O arquivo não pode ser enviado por este canal',
  CANAL_NAO_SUPORTADO: 'O canal desta conversa não está disponível para envio',
});
