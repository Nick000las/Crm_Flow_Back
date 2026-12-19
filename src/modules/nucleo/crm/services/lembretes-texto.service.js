/**
 * @file Funções puras de formatação de data/hora, substituição de variáveis e renderização de
 * texto/HTML dos lembretes por e-mail (M6.2). Todo texto vindo do tenant ou do contato é
 * escapado antes de entrar no HTML.
 */
import { escapeHtml, renderParagraphs } from '#core/email/layout.js';
import { FUSO_HORARIO_PADRAO } from '#shared/constants/index.js';

const PADRAO_VARIAVEIS = /\{(nome|data|hora|empresa_tenant)\}/g;

/**
 * Formata um instante em data (`DD/MM/AAAA`) e hora (`HH:MM`, 24h) no fuso do
 * tenant. Fuso inválido cai no padrão (`America/Sao_Paulo`).
 *
 * @param {Date} instante
 * @param {string} fusoHorario
 * @returns {{ data: string, hora: string }}
 */
export function formatarDataEHoraNoFuso(instante, fusoHorario) {
  /** @param {string} timeZone */
  const criarFormato = (timeZone) =>
    new Intl.DateTimeFormat('pt-BR', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
  let formato;

  try {
    formato = criarFormato(fusoHorario);
  } catch {
    formato = criarFormato(FUSO_HORARIO_PADRAO);
  }

  const partes = Object.fromEntries(
    formato.formatToParts(instante).map((parte) => [parte.type, parte.value]),
  );

  return {
    data: `${partes.day}/${partes.month}/${partes.year}`,
    hora: `${partes.hour}:${partes.minute}`,
  };
}

/**
 * Substitui `{nome}`, `{data}`, `{hora}` e `{empresa_tenant}` em uma única
 * passagem (sem dupla substituição se um valor contiver chaves).
 *
 * @param {string} modelo
 * @param {{ nome: string, data: string, hora: string, empresaTenant: string }} valores
 * @returns {string}
 */
export function renderizarTextoLembrete(modelo, { nome, data, hora, empresaTenant }) {
  /** @type {Record<string, string>} */
  const mapa = {
    nome,
    data,
    hora,
    empresa_tenant: empresaTenant,
  };

  return modelo.replace(PADRAO_VARIAVEIS, (_, chave) => mapa[chave] ?? '');
}

/**
 * Gera a versão texto simples, o HTML escapado (em nome do tenant, caminho C)
 * e o cabeçalho `List-Unsubscribe` com o link assinado de descadastro.
 *
 * @param {{ assunto: string, texto: string, nomeTenant: string, descadastroUrl: string }} entrada
 * @returns {{ texto: string, html: string, cabecalhos: Record<string, string> }}
 */
export function renderizarEmailLembrete({ assunto, texto, nomeTenant, descadastroUrl }) {
  const rodapeTexto = `Para não receber mais lembretes por e-mail de ${nomeTenant}: ${descadastroUrl}`;
  const html = `<!doctype html>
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
          <p style="margin:0;font-size:12px;line-height:20px;color:#667085;">Enviado em nome de <strong style="color:#101c31;">${escapeHtml(nomeTenant)}</strong>.<br />Não deseja mais receber lembretes por e-mail? <a href="${escapeHtml(descadastroUrl)}" style="color:#2d5bf0;text-decoration:underline;">Descadastrar</a></p>
        </td></tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`;

  return {
    texto: `${texto}\n\n---\n${rodapeTexto}`,
    html,
    cabecalhos: { 'List-Unsubscribe': `<${descadastroUrl}>` },
  };
}
