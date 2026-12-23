import nodemailer from 'nodemailer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { LOGIN_MFA, PASSWORD_ACTIVATION } from '#core/auth/constants.js';

import {
  sendKanbanNotification,
  sendLoginMfaCode,
  sendPasswordActivationCode,
  sendPasswordRecoveryCode,
  sendPlatformEmail,
} from './smtp.js';

vi.mock('nodemailer', () => ({ default: { createTransport: vi.fn() } }));

const TEST_SMTP_PORT = 587;
const TEST_TIMEOUT_MS = 1000;
const config = {
  SMTP_HOST: 'smtp.example.invalid',
  SMTP_USER: 'no-reply@example.invalid',
  SMTP_PASS: 'test-only',
  SMTP_PORT: TEST_SMTP_PORT,
  SMTP_SECURE: false,
  SMTP_TIMEOUT_MS: TEST_TIMEOUT_MS,
  FRONTEND_URL: 'https://crm.example.invalid',
};
const input = {
  email: 'user@example.invalid',
  titulo: 'Revisar <script>conteúdo</script>',
  quadro: 'Projeto',
  kind: 'mention',
  id: 'notification',
  boardId: 'board',
};
let transport;

beforeEach(() => {
  vi.clearAllMocks();
  transport = { sendMail: vi.fn().mockResolvedValue({}), close: vi.fn() };
  vi.mocked(nodemailer.createTransport).mockReturnValue(transport);
});

describe('e-mail de produto Kanban', () => {
  it('escapa título e quadro no HTML', async () => {
    await sendKanbanNotification(config, { ...input, titulo: '<b>x</b>', quadro: 'A & B' });

    const { html } = transport.sendMail.mock.calls[0][0];

    expect(html).toContain('&lt;b&gt;x&lt;/b&gt;');
    expect(html).toContain('A &amp; B');
    expect(html).not.toContain('<b>x</b>');
  });

  it('envia texto e HTML com logo, link autenticado e Message-ID estável sem credenciais no conteúdo', async () => {
    await sendKanbanNotification(config, input);

    const message = transport.sendMail.mock.calls[0][0];

    expect(message.to).toBe(input.email);
    expect(message.text).toContain('https://crm.example.invalid/kanban?quadro=board');
    expect(message.messageId).toBe('<kanban-notification@crm.example.invalid>');
    expect(message.html).toContain('cid:matiz-logo@matiz');
    expect(message.html).toContain('href="https://crm.example.invalid/kanban?quadro=board"');
    expect(message.attachments).toEqual([expect.objectContaining({ cid: 'matiz-logo@matiz' })]);
    expect(message.html).not.toContain(config.SMTP_PASS);
    expect(message.text).not.toContain(config.SMTP_PASS);
    expect(transport.close).toHaveBeenCalledTimes(1);
  });

  it('fecha conexão e propaga erro para a fila programar nova tentativa', async () => {
    transport.sendMail.mockRejectedValue(new Error('SMTP unavailable'));
    await expect(sendKanbanNotification(config, input)).rejects.toThrow('SMTP unavailable');
    expect(transport.close).toHaveBeenCalledTimes(1);
  });
});

describe('e-mails de verificação', () => {
  it.each([
    [
      sendPasswordActivationCode,
      '012345 é seu código para criar sua senha',
      PASSWORD_ACTIVATION.EXPIRATION_MINUTES,
    ],
    [
      sendPasswordRecoveryCode,
      '012345 é seu código para recuperar sua conta',
      PASSWORD_ACTIVATION.EXPIRATION_MINUTES,
    ],
    [sendLoginMfaCode, '012345 é seu código de verificação de login', LOGIN_MFA.EXPIRATION_MINUTES],
  ])(
    'envia HTML e texto com o código no assunto para notificação e preenchimento rápido: %s',
    async (send, subject, minutes) => {
      await send(config, { to: 'user@example.invalid', code: '012345' });

      const message = transport.sendMail.mock.calls[0][0];

      expect(message.to).toBe('user@example.invalid');
      expect(message.from).toEqual({ name: 'Matiz', address: config.SMTP_USER });
      expect(message.subject).toBe(subject);
      expect(message.html).toContain('012345');
      expect(message.text).toContain('012345');
      expect(message.text).toContain(`${minutes} minutos`);
      expect(message.html).toContain(`${minutes} minutos`);
      expect(message.html).not.toContain(config.SMTP_PASS);
      expect(transport.close).toHaveBeenCalledTimes(1);
    },
  );

  it('mantém EMAIL_UNAVAILABLE e fecha o transporte em falhas de envio', async () => {
    transport.sendMail.mockRejectedValue(new Error('SMTP unavailable'));

    await expect(
      sendLoginMfaCode(config, { to: 'user@example.invalid', code: '012345' }),
    ).rejects.toMatchObject({ code: 'EMAIL_UNAVAILABLE' });

    expect(transport.close).toHaveBeenCalledTimes(1);
  });

  it('recusa SMTP incompleto antes de criar uma conexão', async () => {
    await expect(
      sendPasswordActivationCode(
        { ...config, SMTP_HOST: undefined },
        { to: 'user@example.invalid', code: '012345' },
      ),
    ).rejects.toMatchObject({ code: 'EMAIL_UNAVAILABLE' });

    expect(nodemailer.createTransport).not.toHaveBeenCalled();
  });
});

describe('e-mail da plataforma', () => {
  it('envia HTML e texto no padrão Matiz com escape e modo escuro', async () => {
    await sendPlatformEmail(config, {
      to: 'master@example.invalid',
      subject: 'Matiz: armazenamento em 80% da cota',
      text: 'Uso em 80%.\n\nRevise <script>alerta</script> & anexos.',
    });

    const message = transport.sendMail.mock.calls[0][0];

    expect(message.to).toBe('master@example.invalid');
    expect(message.from).toEqual({ name: 'Matiz', address: config.SMTP_USER });
    expect(message.html).toContain('cid:matiz-logo@matiz');
    expect(message.html).toContain('@media (prefers-color-scheme: dark)');
    expect(message.html).toContain('&lt;script&gt;alerta&lt;/script&gt; &amp; anexos.');
    expect(message.html).not.toContain('<script>alerta</script>');
    expect(message.attachments).toEqual([expect.objectContaining({ cid: 'matiz-logo@matiz' })]);
    expect(transport.close).toHaveBeenCalledTimes(1);
  });

  it('lança EMAIL_UNAVAILABLE quando o envio falha e fecha o transporte', async () => {
    transport.sendMail.mockRejectedValue(new Error('SMTP down'));

    await expect(
      sendPlatformEmail(config, {
        to: 'master@example.invalid',
        subject: 'Alerta',
        text: 'Corpo do alerta',
      }),
    ).rejects.toMatchObject({ code: 'EMAIL_UNAVAILABLE' });

    expect(transport.close).toHaveBeenCalledTimes(1);
  });
});
