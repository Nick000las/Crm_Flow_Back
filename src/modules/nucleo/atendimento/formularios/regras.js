/**
 * @file Regras puras do envio de formulário pela conversa (S2-E02, CRM-08): situação de cada
 * envio, texto do convite e a data no fuso do Brasil. Sem banco e sem rede.
 */

/**
 * Situação que o atendimento mostra (linguagem simples). `preenchida` vence: um link respondido
 * fica assim mesmo depois de vencer.
 */
export const SITUACOES_DO_FORMULARIO = Object.freeze({
  ENVIADA: 'enviada',
  PREENCHIDA: 'preenchida',
  EXPIRADA: 'expirada',
});

/** Status do link no CRM (`crm_form_link.status`, com `expired` já derivado da data). */
const STATUS_ATIVO = 'active';

/**
 * @param {{ status: string, respondidoEm?: Date | string | null } | null | undefined} situacao
 *   a situação do link no CRM; `null` se o link não existe mais
 * @returns {'enviada' | 'preenchida' | 'expirada'}
 */
export function situacaoDoEnvio(situacao) {
  if (!situacao) {
    return SITUACOES_DO_FORMULARIO.EXPIRADA;
  }

  if (situacao.respondidoEm) {
    return SITUACOES_DO_FORMULARIO.PREENCHIDA;
  }

  return situacao.status === STATUS_ATIVO
    ? SITUACOES_DO_FORMULARIO.ENVIADA
    : SITUACOES_DO_FORMULARIO.EXPIRADA;
}

/**
 * Data no fuso de São Paulo, `dd/mm/aaaa`.
 *
 * @param {Date | string} data
 */
export function dataCurta(data) {
  return new Intl.DateTimeFormat('pt-BR', {
    timeZone: 'America/Sao_Paulo',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).format(new Date(data));
}

/**
 * Texto (mensagem de texto livre) que leva o link. Não traz resposta, dado de saúde nem token
 * além da URL (o link já é a credencial da página pública).
 *
 * @param {{ nomeFormulario: string, url: string, expiraEm: Date | string }} convite
 * @returns {string}
 */
export function textoDoConvite({ nomeFormulario, url, expiraEm }) {
  return (
    `Olá! Para agilizar o seu atendimento, preencha o formulário ${nomeFormulario} ` +
    `pelo seu link pessoal, válido até ${dataCurta(expiraEm)}: ${url}`
  );
}
