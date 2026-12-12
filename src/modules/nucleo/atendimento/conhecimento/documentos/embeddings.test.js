import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  ErroDaIA,
  gerarEmbeddings,
} from '#modules/nucleo/atendimento/adapters/ia-openai-compat.provider.js';
import { gerarEmbeddingsIA } from '#modules/nucleo/atendimento/services/ia.service.js';
import { podeUsarIA, registrarUsoIA } from '#modules/nucleo/atendimento/services/uso-ia.service.js';
import { HTTP_STATUS } from '#shared/constants/index.js';

import { EMBEDDINGS } from './constants.js';
import { criarProvedorDeEmbeddingsFalso, vetorFalso } from './testing/embeddings-falso.js';

const DOIS = 2;
const HTTP_400 = 400;
const HTTP_429 = 429;
const SEIS = 6;
const SETE = 7;

vi.mock('#modules/nucleo/atendimento/services/uso-ia.service.js', () => ({
  podeUsarIA: vi.fn(),
  registrarUsoIA: vi.fn(),
}));

const TENANT = '00000000-0000-4000-8000-000000000001';
const SEGREDO = 'clausula-secreta-do-contrato';
const CHAVE = 'chave-de-embeddings-de-teste';
const CONFIG = {
  IA_BASE_URL: 'https://ia.teste.invalid/v1',
  IA_API_KEY: CHAVE,
  IA_MODELO_EMBEDDINGS: 'text-embedding-3-small',
};
const MIL = 1_000;
const CUSTO_DE_MIL_TOKENS = 0.012;

const logado = () =>
  [console.info, console.warn, console.error]
    .flatMap((funcao) => vi.mocked(funcao).mock.calls)
    .flat()
    .map(String)
    .join('\n');

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(podeUsarIA).mockResolvedValue({ permitido: true });
  vi.mocked(registrarUsoIA).mockResolvedValue({ id: 'linha' });

  for (const metodo of ['info', 'warn', 'error']) {
    vi.spyOn(console, metodo).mockImplementation(() => {});
  }
});

afterEach(() => vi.unstubAllGlobals());

describe('provedor falso de embeddings', () => {
  it('determinístico, 1.536 dimensões, norma 1; mesmas palavras = vetor igual', () => {
    const vetor = vetorFalso('Horário de funcionamento');

    expect(vetor).toHaveLength(EMBEDDINGS.DIMENSOES);
    expect(Math.hypot(...vetor)).toBeCloseTo(1, SEIS);
    expect(vetorFalso('horario DE funcionamento')).toEqual(vetor);
  });
});

