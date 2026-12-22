import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import { chamarIA, ErroDaIA, transcreverAudio } from '../adapters/ia-openai-compat.provider.js';
import { descreverImagemIA, gerarRespostaIA, transcreverAudioIA } from './ia.service.js';
import { podeUsarIA, registrarUsoIA } from './uso-ia.service.js';

vi.mock('../adapters/ia-openai-compat.provider.js', async (importOriginal) => ({
  ...(await importOriginal()),
  chamarIA: vi.fn(),
  transcreverAudio: vi.fn(),
}));

vi.mock('./uso-ia.service.js', () => ({ podeUsarIA: vi.fn(), registrarUsoIA: vi.fn() }));

const TENANT = '00000000-0000-4000-8000-000000000001';
const CONVERSA = '00000000-0000-4000-8000-0000000000c1';
const SEGREDO_DO_CLIENTE = 'cpf-do-cliente-123.456.789-00';
const MENSAGENS = [{ role: 'user', content: SEGREDO_DO_CLIENTE }];
const CONFIG = {
  IA_BASE_URL: 'https://ia.teste.invalid/v1',
  IA_API_KEY: 'chave-de-teste',
  IA_MODELO: 'gpt-4o-mini',
};
const ENTRADA = 1_000;
const SAIDA = 500;
const CACHE = 400;
const CUSTO_COM_CACHE = 0.252;
const MAX_TOKENS = 200;
const DUAS = 2;
const MENSAGEM = '00000000-0000-4000-8000-0000000000d1';
const CONFIG_DE_AUDIO = { ...CONFIG, IA_MODELO_TRANSCRICAO: 'whisper-1' };
const BYTES_DO_AUDIO = new globalThis.TextEncoder().encode('audio');
const AUDIO = { buffer: new Uint8Array(BYTES_DO_AUDIO), mime: 'audio/ogg', nome: 'audio.ogg' };
const TRANSCRICAO = 'texto-transcrito-secreto';
const DURACAO_DE_30_SEGUNDOS = 30;
const MEIO_MINUTO = 0.5;
const CUSTO_DE_MEIO_MINUTO = 1.8;
const UM_SEGUNDO_EM_MINUTOS = 0.0167;
const CUSTO_DE_UM_SEGUNDO = 0.0601;
const RESPOSTA_DA_IA = {
  texto: 'resposta-secreta-da-ia',
  tokensEntrada: ENTRADA,
  tokensSaida: SAIDA,
  tokensCache: CACHE,
  usageAusente: false,
};

/** Tudo que o serviço mandou para console.* num teste, em texto. */
function tudoQueFoiLogado() {
  return [console.info, console.warn, console.error, console.log]
    .flatMap((funcao) => vi.mocked(funcao).mock.calls)
    .flat()
    .map(String)
    .join('\n');
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(podeUsarIA).mockResolvedValue({ permitido: true });
  vi.mocked(registrarUsoIA).mockResolvedValue({ id: 'linha' });
  vi.mocked(chamarIA).mockResolvedValue(RESPOSTA_DA_IA);

  vi.mocked(transcreverAudio).mockResolvedValue({
    texto: TRANSCRICAO,
    duracaoSegundos: DURACAO_DE_30_SEGUNDOS,
  });

  for (const metodo of ['info', 'warn', 'error', 'log']) {
    vi.spyOn(console, metodo).mockImplementation(() => {});
  }
});

