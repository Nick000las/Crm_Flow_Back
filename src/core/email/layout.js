/**
 * @file Layout HTML compartilhado dos e-mails do Matiz, com o símbolo da marca embutido inline.
 */
import { fileURLToPath } from 'node:url';

const LOGO_CID = 'matiz-logo@matiz';
const LOGO_PATH = fileURLToPath(new URL('./assets/matiz-logo.png', import.meta.url));
const PREHEADER_PADDING_REPEATS = 40;
const PARAGRAPH_SPACING_PX = 14;
const PREHEADER_PADDING = '&nbsp;&zwnj;'.repeat(PREHEADER_PADDING_REPEATS);
const EMAIL_FONT_STACK =
  "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";

/** Anexo inline referenciado pelo cabeçalho; mantém o símbolo visível em modo claro e escuro. */
export const EMAIL_LOGO_ATTACHMENT = Object.freeze({
  filename: 'matiz-logo.png',
  path: LOGO_PATH,
  cid: LOGO_CID,
  contentDisposition: 'inline',
});

/** @param {unknown} value */
export function escapeHtml(value) {
  return String(value).replace(
    /[&<>"']/g,
    (character) =>
      ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;',
      })[character],
  );
}

/**
 * Parágrafos de texto simples (separados por linha em branco) viram HTML escapado.
 *
 * @param {string} text
 */
export function renderParagraphs(text) {
  const blocks = text
    .trim()
    .split(/\n{2,}/)
    .filter(Boolean);

  return blocks
    .map((block, index) => {
      const marginBottom = index === blocks.length - 1 ? 0 : PARAGRAPH_SPACING_PX;

      return `<p class="email-muted" style="margin:0 0 ${marginBottom}px;font-size:15px;line-height:24px;color:#334155;">${escapeHtml(block).replace(/\n/g, '<br />')}</p>`;
    })
    .join('');
}

/**
 * Botão de chamada para ação com estilo inline, compatível com clientes de e-mail.
 *
 * @param {{ href: string, label: string }} input
 */
