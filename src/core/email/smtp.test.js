import nodemailer from 'nodemailer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { LOGIN_MFA, PASSWORD_ACTIVATION } from '#core/auth/constants.js';

import {
  enviarEmail,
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
      'Código para criar sua senha',
      PASSWORD_ACTIVATION.EXPIRATION_MINUTES,
    ],
    [
      sendPasswordRecoveryCode,
      'Código para recuperar sua conta',
      PASSWORD_ACTIVATION.EXPIRATION_MINUTES,
    ],
    [sendLoginMfaCode, 'Código de verificação de login', LOGIN_MFA.EXPIRATION_MINUTES],
  ])(
    'envia HTML e texto para o destinatário com prazo e assunto originais: %s',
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

describe('remetente único (M6)', () => {
  const comRemetente = { ...config, EMAIL_REMETENTE: 'avisos@matiz.example.invalid' };

  it.each([
    ['código', () => sendLoginMfaCode(comRemetente, { to: 'user@example.invalid', code: '1' })],
    ['Kanban', () => sendKanbanNotification(comRemetente, input)],
    [
      'plataforma',
      () => sendPlatformEmail(comRemetente, { to: 'user@example.invalid', subject: 'A', text: 'B' }),
    ],
  ])('com EMAIL_REMETENTE, todo e-mail (%s) sai por ele', async (_nome, enviar) => {
    await enviar();

    expect(transport.sendMail.mock.calls[0][0].from).toEqual({
      name: 'Matiz',
      address: comRemetente.EMAIL_REMETENTE,
    });

    expect(nodemailer.createTransport).toHaveBeenCalledWith(
      expect.objectContaining({ host: config.SMTP_HOST, auth: { user: config.SMTP_USER, pass: config.SMTP_PASS } }),
    );
  });

  it('sem EMAIL_REMETENTE, cai no SMTP_USER (como antes)', async () => {
    await sendPlatformEmail(config, { to: 'user@example.invalid', subject: 'A', text: 'B' });

    expect(transport.sendMail.mock.calls[0][0].from).toEqual({ name: 'Matiz', address: config.SMTP_USER });
  });

  it('o e-mail em nome do tenant leva o nome dele e o Reply-To, sem descadastro inventado', async () => {
    await enviarEmail(comRemetente, {
      para: 'cliente@example.invalid',
      assunto: 'Lembrete',
      texto: 'Sua reunião é amanhã',
      remetenteNome: 'Clínica Sol',
      replyTo: 'contato@clinicasol.example.invalid',
    });

    const message = transport.sendMail.mock.calls[0][0];

    expect(message.from).toEqual({ name: 'Clínica Sol', address: comRemetente.EMAIL_REMETENTE });
    expect(message.replyTo).toBe('contato@clinicasol.example.invalid');
    expect(message.headers).toEqual({});
  });
});
