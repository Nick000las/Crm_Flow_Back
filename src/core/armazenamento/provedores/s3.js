/**
 * @file Provedor S3/R2 para armazenamento privado de arquivos com URLs assinadas.
 */
import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

import { VARIAVEIS_DO_PROVEDOR_DE_ARQUIVOS } from '#core/config/env.js';

import { PROVEDOR_S3 } from '../constants.js';

/**
 * Provedor de arquivos pela API S3 padrão (C5). Nada específico de um
 * fornecedor: trocar de provedor é trocar as variáveis `STORAGE_*`.
 *
 * As somas de verificação ficam no modo `WHEN_REQUIRED` (só quando a operação
 * exige), porque nem todo serviço compatível com S3 aceita as que o SDK manda
 * por padrão.
 *
 * @typedef {object} ProvedorDeArquivos
 * @property {(envio: { chave: string, mime: string, corpo: Uint8Array, tamanho: number }) => Promise<void>} enviar
 * @property {(leitura: { chave: string, ttlSegundos: number, mime: string, disposicao: string }) => Promise<string>} urlDeLeitura
 *   URL assinada de leitura; o `Content-Type` e o `Content-Disposition` da resposta são os informados
 * @property {(remocao: { chave: string }) => Promise<void>} apagar  idempotente: chave ausente não é erro
 *
 * @typedef {{
 *   STORAGE_ENDPOINT?: string, STORAGE_REGION?: string, STORAGE_BUCKET?: string,
 *   STORAGE_KEY_ID?: string, STORAGE_APP_KEY?: string, STORAGE_FORCE_PATH_STYLE?: boolean,
 * }} ConfigDoProvedor
 */

/**
 * @param {ConfigDoProvedor} config
 * @returns {ProvedorDeArquivos}
 */
export function criarProvedorS3(config) {
  const bucket = /** @type {string} */ (config.STORAGE_BUCKET);
  const cliente = new S3Client({
    endpoint: config.STORAGE_ENDPOINT,
    region: config.STORAGE_REGION,
    credentials: {
      accessKeyId: /** @type {string} */ (config.STORAGE_KEY_ID),
      secretAccessKey: /** @type {string} */ (config.STORAGE_APP_KEY),
    },
    forcePathStyle: config.STORAGE_FORCE_PATH_STYLE === true,
    maxAttempts: PROVEDOR_S3.TENTATIVAS,
    requestHandler: {
      requestTimeout: PROVEDOR_S3.TEMPO_LIMITE_MS,
      connectionTimeout: PROVEDOR_S3.CONEXAO_LIMITE_MS,
    },
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
  });

  return {
    async enviar({ chave, mime, corpo, tamanho }) {
      await cliente.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: chave,
          Body: corpo,
          ContentType: mime,
          ContentLength: tamanho,
        }),
      );
    },
    urlDeLeitura({ chave, ttlSegundos, mime, disposicao }) {
      return getSignedUrl(
        cliente,
        new GetObjectCommand({
          Bucket: bucket,
          Key: chave,
          ResponseContentType: mime,
          ResponseContentDisposition: disposicao,
        }),
        { expiresIn: ttlSegundos },
      );
    },
    async apagar({ chave }) {
      await cliente.send(new DeleteObjectCommand({ Bucket: bucket, Key: chave }));
    },
  };
}

/**
 * Provedor conforme o ambiente: S3 com as cinco `STORAGE_*`, ou `null` sem
 * elas (o `env.js` já recusa o conjunto incompleto).
 *
 * @param {ConfigDoProvedor} config
 * @returns {ProvedorDeArquivos | null}
 */
export function provedorDoAmbiente(config) {
  const completo = VARIAVEIS_DO_PROVEDOR_DE_ARQUIVOS.every((nome) => Boolean(config?.[nome]));

  return completo ? criarProvedorS3(config) : null;
}
