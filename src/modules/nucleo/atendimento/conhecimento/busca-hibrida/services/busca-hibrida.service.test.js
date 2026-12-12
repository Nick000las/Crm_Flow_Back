import { beforeEach, describe, expect, it, vi } from 'vitest';

import { encerrarCache } from '#core/cache/cache.js';
import { AppError } from '#core/errors/app-error.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import { conhecimentoDaRodada } from '../da-rodada.js';
import { buscarConhecimento, invalidarConhecimentoDoTenant } from './busca-hibrida.service.js';

/**
 * S2-C03, o service com o banco e a IA dublados: quando a busca pula (sem provedor e, com o
 * cache, sem banco), quando degrada para só texto (sem chave, IA barrada, provedor fora) e o
 * cache curto do vetor da pergunta. Mede as idas ao banco e ao provedor.
 */

const mocks = vi.hoisted(() => ({
  temTrechosAtivos: vi.fn(),
  buscarCandidatos: vi.fn(),
  gerarEmbeddingsIA: vi.fn(),
}));

vi.mock('../adapters/busca-hibrida.repository.js', () => ({
  temTrechosAtivos: mocks.temTrechosAtivos,
  buscarCandidatos: mocks.buscarCandidatos,
}));

vi.mock('#modules/nucleo/atendimento/services/ia.service.js', () => ({
  gerarEmbeddingsIA: mocks.gerarEmbeddingsIA,
}));

const TENANT = '00000000-0000-4000-8000-000000000001';
const OUTRO = '00000000-0000-4000-8000-000000000002';
const DIMENSOES = 1_536;
const VETOR = Array.from({ length: DIMENSOES }, (_, i) => (i === 0 ? 1 : 0));
const PERGUNTA = 'Qual o prazo de garantia?';
const DUAS = 2;
const SIMILARIDADE = 0.8;
const RELEVANCIA = 0.3;

const linha = (id) => ({
  trechoId: id,
  documentoId: `doc-${id}`,
  titulo: 'Política',
  categoria: 'politica',
  posicao: 0,
  pagina: null,
  texto: `Garantia de 12 meses (${id}).`,
});

beforeEach(async () => {
  vi.clearAllMocks();
  await encerrarCache();

  for (const metodo of ['info', 'warn', 'error']) {
    vi.spyOn(console, metodo).mockImplementation(() => {});
  }

  mocks.temTrechosAtivos.mockResolvedValue(true);

  mocks.buscarCandidatos.mockResolvedValue({
    porVetor: [{ ...linha('a'), similaridade: SIMILARIDADE }],
    porTexto: [{ ...linha('a'), relevancia: RELEVANCIA }],
  });

  mocks.gerarEmbeddingsIA.mockResolvedValue({ semIA: false, vetores: [VETOR] });
});

describe('quando a busca nem roda (custo zero)', () => {
  it.each([null, '', 'ok', 'Bom dia!', 'obrigado'])(
    'pergunta vazia ou trivial (%s): nem banco nem provedor',
    async (texto) => {
      const resultado = await buscarConhecimento(TENANT, texto);

      expect(resultado.modo).toBe('pulada');

      expect(resultado.medicao).toEqual({
        consultasAoBanco: 0,
        chamadasAoProvedor: 0,
        vetorDoCache: false,
      });

      expect(mocks.temTrechosAtivos).not.toHaveBeenCalled();
      expect(mocks.gerarEmbeddingsIA).not.toHaveBeenCalled();
    },
  );

  it('tenant sem documento ativo: uma consulta barata, depois nenhuma (cache), nunca provedor', async () => {
    mocks.temTrechosAtivos.mockResolvedValue(false);

    const primeira = await buscarConhecimento(TENANT, PERGUNTA);
    const segunda = await buscarConhecimento(TENANT, 'E o prazo de entrega?');

    expect(primeira).toMatchObject({ modo: 'pulada', motivo: 'sem_documentos' });
    expect(primeira.medicao.consultasAoBanco).toBe(1);
    expect(segunda.medicao.consultasAoBanco).toBe(0);
    expect(mocks.temTrechosAtivos).toHaveBeenCalledTimes(1);
    expect(mocks.buscarCandidatos).not.toHaveBeenCalled();
    expect(mocks.gerarEmbeddingsIA).not.toHaveBeenCalled();
  });

  it('invalidar o tenant faz a próxima rodada olhar de novo (documento novo entra já)', async () => {
    mocks.temTrechosAtivos.mockResolvedValueOnce(false).mockResolvedValueOnce(true);

    await buscarConhecimento(TENANT, PERGUNTA);
    await invalidarConhecimentoDoTenant(TENANT);

    const depois = await buscarConhecimento(TENANT, PERGUNTA);

    expect(depois.modo).toBe('hibrida');
    expect(mocks.temTrechosAtivos).toHaveBeenCalledTimes(DUAS);
  });

  it('o cache é por tenant: o "sem documento" de um não vale para o outro', async () => {
    mocks.temTrechosAtivos.mockImplementation(async (tenantId) => tenantId === OUTRO);

    expect((await buscarConhecimento(TENANT, PERGUNTA)).modo).toBe('pulada');
    expect((await buscarConhecimento(OUTRO, PERGUNTA)).modo).toBe('hibrida');
  });
});

