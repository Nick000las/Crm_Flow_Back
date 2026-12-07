import { Buffer } from 'node:buffer';
import { randomBytes } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { loadEnv, WHATSAPP_GRAPH_URL_PADRAO } from './env.js';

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

describe('variáveis do webhook do WhatsApp (B6)', () => {
  const BYTES_DA_CHAVE = 32;
  const base = { ...SEGREDOS, NODE_ENV: 'test' };

  it('tudo opcional; WHATSAPP_GRAPH_URL tem padrão', () => {
    const config = loadEnv(base);

    expect(config.CANAL_TOKEN_KEY).toBeUndefined();
    expect(config.WHATSAPP_APP_SECRET).toBeUndefined();
    expect(config.WHATSAPP_VERIFY_TOKEN).toBeUndefined();
    expect(config.WHATSAPP_GRAPH_URL).toBe(WHATSAPP_GRAPH_URL_PADRAO);
    expect(loadEnv({ ...base, WHATSAPP_APP_SECRET: '' }).WHATSAPP_APP_SECRET).toBeUndefined();
  });

  it('CANAL_TOKEN_KEY: 32 bytes em base64, como a FORMS_TOKEN_KEY', () => {
    const chave = randomBytes(BYTES_DA_CHAVE).toString('base64');

    expect(loadEnv({ ...base, CANAL_TOKEN_KEY: chave }).CANAL_TOKEN_KEY).toBe(chave);

    expect(() =>
      loadEnv({ ...base, CANAL_TOKEN_KEY: Buffer.from('curta').toString('base64') }),
    ).toThrow(/CANAL_TOKEN_KEY deve ter 32 bytes/);
  });

  it('WHATSAPP_GRAPH_URL só https', () => {
    expect(() => loadEnv({ ...base, WHATSAPP_GRAPH_URL: 'http://graph.local' })).toThrow(/https/);

    expect(
      loadEnv({ ...base, WHATSAPP_GRAPH_URL: 'https://graph.local/v1' }).WHATSAPP_GRAPH_URL,
    ).toBe('https://graph.local/v1');
  });
});

describe('IA_* (uso de IA do atendimento, B7)', () => {
  const base = { ...SEGREDOS, NODE_ENV: 'test' };

  it('são opcionais, inclusive vazias', () => {
    const config = loadEnv({
      ...base,
      IA_BASE_URL: '',
      IA_API_KEY: '',
      IA_MODELO: '',
      IA_MODELO_TRANSCRICAO: '',
    });

    expect(config.IA_MODELO_TRANSCRICAO).toBeUndefined();

    expect(config.IA_BASE_URL).toBeUndefined();
    expect(config.IA_API_KEY).toBeUndefined();
    expect(config.IA_MODELO).toBeUndefined();
  });

  it('carregam o provedor; a base precisa ser uma URL', () => {
    const config = loadEnv({
      ...base,
      IA_BASE_URL: 'https://api.openai.com/v1',
      IA_API_KEY: 'chave',
      IA_MODELO: 'gpt-4o-mini',
      IA_MODELO_TRANSCRICAO: 'whisper-1',
    });

    expect(config).toMatchObject({
      IA_MODELO_TRANSCRICAO: 'whisper-1',
      IA_BASE_URL: 'https://api.openai.com/v1',
      IA_API_KEY: 'chave',
      IA_MODELO: 'gpt-4o-mini',
    });

    expect(() => loadEnv({ ...base, IA_BASE_URL: 'não é url' })).toThrow(/IA_BASE_URL/);

    expect(() => loadEnv({ ...base, IA_BASE_URL: 'http://api.groq.com/openai/v1' })).toThrow(
      /IA_BASE_URL deve usar https/,
    );

    expect(loadEnv({ ...base, IA_BASE_URL: 'http://localhost:11434/v1' }).IA_BASE_URL).toBe(
      'http://localhost:11434/v1',
    );
  });

  it('barra a Groq em produção (SEG-13) e libera em teste e desenvolvimento', () => {
    const groq = { IA_BASE_URL: 'https://api.groq.com/openai/v1' };
    const producao = { ...base, NODE_ENV: 'production', REDIS_URL: 'redis://localhost:6379' };

    expect(() => loadEnv({ ...producao, ...groq })).toThrow(/Groq não é permitida em produção/);

    expect(loadEnv({ ...producao, IA_BASE_URL: 'https://api.openai.com/v1' }).IA_BASE_URL).toBe(
      'https://api.openai.com/v1',
    );

    expect(loadEnv({ ...base, ...groq }).IA_BASE_URL).toBe(groq.IA_BASE_URL);
  });
});
