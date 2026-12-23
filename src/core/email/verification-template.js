/**
 * @file HTML de e-mail usa tabelas e estilos inline, sem fontes ou imagens externas.
 */
import { escapeHtml, renderEmailLayout } from './layout.js';

const OTP_FONT_STACK = "'SFMono-Regular',Consolas,'Liberation Mono',Menlo,Courier,monospace";

const CONTENT = Object.freeze({
  activation: {
    badge: 'Ativação',
    badgeDotColor: '#2058f8',
    title: 'Crie sua senha',
    preheaderPrefix: 'Seu código para criar sua senha no Matiz é',
    description:
      'Falta pouco para começar. Use o código abaixo para confirmar seu e-mail e definir sua senha.',
  },
  recovery: {
    badge: 'Recuperação',
    badgeDotColor: '#2058f8',
    title: 'Recupere seu acesso',
    preheaderPrefix: 'Seu código para recuperar sua conta no Matiz é',
    description:
      'Use o código abaixo para confirmar sua identidade e escolher uma nova senha no Matiz.',
  },
  login: {
    badge: 'Acesso seguro',
    badgeDotColor: '#0fb8a5',
    title: 'Confirme seu acesso',
    preheaderPrefix: 'Seu código de verificação do Matiz é',
    description: 'Use o código abaixo para entrar na sua conta.',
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
    `Matiz — ${content.title}`,
    '',
    `Seu código de verificação é ${code}.`,
    `Ele expira em ${expires}.`,
    '',
    content.description,
    '',
    'Não compartilhe este código com outras pessoas.',
    'Se você não fez esta solicitação, ignore esta mensagem.',
    '',
    'Esta é uma mensagem automática do Matiz.',
  ].join('\n');

  const body = `        <tr><td class="email-section-top" align="left" style="padding:28px 0 22px;">
          <h1 class="email-title email-heading" style="margin:0 0 8px;font-size:28px;line-height:34px;font-weight:700;letter-spacing:-0.7px;color:#0b1424;">${content.title}</h1>
          <p class="email-muted" style="margin:0;font-size:15px;line-height:24px;color:#475569;">${content.description}</p>
        </td></tr>
        <tr><td style="padding:0;">
          <table role="presentation" class="email-otp-box" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#f5f7fb" style="background-color:#f5f7fb;border:1px solid #dce4f0;border-radius:14px;border-collapse:separate;border-spacing:0;overflow:hidden;">
            <tr><td class="email-otp-meta" bgcolor="#edf2f8" style="background-color:#edf2f8;padding:12px 22px;border-bottom:1px solid #dce4f0;">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;">
                <tr>
                  <td class="email-otp-meta-label" align="left" valign="middle" style="padding-right:8px;font-size:10px;line-height:14px;font-weight:700;letter-spacing:1.3px;text-transform:uppercase;color:#475569;">CÓDIGO DE USO ÚNICO</td>
                  <td class="email-otp-meta-expiry" align="right" valign="middle" style="font-size:12px;line-height:14px;font-weight:600;color:#0e7c66;white-space:nowrap;">Expira em ${safeExpires}</td>
                </tr>
              </table>
            </td></tr>
            <tr><td class="email-otp-body" align="center" dir="ltr" style="padding:30px 20px 32px;">
              <span class="email-otp-code" style="display:inline-block;font-family:${OTP_FONT_STACK};font-size:44px;line-height:50px;font-weight:700;letter-spacing:12px;padding-left:12px;color:#0b1424;user-select:all;-webkit-user-select:all;white-space:nowrap;">${safeCode}</span>
            </td></tr>
          </table>
        </td></tr>
        <tr><td class="email-section-bottom" align="left" style="padding:24px 0 26px;">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;">
            <tr><td class="email-note-bar" style="border-left:2px solid #cbd5e1;padding:2px 0 2px 14px;">
              <p class="email-strong" style="margin:0 0 4px;font-size:13px;line-height:19px;font-weight:600;color:#0f172a;">Não compartilhe este código com outras pessoas.</p>
              <p class="email-muted" style="margin:0;font-size:13px;line-height:19px;color:#64748b;">Se você não fez esta solicitação, ignore este e-mail.</p>
            </td></tr>
          </table>
        </td></tr>`;

  const { html, attachments } = renderEmailLayout({
    title: content.title,
    preheader: `${content.preheaderPrefix} ${code}. Válido por ${expires}.`,
    badge: content.badge,
    badgeDotColor: content.badgeDotColor,
    bodyHtml: body,
  });

  return { html, text, attachments };
}
