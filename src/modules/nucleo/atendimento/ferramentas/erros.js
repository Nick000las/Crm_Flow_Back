/**
 * @file Erro tipado do motor de ferramentas (S2-A01, C13) e a tradução dele para o contrato HTTP
 * (`AppError`) nas rotas de aprovação. A mensagem é pública e fixa: nunca carrega a entrada, a
 * saída nem o texto do erro original.
 */
import { AppError } from '#core/errors/app-error.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import { CODIGOS_DA_FERRAMENTA } from './constants.js';

const C = CODIGOS_DA_FERRAMENTA;

/** Texto público de cada código, para a pessoa que aprova e para a auditoria. */
export const MENSAGENS_DA_FERRAMENTA = Object.freeze({
  [C.DESCONHECIDA]: 'Esta ferramenta não existe',
  [C.ENTRADA_INVALIDA]: 'Os dados pedidos para a ferramenta são inválidos',
  [C.ENTRADA_GRANDE_DEMAIS]: 'Os dados pedidos para a ferramenta passam do limite',
  [C.MODULO_NAO_CONTRATADO]: 'O módulo desta ferramenta não está contratado',
  [C.FEATURE_DESLIGADA]: 'Esta ferramenta ainda não está disponível para a sua conta',
  [C.NAO_LIBERADA]: 'Esta ferramenta não está liberada para o Assistente',
  [C.SEM_PERMISSAO]: 'O Assistente não tem permissão para esta ação',
  [C.SEM_ATOR]: 'O Assistente não está configurado nesta conta',
  [C.LIMITE_DA_RODADA]: 'O Assistente pediu ferramentas demais de uma vez',
  [C.TEMPO_ESGOTADO]: 'A ferramenta demorou demais. Confira se a ação aconteceu antes de repetir',
  [C.FALHA_NA_EXECUCAO]: 'A ferramenta falhou',
  [C.SAIDA_INVALIDA]: 'A ferramenta devolveu um resultado inválido',
  [C.JA_DECIDIDA]: 'Esta sugestão já foi decidida por alguém. Atualize a conversa',
  [C.FORA_DA_ROTINA]: 'A rotina em andamento não permite esta ferramenta',
  [C.VALOR_INVALIDO]: 'O valor pedido para a ferramenta é inválido',
  [C.DESCONTO_ACIMA_DO_TETO]: 'O desconto passa do teto definido pelo dono',
  [C.SEM_TETO_DE_DESCONTO]: 'Defina um teto de desconto para liberar esta ação',
  [C.FORA_DA_JANELA]:
    'O cliente não escreve há mais de 24 horas: o WhatsApp só permite enviar um modelo aprovado agora. Espere ele responder',
  [C.RETENCAO_OFERECIDA]:
    'O Assistente ofereceu remarcar antes de cancelar. Se o cliente insistir, o cancelamento segue',
});

/** Status e código HTTP de cada código do motor. */
const HTTP_DO_CODIGO = Object.freeze({
  [C.DESCONHECIDA]: [HTTP_STATUS.NOT_FOUND, ERROR_CODES.RESOURCE_NOT_FOUND],
  [C.ENTRADA_INVALIDA]: [HTTP_STATUS.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR],
  [C.ENTRADA_GRANDE_DEMAIS]: [HTTP_STATUS.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR],
  [C.MODULO_NAO_CONTRATADO]: [HTTP_STATUS.FORBIDDEN, ERROR_CODES.MODULE_NOT_ENABLED],
  [C.FEATURE_DESLIGADA]: [HTTP_STATUS.FORBIDDEN, ERROR_CODES.FEATURE_NOT_ENABLED],
  [C.NAO_LIBERADA]: [HTTP_STATUS.FORBIDDEN, ERROR_CODES.FORBIDDEN],
  [C.SEM_PERMISSAO]: [HTTP_STATUS.FORBIDDEN, ERROR_CODES.FORBIDDEN],
  [C.SEM_ATOR]: [HTTP_STATUS.CONFLICT, ERROR_CODES.RESOURCE_CONFLICT],
  [C.LIMITE_DA_RODADA]: [HTTP_STATUS.CONFLICT, ERROR_CODES.RESOURCE_CONFLICT],
  [C.TEMPO_ESGOTADO]: [HTTP_STATUS.SERVICE_UNAVAILABLE, ERROR_CODES.EXTERNAL_SERVICE_UNAVAILABLE],
  [C.FALHA_NA_EXECUCAO]: [
    HTTP_STATUS.SERVICE_UNAVAILABLE,
    ERROR_CODES.EXTERNAL_SERVICE_UNAVAILABLE,
  ],
  [C.SAIDA_INVALIDA]: [HTTP_STATUS.SERVICE_UNAVAILABLE, ERROR_CODES.EXTERNAL_SERVICE_UNAVAILABLE],
  [C.JA_DECIDIDA]: [HTTP_STATUS.CONFLICT, ERROR_CODES.RESOURCE_CONFLICT],
  [C.FORA_DA_ROTINA]: [HTTP_STATUS.FORBIDDEN, ERROR_CODES.FORBIDDEN],
  [C.VALOR_INVALIDO]: [HTTP_STATUS.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR],
  [C.DESCONTO_ACIMA_DO_TETO]: [HTTP_STATUS.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR],
  [C.SEM_TETO_DE_DESCONTO]: [HTTP_STATUS.FORBIDDEN, ERROR_CODES.FORBIDDEN],
  [C.FORA_DA_JANELA]: [HTTP_STATUS.UNPROCESSABLE_ENTITY, ERROR_CODES.JANELA_FECHADA],
  [C.RETENCAO_OFERECIDA]: [HTTP_STATUS.CONFLICT, ERROR_CODES.RESOURCE_CONFLICT],
});

/**
 * Erro do motor. `codigo` é da lista `CODIGOS_DA_FERRAMENTA`; `campos` só traz os caminhos que
 * falharam na validação (nunca os valores).
 */
export class ErroDeFerramenta extends Error {
  /**
   * @param {string} codigo
   * @param {{ campos?: string[], cause?: unknown }} [extra]
   */
  constructor(codigo, { campos, cause } = {}) {
    super(MENSAGENS_DA_FERRAMENTA[codigo] ?? 'Erro na ferramenta', cause ? { cause } : undefined);
    this.name = 'ErroDeFerramenta';
    this.codigo = codigo;
    this.campos = campos ?? [];
  }
}

/**
 * O código do motor de qualquer erro: o próprio, se for `ErroDeFerramenta`; senão falha genérica.
 *
 * @param {unknown} erro
 */
export function codigoDoErroDeFerramenta(erro) {
  return erro instanceof ErroDeFerramenta ? erro.codigo : C.FALHA_NA_EXECUCAO;
}

/**
 * O `AppError` da rota com `details.codigo`. Código desconhecido vira 503 genérico.
 *
 * @param {string} codigo
 * @param {{ campos?: string[], chamadaId?: string }} [extra]
 */
export function erroHttpDaFerramenta(codigo, { campos, chamadaId } = {}) {
  const [statusCode, code] = HTTP_DO_CODIGO[codigo] ?? HTTP_DO_CODIGO[C.FALHA_NA_EXECUCAO];

  return new AppError({
    statusCode,
    code,
    message: MENSAGENS_DA_FERRAMENTA[codigo] ?? MENSAGENS_DA_FERRAMENTA[C.FALHA_NA_EXECUCAO],
    details: {
      codigo,
      ...(chamadaId ? { chamadaId } : {}),
      ...(campos && campos.length > 0 ? { campos } : {}),
    },
  });
}
