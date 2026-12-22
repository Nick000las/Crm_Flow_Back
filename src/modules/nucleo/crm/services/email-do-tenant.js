/**
 * @file O e-mail que sai em nome do tenant (caminho C), comum aos lembretes (M6.2) e ao e-mail
 * escrito pela equipe (M6.4): o HTML, os cabeçalhos e o registro do resultado.
 */
import { codigoDoErro } from '#core/anonimizacao/regras.js';
import { escapeHtml, renderParagraphs } from '#core/email/layout.js';

const PRIMEIRA_TENTATIVA = 1;
const ULTIMA_TENTATIVA = 2;

/** Remove quebras de linha de cabeçalhos de e-mail (`Subject`, `From`). @param {string} texto */
export const sanitizarCabecalho = (texto) => texto.replace(/[\r\n]+/g, ' ').trim();

/**
 * Registra o resultado de um envio que já aconteceu, sem lançar: falha de banco não vira falha
 * de SMTP. Duas tentativas, porque sem o resultado o envio ficaria preso em `enviando` e viraria
 * falha depois.
 *
 * @template T
 * @param {() => Promise<T>} registrar
 * @param {string} rotulo  para o log: a origem e o id do envio
 * @returns {Promise<T | undefined>}
 */
export async function registrarSemDerrubar(registrar, rotulo) {
  for (const tentativa of [PRIMEIRA_TENTATIVA, ULTIMA_TENTATIVA]) {
    try {
      return await registrar();
    } catch (erro) {
      if (tentativa === ULTIMA_TENTATIVA) {
        console.error(`${rotulo}: não gravou o resultado do envio: ${codigoDoErro(erro)}`);
      }
    }
  }

  return undefined;
}

/**
 * O HTML, com todo texto escapado.
 *
 * @param {{ assunto: string, texto: string, nomeTenant: string, rodapeHtml?: string }} entrada
 *   `rodapeHtml`: HTML pronto, já escapado por quem chama
 */
export function renderizarHtmlDoTenant({ assunto, texto, nomeTenant, rodapeHtml = '' }) {
  return `<!doctype html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(assunto)}</title>
</head>
<body style="margin:0;padding:0;background-color:#f3f6fb;font-family:Arial,Helvetica,sans-serif;color:#101c31;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#f3f6fb">
    <tr><td align="center" style="padding:32px 16px;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#ffffff" style="max-width:560px;border:1px solid #dce4f0;border-radius:12px;border-spacing:0;overflow:hidden;">
        <tr><td bgcolor="#101c31" style="padding:20px 24px;">
          <p style="margin:0;font-size:17px;line-height:24px;font-weight:700;color:#ffffff;">${escapeHtml(nomeTenant)}</p>
        </td></tr>
        <tr><td style="padding:28px 24px 16px;">
          ${renderParagraphs(texto)}
        </td></tr>
        <tr><td bgcolor="#f8fafd" style="padding:16px 24px;border-top:1px solid #e7ebf0;">
          <p style="margin:0;font-size:12px;line-height:20px;color:#667085;">Enviado em nome de <strong style="color:#101c31;">${escapeHtml(nomeTenant)}</strong>.${rodapeHtml}</p>
        </td></tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`;
}
