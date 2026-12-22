/**
 * @file O provedor que recebe e-mail por nós (M6.4, hoje o Resend): a assinatura do webhook
 * (padrão Svix) e a leitura do e-mail e dos anexos pela API. O aviso do webhook traz só o id.
 */
import { Buffer } from 'node:buffer';
import { createHmac, timingSafeEqual } from 'node:crypto';

import { TIME_UNITS } from '#shared/constants/index.js';

const API = 'https://api.resend.com/emails/receiving';
const PREFIXO_DO_SEGREDO = 'whsec_';
const PREFIXO_DA_ASSINATURA = 'v1,';
const TOLERANCIA_S = 300;
const TIMEOUT_MS = 30_000;
const ANEXOS_POR_PAGINA = 100;

/** `error.code` do anexo que passou do teto durante o download. */
export const ANEXO_GRANDE = 'ANEXO_GRANDE';

/**
 * @typedef {{
 *   remetente: string, remetenteNome: string | null, responderPara: string | null,
 *   para: string[], cc: string[], bcc: string[], recebidoPara: string[],
 *   assunto: string | null, texto: string | null, html?: string | null, messageId: string | null,
 *   dmarc: string, cabecalhos: Record<string, string>,
 * }} EmailRecebido
 * @typedef {{ id: string, nome: string | null, mime: string, tamanho: number, url: string }} AnexoRecebido
 * @typedef {{
 *   buscarEmail: (id: string) => Promise<EmailRecebido>,
 *   listarAnexos: (id: string) => Promise<AnexoRecebido[]>,
 *   baixarAnexo: (url: string, tetoBytes?: number) => Promise<Buffer>,
 * }} ClienteDeRecebimento
 */

/**
 * O e-mail do lead só funciona com os três: sem um deles, a resposta do cliente se perderia.
 *
 * @param {{ RESEND_API_KEY?: string, RESEND_WEBHOOK_SECRET?: string, EMAIL_DOMINIO_ENTRADA?: string }} config
 */
export const recebimentoConfigurado = (config) =>
  Boolean(config?.RESEND_API_KEY && config.RESEND_WEBHOOK_SECRET && config.EMAIL_DOMINIO_ENTRADA);

/**
 * HMAC-SHA256 de `id.tempo.corpo` sobre os bytes exatos, com o tempo a até 5 minutos de agora.
 * O cabeçalho pode trazer várias assinaturas (troca de segredo): basta uma.
 *
 * @param {{ corpo: unknown, cabecalhos: Record<string, unknown>, segredo: string, agora?: Date }} aviso
 */
export function assinaturaDoWebhookValida({ corpo, cabecalhos, segredo, agora = new Date() }) {
  const [id, tempo, assinaturas] = ['svix-id', 'svix-timestamp', 'svix-signature'].map(
    (nome) => cabecalhos[nome],
  );

  if (
    ![id, tempo, assinaturas].every((valor) => typeof valor === 'string') ||
    !Buffer.isBuffer(corpo)
  ) {
    return false;
  }

  const distancia = Math.abs(agora.getTime() / TIME_UNITS.MILLISECONDS_PER_SECOND - Number(tempo));

  // `NaN` também recusa.
  if (!(distancia <= TOLERANCIA_S)) {
    return false;
  }

  const chave = Buffer.from(segredo.replace(PREFIXO_DO_SEGREDO, ''), 'base64');
  const esperada = createHmac('sha256', chave).update(`${id}.${tempo}.`).update(corpo).digest();

  return /** @type {string} */ (assinaturas).split(' ').some((assinatura) => {
    const recebida = Buffer.from(assinatura.slice(PREFIXO_DA_ASSINATURA.length), 'base64');

    return (
      assinatura.startsWith(PREFIXO_DA_ASSINATURA) &&
      recebida.length === esperada.length &&
      timingSafeEqual(recebida, esperada)
    );
  });
}

