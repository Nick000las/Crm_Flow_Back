import bcrypt from 'bcryptjs';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { pendenciasLegais } from '#core/legal/portao-legal.js';
import { resumoOnboarding } from '#core/onboarding/onboarding.js';
import { listarFeaturesAtivas } from '#core/tenant/feature-flags.js';
import { listarModulosAtivos } from '#core/tenant/module-access.js';
import { statusDoTenant } from '#core/tenant/status-acesso.js';
import { HTTP_STATUS, TENANT_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import {
  getLatestCodigoVerificacao,
  getUserById,
  getUserEmailAndPassword,
  runInTransaction,
} from '../repositories/login.repository.js';
import {
  activatePassword,
  authenticateWithPassword,
  getSessionUser,
  getUserContext,
  identifyEmail,
  resendLoginMfaCode,
  verifyLoginMfaCode,
} from './login.service.js';

vi.mock('#core/tenant/module-access.js', () => ({ listarModulosAtivos: vi.fn() }));
vi.mock('#core/tenant/feature-flags.js', () => ({ listarFeaturesAtivas: vi.fn() }));
vi.mock('#core/onboarding/onboarding.js', () => ({ resumoOnboarding: vi.fn() }));

vi.mock('#core/email/smtp.js', () => ({
  sendLoginMfaCode: vi.fn(),
  sendPasswordActivationCode: vi.fn().mockResolvedValue(undefined),
}));

// Só a leitura do status (com cache e banco) é trocada; a regra de bloqueio é a real.
vi.mock('#core/tenant/status-acesso.js', async (importOriginal) => ({
  ...(await importOriginal()),
  statusDoTenant: vi.fn(),
}));

vi.mock('../repositories/login.repository.js', () => ({
  getLatestCodigoVerificacao: vi.fn(),
  getUserById: vi.fn(),
  getUserEmailAndPassword: vi.fn(),
  incrementCodigoVerificacaoAttempts: vi.fn(),
  invalidateCodigoVerificacao: vi.fn(),
  runInTransaction: vi.fn(),
  setMfaAtivo: vi.fn(),
}));

const SCORE_ONBOARDING = 45;

describe('getSessionUser', () => {
  it('junta o contexto do token com módulos e features do tenant', async () => {
    const tenantContext = { tenantId: 't-1', userId: 'u-1', role: 'DONO' };

    listarModulosAtivos.mockResolvedValue(['crm']);
    listarFeaturesAtivas.mockResolvedValue(['crm.layout']);
    statusDoTenant.mockResolvedValue(TENANT_STATUS.ACTIVE);
    pendenciasLegais.mockResolvedValue({ pendentes: [], aguardandoDono: false });
    resumoOnboarding.mockResolvedValue(null);

    await expect(getSessionUser(tenantContext)).resolves.toEqual({
      ...tenantContext,
      modulosAtivos: ['crm'],
      featuresAtivas: ['crm.layout'],
      tenantStatus: TENANT_STATUS.ACTIVE,
      legal: { pendentes: [], aguardandoDono: false },
      onboarding: null,
    });

    expect(listarFeaturesAtivas).toHaveBeenCalledWith('t-1');
  });

  // M2 (dono, 11/12): o front sabe pelo /auth/me se mostra só a tela de aceite.
  it('devolve os aceites legais pendentes do usuário', async () => {
    const tenantContext = { tenantId: 't-1', userId: 'u-1', role: 'OPERADOR' };
    const legal = {
      pendentes: [
        { documentoId: 'd-1', tipo: 'termos_uso', quemAceita: 'dono', podeAceitar: false },
      ],
      aguardandoDono: true,
    };

    listarModulosAtivos.mockResolvedValue([]);
    listarFeaturesAtivas.mockResolvedValue([]);
    pendenciasLegais.mockResolvedValue(legal);

    await expect(getSessionUser(tenantContext)).resolves.toMatchObject({ legal });
    expect(pendenciasLegais).toHaveBeenCalledWith(tenantContext);
  });

  // M3 (dono, 11/12): o resumo do guia (só o DONO o vê; para os outros é null).
  it('devolve o resumo do onboarding', async () => {
    const tenantContext = { tenantId: 't-1', userId: 'u-1', role: 'DONO' };
    const onboarding = { score: SCORE_ONBOARDING, oculto: false, obrigatoriosFeitos: false };

    listarModulosAtivos.mockResolvedValue([]);
    listarFeaturesAtivas.mockResolvedValue([]);
    pendenciasLegais.mockResolvedValue({ pendentes: [], aguardandoDono: false });
    resumoOnboarding.mockResolvedValue(onboarding);

    await expect(getSessionUser(tenantContext)).resolves.toMatchObject({ onboarding });
    expect(resumoOnboarding).toHaveBeenCalledWith(tenantContext);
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

describe('resendLoginMfaCode', () => {
  it('rejeita quando usuário está inativo ou sem MFA', async () => {
    getUserById.mockResolvedValueOnce({
      id: 'u-1',
      tenantId: 't-1',
      email: 'a@b.com',
      role: 'DONO',
      ativo: true,
      mfaAtivo: false,
    });

    await expect(resendLoginMfaCode({ userId: 'u-1', emailConfig: {} })).rejects.toMatchObject({
      code: ERROR_CODES.AUTH_INVALID_MFA_TOKEN,
    });
  });

  it('invalida códigos anteriores e gera um novo código MFA', async () => {
    const invalidate = vi.fn().mockResolvedValue(undefined);
    const create = vi.fn().mockResolvedValue({ id: 'code-new' });

    getUserById.mockResolvedValueOnce({
      id: 'u-1',
      tenantId: 't-1',
      email: 'a@b.com',
      role: 'DONO',
      ativo: true,
      mfaAtivo: true,
    });

    runInTransaction.mockImplementationOnce((fn) =>
      fn({
        invalidateUnusedCodigosVerificacao: invalidate,
        createCodigoVerificacao: create,
      }),
    );

    const result = await resendLoginMfaCode({ userId: 'u-1', emailConfig: {} });

    expect(result).toEqual({ mfaRequired: true, userId: 'u-1', mfaCodeId: 'code-new' });
    expect(invalidate).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledTimes(1);
  });
});

/**
 * M1 (sprint de negócio, decisão do dono em 10/12): tenant `suspenso` ou
 * `cancelado` não entra. Só login, MFA, ativação e refresh conferem o
 * status (o token aberto vale até expirar). MASTER fica isento.
 */
describe('tenant bloqueado no login (M1)', () => {
  const SENHA = 'senha-correta-123';
  // Custo mínimo do bcrypt: o teste não mede segurança, só o fluxo.
  const ROUNDS_DE_TESTE = 4;
  const UM_MINUTO_MS = 60_000;
  let senhaHash;

  /** @param {string} status @param {object} [extra] */
  const usuarioDoTenant = (status, extra = {}) => ({
    id: 'u-1',
    email: 'dono@x.com',
    tenantId: 't-1',
    senhaHash,
    role: 'DONO',
    ativo: true,
    mfaAtivo: false,
    nome: 'Dono',
    tenant: { status },
    ...extra,
  });

  beforeAll(async () => {
    senhaHash = await bcrypt.hash(SENHA, ROUNDS_DE_TESTE);
  });

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('senha certa com tenant suspenso: 403 TENANT_SUSPENSO e nenhum código de MFA gerado', async () => {
    getUserEmailAndPassword.mockResolvedValueOnce(
      usuarioDoTenant(TENANT_STATUS.SUSPENSO, { mfaAtivo: true }),
    );

    await expect(
      authenticateWithPassword({ email: 'dono@x.com', senha: SENHA, emailConfig: {} }),
    ).rejects.toMatchObject({
      statusCode: HTTP_STATUS.FORBIDDEN,
      code: ERROR_CODES.TENANT_SUSPENSO,
    });

    expect(runInTransaction).not.toHaveBeenCalled();
  });

  it('senha errada com tenant suspenso: continua credencial inválida (não revela o status)', async () => {
    getUserEmailAndPassword.mockResolvedValueOnce(usuarioDoTenant(TENANT_STATUS.SUSPENSO));

    await expect(
      authenticateWithPassword({ email: 'dono@x.com', senha: 'errada', emailConfig: {} }),
    ).rejects.toMatchObject({ code: ERROR_CODES.AUTH_INVALID_CREDENTIALS });
  });

  it('tenant cancelado: 403 TENANT_CANCELADO', async () => {
    getUserEmailAndPassword.mockResolvedValueOnce(usuarioDoTenant(TENANT_STATUS.CANCELADO));

    await expect(
      authenticateWithPassword({ email: 'dono@x.com', senha: SENHA, emailConfig: {} }),
    ).rejects.toMatchObject({ code: ERROR_CODES.TENANT_CANCELADO });
  });

  it.each([TENANT_STATUS.TRIAL, TENANT_STATUS.ACTIVE, TENANT_STATUS.PAST_DUE])(
    'tenant %s entra',
    async (status) => {
      getUserEmailAndPassword.mockResolvedValueOnce(usuarioDoTenant(status));

      await expect(
        authenticateWithPassword({ email: 'dono@x.com', senha: SENHA, emailConfig: {} }),
      ).resolves.toEqual({ tenantId: 't-1', userId: 'u-1', role: 'DONO' });
    },
  );

  it('MASTER entra mesmo com o tenant dele suspenso', async () => {
    getUserEmailAndPassword.mockResolvedValueOnce(
      usuarioDoTenant(TENANT_STATUS.SUSPENSO, { role: 'MASTER' }),
    );

    await expect(
      authenticateWithPassword({ email: 'dono@x.com', senha: SENHA, emailConfig: {} }),
    ).resolves.toMatchObject({ role: 'MASTER' });
  });

  it('primeiro acesso (convite) com tenant suspenso: 403 e nenhum código de ativação', async () => {
    getUserEmailAndPassword.mockResolvedValueOnce(
      usuarioDoTenant(TENANT_STATUS.SUSPENSO, { senhaHash: null }),
    );

    await expect(identifyEmail({ email: 'dono@x.com', emailConfig: {} })).rejects.toMatchObject({
      code: ERROR_CODES.TENANT_SUSPENSO,
    });

    expect(runInTransaction).not.toHaveBeenCalled();
  });

  it('reenvio do MFA com tenant suspenso: 403', async () => {
    getUserById.mockResolvedValueOnce(usuarioDoTenant(TENANT_STATUS.SUSPENSO, { mfaAtivo: true }));

    await expect(resendLoginMfaCode({ userId: 'u-1', emailConfig: {} })).rejects.toMatchObject({
      code: ERROR_CODES.TENANT_SUSPENSO,
    });

    expect(runInTransaction).not.toHaveBeenCalled();
  });

  it('código de MFA certo, mas o tenant foi suspenso no meio: 403', async () => {
    const codigoHash = await bcrypt.hash('123456', ROUNDS_DE_TESTE);

    getLatestCodigoVerificacao.mockResolvedValueOnce({
      id: 'cod-1',
      codigoHash,
      usadoEm: null,
      expiraEm: new Date(Date.now() + UM_MINUTO_MS),
      tentativas: 0,
    });

    getUserById.mockResolvedValueOnce(usuarioDoTenant(TENANT_STATUS.SUSPENSO));

    await expect(
      verifyLoginMfaCode({ userId: 'u-1', mfaCodeId: 'cod-1', verificationCode: '123456' }),
    ).rejects.toMatchObject({ code: ERROR_CODES.TENANT_SUSPENSO });
  });

  it('ativação de senha com tenant suspenso: 403 dentro da transação (o código não é consumido)', async () => {
    const repositorio = {
      consumeCodigoVerificacao: vi.fn().mockResolvedValue({ count: 1 }),
      setUserPasswordIfMissing: vi.fn().mockResolvedValue({ count: 1 }),
      getUserById: vi.fn().mockResolvedValue(usuarioDoTenant(TENANT_STATUS.SUSPENSO)),
    };

    runInTransaction.mockImplementationOnce((fn) => fn(repositorio));

    await expect(
      activatePassword({ userId: 'u-1', activationCodeId: 'cod-1', senha: 'Nova-senha-123' }),
    ).rejects.toMatchObject({ code: ERROR_CODES.TENANT_SUSPENSO });
  });

  it('refresh com tenant suspenso: 403 TENANT_SUSPENSO', async () => {
    getUserById.mockResolvedValueOnce(usuarioDoTenant(TENANT_STATUS.SUSPENSO));

    await expect(getUserContext({ userId: 'u-1' })).rejects.toMatchObject({
      statusCode: HTTP_STATUS.FORBIDDEN,
      code: ERROR_CODES.TENANT_SUSPENSO,
    });
  });

  it('refresh com tenant past_due: segue normal', async () => {
    getUserById.mockResolvedValueOnce(usuarioDoTenant(TENANT_STATUS.PAST_DUE));

    await expect(getUserContext({ userId: 'u-1' })).resolves.toEqual({
      tenantId: 't-1',
      userId: 'u-1',
      role: 'DONO',
    });
  });

  it('/auth/me devolve o status do tenant', async () => {
    statusDoTenant.mockResolvedValueOnce(TENANT_STATUS.PAST_DUE);
    listarModulosAtivos.mockResolvedValue([]);
    listarFeaturesAtivas.mockResolvedValue([]);

    await expect(
      getSessionUser({ tenantId: 't-1', userId: 'u-1', role: 'DONO' }),
    ).resolves.toMatchObject({ tenantStatus: TENANT_STATUS.PAST_DUE });
  });
});
