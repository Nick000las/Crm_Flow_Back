/**
 * @file Origem de quem chega pelo WhatsApp (S2-E05, CAN-06 e CAN-07): o código de origem no texto
 * do link `wa.me` e o `referral` do anúncio Click-to-WhatsApp.
 */
import { z } from 'zod';

/**
 * Tudo aqui é dado não confiável: o código vem do texto do cliente e o `referral` vem da Meta.
 * Nada daqui decide tenant, canal ou permissão; só vira texto curto, limitado e sem caracteres
 * de controle. A tela escapa ao exibir (React), e a URL só vale com `http(s)`.
 */

/** Código de origem: minúsculas, números, `-` e `_`; até 40 caracteres, começa com letra ou número. */
export const FORMATO_DO_CODIGO_DE_ORIGEM = /^[a-z0-9][a-z0-9_-]{0,39}$/;

/** O marcador técnico no texto: `[origem:site-botao]`. O primeiro vale. */
const MARCADOR_DE_ORIGEM = /\[\s*origem\s*:\s*([^\]]{0,80}?)\s*\]/i;

/** Código da origem guardada quando o cliente veio de um anúncio. */
export const CODIGO_DA_ORIGEM_ANUNCIO = 'anuncio';

export const TIPOS_DE_ORIGEM = Object.freeze({ LINK: 'link', ANUNCIO: 'anuncio' });

const LIMITE_DA_URL = 1000;
const LIMITE_DO_ID = 100;
const LIMITE_DO_TITULO = 200;
const LIMITE_DO_TEXTO = 500;
const LIMITE_DO_CLID = 300;
const LIMITE_DO_DETALHE = 300;

/** Limites do que se guarda do `referral` (a Meta não garante tamanho). */
export const LIMITES_DO_REFERRAL = Object.freeze({
  URL: LIMITE_DA_URL,
  ID: LIMITE_DO_ID,
  TITULO: LIMITE_DO_TITULO,
  TEXTO: LIMITE_DO_TEXTO,
  CLID: LIMITE_DO_CLID,
  DETALHE: LIMITE_DO_DETALHE,
});

// eslint-disable-next-line no-control-regex -- é justamente o que se tira
const CARACTERES_DE_CONTROLE = /[\u0000-\u001f\u007f-\u009f]+/g;

/**
 * @param {number} maximo
 */
const textoLimitado = (maximo) =>
  z
    .string()
    .transform((texto) =>
      texto
        .replace(CARACTERES_DE_CONTROLE, ' ')
        .replace(/\s{2,}/g, ' ')
        .trim()
        .slice(0, maximo),
    )
    .transform((texto) => texto || undefined)
    .optional()
    .catch(undefined);

const urlHttp = z
  .string()
  .transform((texto) => texto.trim())
  .refine((texto) => {
    try {
      return ['http:', 'https:'].includes(new URL(texto).protocol);
    } catch {
      return false;
    }
  })
  .transform((texto) => (texto.length > LIMITES_DO_REFERRAL.URL ? undefined : texto))
  .optional()
  .catch(undefined);

const referralSchema = z.object({
  source_url: urlHttp,
  source_id: textoLimitado(LIMITES_DO_REFERRAL.ID),
  source_type: z.enum(['ad', 'post']).optional().catch(undefined),
  headline: textoLimitado(LIMITES_DO_REFERRAL.TITULO),
  body: textoLimitado(LIMITES_DO_REFERRAL.TEXTO),
  media_type: z.enum(['image', 'video']).optional().catch(undefined),
  ctwa_clid: textoLimitado(LIMITES_DO_REFERRAL.CLID),
});

/**
 * @typedef {object} ReferralDoAnuncio
 * @property {string} [sourceUrl]
 * @property {string} [sourceId]
 * @property {'ad' | 'post'} [sourceType]
 * @property {string} [headline]
 * @property {string} [body]
 * @property {'image' | 'video'} [mediaType]
 * @property {string} [ctwaClid]
 */

/**
 * O `referral` da Meta validado e limitado. Malformado (não é objeto, ou sem nenhum campo útil):
 * `null`, e a mensagem segue sem origem de anúncio. Campo inválido some, os demais ficam.
 *
 * @param {unknown} bruto
 * @returns {ReferralDoAnuncio | null}
 */
export function lerReferral(bruto) {
  if (typeof bruto !== 'object' || bruto === null || Array.isArray(bruto)) {
    return null;
  }

  const lido = referralSchema.safeParse(bruto);

  if (!lido.success) {
    return null;
  }

  const { data } = lido;
  const referral = Object.fromEntries(
    Object.entries({
      sourceUrl: data.source_url,
      sourceId: data.source_id,
      sourceType: data.source_type,
      headline: data.headline,
      body: data.body,
      mediaType: data.media_type,
      ctwaClid: data.ctwa_clid,
    }).filter(([, valor]) => valor !== undefined),
  );

  // Sem anúncio nem link de origem, não há o que guardar.
  return referral.sourceUrl || referral.sourceId || referral.headline || referral.ctwaClid
    ? /** @type {ReferralDoAnuncio} */ (referral)
    : null;
}

/**
 * Tira o marcador `[origem:codigo]` do texto. O marcador é técnico: some do texto que o atendente
 * lê quando o código é válido. Código fora do formato (ou vazio): o texto fica como veio e não há
 * origem (o cliente pode ter escrito algo parecido por conta própria).
 *
 * @param {string | null} texto
 * @returns {{ texto: string | null, codigo: string | null }}
 */
export function extrairCodigoDeOrigem(texto) {
  if (typeof texto !== 'string') {
    return { texto, codigo: null };
  }

  const achado = MARCADOR_DE_ORIGEM.exec(texto);
  const codigo = achado?.[1].trim().toLowerCase() ?? '';

  if (!achado || !FORMATO_DO_CODIGO_DE_ORIGEM.test(codigo)) {
    return { texto, codigo: null };
  }

  const antes = texto.slice(0, achado.index).trimEnd();
  const depois = texto.slice(achado.index + achado[0].length).trimStart();
  const restante = antes && depois ? `${antes} ${depois}` : `${antes}${depois}`;

  return { texto: restante || null, codigo };
}

/**
 * @typedef {object} OrigemDaEntrada
 * @property {'link' | 'anuncio'} tipo
 * @property {string} codigo  `site-botao` (link) ou `anuncio`
 * @property {string | null} detalhe  só no anúncio: título, ou o link, ou o id do anúncio
 * @property {ReferralDoAnuncio | null} anuncio
 */

/**
 * A origem da mensagem: o anúncio (`referral`) vale mais que o código do texto, porque o clique
 * no anúncio é um fato da Meta; o código é só o que o link pediu.
 *
 * @param {{ codigo: string | null, referral: ReferralDoAnuncio | null }} dados
 * @returns {OrigemDaEntrada | null}
 */
export function origemDaEntrada({ codigo, referral }) {
  if (referral) {
    const detalhe = referral.headline ?? referral.sourceUrl ?? referral.sourceId ?? null;

    return {
      tipo: TIPOS_DE_ORIGEM.ANUNCIO,
      codigo: CODIGO_DA_ORIGEM_ANUNCIO,
      detalhe: detalhe?.slice(0, LIMITES_DO_REFERRAL.DETALHE) ?? null,
      anuncio: referral,
    };
  }

  return codigo ? { tipo: TIPOS_DE_ORIGEM.LINK, codigo, detalhe: null, anuncio: null } : null;
}