describe('gerarEmbeddingsIA (C6)', () => {
  it('chama o provedor injetado e registra tokens e custo no C6, sem conteúdo', async () => {
    const provedor = {
      gerarEmbeddings: vi.fn(async ({ textos }) => ({
        vetores: textos.map(vetorFalso),
        tokens: MIL,
        usageAusente: false,
      })),
    };
    const resposta = await gerarEmbeddingsIA(
      { tenantId: TENANT, textos: [SEGREDO, 'outro'] },
      { config: CONFIG, provedor },
    );

    expect(resposta).toMatchObject({
      semIA: false,
      tokens: MIL,
      custoCentavos: CUSTO_DE_MIL_TOKENS,
    });

    expect(resposta.vetores).toHaveLength(DOIS);

    expect(provedor.gerarEmbeddings).toHaveBeenCalledWith(
      expect.objectContaining({ modelo: 'text-embedding-3-small', apiKey: CHAVE }),
    );

    expect(registrarUsoIA).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: TENANT,
        modelo: 'text-embedding-3-small',
        unidade: 'tokens',
        tokensEntrada: MIL,
        tokensSaida: 0,
        custoEstimadoCentavos: CUSTO_DE_MIL_TOKENS,
      }),
    );

    expect(JSON.stringify(vi.mocked(registrarUsoIA).mock.calls)).not.toContain(SEGREDO);
    expect(logado()).not.toContain(SEGREDO);
  });

  it('URL e chave próprias dos embeddings têm prioridade', async () => {
    const provedor = criarProvedorDeEmbeddingsFalso();
    const espiao = vi.spyOn(provedor, 'gerarEmbeddings');

    await gerarEmbeddingsIA(
      { tenantId: TENANT, textos: ['a'] },
      {
        config: {
          ...CONFIG,
          IA_EMBEDDINGS_BASE_URL: 'https://openai.teste.invalid/v1',
          IA_EMBEDDINGS_API_KEY: 'outra',
        },
        provedor,
      },
    );

    expect(espiao).toHaveBeenCalledWith(
      expect.objectContaining({ baseUrl: 'https://openai.teste.invalid/v1', apiKey: 'outra' }),
    );
  });

  it('barrado por podeUsarIA: semIA, sem chamar nem registrar', async () => {
    vi.mocked(podeUsarIA).mockResolvedValue({ permitido: false, motivo: 'teto_mensal' });

    const provedor = criarProvedorDeEmbeddingsFalso();

    await expect(
      gerarEmbeddingsIA({ tenantId: TENANT, textos: ['a'] }, { config: CONFIG, provedor }),
    ).resolves.toEqual({ semIA: true, motivo: 'teto_mensal' });

    expect(provedor.chamadas).toEqual([]);
    expect(registrarUsoIA).not.toHaveBeenCalled();
  });

  it.each([
    ['sem modelo', { ...CONFIG, IA_MODELO_EMBEDDINGS: undefined }],
    ['sem chave', { ...CONFIG, IA_API_KEY: undefined }],
    ['modelo fora da tabela', { ...CONFIG, IA_MODELO_EMBEDDINGS: 'modelo-inexistente' }],
    ['modelo de minutos', { ...CONFIG, IA_MODELO_EMBEDDINGS: 'whisper-1' }],
  ])('%s: 503 claro, sem chamar nem registrar', async (_caso, config) => {
    const provedor = criarProvedorDeEmbeddingsFalso();

    await expect(
      gerarEmbeddingsIA({ tenantId: TENANT, textos: ['a'] }, { config, provedor }),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.SERVICE_UNAVAILABLE });

    expect(provedor.chamadas).toEqual([]);
    expect(registrarUsoIA).not.toHaveBeenCalled();
  });

  it('falha do provedor ou dimensão errada: não registra uso', async () => {
    const provedor = criarProvedorDeEmbeddingsFalso();

    provedor.falharCom(new ErroDaIA('http_500', true), 1);

    await expect(
      gerarEmbeddingsIA({ tenantId: TENANT, textos: ['a'] }, { config: CONFIG, provedor }),
    ).rejects.toMatchObject({ codigo: 'http_500' });

    const curto = {
      gerarEmbeddings: async () => ({ vetores: [[1, DOIS]], tokens: 1, usageAusente: false }),
    };

    await expect(
      gerarEmbeddingsIA({ tenantId: TENANT, textos: ['a'] }, { config: CONFIG, provedor: curto }),
    ).rejects.toMatchObject({ codigo: 'dimensao_invalida', transitorio: false });

    expect(registrarUsoIA).not.toHaveBeenCalled();
  });

  it('textos vazios: 400', async () => {
    await expect(
      gerarEmbeddingsIA({ tenantId: TENANT, textos: [' '] }, { config: CONFIG }),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.BAD_REQUEST });
  });
});

describe('gerarEmbeddings (adapter HTTP, fetch falso)', () => {
  const pedido = {
    baseUrl: 'https://ia.teste.invalid/v1/',
    apiKey: CHAVE,
    modelo: 'm',
    textos: ['a', 'b'],
  };

  it('POST /embeddings com a chave só no cabeçalho; reordena por index', async () => {
    const fetch = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        data: [
          { index: 1, embedding: [DOIS] },
          { index: 0, embedding: [1] },
        ],
        usage: { prompt_tokens: SETE },
      }),
    }));

    vi.stubGlobal('fetch', fetch);

    await expect(gerarEmbeddings(pedido)).resolves.toEqual({
      vetores: [[1], [DOIS]],
      tokens: SETE,
      usageAusente: false,
    });

    const [url, opcoes] = fetch.mock.calls[0];

    expect(url).toBe('https://ia.teste.invalid/v1/embeddings');
    expect(opcoes.headers.authorization).toBe(`Bearer ${CHAVE}`);

    expect(JSON.parse(opcoes.body)).toEqual({
      model: 'm',
      input: ['a', 'b'],
      encoding_format: 'float',
    });
  });

  it('429 e 5xx são transitórios; 4xx e lista incompleta, definitivos', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: false, status: HTTP_429 })),
    );

    await expect(gerarEmbeddings(pedido)).rejects.toMatchObject({ transitorio: true });

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: false, status: HTTP_400 })),
    );

    await expect(gerarEmbeddings(pedido)).rejects.toMatchObject({ transitorio: false });

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        json: async () => ({ data: [{ index: 0, embedding: [1] }] }),
      })),
    );

    await expect(gerarEmbeddings(pedido)).rejects.toMatchObject({
      codigo: 'resposta_sem_embeddings',
      transitorio: false,
    });
  });
});
