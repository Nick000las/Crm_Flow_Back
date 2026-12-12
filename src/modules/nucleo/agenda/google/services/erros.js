/**
 * @file Erros HTTP tipados da integração com o Google (S2-B04): não configurado (503), precisa
 * reconectar ou sem conexão (409 com `details.motivo`), Google fora do ar (503), calendário que
 * não é da conta (400) e sem permissão no recurso (403). Token inválido NUNCA vira 500.
 */
import { AppError } from '#core/errors/app-error.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import { MENSAGEM_NAO_CONFIGURADO, MOTIVOS_DE_ERRO } from '../constants.js';

export const erroNaoConfigurado = () =>
  new AppError({
    statusCode: HTTP_STATUS.SERVICE_UNAVAILABLE,
    code: ERROR_CODES.EXTERNAL_SERVICE_UNAVAILABLE,
    message: MENSAGEM_NAO_CONFIGURADO,
    details: { motivo: MOTIVOS_DE_ERRO.NAO_CONFIGURADO },
  });

export const erroReautorizar = () =>
  new AppError({
    statusCode: HTTP_STATUS.CONFLICT,
    code: ERROR_CODES.RESOURCE_CONFLICT,
    message: 'O Google recusou o acesso. Conecte o Google Calendar de novo.',
    details: { motivo: MOTIVOS_DE_ERRO.REAUTORIZAR },
  });

export const erroSemConexao = () =>
  new AppError({
    statusCode: HTTP_STATUS.CONFLICT,
    code: ERROR_CODES.RESOURCE_CONFLICT,
    message: 'Conecte o seu Google Calendar antes.',
    details: { motivo: MOTIVOS_DE_ERRO.SEM_CONEXAO },
  });

export const erroGoogleForaDoAr = () =>
  new AppError({
    statusCode: HTTP_STATUS.SERVICE_UNAVAILABLE,
    code: ERROR_CODES.EXTERNAL_SERVICE_UNAVAILABLE,
    message: 'O Google não respondeu agora. Tente de novo em instantes.',
  });

export const erroCalendarioInvalido = () =>
  new AppError({
    statusCode: HTTP_STATUS.BAD_REQUEST,
    code: ERROR_CODES.VALIDATION_ERROR,
    message: 'Escolha um calendário da sua conta do Google em que você pode escrever',
    fields: {
      calendarioId: ['Escolha um calendário da sua conta do Google em que você pode escrever'],
    },
  });

export const erroSemPermissaoNoRecurso = () =>
  new AppError({
    statusCode: HTTP_STATUS.FORBIDDEN,
    code: ERROR_CODES.FORBIDDEN,
    message: 'Só o dono da conta ou o próprio profissional vincula o calendário deste recurso',
  });
