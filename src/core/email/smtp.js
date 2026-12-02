/**
 * @file O conteúdo dinâmico só entra em texto simples; não há HTML fornecido por usuários.
 */
import nodemailer from 'nodemailer';

import { LOGIN_MFA, PASSWORD_ACTIVATION } from '#core/auth/constants.js';
import { AppError } from '#core/errors/app-error.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import { escapeHtml, renderButton, renderEmailLayout, renderParagraphs } from './layout.js';
import { renderVerificationEmail } from './verification-template.js';

/**
 * @param {{
 *   SMTP_HOST?: string,
 *   SMTP_PORT: number,
 *   SMTP_SECURE: boolean,
 *   SMTP_USER?: string,
 *   SMTP_PASS?: string,
 *   SMTP_TIMEOUT_MS: number,
 * }} config
 * @param {{ to: string, code: string }} input
 */
export async function sendPasswordActivationCode(config, input) {
  return sendVerificationCode(config, {
    ...input,
    purpose: 'activation',
    subject: 'Código para criar sua senha',
    expirationMinutes: PASSWORD_ACTIVATION.EXPIRATION_MINUTES,
  });
}

export async function sendPasswordRecoveryCode(config, input) {
  return sendVerificationCode(config, {
    ...input,
    purpose: 'recovery',
    subject: 'Código para recuperar sua conta',
    expirationMinutes: PASSWORD_ACTIVATION.EXPIRATION_MINUTES,
  });
}

export async function sendLoginMfaCode(config, input) {
  return sendVerificationCode(config, {
    ...input,
    purpose: 'login',
    subject: 'Código de verificação de login',
    expirationMinutes: LOGIN_MFA.EXPIRATION_MINUTES,
  });
}

async function sendVerificationCode(config, { to, code, subject, purpose, expirationMinutes }) {
  const { SMTP_HOST, SMTP_PORT, SMTP_SECURE, SMTP_USER, SMTP_PASS, SMTP_TIMEOUT_MS } = config;

  if (!SMTP_HOST || !SMTP_USER || !SMTP_PASS) {
    throw emailUnavailableError();
  }

  const transporter = nodemailer.createTransport({
    host: SMTP_HOST,
    port: SMTP_PORT,
    secure: SMTP_SECURE,
    auth: { user: SMTP_USER, pass: SMTP_PASS },
    connectionTimeout: SMTP_TIMEOUT_MS,
    greetingTimeout: SMTP_TIMEOUT_MS,
    socketTimeout: SMTP_TIMEOUT_MS,
  });

  try {
    await transporter.sendMail({
      from: { name: 'Matiz', address: SMTP_USER },
      to,
      subject,
      ...renderVerificationEmail({ purpose, code, expirationMinutes }),
    });
  } catch (error) {
    throw emailUnavailableError(error);
  } finally {
    transporter.close();
  }
}

/** @param {unknown} [cause] */
function emailUnavailableError(cause) {
  return new AppError({
    statusCode: HTTP_STATUS.SERVICE_UNAVAILABLE,
    code: ERROR_CODES.EMAIL_UNAVAILABLE,
    message: 'O envio de e-mail está temporariamente indisponível',
    cause,
  });
}

const NOTIFICATION_TITLES = {
  assignment: 'Você recebeu um card',
  update: 'Um card que você acompanha foi atualizado',
  mention: 'Você foi mencionado em um comentário',
  due: 'Um card seu vence hoje',
  next_action: 'Você tem uma próxima ação pendente no Kanban',
};