describe('gerarRespostaIA', () => {
  it('sucesso: chama o provedor, calcula o custo pela tabela e registra uma linha', async () => {
    const resultado = await gerarRespostaIA(
      { tenantId: TENANT, conversaId: CONVERSA, mensagens: MENSAGENS, maxTokens: MAX_TOKENS },
      { config: CONFIG },
    );

    expect(resultado).toEqual({
      semIA: false,
      texto: 'resposta-secreta-da-ia',
      modelo: 'gpt-4o-mini',
      tokens: { entrada: ENTRADA, saida: SAIDA, cache: CACHE },
      custoCentavos: CUSTO_COM_CACHE,
    });

    expect(chamarIA).toHaveBeenCalledWith({
      baseUrl: CONFIG.IA_BASE_URL,
      apiKey: CONFIG.IA_API_KEY,
      modelo: 'gpt-4o-mini',
      mensagens: MENSAGENS,
      maxTokens: MAX_TOKENS,
    });

    expect(registrarUsoIA).toHaveBeenCalledTimes(1);

    expect(registrarUsoIA).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: TENANT,
        modulo: 'atendimento',
        conversaId: CONVERSA,
        modelo: 'gpt-4o-mini',
        tokensEntrada: ENTRADA,
        tokensSaida: SAIDA,
        tokensCache: CACHE,
        custoEstimadoCentavos: CUSTO_COM_CACHE,
      }),
    );
  });

  it('repassa o tempo limite de quem pede uma resposta longa (S3-E02)', async () => {
    const timeoutMs = 75_000;

    await gerarRespostaIA(
      { tenantId: TENANT, mensagens: MENSAGENS, timeoutMs },
      { config: CONFIG },
    );

    expect(chamarIA).toHaveBeenCalledWith(expect.objectContaining({ timeoutMs }));
  });

  it.each(['ia_desligada', 'teto_nao_definido', 'teto_mensal'])(
    'barrado por %s: devolve semIA sem chamar o provedor nem registrar',
    async (motivo) => {
      vi.mocked(podeUsarIA).mockResolvedValue({ permitido: false, motivo });

      const resultado = await gerarRespostaIA(
        { tenantId: TENANT, mensagens: MENSAGENS },
        { config: CONFIG },
      );

      expect(resultado).toEqual({ semIA: true, motivo });
      expect(chamarIA).not.toHaveBeenCalled();
      expect(registrarUsoIA).not.toHaveBeenCalled();
    },
  );

  it('modelo fora da tabela: recusa sem chamar o provedor e sem registrar', async () => {
    await expect(
      gerarRespostaIA(
        { tenantId: TENANT, mensagens: MENSAGENS },
        { config: { ...CONFIG, IA_MODELO: 'gpt-5' } },
      ),
    ).rejects.toMatchObject({
      statusCode: HTTP_STATUS.SERVICE_UNAVAILABLE,
      code: ERROR_CODES.EXTERNAL_SERVICE_UNAVAILABLE,
    });

    expect(chamarIA).not.toHaveBeenCalled();
    expect(registrarUsoIA).not.toHaveBeenCalled();
  });

  it.each(['IA_BASE_URL', 'IA_API_KEY', 'IA_MODELO'])(
    'sem %s no ambiente: 503, sem chamar nem registrar',
    async (faltando) => {
      await expect(
        gerarRespostaIA(
          { tenantId: TENANT, mensagens: MENSAGENS },
          { config: { ...CONFIG, [faltando]: undefined } },
        ),
      ).rejects.toMatchObject({ statusCode: HTTP_STATUS.SERVICE_UNAVAILABLE });

      expect(chamarIA).not.toHaveBeenCalled();
      expect(registrarUsoIA).not.toHaveBeenCalled();
    },
  );

  it('falha do provedor: lança o erro do provedor e não registra uso (C6-4)', async () => {
    const falha = new ErroDaIA('http_503', true);

    vi.mocked(chamarIA).mockRejectedValue(falha);

    await expect(
      gerarRespostaIA({ tenantId: TENANT, mensagens: MENSAGENS }, { config: CONFIG }),
    ).rejects.toBe(falha);

    expect(registrarUsoIA).not.toHaveBeenCalled();
  });

  it('usage ausente: registra com 0 e loga o aviso com o código', async () => {
    vi.mocked(chamarIA).mockResolvedValue({
      texto: 'ok',
      tokensEntrada: 0,
      tokensSaida: 0,
      tokensCache: 0,
      usageAusente: true,
    });

    await gerarRespostaIA({ tenantId: TENANT, mensagens: MENSAGENS }, { config: CONFIG });

    expect(registrarUsoIA).toHaveBeenCalledWith(
      expect.objectContaining({ tokensEntrada: 0, tokensSaida: 0, custoEstimadoCentavos: 0 }),
    );

    expect(console.warn).toHaveBeenCalledTimes(1);
    expect(tudoQueFoiLogado()).toContain('usage_ausente');
  });

  it('valida o pedido: tenant e mensagens (400)', async () => {
    await expect(
      gerarRespostaIA({ tenantId: 'x', mensagens: MENSAGENS }, { config: CONFIG }),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.BAD_REQUEST });

    for (const mensagens of [undefined, [], [{ role: 'user' }], 'oi']) {
      await expect(
        gerarRespostaIA({ tenantId: TENANT, mensagens }, { config: CONFIG }),
      ).rejects.toMatchObject({ statusCode: HTTP_STATUS.BAD_REQUEST });
    }

    expect(podeUsarIA).not.toHaveBeenCalled();
  });

  it('nada do prompt nem da resposta vai para o log, no sucesso e na falha', async () => {
    await gerarRespostaIA({ tenantId: TENANT, mensagens: MENSAGENS }, { config: CONFIG });
    vi.mocked(chamarIA).mockRejectedValue(new ErroDaIA('http_400', false));

    await gerarRespostaIA({ tenantId: TENANT, mensagens: MENSAGENS }, { config: CONFIG }).catch(
      () => {},
    );

    vi.mocked(chamarIA).mockResolvedValue({ ...RESPOSTA_DA_IA, usageAusente: true });
    await gerarRespostaIA({ tenantId: TENANT, mensagens: MENSAGENS }, { config: CONFIG });

    const log = tudoQueFoiLogado();

    expect(log.length).toBeGreaterThan(0);
    expect(log).not.toContain(SEGREDO_DO_CLIENTE);
    expect(log).not.toContain('resposta-secreta-da-ia');
    expect(log).not.toContain(CONFIG.IA_API_KEY);

    // O que é gravado também não leva texto: só ids, modelo e números.
    for (const [uso] of vi.mocked(registrarUsoIA).mock.calls) {
      expect(JSON.stringify(uso)).not.toContain(SEGREDO_DO_CLIENTE);
      expect(JSON.stringify(uso)).not.toContain('resposta-secreta-da-ia');
    }

    expect(vi.mocked(registrarUsoIA).mock.calls.length).toBe(DUAS);
  });
});

