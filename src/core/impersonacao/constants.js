/**
 * @file Constantes da impersonação do suporte (M4 da sprint de negócio): modos, estados,
 * limites e as marcas de rota lidas no `authenticateHook`.
 */

const MINUTOS_POR_HORA = 60;
const HORAS_POR_DIA = 24;
const MS_POR_MINUTO = 60_000;

export const MODO_IMPERSONACAO = Object.freeze({ LEITURA: 'leitura', ACAO: 'acao' });

/** `expirada` não é gravado: vem de `expira_em` (`regras.js`). */
export const ESTADO_IMPERSONACAO = Object.freeze({
  PENDENTE: 'pendente',
  APROVADA: 'aprovada',
  RECUSADA: 'recusada',
  CANCELADA: 'cancelada',
  REVOGADA: 'revogada',
  ENCERRADA: 'encerrada',
  EXPIRADA: 'expirada',
});

/**
 * Decisões do dono (11/12): a sessão dura até 24 h; o pedido sem resposta
 * expira em 24 h. O mínimo de 15 min é o do access token.
 */
export const LIMITES_IMPERSONACAO = Object.freeze({
  DURACAO_MIN_MINUTOS: 15,
  DURACAO_MAX_MINUTOS: HORAS_POR_DIA * MINUTOS_POR_HORA,
  PEDIDO_VALIDADE_MS: HORAS_POR_DIA * MINUTOS_POR_HORA * MS_POR_MINUTO,
  MS_POR_MINUTO,
  // O token da sessão vive como um access token comum, nunca além da sessão.
  TOKEN_MAX_SEGUNDOS: 15 * 60,
  // A sessão é conferida a cada requisição; revogar invalida na hora.
  CACHE_SESSAO_SEGUNDOS: 30,
  ACOES_POR_PAGINA_MAX: 100,
});

/** Métodos que o modo `leitura` deixa passar sem marca na rota. */
export const METODOS_DE_LEITURA = Object.freeze(['GET', 'HEAD', 'OPTIONS']);

/**
 * `config` da rota que é leitura apesar do POST (busca com filtro no corpo):
 * o modo `leitura` deixa passar.
 */
export const ROTA_DE_LEITURA = Object.freeze({ deLeitura: true });

/**
 * `config` da rota que o suporte nunca usa, nem no modo `acao` (decisão do
 * dono, 11/12): senha e MFA, impersonação, aceite legal, usuários e papéis,
 * LGPD, exportação e dispensa do onboarding.
 */
export const ROTA_BLOQUEADA_NA_IMPERSONACAO = Object.freeze({ bloqueadaNaImpersonacao: true });

/**
 * `config` que o app põe em toda rota de um módulo sensível (`Module.sensivelNaImpersonacao`,
 * decisão do dono de 20/12, hoje o financeiro): o pedido do suporte o traz à parte, o DONO
 * concede ou nega, e a sessão só lê nele, mesmo no modo `acao`.
 *
 * @param {string} moduleKey
 */
export const rotaDeModuloSensivel = (moduleKey) => Object.freeze({ moduloSensivel: moduleKey });

/** Usuário técnico do suporte (um por tenant, `#core/tenant/usuario-bot.js`). */
export const USUARIO_SUPORTE = Object.freeze({
  NOME: 'Suporte Matiz',
  // Domínio reservado (RFC 2606): nenhum e-mail é entregue nele.
  DOMINIO_EMAIL: 'suporte.invalid',
  PREFIXO_EMAIL: 'suporte+',
});
