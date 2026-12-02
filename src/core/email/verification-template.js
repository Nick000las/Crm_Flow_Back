/**
 * @file HTML de e-mail usa tabelas e estilos inline, sem fontes ou imagens externas.
 */
import { escapeHtml, renderEmailLayout } from './layout.js';

const CONTENT = Object.freeze({
  activation: {
    context: 'BEM-VINDO AO MATIZ',
    title: 'Crie sua senha',
    description:
      'Falta pouco para começar. Use o código abaixo para verificar seu e-mail e criar sua senha de acesso.',
  },
  recovery: {
    context: 'RECUPERAÇÃO DE CONTA',
    title: 'Recupere seu acesso',
    description:
      'Recebemos uma solicitação para recuperar sua conta. Use o código abaixo para confirmar sua identidade e definir uma nova senha.',
  },
  login: {
    context: 'ACESSO SEGURO',
    title: 'Confirme seu acesso',
    description:
      'Use o código abaixo para concluir o login no Matiz. Esta verificação ajuda a manter sua conta protegida.',
  },
});

/**
 * HTML de e-mail usa tabelas e estilos inline, sem fontes ou imagens externas.
 * @param {{ purpose: 'activation' | 'recovery' | 'login', code: string, expirationMinutes: number }} input
 * @returns {{ html: string, text: string, attachments: object[] }}
 */
export function renderVerificationEmail({ purpose, code, expirationMinutes }) {
  const content = CONTENT[purpose];

  if (!content) {
    throw new TypeError('Finalidade de e-mail de verificação inválida');
  }

  const expires = `${expirationMinutes} ${expirationMinutes === 1 ? 'minuto' : 'minutos'}`;
  const safeCode = escapeHtml(code);
  const safeExpires = escapeHtml(expires);
  const text = [
    'Matiz',
    content.title,
    '',
    content.description,
    '',
    `Seu código de verificação é ${code}.`,
    `Ele expira em ${expires}.`,
    '',
    'Não compartilhe este código com outras pessoas.',
    'Se você não fez esta solicitação, ignore esta mensagem.',
    '',
    'Esta é uma mensagem automática do Matiz.',
  ].join('\n');

  const body = `        <tr><td style="padding:32px 24px 16px;">
          <p style="margin:0 0 12px;font-size:11px;line-height:18px;font-weight:700;letter-spacing:1.5px;color:#4c5f7d;">${content.context}</p>
          <h1 style="margin:0 0 14px;font-size:26px;line-height:34px;font-weight:700;letter-spacing:-0.5px;color:#101c31;">${content.title}</h1>
          <p style="margin:0;font-size:15px;line-height:24px;color:#4c5f7d;">${content.description}</p>
        </td></tr>
        <tr><td style="padding:8px 24px 24px;">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#eef4ff" style="border:1px solid #c9dbff;border-radius:12px;">
            <tr><td align="center" style="padding:20px 12px 8px;font-size:11px;line-height:18px;font-weight:700;letter-spacing:1px;color:#1b45c7;">SEU CÓDIGO DE VERIFICAÇÃO</td></tr>
            <tr><td align="center" dir="ltr" style="padding:0 4px 14px;font-size:36px;line-height:46px;font-weight:700;letter-spacing:6px;color:#101c31;">${safeCode}</td></tr>
            <tr><td align="center" style="padding:0 12px 20px;font-size:13px;line-height:20px;color:#1b45c7;">Válido por <strong>${safeExpires}</strong>.</td></tr>
          </table>
        </td></tr>
        <tr><td style="padding:0 24px 32px;">
          <p style="margin:0 0 8px;font-size:13px;line-height:21px;color:#101c31;font-weight:700;">Não compartilhe este código com outras pessoas.</p>
          <p style="margin:0;font-size:13px;line-height:21px;color:#667085;">Se você não fez esta solicitação, ignore esta mensagem.</p>
        </td></tr>`;

  const { html, attachments } = renderEmailLayout({
    title: content.title,
    preheader: `${content.title}. Seu código de verificação expira em ${safeExpires}.`,
    bodyHtml: body,
  });

  return { html, text, attachments };
}