const PEDIDO_DE_AUDIO = {
  tenantId: TENANT,
  conversaId: CONVERSA,
  mensagemId: MENSAGEM,
  audio: AUDIO,
};

describe('transcreverAudioIA (C6 v2)', () => {
  it('sucesso: transcreve, calcula o custo por minuto e registra uma linha em minutos', async () => {
    const resultado = await transcreverAudioIA(PEDIDO_DE_AUDIO, { config: CONFIG_DE_AUDIO });

    expect(resultado).toEqual({
      semIA: false,
      texto: TRANSCRICAO,
      modelo: 'whisper-1',
      minutos: MEIO_MINUTO,
      custoCentavos: CUSTO_DE_MEIO_MINUTO,
    });

    expect(transcreverAudio).toHaveBeenCalledWith({
      baseUrl: CONFIG.IA_BASE_URL,
      apiKey: CONFIG.IA_API_KEY,
      modelo: 'whisper-1',
      audio: AUDIO,
      idioma: 'pt',
    });

    expect(registrarUsoIA).toHaveBeenCalledTimes(1);

    expect(registrarUsoIA).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: TENANT,
        conversaId: CONVERSA,
        modelo: 'whisper-1',
        unidade: 'minutos',
        quantidade: MEIO_MINUTO,
        custoEstimadoCentavos: CUSTO_DE_MEIO_MINUTO,
      }),
    );

    expect(vi.mocked(registrarUsoIA).mock.calls[0][0]).not.toHaveProperty('tokensEntrada');
  });

  it.each(['ia_desligada', 'teto_nao_definido', 'teto_mensal'])(
    'T5, barrado por %s: o provedor não é chamado e nada é gravado',
    async (motivo) => {
      vi.mocked(podeUsarIA).mockResolvedValue({ permitido: false, motivo });

      const resultado = await transcreverAudioIA(PEDIDO_DE_AUDIO, { config: CONFIG_DE_AUDIO });

      expect(resultado).toEqual({ semIA: true, motivo });
      expect(transcreverAudio).not.toHaveBeenCalled();
      expect(chamarIA).not.toHaveBeenCalled();
      expect(registrarUsoIA).not.toHaveBeenCalled();
    },
  );

  it('T5: o teto é conferido antes do provedor, também sem configuração (não vira 503)', async () => {
    vi.mocked(podeUsarIA).mockResolvedValue({ permitido: false, motivo: 'teto_mensal' });

    await expect(transcreverAudioIA(PEDIDO_DE_AUDIO, { config: {} })).resolves.toEqual({
      semIA: true,
      motivo: 'teto_mensal',
    });

    expect(vi.mocked(podeUsarIA).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(transcreverAudio).mock.invocationCallOrder[0] ?? Infinity,
    );
  });

  it.each(['IA_BASE_URL', 'IA_API_KEY', 'IA_MODELO_TRANSCRICAO'])(
    'sem %s: 503, sem chamar nem registrar',
    async (faltando) => {
      await expect(
        transcreverAudioIA(PEDIDO_DE_AUDIO, {
          config: { ...CONFIG_DE_AUDIO, [faltando]: undefined },
        }),
      ).rejects.toMatchObject({
        statusCode: HTTP_STATUS.SERVICE_UNAVAILABLE,
        code: ERROR_CODES.EXTERNAL_SERVICE_UNAVAILABLE,
      });

      expect(transcreverAudio).not.toHaveBeenCalled();
      expect(registrarUsoIA).not.toHaveBeenCalled();
    },
  );

  it.each(['gpt-5', 'gpt-4o-mini'])(
    'modelo %s (fora da tabela ou de tokens): 503, sem chamar nem registrar',
    async (modelo) => {
      await expect(
        transcreverAudioIA(PEDIDO_DE_AUDIO, {
          config: { ...CONFIG_DE_AUDIO, IA_MODELO_TRANSCRICAO: modelo },
        }),
      ).rejects.toMatchObject({ statusCode: HTTP_STATUS.SERVICE_UNAVAILABLE });

      expect(transcreverAudio).not.toHaveBeenCalled();
      expect(registrarUsoIA).not.toHaveBeenCalled();
    },
  );

  it('falha do provedor: lança o erro e não registra uso (C6-4)', async () => {
    const falha = new ErroDaIA('http_503', true);

    vi.mocked(transcreverAudio).mockRejectedValue(falha);

    await expect(transcreverAudioIA(PEDIDO_DE_AUDIO, { config: CONFIG_DE_AUDIO })).rejects.toBe(
      falha,
    );

    expect(registrarUsoIA).not.toHaveBeenCalled();
  });

  it('Groq (whisper-large-v3-turbo): conta os minutos, custo 0', async () => {
    await transcreverAudioIA(PEDIDO_DE_AUDIO, {
      config: { ...CONFIG_DE_AUDIO, IA_MODELO_TRANSCRICAO: 'whisper-large-v3-turbo' },
    });

    expect(registrarUsoIA).toHaveBeenCalledWith(
      expect.objectContaining({
        modelo: 'whisper-large-v3-turbo',
        unidade: 'minutos',
        quantidade: MEIO_MINUTO,
        custoEstimadoCentavos: 0,
      }),
    );
  });

  it('sem duração na resposta: registra 1 segundo e loga duracao_ausente', async () => {
    vi.mocked(transcreverAudio).mockResolvedValue({ texto: TRANSCRICAO, duracaoSegundos: null });

    await transcreverAudioIA(PEDIDO_DE_AUDIO, { config: CONFIG_DE_AUDIO });

    expect(registrarUsoIA).toHaveBeenCalledWith(
      expect.objectContaining({
        unidade: 'minutos',
        quantidade: UM_SEGUNDO_EM_MINUTOS,
        custoEstimadoCentavos: CUSTO_DE_UM_SEGUNDO,
      }),
    );

    expect(tudoQueFoiLogado()).toContain('duracao_ausente');
  });

  it('valida o pedido: tenant, mensagem e áudio (400), antes de consultar o teto', async () => {
    for (const troca of [
      { tenantId: 'x' },
      { mensagemId: 'x' },
      { audio: undefined },
      { audio: { ...AUDIO, buffer: new Uint8Array() } },
    ]) {
      await expect(
        transcreverAudioIA({ ...PEDIDO_DE_AUDIO, ...troca }, { config: CONFIG_DE_AUDIO }),
      ).rejects.toMatchObject({ statusCode: HTTP_STATUS.BAD_REQUEST });
    }

    expect(podeUsarIA).not.toHaveBeenCalled();
  });

  it('nada do texto transcrito nem da chave vai para o log, no sucesso e na falha', async () => {
    await transcreverAudioIA(PEDIDO_DE_AUDIO, { config: CONFIG_DE_AUDIO });
    vi.mocked(transcreverAudio).mockRejectedValue(new ErroDaIA('http_400', false));
    await transcreverAudioIA(PEDIDO_DE_AUDIO, { config: CONFIG_DE_AUDIO }).catch(() => {});

    const log = tudoQueFoiLogado();

    expect(log).not.toContain(TRANSCRICAO);
    expect(log).not.toContain(CONFIG.IA_API_KEY);

    for (const [uso] of vi.mocked(registrarUsoIA).mock.calls) {
      expect(JSON.stringify(uso)).not.toContain(TRANSCRICAO);
    }
  });
});

