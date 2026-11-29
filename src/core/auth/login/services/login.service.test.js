import { describe, expect, it, vi } from 'vitest';
import { listarFeaturesAtivas } from '#core/tenant/feature-flags.js';
import { listarModulosAtivos } from '#core/tenant/module-access.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';
import { getUserEmailAndPassword } from '../repositories/login.repository.js';
import { authenticateWithPassword, getSessionUser, identifyEmail } from './login.service.js';

vi.mock('#core/tenant/module-access.js', () => ({ listarModulosAtivos: vi.fn() }));
vi.mock('#core/tenant/feature-flags.js', () => ({ listarFeaturesAtivas: vi.fn() }));
vi.mock('#core/email/smtp.js', () => ({}));
vi.mock('../repositories/login.repository.js', () => ({ getUserEmailAndPassword: vi.fn() }));

describe('getSessionUser', () => {
  it('junta o contexto do token com módulos e features do tenant', async () => {
    const tenantContext = { tenantId: 't-1', userId: 'u-1', role: 'DONO' };
    listarModulosAtivos.mockResolvedValue(['crm']);
    listarFeaturesAtivas.mockResolvedValue(['crm.layout']);

    await expect(getSessionUser(tenantContext)).resolves.toEqual({
      ...tenantContext,
      modulosAtivos: ['crm'],
      featuresAtivas: ['crm.layout'],
    });
    expect(listarFeaturesAtivas).toHaveBeenCalledWith('t-1');
  });
});

describe('usuário técnico do Assistente (BOT, C2)', () => {
  const EMAIL_DO_BOT = 'bot+00000000-0000-0000-0000-000000000001@assistente.invalid';
  const BOT = {
    id: 'u-bot',
    email: EMAIL_DO_BOT,
    tenantId: 't-1',
    senhaHash: null,
    role: 'BOT',
    ativo: true,
    mfaAtivo: false,
  };

  /** @param {() => Promise<unknown>} tentativa */
  const erroDe = (tentativa) =>
    tentativa().catch((erro) => ({ code: erro.code, message: erro.message }));

  it('POST /auth/login: responde igual a e-mail inexistente (convite não encontrado)', async () => {
    getUserEmailAndPassword.mockResolvedValueOnce(null);
    const inexistente = await erroDe(() =>
      identifyEmail({ email: 'ninguem@x.com', emailConfig: {} }),
    );
    getUserEmailAndPassword.mockResolvedValueOnce(BOT);
    const bot = await erroDe(() => identifyEmail({ email: EMAIL_DO_BOT, emailConfig: {} }));

    expect(bot).toEqual(inexistente);
    // O controller conta este código no limite do B0 como "não encontrado".
    expect(bot.code).toBe(ERROR_CODES.AUTH_INVITE_NOT_FOUND);
  });

  it('POST /auth/login/password: responde igual a e-mail inexistente', async () => {
    const tentar = (email) =>
      authenticateWithPassword({ email, senha: 'qualquer', emailConfig: {} });
    getUserEmailAndPassword.mockResolvedValueOnce(null);
    const inexistente = await erroDe(() => tentar('ninguem@x.com'));
    getUserEmailAndPassword.mockResolvedValueOnce(BOT);
    const bot = await erroDe(() => tentar(EMAIL_DO_BOT));

    expect(bot).toEqual(inexistente);
    expect(bot.code).toBe(ERROR_CODES.AUTH_INVALID_CREDENTIALS);
  });
});