describe('híbrida e cache do vetor da pergunta', () => {
  it('vetor + texto, top-k com ids, pontuação e posição em cada ranking', async () => {
    const resultado = await buscarConhecimento(TENANT, PERGUNTA);

    expect(resultado).toMatchObject({ modo: 'hibrida', motivo: null });

    expect(resultado.trechos).toEqual([
      expect.objectContaining({
        fonteId: 'doc-a',
        documentoId: 'doc-a',
        trechoId: 'a',
        posicaoNoVetor: 1,
        posicaoNoTexto: 1,
        similaridade: SIMILARIDADE,
        pareceTabelaDePreco: false,
      }),
    ]);

    expect(mocks.gerarEmbeddingsIA).toHaveBeenCalledWith(
      { tenantId: TENANT, textos: ['qual o prazo de garantia'] },
      expect.anything(),
    );

    expect(mocks.buscarCandidatos).toHaveBeenCalledWith(
      TENANT,
      expect.objectContaining({ vetor: VETOR, consulta: 'qual | prazo | garantia' }),
    );
  });

  it('a mesma pergunta (mesmo texto normalizado) não paga o embedding de novo', async () => {
    await buscarConhecimento(TENANT, PERGUNTA);

    const segunda = await buscarConhecimento(TENANT, 'qual o PRAZO de garantia!!');

    expect(segunda.medicao).toMatchObject({ chamadasAoProvedor: 0, vetorDoCache: true });
    expect(mocks.gerarEmbeddingsIA).toHaveBeenCalledTimes(1);
  });
});

describe('degradação elegante: só texto, nunca quebra', () => {
  it('sem chave (OPENAI_API_KEY ausente): só texto, com aviso, e não tenta de novo na próxima', async () => {
    mocks.gerarEmbeddingsIA.mockRejectedValue(
      new AppError({
        statusCode: HTTP_STATUS.SERVICE_UNAVAILABLE,
        code: ERROR_CODES.EXTERNAL_SERVICE_UNAVAILABLE,
        message: 'não configurado',
      }),
    );

    const primeira = await buscarConhecimento(TENANT, PERGUNTA);
    const segunda = await buscarConhecimento(TENANT, 'E a troca de produto?');

    expect(primeira).toMatchObject({ modo: 'texto', motivo: 'embeddings_nao_configurados' });
    expect(primeira.trechos).toHaveLength(1);

    expect(mocks.buscarCandidatos).toHaveBeenCalledWith(
      TENANT,
      expect.objectContaining({ vetor: null }),
    );

    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('busca só por texto'));
    expect(segunda).toMatchObject({ modo: 'texto', motivo: 'embeddings_nao_configurados' });
    expect(segunda.medicao.chamadasAoProvedor).toBe(0);
    expect(mocks.gerarEmbeddingsIA).toHaveBeenCalledTimes(1);
  });

  it('provedor fora: só texto (falha_nos_embeddings)', async () => {
    mocks.gerarEmbeddingsIA.mockRejectedValue(
      Object.assign(new Error('rede'), { name: 'ErroDaIA' }),
    );

    expect(await buscarConhecimento(TENANT, PERGUNTA)).toMatchObject({
      modo: 'texto',
      motivo: 'falha_nos_embeddings',
    });
  });

  it('IA barrada pelo teto: só texto (ia_bloqueada)', async () => {
    mocks.gerarEmbeddingsIA.mockResolvedValue({ semIA: true, motivo: 'teto_mensal' });

    expect(await buscarConhecimento(TENANT, PERGUNTA)).toMatchObject({
      modo: 'texto',
      motivo: 'ia_bloqueada',
    });
  });

  it('tenant inválido lança na busca; na rodada vira "sem base", nunca erro', async () => {
    await expect(buscarConhecimento('nao-e-uuid', PERGUNTA)).rejects.toThrow();

    await expect(
      conhecimentoDaRodada({ tenantId: 'nao-e-uuid', texto: PERGUNTA }),
    ).resolves.toEqual({ bloco: null, fontes: null });
  });

  it('banco fora na rodada: sem bloco e sem fonte, com aviso', async () => {
    mocks.temTrechosAtivos.mockRejectedValue(new Error('banco fora'));

    expect(await conhecimentoDaRodada({ tenantId: TENANT, texto: PERGUNTA })).toEqual({
      bloco: null,
      fontes: null,
    });

    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('busca falhou'));
  });
});

describe('na rodada: bloco para o prompt e fontes para a auditoria', () => {
  it('a auditoria guarda ids e pontuação, nunca o texto do trecho', async () => {
    const { bloco, fontes } = await conhecimentoDaRodada({ tenantId: TENANT, texto: PERGUNTA });

    expect(bloco).toContain('<trecho fonte="doc-a#a"');
    expect(fontes).toMatchObject({ modo: 'hibrida', motivo: null });

    expect(fontes?.trechos).toEqual([
      expect.objectContaining({ documentoId: 'doc-a', trechoId: 'a' }),
    ]);

    expect(JSON.stringify(fontes)).not.toContain('Garantia de 12 meses');
  });

  it('busca rodou e não achou nada: sem bloco, mas a fonte registra a tentativa (S2-C06)', async () => {
    mocks.buscarCandidatos.mockResolvedValue({ porVetor: [], porTexto: [] });

    const { bloco, fontes } = await conhecimentoDaRodada({ tenantId: TENANT, texto: PERGUNTA });

    expect(bloco).toBeNull();
    expect(fontes).toEqual({ modo: 'hibrida', motivo: null, tokens: 0, trechos: [] });
  });
});
