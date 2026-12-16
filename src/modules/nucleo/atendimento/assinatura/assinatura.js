/**
 * @file Assinatura do atendente (S2-G08, INB-08): regras puras. A mensagem de texto enviada à mão
 * sai com o nome do atendente em negrito seguido de dois-pontos no começo quando a assinatura está ligada. Ligada = a preferência do usuário,
 * se ele tem uma; senão, o padrão do tenant. Sem nome útil, não assina.
 */

/** Limite do nome na assinatura: nome longo de perfil não tira espaço da mensagem. */
export const LIMITE_DO_NOME_NA_ASSINATURA = 40;

/**
 * O nome como aparece na assinatura. Tira o que o WhatsApp leria como formatação ou quebra de
 * linha (um asterisco solto desmancha o negrito da assinatura). `null` se não sobra nada.
 *
 * @param {unknown} nome
 * @returns {string | null}
 */
export function nomeParaAssinatura(nome) {
  if (typeof nome !== 'string') {
    return null;
  }

  const limpo = nome
    .replace(/[\r\n*_~`]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, LIMITE_DO_NOME_NA_ASSINATURA)
    .trim();

  return limpo.length > 0 ? limpo : null;
}

/**
 * Se a assinatura vale para este usuário: a preferência dele (`true`/`false`) ganha do padrão do
 * tenant; sem preferência (`null`/`undefined`), vale o padrão, e o padrão ausente é desligado.
 *
 * @param {{ doUsuario?: boolean | null, doTenant?: boolean | null }} sinais
 * @returns {boolean}
 */
export function assinaturaAtiva({ doUsuario, doTenant }) {
  if (typeof doUsuario === 'boolean') {
    return doUsuario;
  }

  return doTenant === true;
}

/**
 * O texto com a assinatura. Só para texto de mensagem: o chamador confere o tipo.
 *
 * @param {string} texto
 * @param {string} nome  já passado por `nomeParaAssinatura`
 * @returns {string}
 */
export function aplicarAssinatura(texto, nome) {
  return `*${nome}:* ${texto}`;
}
