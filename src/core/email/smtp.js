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
    subject: `${input.code} é seu código para criar sua senha`,
    expirationMinutes: PASSWORD_ACTIVATION.EXPIRATION_MINUTES,
  });
}

export async function sendPasswordRecoveryCode(config, input) {
  return sendVerificationCode(config, {
    ...input,
    purpose: 'recovery',
    subject: `${input.code} é seu código para recuperar sua conta`,
    expirationMinutes: PASSWORD_ACTIVATION.EXPIRATION_MINUTES,
  });
}

export async function sendLoginMfaCode(config, input) {
  return sendVerificationCode(config, {
    ...input,
    purpose: 'login',
    subject: `${input.code} é seu código de verificação de login`,
    expirationMinutes: LOGIN_MFA.EXPIRATION_MINUTES,
  });
}

function createSmtpTransport(config) {
  return nodemailer.createTransport({
    host: config.SMTP_HOST,
    port: config.SMTP_PORT,
    secure: config.SMTP_SECURE,
    auth: { user: config.SMTP_USER, pass: config.SMTP_PASS },
    connectionTimeout: config.SMTP_TIMEOUT_MS,
    greetingTimeout: config.SMTP_TIMEOUT_MS,
    socketTimeout: config.SMTP_TIMEOUT_MS,
  });
}

async function sendVerificationCode(config, { to, code, subject, purpose, expirationMinutes }) {
  if (!smtpConfigurado(config)) {
    throw emailUnavailableError();
  }

  const transporter = createSmtpTransport(config);

  try {
    await transporter.sendMail({
      from: { name: 'Matiz', address: config.SMTP_USER },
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

  if (!title || !smtpConfigurado(config)) {
    throw emailUnavailableError();
  }

  const url = new URL('/kanban', config.FRONTEND_URL);

  url.searchParams.set('quadro', boardId);

  if (cardId) {
    url.searchParams.set('card', cardId);
  }

  const transport = createSmtpTransport(config);

  const optOut = 'Você pode desativar estes avisos no quadro, em Mais › Avisos por e-mail.';
  const { html, attachments } = renderEmailLayout({
    title,
    preheader: `${titulo} · ${quadro}`,
    badge: 'Kanban',
    badgeDotColor: '#2058f8',
    bodyHtml: `        <tr><td class="email-section-top" align="left" style="padding:28px 0 20px;">
          <h1 class="email-title email-heading" style="margin:0;font-size:26px;line-height:32px;font-weight:700;letter-spacing:-0.6px;color:#0b1424;">${escapeHtml(title)}</h1>
        </td></tr>
        <tr><td style="padding:0 0 22px;">
          <table role="presentation" class="email-otp-box" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#f5f7fb" style="background-color:#f5f7fb;border:1px solid #dce4f0;border-radius:14px;border-collapse:separate;border-spacing:0;overflow:hidden;">
            <tr><td class="email-otp-meta" bgcolor="#edf2f8" style="background-color:#edf2f8;padding:12px 20px;border-bottom:1px solid #dce4f0;">
              <span class="email-otp-meta-label" style="font-size:10px;line-height:14px;font-weight:700;letter-spacing:1.3px;text-transform:uppercase;color:#475569;">DETALHES DO AVISO</span>
            </td></tr>
            <tr><td align="left" style="padding:18px 20px 14px;">
              <p class="email-otp-meta-label" style="margin:0 0 4px;font-size:10px;line-height:14px;font-weight:700;letter-spacing:1.1px;text-transform:uppercase;color:#64748b;">CARD</p>
              <p class="email-heading" style="margin:0;font-size:16px;line-height:23px;font-weight:600;color:#0b1424;">${escapeHtml(titulo)}</p>
            </td></tr>
            <tr><td class="email-detail-divider" align="left" style="padding:14px 20px 18px;border-top:1px solid #e4ebf5;">
              <p class="email-otp-meta-label" style="margin:0 0 4px;font-size:10px;line-height:14px;font-weight:700;letter-spacing:1.1px;text-transform:uppercase;color:#64748b;">QUADRO</p>
              <p class="email-strong" style="margin:0;font-size:15px;line-height:22px;font-weight:500;color:#334155;">${escapeHtml(quadro)}</p>
            </td></tr>
          </table>
        </td></tr>
        <tr><td align="left" style="padding:0 0 24px;">
          ${renderButton({ href: url.toString(), label: 'Abrir quadro' })}
        </td></tr>
        <tr><td class="email-section-bottom" align="left" style="padding:0 0 26px;">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;">
            <tr><td class="email-note-bar" style="border-left:2px solid #cbd5e1;padding:2px 0 2px 14px;">
              <p class="email-muted" style="margin:0;font-size:13px;line-height:19px;color:#64748b;">${optOut}</p>
            </td></tr>
          </table>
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

  const transport = createSmtpTransport(config);

  const { html, attachments } = renderEmailLayout({
    title: subject,
    preheader: text.trim().split('\n')[0] || subject,
    badge: 'Plataforma',
    badgeDotColor: '#0fb8a5',
    bodyHtml: `        <tr><td class="email-section-top" align="left" style="padding:28px 0 20px;">
          <h1 class="email-title email-heading" style="margin:0;font-size:26px;line-height:32px;font-weight:700;letter-spacing:-0.6px;color:#0b1424;">${escapeHtml(subject)}</h1>
        </td></tr>
        <tr><td class="email-section-bottom" align="left" style="padding:0 0 26px;">
          <table role="presentation" class="email-otp-box" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#f5f7fb" style="background-color:#f5f7fb;border:1px solid #dce4f0;border-radius:14px;border-collapse:separate;border-spacing:0;overflow:hidden;">
            <tr><td align="left" style="padding:20px 22px;">
              ${renderParagraphs(text)}
            </td></tr>
          </table>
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