describe('um só ponto de chamada à IA (C6)', () => {
  const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
  const ADAPTER = 'ia-openai-compat.provider';

  /** @param {string} pasta @returns {string[]} */
  function arquivosJs(pasta) {
    return readdirSync(pasta, { withFileTypes: true }).flatMap((entrada) => {
      const caminho = path.join(pasta, entrada.name);

      if (entrada.isDirectory()) {
        return arquivosJs(caminho);
      }

      return caminho.endsWith('.js') ? [caminho] : [];
    });
  }

  it('só ia.service.js importa o provedor (fora o próprio e os testes)', () => {
    const importadores = arquivosJs(RAIZ)
      .filter((arquivo) => !arquivo.endsWith('.test.js'))
      .filter((arquivo) => !arquivo.endsWith(`${ADAPTER}.js`))
      .filter((arquivo) => readFileSync(arquivo, 'utf8').includes(ADAPTER))
      .map((arquivo) => path.basename(arquivo));

    expect(importadores).toEqual(['ia.service.js']);
  });
});

describe('descreverImagemIA (S2-D05)', () => {
  const TRES = 3;
  const IMAGEM = { buffer: new Uint8Array(TRES).fill(1), mime: 'image/png' };
  const CONFIG_DE_VISAO = { ...CONFIG, IA_MODELO_VISAO: 'gpt-4o-mini' };
  const PEDIDO = { tenantId: TENANT, conversaId: CONVERSA, instrucao: 'descreva', imagem: IMAGEM };
  const provedorDeVisao = () => ({
    descrever: vi.fn(async () => ({ ...RESPOSTA_DA_IA, texto: '{"tipo":"outro"}' })),
  });

  it('mede o uso em tokens (os de imagem entram na entrada) e devolve o custo', async () => {
    const provedor = provedorDeVisao();
    const resposta = await descreverImagemIA(PEDIDO, { config: CONFIG_DE_VISAO, provedor });

    expect(resposta).toMatchObject({
      semIA: false,
      texto: '{"tipo":"outro"}',
      modelo: 'gpt-4o-mini',
    });

    expect(resposta.custoCentavos).toBeCloseTo(CUSTO_COM_CACHE, DUAS);

    expect(registrarUsoIA).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: TENANT,
        conversaId: CONVERSA,
        modelo: 'gpt-4o-mini',
        unidade: 'tokens',
        tokensEntrada: ENTRADA,
        tokensSaida: SAIDA,
      }),
    );

    expect(provedor.descrever).toHaveBeenCalledWith(
      expect.objectContaining({ modelo: 'gpt-4o-mini', imagem: IMAGEM }),
    );
  });

  it('sem IA_MODELO_VISAO o recurso fica desligado: sem erro, sem provedor, sem uso', async () => {
    const provedor = provedorDeVisao();

    await expect(descreverImagemIA(PEDIDO, { config: CONFIG, provedor })).resolves.toEqual({
      semIA: true,
      motivo: 'visao_nao_configurada',
    });

    expect(provedor.descrever).not.toHaveBeenCalled();
    expect(registrarUsoIA).not.toHaveBeenCalled();
  });

  it('modelo de visão fora da tabela de preços também fica desligado', async () => {
    const provedor = provedorDeVisao();

    await expect(
      descreverImagemIA(PEDIDO, {
        config: { ...CONFIG, IA_MODELO_VISAO: 'modelo-novo' },
        provedor,
      }),
    ).resolves.toMatchObject({ semIA: true, motivo: 'visao_nao_configurada' });

    expect(provedor.descrever).not.toHaveBeenCalled();
  });

  it('teto de IA atingido: não chama o provedor', async () => {
    vi.mocked(podeUsarIA).mockResolvedValue({ permitido: false, motivo: 'teto_mensal' });

    const provedor = provedorDeVisao();

    await expect(descreverImagemIA(PEDIDO, { config: CONFIG_DE_VISAO, provedor })).resolves.toEqual(
      { semIA: true, motivo: 'teto_mensal' },
    );

    expect(provedor.descrever).not.toHaveBeenCalled();
  });

  it('falha do provedor não registra uso e nada da imagem vai ao log', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});

    const provedor = {
      descrever: vi.fn().mockRejectedValue(new ErroDaIA('http_500', true)),
    };

    await expect(
      descreverImagemIA(PEDIDO, { config: CONFIG_DE_VISAO, provedor }),
    ).rejects.toBeInstanceOf(ErroDaIA);

    expect(registrarUsoIA).not.toHaveBeenCalled();
    expect(tudoQueFoiLogado()).not.toContain('chave-de-teste');
  });

  it('imagem vazia é recusada', async () => {
    await expect(
      descreverImagemIA(
        { ...PEDIDO, imagem: { buffer: new Uint8Array(0), mime: 'image/png' } },
        { config: CONFIG_DE_VISAO, provedor: provedorDeVisao() },
      ),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.BAD_REQUEST });
  });
});