/** Conteúdo dinâmico é sempre escapado antes de entrar no HTML; não há HTML fornecido por usuários. */
export async function sendKanbanNotification(
  config,
  { email, titulo, quadro, kind, id, boardId, cardId },
) {
  const title = NOTIFICATION_TITLES[kind];

  if (!title || !config.SMTP_HOST || !config.SMTP_USER || !config.SMTP_PASS) {
    throw emailUnavailableError();
  }

  const url = new URL('/kanban', config.FRONTEND_URL);

  url.searchParams.set('quadro', boardId);

  if (cardId) {
    url.searchParams.set('card', cardId);
  }

  const transport = nodemailer.createTransport({
    host: config.SMTP_HOST,
    port: config.SMTP_PORT,
    secure: config.SMTP_SECURE,
    auth: { user: config.SMTP_USER, pass: config.SMTP_PASS },
    connectionTimeout: config.SMTP_TIMEOUT_MS,
    greetingTimeout: config.SMTP_TIMEOUT_MS,
    socketTimeout: config.SMTP_TIMEOUT_MS,
  });

  const optOut = 'Você pode desativar estes avisos no quadro, em Mais › Avisos por e-mail.';
  const { html, attachments } = renderEmailLayout({
    title,
    preheader: `${titulo} · ${quadro}`,
    bodyHtml: `        <tr><td style="padding:32px 24px 8px;">
          <h1 style="margin:0 0 18px;font-size:22px;line-height:30px;font-weight:700;color:#101c31;">${escapeHtml(title)}</h1>
          <p style="margin:0 0 4px;font-size:15px;line-height:24px;color:#101c31;"><strong>Card:</strong> ${escapeHtml(titulo)}</p>
          <p style="margin:0 0 22px;font-size:15px;line-height:24px;color:#101c31;"><strong>Quadro:</strong> ${escapeHtml(quadro)}</p>
          ${renderButton({ href: url.toString(), label: 'Abrir quadro' })}
        </td></tr>
        <tr><td style="padding:24px 24px 32px;">
          <p style="margin:0;font-size:13px;line-height:21px;color:#667085;">${optOut}</p>
        </td></tr>`,
  });

  try {
    await transport.sendMail({
      from: { name: 'Matiz', address: config.SMTP_USER },
      to: email,
      subject: `[Kanban] ${title}`,
      messageId: `<kanban-${id}@${new URL(config.FRONTEND_URL).hostname}>`,
      text: `${title}.\n\nCard: ${titulo}\nQuadro: ${quadro}\n\nAbrir quadro: ${url}\n\n${optOut}`,
      html,
      attachments,
    });
  } finally {
    transport.close();
  }
}

/**
 * O SMTP do projeto está configurado? Sem ele, quem avisa por e-mail só loga.
 *
 * @param {{ SMTP_HOST?: string, SMTP_USER?: string, SMTP_PASS?: string }} config
 */
export function smtpConfigurado(config) {
  return Boolean(config?.SMTP_HOST && config.SMTP_USER && config.SMTP_PASS);
}

/**
 * E-mail da plataforma (ex.: o alerta de cota do armazenamento aos MASTER),
 * com versão em texto simples e HTML com a logo. Lança `EMAIL_UNAVAILABLE` sem SMTP ou se o envio
 * falha.
 *
 * @param {{
 *   SMTP_HOST?: string, SMTP_PORT: number, SMTP_SECURE: boolean,
 *   SMTP_USER?: string, SMTP_PASS?: string, SMTP_TIMEOUT_MS: number,
 * }} config
 * @param {{ to: string, subject: string, text: string }} email
 */
export async function sendPlatformEmail(config, { to, subject, text }) {
  if (!smtpConfigurado(config)) {
    throw emailUnavailableError();
  }

  const transport = nodemailer.createTransport({
    host: config.SMTP_HOST,
    port: config.SMTP_PORT,
    secure: config.SMTP_SECURE,
    auth: { user: config.SMTP_USER, pass: config.SMTP_PASS },
    connectionTimeout: config.SMTP_TIMEOUT_MS,
    greetingTimeout: config.SMTP_TIMEOUT_MS,
    socketTimeout: config.SMTP_TIMEOUT_MS,
  });

  const { html, attachments } = renderEmailLayout({
    title: subject,
    preheader: text.split('\n')[0],
    bodyHtml: `        <tr><td style="padding:32px 24px 18px;">
          <h1 style="margin:0 0 18px;font-size:22px;line-height:30px;font-weight:700;color:#101c31;">${escapeHtml(subject)}</h1>
          ${renderParagraphs(text)}
        </td></tr>`,
  });

  try {
    await transport.sendMail({
      from: { name: 'Matiz', address: config.SMTP_USER },
      to,
      subject,
      text,
      html,
      attachments,
    });
  } catch (error) {
    throw emailUnavailableError(error);
  } finally {
    transport.close();
  }
}
