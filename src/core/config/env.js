/**
 * @file Carrega e valida a configuração somente durante o bootstrap. Assim, importar services
 * em testes não exige que toda a infraestrutura esteja configurada.
 */
import 'dotenv/config';

import { isIP } from 'node:net';

import { z } from 'zod';

import { JWT_SECRET_MIN_LENGTH } from '#core/auth/constants.js';
import { chaveValida } from '#core/crypto/cifra.js';
import { TEXT_LIMITS } from '#shared/constants/index.js';

const MIN_NETWORK_PORT = 1;
const MAX_NETWORK_PORT = 65_535;
const DEFAULT_APP_PORT = 3_000;
const DEFAULT_SMTP_PORT = 587;
const DEFAULT_SMTP_TIMEOUT_MS = 10_000;
const IPV4_MAX_PREFIX = 32;
const IPV6_MAX_PREFIX = 128;
const IPV4 = 4;

/**
 * Armazenamento de arquivos (C5): as cinco que, juntas, ligam o provedor S3.
 * Com uma presente, as cinco são obrigatórias (`superRefine` abaixo).
 */
export const VARIAVEIS_DO_PROVEDOR_DE_ARQUIVOS = Object.freeze([
  'STORAGE_ENDPOINT',
  'STORAGE_REGION',
  'STORAGE_BUCKET',
  'STORAGE_KEY_ID',
  'STORAGE_APP_KEY',
]);

/** API da Meta (WhatsApp Cloud API) sem `WHATSAPP_GRAPH_URL`. */
export const WHATSAPP_GRAPH_URL_PADRAO = 'https://graph.facebook.com/v23.0';

/** Hosts em que a IA pode ser chamada por http (provedor local, ex.: Ollama). */
const HOSTS_LOCAIS = Object.freeze(['localhost', '127.0.0.1', '[::1]']);

/** @param {string} valor */
function iaBaseUrlSegura(valor) {
  if (!URL.canParse(valor)) {
    return true;
  } // o `.url()` já recusa

  const { protocol, hostname } = new URL(valor);

  return protocol === 'https:' || (protocol === 'http:' && HOSTS_LOCAIS.includes(hostname));
}

/** @param {string} valor */
function ehHostDaGroq(valor) {
  const { hostname } = new URL(valor);

  return hostname === 'groq.com' || hostname.endsWith('.groq.com');
}

/** Texto opcional: vazio conta como ausente. */
const textoOpcional = () =>
  z.preprocess(
    (valor) => (valor === '' ? undefined : valor),
    z.string().min(TEXT_LIMITS.NON_EMPTY_MIN_LENGTH).optional(),
  );

/**
 * Chave AES-256 opcional, 32 bytes em base64 (`#core/crypto/cifra.js`); vazio
 * conta como ausente.
 *
 * @param {string} nome
 */
const chaveOpcional = (nome) =>
  z.preprocess(
    (valor) => (valor === '' ? undefined : valor),
    z.string().refine(chaveValida, `${nome} deve ter 32 bytes em base64`).optional(),
  );

/**
 * IP ou CIDR (`10.0.0.0/8`, `::1/128`) aceito no `trustProxy` do Fastify.
 *
 * @param {string} valor
 */
function ehIpOuCidr(valor) {
  const [ip, prefixo, ...resto] = valor.split('/');
  const versao = isIP(ip);

  if (versao === 0 || resto.length > 0) {
    return false;
  }

  if (prefixo === undefined) {
    return true;
  }

  const maximo = versao === IPV4 ? IPV4_MAX_PREFIX : IPV6_MAX_PREFIX;

  return /^\d+$/.test(prefixo) && Number(prefixo) <= maximo;
}

/**
 * `TRUST_PROXY`: vazio = desligado (`false`); senão, o IP ou CIDR do proxy,
 * separado por vírgula. Número de saltos e `true` são recusados: o Fastify 5
 * ignora saltos (não dá pra validar quem conectou), e `true` deixaria qualquer
 * cliente forjar o `x-forwarded-for`.
 */