/** `João <joao@x>` ou `joao@x` → `joao@x`. @param {string} texto */
const soEndereco = (texto) => (/<([^<>\s]+)>\s*$/.exec(texto)?.[1] ?? texto).trim();

/** @param {unknown} valor @returns {string[]} */
const lista = (valor) =>
  (Array.isArray(valor) ? valor : []).filter((item) => typeof item === 'string').map(soEndereco);

/** @param {unknown} cabecalhos @returns {Record<string, string>} */
const normalizarCabecalhos = (cabecalhos) =>
  Object.fromEntries(
    Object.entries(cabecalhos ?? {}).map(([nome, valor]) => [nome.toLowerCase(), String(valor)]),
  );

/** O nome em `"João" <joao@x>`. @param {string | undefined} from */
const nomeDoRemetente = (from = '') =>
  from
    .slice(0, Math.max(from.lastIndexOf('<'), 0))
    .replaceAll('"', '')
    .trim() || null;

/**
 * @param {{ RESEND_API_KEY?: string }} config
 * @param {typeof fetch} [buscar] injetável nos testes
 * @returns {ClienteDeRecebimento | null} `null` sem a chave da API
 */
export function clienteDeRecebimento({ RESEND_API_KEY: chave }, buscar = globalThis.fetch) {
  if (!chave) {
    return null;
  }

  /** @param {string} url @param {RequestInit} [opcoes] */
  async function pedir(url, opcoes) {
    const resposta = await buscar(url, {
      ...opcoes,
      signal: globalThis.AbortSignal.timeout(TIMEOUT_MS),
    });

    if (!resposta.ok) {
      throw new Error(`O provedor de recebimento respondeu ${resposta.status}`);
    }

    return resposta;
  }

  /** @param {string} caminho */
  const daApi = async (caminho) =>
    /** @type {any} */ (
      await (
        await pedir(`${API}/${caminho}`, { headers: { authorization: `Bearer ${chave}` } })
      ).json()
    );

  return {
    async buscarEmail(id) {
      const email = await daApi(`${encodeURIComponent(id)}?html_format=cid`);
      const cabecalhos = normalizarCabecalhos(email.headers);

      return {
        remetente: soEndereco(String(email.from ?? '')),
        remetenteNome: nomeDoRemetente(cabecalhos.from),
        responderPara: lista(email.reply_to)[0] ?? null,
        para: lista(email.to),
        cc: lista(email.cc),
        bcc: lista(email.bcc),
        recebidoPara: lista(email.received_for),
        assunto: email.subject ?? null,
        texto: email.text ?? null,
        html: email.html ?? null,
        messageId: email.message_id ?? null,
        dmarc: email.authentication?.dmarc ?? 'unknown',
        cabecalhos,
      };
    },

    async listarAnexos(id) {
      // Uma página basta: a plataforma guarda bem menos anexos por e-mail do que isso.
      const { data } = await daApi(
        `${encodeURIComponent(id)}/attachments?limit=${ANEXOS_POR_PAGINA}`,
      );

      return (data ?? []).map((anexo) => ({
        id: String(anexo.id),
        nome: anexo.filename ?? null,
        mime: String(anexo.content_type ?? ''),
        tamanho: Number(anexo.size ?? 0),
        url: String(anexo.download_url ?? ''),
      }));
    },

    // Link assinado, de outro servidor: nunca leva a chave da API.
    async baixarAnexo(url, tetoBytes = Infinity) {
      if (new URL(url).protocol !== 'https:') {
        throw new Error('O link do anexo não é https');
      }

      const partes = [];
      let total = 0;

      for await (const parte of /** @type {AsyncIterable<Uint8Array>} */ (
        /** @type {unknown} */ ((await pedir(url)).body ?? [])
      )) {
        total += parte.length;

        if (total > tetoBytes) {
          throw Object.assign(new Error('Anexo maior que o teto'), { code: ANEXO_GRANDE });
        }

        partes.push(parte);
      }

      return Buffer.concat(partes);
    },
  };
}
