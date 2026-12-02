/**
 * @file Layout HTML compartilhado dos e-mails do Matiz, com a logo embutida como anexo inline.
 */
import { fileURLToPath } from 'node:url';

const LOGO_CID = 'matiz-logo@matiz';
const LOGO_PATH = fileURLToPath(new URL('./assets/matiz-logo.png', import.meta.url));

/** Anexo inline referenciado pelo cabeçalho; mantém a logo visível sem imagens externas. */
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
  return text
    .split(/\n{2,}/)
    .map(
      (block) =>
        `<p style="margin:0 0 14px;font-size:15px;line-height:24px;color:#101c31;">${escapeHtml(block).replace(/\n/g, '<br />')}</p>`,
    )
    .join('');
}

/**
 * Botão de chamada para ação com estilo inline, compatível com clientes de e-mail.
 *
 * @param {{ href: string, label: string }} input
 */
export function renderButton({ href, label }) {
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td bgcolor="#2d5bf0" style="border-radius:10px;"><a href="${escapeHtml(href)}" style="display:inline-block;padding:12px 22px;font-size:15px;line-height:20px;font-weight:700;color:#ffffff;text-decoration:none;">${escapeHtml(label)}</a></td></tr></table>`;
}

/**
 * Moldura comum: cabeçalho com a logo, conteúdo e rodapé automático.
 * `bodyHtml` deve chegar com todo conteúdo dinâmico já escapado.
 *
 * @param {{ title: string, preheader: string, bodyHtml: string }} input
 * @returns {{ html: string, attachments: typeof EMAIL_LOGO_ATTACHMENT[] }}
 */
export function renderEmailLayout({ title, preheader, bodyHtml }) {
  const html = `<!doctype html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="color-scheme" content="light" />
  <meta name="supported-color-schemes" content="light" />
  <title>${escapeHtml(title)} · Matiz</title>
</head>
<body style="margin:0;padding:0;background-color:#f3f6fb;font-family:Arial,Helvetica,sans-serif;color:#101c31;-webkit-text-size-adjust:100%;">
  <div style="display:none;font-size:1px;line-height:1px;max-height:0;max-width:0;opacity:0;overflow:hidden;mso-hide:all;">${escapeHtml(preheader)}</div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#f3f6fb">
    <tr><td align="center" style="padding:32px 16px;">
      <!--[if mso]><table role="presentation" width="560" cellpadding="0" cellspacing="0" border="0"><tr><td><![endif]-->
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#ffffff" style="max-width:560px;border:1px solid #dce4f0;border-radius:16px;border-spacing:0;overflow:hidden;">
        <tr><td bgcolor="#101c31" style="padding:24px;border-radius:15px 15px 0 0;border-bottom:3px solid #0fb8a5;">
          <img src="cid:${LOGO_CID}" alt="Matiz" width="140" style="display:block;width:140px;max-width:100%;height:auto;border:0;outline:none;" />
        </td></tr>
${bodyHtml}
        <tr><td bgcolor="#f8fafd" style="padding:18px 24px;border-top:1px solid #e7ebf0;border-radius:0 0 15px 15px;">
          <p style="margin:0;font-size:12px;line-height:20px;color:#667085;">Esta é uma mensagem automática do <strong style="color:#101c31;">Matiz</strong>.</p>
        </td></tr>
      </table>
      <!--[if mso]></td></tr></table><![endif]-->
    </td></tr>
  </table>
</body>
</html>`;

  return { html, attachments: [EMAIL_LOGO_ATTACHMENT] };
}