const trustProxySchema = z
  .string()
  .optional()
  .transform((valor, ctx) => {
    const bruto = valor?.trim() ?? '';

    if (bruto === '') {
      return false;
    }

    const lista = bruto
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean);

    if (lista.length === 0 || !lista.every(ehIpOuCidr)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'TRUST_PROXY deve ser o IP ou CIDR do proxy, separado por vírgula',
      });

      return z.NEVER;
    }

    return lista;
  });

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    APP_NAME: z.string().min(TEXT_LIMITS.NON_EMPTY_MIN_LENGTH).default('crm-flow-back'),
    HOST: z.string().min(TEXT_LIMITS.NON_EMPTY_MIN_LENGTH).default('0.0.0.0'),
    PORT: z.coerce
      .number()
      .int()
      .min(MIN_NETWORK_PORT)
      .max(MAX_NETWORK_PORT)
      .default(DEFAULT_APP_PORT),
    // Vazio conta como ausente (o vitest força REDIS_URL='').
    REDIS_URL: z.preprocess(
      (valor) => (valor === '' ? undefined : valor),
      z.string().min(TEXT_LIMITS.NON_EMPTY_MIN_LENGTH).optional(),
    ),
    SOCKET_REDIS_PREFIX: z.string().min(1).default('flow-crm:socket.io'),
    CORS_ORIGIN: z.string().min(TEXT_LIMITS.NON_EMPTY_MIN_LENGTH).default('*'),
    // Proxy à frente da API (S0-01): define de onde vem `request.ip`, que é
    // a base dos limites por IP. Desligado por padrão; produção usa o IP ou
    // CIDR do proxy (ex.: 127.0.0.1 com Nginx/Caddy na mesma máquina).
    TRUST_PROXY: trustProxySchema,
    JWT_SECRET: z
      .string()
      .min(
        JWT_SECRET_MIN_LENGTH,
        `JWT_SECRET deve ter pelo menos ${JWT_SECRET_MIN_LENGTH} caracteres`,
      ),
    JWT_REFRESH_SECRET: z
      .string()
      .min(
        JWT_SECRET_MIN_LENGTH,
        `JWT_REFRESH_SECRET deve ter pelo menos ${JWT_SECRET_MIN_LENGTH} caracteres`,
      ),
    DATABASE_URL: z.string().min(TEXT_LIMITS.NON_EMPTY_MIN_LENGTH).optional(),
    // Role `app_tenant` (migration 0004) — sem privilégio de dono, é por
    // onde getTenantClient() conecta pra RLS ser garantia real do Postgres.
    TENANT_DATABASE_URL: z.string().min(TEXT_LIMITS.NON_EMPTY_MIN_LENGTH).optional(),
    FRONTEND_URL: z.string().url().optional(),
    // Monitoramento de erros (Sentry ou compatível). Sem ela, nada é enviado.
    SENTRY_DSN: z.preprocess(
      (valor) => (valor === '' ? undefined : valor),
      z.string().url('SENTRY_DSN deve ser uma URL').optional(),
    ),
    // Formulários (FM2): chave AES-256 do link guardado, 32 bytes em base64.
    // Opcional no bootstrap: sem ela, só gerar link responde 503.
    FORMS_TOKEN_KEY: chaveOpcional('FORMS_TOKEN_KEY'),
    // Agenda (S3-B01): chave AES-256 da cópia cifrada do link público de autoagendamento.
    // Opcional: sem ela vale a FORMS_TOKEN_KEY; sem as duas, só ligar o link responde 503.
    AGENDA_LINK_TOKEN_KEY: chaveOpcional('AGENDA_LINK_TOKEN_KEY'),
    // Atendimento (B6): chave AES-256 do token de acesso do canal (Meta),
    // guardado cifrado em `canais.token_cifrado`. Sem ela, cadastrar canal e
    // baixar mídia respondem 503.
    CANAL_TOKEN_KEY: chaveOpcional('CANAL_TOKEN_KEY'),
    // Agenda × Google Calendar (S2-B04): OAuth por usuário. Sem as três credenciais e a chave
    // dos tokens (32 bytes em base64), a integração fica desligada ("não configurada").
    GOOGLE_CLIENT_ID: textoOpcional(),
    GOOGLE_CLIENT_SECRET: textoOpcional(),
    GOOGLE_REDIRECT_URI: textoOpcional(),
    GOOGLE_TOKEN_KEY: chaveOpcional('GOOGLE_TOKEN_KEY'),
    GOOGLE_TOKEN_KEY_ANTERIOR: chaveOpcional('GOOGLE_TOKEN_KEY_ANTERIOR'),
    GOOGLE_TOKEN_KEY_VERSAO: z.preprocess(
      (valor) => (valor === '' ? undefined : valor),
      z.coerce.number().int().positive().optional(),
    ),
    // Webhook do WhatsApp (C8): um app da Meta para a plataforma inteira.
    // Sem o segredo, o POST do webhook responde 503; sem o token de
    // verificação, o GET de verificação responde 403.
    WHATSAPP_APP_SECRET: textoOpcional(),
    WHATSAPP_VERIFY_TOKEN: textoOpcional(),
    WHATSAPP_GRAPH_URL: z.preprocess(
      (valor) => (valor === '' ? undefined : valor),
      z
        .string()
        .url('WHATSAPP_GRAPH_URL deve ser uma URL')
        .refine((valor) => valor.startsWith('https://'), 'WHATSAPP_GRAPH_URL deve usar https')
        .default(WHATSAPP_GRAPH_URL_PADRAO),
    ),
    KANBAN_EMAIL_ENABLED: z
      .enum(['true', 'false'])
      .default('true')
      .transform((value) => value === 'true'),
    SMTP_HOST: z.string().min(TEXT_LIMITS.NON_EMPTY_MIN_LENGTH).optional(),
    SMTP_PORT: z.coerce
      .number()
      .int()
      .min(MIN_NETWORK_PORT)
      .max(MAX_NETWORK_PORT)
      .default(DEFAULT_SMTP_PORT),
    SMTP_SECURE: z
      .enum(['true', 'false'])
      .default('false')
      .transform((value) => value === 'true'),
    SMTP_USER: z.string().min(TEXT_LIMITS.NON_EMPTY_MIN_LENGTH).optional(),
    SMTP_PASS: z.string().min(TEXT_LIMITS.NON_EMPTY_MIN_LENGTH).optional(),
    SMTP_TIMEOUT_MS: z.coerce.number().int().positive().default(DEFAULT_SMTP_TIMEOUT_MS),
    // Fila de importação do CRM (BullMQ). Opcional no bootstrap: sem ela o
    // servidor sobe normal e só POST /crm/import/:jobId/confirm responde 503.
    // Rate limit do worker na consulta de CNPJ (CRM, M11b): no máximo
    // CNPJ_LIMITE_MAX consultas a cada CNPJ_LIMITE_JANELA_MS. Sem elas, o
    // padrão do módulo.
    CNPJ_LIMITE_MAX: z.coerce.number().int().positive().optional(),
    CNPJ_LIMITE_JANELA_MS: z.coerce.number().int().positive().optional(),
    // Armazenamento privado de arquivos (C5, B5), pela API S3. Tudo opcional:
    // sem o provedor, o arquivo é registrado como indisponível (`sem_provedor`).
    STORAGE_ENDPOINT: z.preprocess(
      (valor) => (valor === '' ? undefined : valor),
      z.string().url('STORAGE_ENDPOINT deve ser uma URL').optional(),
    ),
    STORAGE_REGION: textoOpcional(),
    STORAGE_BUCKET: textoOpcional(),
    STORAGE_KEY_ID: textoOpcional(),
    STORAGE_APP_KEY: textoOpcional(),
    // Endereço do bucket no caminho (`endpoint/bucket/chave`), para S3 local
    // de teste; o padrão é o subdomínio.
    STORAGE_FORCE_PATH_STYLE: z
      .enum(['true', 'false'])
      .default('false')
      .transform((value) => value === 'true'),
    // Atendimento (B7, C6): provedor de IA compatível com a API da OpenAI.
    // Sem os três, usar a IA responde 503; o bloqueio de `podeUsarIA` não muda.
    IA_BASE_URL: z.preprocess(
      (valor) => (valor === '' ? undefined : valor),
      z
        .string()
        .url('IA_BASE_URL deve ser uma URL')
        // A chave da IA vai no cabeçalho: http só para provedor local.
        .refine(iaBaseUrlSegura, 'IA_BASE_URL deve usar https (http só em localhost)')
        .optional(),
    ),
    IA_API_KEY: textoOpcional(),
    IA_MODELO: textoOpcional(),
    // C6 v2: modelo de transcrição de áudio (whisper-1 em produção); sem ele, transcrever responde 503.
    IA_MODELO_TRANSCRICAO: textoOpcional(),
    // S2-D05: modelo de visão (gpt-4o-mini) que entende as imagens do cliente; sem ele, o recurso fica desligado.
    IA_MODELO_VISAO: textoOpcional(),
    // S2-C01 (D-S2-5): embeddings da base de conhecimento (text-embedding-3-small). Sem o
    // modelo (ou sem URL e chave), o documento fica `erro` com `ia_nao_configurada`. URL e
    // chave próprias são opcionais: o padrão são `IA_BASE_URL` e `IA_API_KEY`.
    IA_MODELO_EMBEDDINGS: textoOpcional(),
    IA_EMBEDDINGS_BASE_URL: z.preprocess(
      (valor) => (valor === '' ? undefined : valor),
      z
        .string()
        .url('IA_EMBEDDINGS_BASE_URL deve ser uma URL')
        .refine(iaBaseUrlSegura, 'IA_EMBEDDINGS_BASE_URL deve usar https (http só em localhost)')
        .optional(),
    ),
    IA_EMBEDDINGS_API_KEY: textoOpcional(),
    // Teto total da plataforma, em bytes; sem ela, o padrão do core.
    STORAGE_COTA_BYTES: z.preprocess(
      (valor) => (valor === '' ? undefined : valor),
      z.coerce.number().int().positive().optional(),
    ),
  })
  .superRefine((data, ctx) => {
    // Tempo real, filas e limite de login dependem do Redis compartilhado;
    // só os testes rodam sem ele.
    if (data.NODE_ENV !== 'test' && !data.REDIS_URL) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['REDIS_URL'],
        message: 'REDIS_URL é obrigatória fora dos testes (tempo real, filas e limite de login)',
      });
    }

    // Falha rápido em vez de deixar getTenantClient() conectar com URL vazia
    // e reintroduzir o bypass de RLS por acidente de configuração.
    if (data.DATABASE_URL && !data.TENANT_DATABASE_URL) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['TENANT_DATABASE_URL'],
        message:
          'TENANT_DATABASE_URL é obrigatório quando DATABASE_URL está definido — getTenantClient() não pode usar o role de dono.',
      });
    }

    // SEG-13: a Groq só serve a teste com dado fictício (sem contrato, DPA nem
    // ZDR). Em produção, `IA_BASE_URL` da Groq barra o boot.
    if (data.NODE_ENV === 'production' && data.IA_BASE_URL && ehHostDaGroq(data.IA_BASE_URL)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['IA_BASE_URL'],
        message:
          'IA_BASE_URL da Groq não é permitida em produção (só teste com dado fictício, SEG-13); use a OpenAI',
      });
    }

    // Provedor de arquivos pela metade: falha no boot em vez de cair em
    // `sem_provedor` sem ninguém perceber.
    const presentes = VARIAVEIS_DO_PROVEDOR_DE_ARQUIVOS.filter((nome) => data[nome] !== undefined);

    if (presentes.length > 0 && presentes.length < VARIAVEIS_DO_PROVEDOR_DE_ARQUIVOS.length) {
      const faltando = VARIAVEIS_DO_PROVEDOR_DE_ARQUIVOS.filter((nome) => data[nome] === undefined);

      for (const nome of faltando) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [nome],
          message: `o armazenamento de arquivos exige ${VARIAVEIS_DO_PROVEDOR_DE_ARQUIVOS.join(', ')} juntas; falta ${nome}`,
        });
      }
    }
  });

/**
 * Carrega e valida a configuração somente durante o bootstrap. Assim, importar
 * services em testes não exige que toda a infraestrutura esteja configurada.
 *
 * @param {NodeJS.ProcessEnv} [source]
 */
export function loadEnv(source = process.env) {
  const result = envSchema.safeParse(source);

  if (!result.success) {
    const details = result.error.issues
      .map((issue) => `${issue.path.join('.') || 'env'}: ${issue.message}`)
      .join('; ');

    throw new Error(`Configuração de ambiente inválida: ${details}`);
  }

  return Object.freeze(result.data);
}

/** @param {string} value */
export function parseCorsOrigins(value) {
  if (value === '*') {
    return '*';
  }

  return (
    value
      .split(',')
      // Header Origin do navegador nunca tem barra final; sem isso,
      // "http://localhost:5173/" no .env nunca casa e o CORS bloqueia tudo.
      .map((origin) => origin.trim().replace(/\/+$/, ''))
      .filter(Boolean)
  );
}