export function renderButton({ href, label }) {
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td class="email-button-cell" bgcolor="#2058f8" style="background-color:#2058f8;border-radius:10px;"><a class="email-button" href="${escapeHtml(href)}" style="display:inline-block;padding:12px 22px;font-size:14px;line-height:20px;font-weight:600;color:#ffffff;text-decoration:none;letter-spacing:-0.1px;">${escapeHtml(label)}</a></td></tr></table>`;
}

/**
 * Moldura editorial aberta, centralizada e compatível com modo claro, modo escuro (incluindo
 * inversão automática do Gmail mobile) e telas pequenas.
 * `bodyHtml` deve chegar com todo conteúdo dinâmico já escapado.
 *
 * @param {{
 *   title: string,
 *   preheader: string,
 *   bodyHtml: string,
 *   badge?: string,
 *   badgeDotColor?: string,
 * }} input
 * @returns {{ html: string, attachments: typeof EMAIL_LOGO_ATTACHMENT[] }}
 */
export function renderEmailLayout({
  title,
  preheader,
  bodyHtml,
  badge,
  badgeDotColor = '#0fb8a5',
}) {
  const safeBadge = badge ? escapeHtml(badge) : '';
  const badgeCell = safeBadge
    ? `<td align="right" valign="middle" style="padding-left:12px;">
            <span class="email-badge" style="display:inline-block;background-color:#f1f5f9;border:1px solid #e2e8f0;border-radius:999px;padding:5px 11px;font-size:11px;line-height:14px;font-weight:600;letter-spacing:0.2px;color:#334155;white-space:nowrap;"><span style="display:inline-block;width:6px;height:6px;border-radius:999px;background-color:${badgeDotColor};vertical-align:1px;margin-right:6px;"></span>${safeBadge}</span>
          </td>`
    : '';

  const html = `<!doctype html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta name="x-apple-disable-message-reformatting" />
  <meta name="format-detection" content="telephone=no, date=no, address=no, email=no" />
  <meta name="color-scheme" content="light dark" />
  <meta name="supported-color-schemes" content="light dark" />
  <title>${escapeHtml(title)} · Matiz</title>
  <style>
    :root {
      color-scheme: light dark;
      supported-color-schemes: light dark;
    }
    a[x-apple-data-detectors],
    #MessageViewBody a,
    u + #body a {
      color: inherit !important;
      text-decoration: none !important;
      font-size: inherit !important;
      font-family: inherit !important;
      font-weight: inherit !important;
      line-height: inherit !important;
    }
    @media (prefers-color-scheme: dark) {
      .email-canvas { background-color: #0b1424 !important; color: #f1f5fb !important; }
      .email-header { border-bottom-color: #1e3152 !important; }
      .email-footer { border-top-color: #1e3152 !important; }
      .email-brand-word { color: #f8fafc !important; }
      .email-badge {
        background-color: #15233c !important;
        border-color: #24385a !important;
        color: #cbd5e1 !important;
      }
      .email-heading { color: #f1f5fb !important; }
      .email-muted { color: #9cb0ce !important; }
      .email-strong { color: #e2e8f0 !important; }
      .email-otp-box {
        background-color: #101c31 !important;
        border-color: #24385a !important;
      }
      .email-otp-meta {
        background-color: #15233c !important;
        border-bottom-color: #24385a !important;
      }
      .email-otp-meta-label { color: #8ea2c2 !important; }
      .email-otp-meta-expiry { color: #2dd4bf !important; }
      .email-otp-code { color: #ffffff !important; }
      .email-detail-divider { border-top-color: #24385a !important; }
      .email-button { color: #ffffff !important; }
      .email-note-bar { border-left-color: #2b4269 !important; }
      .email-footer-text { color: #8ea2c2 !important; }
    }
    [data-ogsb] .email-canvas { background-color: #0b1424 !important; }
    [data-ogsc] .email-header { border-bottom-color: #1e3152 !important; }
    [data-ogsc] .email-footer { border-top-color: #1e3152 !important; }
    [data-ogsc] .email-brand-word,
    [data-ogsc] .email-heading,
    [data-ogsc] .email-otp-code,
    [data-ogsc] .email-button { color: #f8fafc !important; }
    [data-ogsc] .email-strong { color: #e2e8f0 !important; }
    [data-ogsc] .email-muted,
    [data-ogsc] .email-otp-meta-label,
    [data-ogsc] .email-footer-text { color: #9cb0ce !important; }
    [data-ogsb] .email-badge { background-color: #15233c !important; }
    [data-ogsc] .email-badge { border-color: #24385a !important; color: #cbd5e1 !important; }
    [data-ogsb] .email-otp-box { background-color: #101c31 !important; }
    [data-ogsc] .email-otp-box { border-color: #24385a !important; }
    [data-ogsb] .email-otp-meta { background-color: #15233c !important; }
    [data-ogsc] .email-otp-meta { border-bottom-color: #24385a !important; }
    [data-ogsc] .email-detail-divider { border-top-color: #24385a !important; }
    [data-ogsc] .email-otp-meta-expiry { color: #2dd4bf !important; }
    [data-ogsc] .email-note-bar { border-left-color: #2b4269 !important; }
    @media only screen and (max-width: 600px) {
      .email-shell { padding: 14px 16px 28px !important; }
      .email-header { padding: 18px 0 15px !important; }
      .email-mark { width: 30px !important; height: 30px !important; }
      .email-brand-word { font-size: 20px !important; line-height: 22px !important; }
      .email-badge { padding: 4px 9px !important; font-size: 10px !important; }
      .email-section-top { padding-top: 22px !important; padding-bottom: 18px !important; }
      .email-section-bottom { padding-top: 20px !important; padding-bottom: 22px !important; }
      .email-title { font-size: 24px !important; line-height: 30px !important; }
      .email-otp-meta { padding: 11px 16px !important; }
      .email-otp-meta-label { font-size: 9px !important; letter-spacing: 1px !important; }
      .email-otp-meta-expiry { font-size: 11px !important; }
      .email-otp-body { padding: 24px 12px 26px !important; }
      .email-otp-code {
        font-size: 32px !important;
        line-height: 38px !important;
        letter-spacing: 8px !important;
        padding-left: 8px !important;
      }
    }
  </style>
</head>
<body id="body" class="email-canvas" style="margin:0;padding:0;background-color:#ffffff;font-family:${EMAIL_FONT_STACK};color:#0b1424;-webkit-text-size-adjust:100%;-ms-text-size-adjust:100%;">
  <div style="display:none;font-size:1px;line-height:1px;max-height:0;max-width:0;opacity:0;overflow:hidden;mso-hide:all;">${escapeHtml(preheader)}${PREHEADER_PADDING}</div>
  <table role="presentation" class="email-canvas" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#ffffff" style="background-color:#ffffff;border-collapse:collapse;">
    <tr><td class="email-shell" align="center" style="padding:20px 24px 36px;">
      <!--[if mso]><table role="presentation" width="640" align="center" cellpadding="0" cellspacing="0" border="0"><tr><td><![endif]-->
      <table role="presentation" width="100%" align="center" cellpadding="0" cellspacing="0" border="0" style="max-width:640px;margin:0 auto;border-collapse:collapse;text-align:left;">
        <tr><td style="padding:0;font-size:0;line-height:0;">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;">
            <tr>
              <td width="64%" height="3" bgcolor="#2058f8" style="background-color:#2058f8;height:3px;font-size:0;line-height:0;border-radius:3px 0 0 3px;">&nbsp;</td>
              <td width="36%" height="3" bgcolor="#0fb8a5" style="background-color:#0fb8a5;height:3px;font-size:0;line-height:0;border-radius:0 3px 3px 0;">&nbsp;</td>
            </tr>
          </table>
        </td></tr>
        <tr><td class="email-header" align="left" style="padding:22px 0 18px;border-bottom:1px solid #e8eef5;">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;">
            <tr>
              <td align="left" valign="middle">
                <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;">
                  <tr>
                    <td valign="middle" style="padding-right:10px;">
                      <img src="cid:${LOGO_CID}" alt="" width="34" height="34" class="email-mark" style="display:block;width:34px;height:34px;border:0;outline:none;" />
                    </td>
                    <td valign="middle">
                      <span class="email-brand-word" style="font-size:22px;line-height:24px;font-weight:700;letter-spacing:-0.7px;color:#0b1424;">matiz</span>
                    </td>
                  </tr>
                </table>
              </td>
              ${badgeCell}
            </tr>
          </table>
        </td></tr>
${bodyHtml}
        <tr><td class="email-footer" align="left" style="padding:16px 0 0;border-top:1px solid #eef2f6;">
          <p class="email-footer-text" style="margin:0;font-size:12px;line-height:18px;color:#64748b;">Mensagem automática do <strong class="email-strong" style="color:#334155;font-weight:600;">Matiz</strong> · Não responda a este e-mail.</p>
        </td></tr>
      </table>
      <!--[if mso]></td></tr></table><![endif]-->
    </td></tr>
  </table>
</body>
</html>`;

  return { html, attachments: [EMAIL_LOGO_ATTACHMENT] };
}
