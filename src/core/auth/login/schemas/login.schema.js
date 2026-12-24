/**
 * @file Schemas Zod do fluxo de login/ativação.
 */
/**
 * Schemas Zod do fluxo de login/ativação. Pasta própria porque são vários
 * schemas (mais que os ~2 que justificariam inline no controller) — mesmo
 * critério documentado em MODULE_CONTRACT.md §2, ainda que este código não
 * seja mais um módulo sob esse contrato (ver docs/produto/plataforma.md).
 */
import { z } from 'zod';

import { LOGIN_MFA, PASSWORD_ACTIVATION, PASSWORD_POLICY } from '#core/auth/constants.js';
import { TEXT_LIMITS } from '#shared/constants/index.js';

const activationCodePattern = new RegExp(`^\\d{${PASSWORD_ACTIVATION.CODE_LENGTH}}$`);

const mfaCodePattern = new RegExp(`^\\d{${LOGIN_MFA.CODE_LENGTH}}$`);

const SENHA_LONGA = `A senha deve ter no máximo ${TEXT_LIMITS.SENHA} caracteres`;

/** @param {string} message */
function requiredString(message) {
  return z.string({ required_error: message, invalid_type_error: message });
}

export const loginBodySchema = z.object({
  email: requiredString('Informe o e-mail')
    .trim()
    .min(TEXT_LIMITS.NON_EMPTY_MIN_LENGTH, 'Informe o e-mail')
    .max(TEXT_LIMITS.EMAIL, 'E-mail longo demais')
    .email('Informe um e-mail válido')
    .transform((email) => email.toLowerCase()),
});

export const passwordLoginBodySchema = loginBodySchema.extend({
  scope: z.enum(['tenant', 'admin']).optional(),
  senha: requiredString('Informe a senha')
    .min(TEXT_LIMITS.NON_EMPTY_MIN_LENGTH, 'Informe a senha')
    .max(TEXT_LIMITS.SENHA, SENHA_LONGA),
});

export const verifyCodeBodySchema = loginBodySchema.extend({
  verificationCode: requiredString('Informe o código').regex(
    activationCodePattern,
    `O código deve conter ${PASSWORD_ACTIVATION.CODE_LENGTH} dígitos`,
  ),
});

export const activatePasswordBodySchema = z.object({
  scope: z.enum(['tenant', 'admin']).optional(),
  senha: requiredString('Informe a senha')
    .min(
      PASSWORD_POLICY.MIN_LENGTH,
      `A senha deve ter pelo menos ${PASSWORD_POLICY.MIN_LENGTH} caracteres`,
    )
    .max(TEXT_LIMITS.SENHA, SENHA_LONGA),
});

export const resetPasswordBodySchema = verifyCodeBodySchema.extend({
  senha: activatePasswordBodySchema.shape.senha,
});

// Opcional: a sessão de tenant manda o refresh token no cookie httpOnly;
// só a sessão master (memória) ainda o envia no corpo.
export const refreshBodySchema = z
  .object({
    scope: z.enum(['tenant', 'admin']).default('tenant'),
    refreshToken: z
      .string({ invalid_type_error: 'Refresh token inválido' })
      .min(TEXT_LIMITS.NON_EMPTY_MIN_LENGTH, 'Refresh token não informado')
      .max(TEXT_LIMITS.TOKEN, 'Refresh token inválido')
      .optional(),
  })
  .default({});

export const sessionQuerySchema = z.object({
  scope: z.enum(['tenant', 'admin']).default('tenant'),
});

// Sem `email` — quem está verificando já provou identidade na etapa de
// senha; o token pendente no cookie mfa_token já carrega userId/mfaCodeId.
export const mfaVerifyBodySchema = z.object({
  scope: z.enum(['tenant', 'admin']).optional(),
  verificationCode: requiredString('Informe o código').regex(
    mfaCodePattern,
    `O código deve conter ${LOGIN_MFA.CODE_LENGTH} dígitos`,
  ),
});

// Desligar MFA exige confirmação de senha — ligar não (ver enableMfa no
// service). userId vem de request.tenantContext, não do body.
export const mfaDisableBodySchema = z.object({
  senha: requiredString('Informe a senha')
    .min(TEXT_LIMITS.NON_EMPTY_MIN_LENGTH, 'Informe a senha')
    .max(TEXT_LIMITS.SENHA, SENHA_LONGA),
});
