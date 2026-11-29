import { describe, expect, it } from 'vitest';
import { loadEnv } from './env.js';

const SEGREDOS = {
  JWT_SECRET: 'access-secret-with-at-least-32-characters',
  JWT_REFRESH_SECRET: 'refresh-secret-with-at-least-32-characters',
};
const MENSAGEM_REDIS =
  'REDIS_URL é obrigatória fora dos testes (tempo real, filas e limite de login)';

describe('REDIS_URL', () => {
  it.each(['development', 'production'])('é obrigatória com NODE_ENV=%s', (NODE_ENV) => {
    expect(() => loadEnv({ ...SEGREDOS, NODE_ENV })).toThrow(MENSAGEM_REDIS);
    expect(() => loadEnv({ ...SEGREDOS, NODE_ENV, REDIS_URL: '' })).toThrow(MENSAGEM_REDIS);
  });

  it('sem NODE_ENV vale o padrão (development) e também exige', () => {
    expect(() => loadEnv(SEGREDOS)).toThrow(MENSAGEM_REDIS);
  });

  it('fora dos testes, com a variável, carrega', () => {
    const config = loadEnv({
      ...SEGREDOS,
      NODE_ENV: 'production',
      REDIS_URL: 'redis://redis:6379',
    });
    expect(config.REDIS_URL).toBe('redis://redis:6379');
  });

  it('nos testes continua opcional, inclusive vazia', () => {
    expect(loadEnv({ ...SEGREDOS, NODE_ENV: 'test' }).REDIS_URL).toBeUndefined();
    expect(loadEnv({ ...SEGREDOS, NODE_ENV: 'test', REDIS_URL: '' }).REDIS_URL).toBeUndefined();
  });
});

describe('STORAGE_* (armazenamento de arquivos)', () => {
  const PROVEDOR = {
    STORAGE_ENDPOINT: 'https://s3.exemplo.test',
    STORAGE_REGION: 'us-west-004',
    STORAGE_BUCKET: 'bucket-privado',
    STORAGE_KEY_ID: 'id-da-chave',
    STORAGE_APP_KEY: 'segredo-da-chave',
  };
  const base = { ...SEGREDOS, NODE_ENV: 'test' };

  it('todas ausentes (ou vazias) carrega, sem provedor', () => {
    const config = loadEnv(base);
    expect(config.STORAGE_BUCKET).toBeUndefined();
    expect(config.STORAGE_FORCE_PATH_STYLE).toBe(false);
    const vazias = loadEnv({ ...base, STORAGE_BUCKET: '', STORAGE_KEY_ID: '' });
    expect(vazias.STORAGE_BUCKET).toBeUndefined();
  });

  it('as cinco juntas carregam; a cota é inteiro positivo', () => {
    const COTA = 5_000_000;
    const config = loadEnv({ ...base, ...PROVEDOR, STORAGE_COTA_BYTES: String(COTA) });
    expect(config.STORAGE_BUCKET).toBe('bucket-privado');
    expect(config.STORAGE_COTA_BYTES).toBe(COTA);
    expect(() => loadEnv({ ...base, STORAGE_COTA_BYTES: '0' })).toThrow(/STORAGE_COTA_BYTES/);
    expect(() => loadEnv({ ...base, STORAGE_COTA_BYTES: '1.5' })).toThrow(/STORAGE_COTA_BYTES/);
  });

  it.each(Object.keys(PROVEDOR))(
    'recusa o conjunto incompleto sem %s, com mensagem clara',
    (nome) => {
      const incompleto = { ...base, ...PROVEDOR, [nome]: undefined };
      expect(() => loadEnv(incompleto)).toThrow(
        new RegExp(`${nome}: o armazenamento de arquivos exige .* juntas; falta ${nome}`),
      );
    },
  );

  it('uma só presente já exige as outras quatro', () => {
    expect(() => loadEnv({ ...base, STORAGE_BUCKET: 'b' })).toThrow(/falta STORAGE_ENDPOINT/);
  });

  it('STORAGE_ENDPOINT tem de ser URL', () => {
    expect(() => loadEnv({ ...base, ...PROVEDOR, STORAGE_ENDPOINT: 'nao-e-url' })).toThrow(
      /STORAGE_ENDPOINT deve ser uma URL/,
    );
  });
});
