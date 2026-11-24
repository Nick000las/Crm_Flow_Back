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
