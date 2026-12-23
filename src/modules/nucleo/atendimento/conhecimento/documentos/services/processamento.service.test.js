import { Buffer } from 'node:buffer';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AppError } from '#core/errors/app-error.js';
import { ErroDaIA } from '#modules/nucleo/atendimento/adapters/ia-openai-compat.provider.js';
import { gerarEmbeddingsIA } from '#modules/nucleo/atendimento/services/ia.service.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import { ErroDeLeitura, lerOriginal } from '../adapters/arquivo-do-documento.adapter.js';
import {
  buscarDocumento,
  gravarTrechos,
  marcarErro,
  marcarProcessando,
} from '../adapters/documentos.repository.js';
import { EMBEDDINGS, ISOLAMENTO_DO_PDF, MOTIVOS_DE_ERRO } from '../constants.js';
import { pdfBomba, pdfDeTeste } from '../testing/amostras.js';
import { criarProvedorDeEmbeddingsFalso } from '../testing/embeddings-falso.js';
import { filhos, medindo } from '../testing/memoria.js';
import { processarDocumento } from './processamento.service.js';

const CENTO_E_OITENTA = 180;
const DOIS = 2;
const TRES = 3;
const MB_DA_BOMBA = 900;
const FOLGA_DO_WORKER_MB = 200;
const PRAZO_DO_TESTE_MS = 120_000;

vi.mock('#modules/nucleo/atendimento/services/ia.service.js', () => ({
  gerarEmbeddingsIA: vi.fn(),
}));

vi.mock('../adapters/arquivo-do-documento.adapter.js', async (importOriginal) => ({
  ...(await importOriginal()),
  lerOriginal: vi.fn(),
}));

vi.mock('../adapters/documentos.repository.js', () => ({
  buscarDocumento: vi.fn(),
  gravarTrechos: vi.fn(),
  marcarErro: vi.fn(),
  marcarProcessando: vi.fn(),
}));

const TENANT = '00000000-0000-4000-8000-000000000001';
const DOCUMENTO = '00000000-0000-4000-8000-0000000000d1';
const ARQUIVO = '00000000-0000-4000-8000-0000000000a1';
const JOB = { tenantId: TENANT, documentoId: DOCUMENTO, versao: DOIS };
const SEGREDO = 'texto-secreto-do-documento';
const DOIS_LOTES = EMBEDDINGS.LOTE + 1;
const PARAGRAFO = `${SEGREDO} ${'palavra '.repeat(CENTO_E_OITENTA)}`;
const dormir = vi.fn(async () => {});

const documento = (dados = {}) => ({
  id: DOCUMENTO,
  tipo: 'txt',
  versao: DOIS,
  estado: 'enviado',
  arquivoId: ARQUIVO,
  ...dados,
});

/** Tudo que foi logado. */
const logado = () =>
  [console.info, console.warn, console.error]
    .flatMap((funcao) => vi.mocked(funcao).mock.calls)
    .flat()
    .map(String)
    .join('\n');

let provedor;

beforeEach(() => {
  vi.clearAllMocks();
  provedor = criarProvedorDeEmbeddingsFalso();
  vi.mocked(buscarDocumento).mockResolvedValue(documento());
  vi.mocked(marcarProcessando).mockResolvedValue(true);
  vi.mocked(marcarErro).mockResolvedValue(true);
  vi.mocked(gravarTrechos).mockResolvedValue(true);
  vi.mocked(lerOriginal).mockResolvedValue(Buffer.from(`${SEGREDO}\n\nOutro parágrafo.`));

  vi.mocked(gerarEmbeddingsIA).mockImplementation(async ({ textos }) => {
    const resposta = await provedor.gerarEmbeddings({ textos });

    return { semIA: false, modelo: 'text-embedding-3-small', custoCentavos: 0, ...resposta };
  });

  for (const metodo of ['info', 'warn', 'error']) {
    vi.spyOn(console, metodo).mockImplementation(() => {});
  }
});

describe('PDF, em processo à parte', () => {
  beforeEach(() => {
    vi.mocked(buscarDocumento).mockResolvedValue(documento({ tipo: 'pdf' }));
  });

  it('guarda os trechos com o número da página', async () => {
    vi.mocked(lerOriginal).mockResolvedValue(pdfDeTeste(['Tabela de precos', '', 'Prazo']));

    await expect(processarDocumento(JOB, { dormir })).resolves.toMatchObject({
      resultado: 'pronto',
    });

    const [, , gravacao] = vi.mocked(gravarTrechos).mock.calls[0];

    expect(gravacao.paginas).toBe(TRES);
    expect(gravacao.trechos[0].texto).toContain('Tabela de precos');
  });

  it.runIf(process.platform === 'linux')(
    'PDF-bomba: erro muito_grande sem encher a memória do worker',
    async () => {
      vi.mocked(lerOriginal).mockResolvedValue(pdfBomba(MB_DA_BOMBA));

      const { extracao, daquiMb, doFilhoMb } = await medindo(() =>
        processarDocumento(JOB, { dormir }),
      );

      expect(daquiMb).toBeLessThan(FOLGA_DO_WORKER_MB);
      expect(doFilhoMb).toBeGreaterThan(0);
      expect(doFilhoMb).toBeLessThan(ISOLAMENTO_DO_PDF.MEMORIA_MB);
      expect(filhos()).toEqual([]);

      expect(extracao).toEqual({ resultado: 'erro', motivo: MOTIVOS_DE_ERRO.MUITO_GRANDE });

      expect(marcarErro).toHaveBeenCalledWith(
        TENANT,
        DOCUMENTO,
        DOIS,
        MOTIVOS_DE_ERRO.MUITO_GRANDE,
      );
    },
    PRAZO_DO_TESTE_MS,
  );
});

describe('processarDocumento', () => {
  it('extrai, divide, gera vetores de 1.536 e troca os trechos da versão', async () => {
    const relatorio = await processarDocumento(JOB, { dormir });

    expect(relatorio).toMatchObject({ resultado: 'pronto', trechos: 1 });
    expect(marcarProcessando).toHaveBeenCalledWith(TENANT, DOCUMENTO, DOIS);

    const [, , gravacao] = vi.mocked(gravarTrechos).mock.calls[0];

    expect(gravacao.versao).toBe(DOIS);
    expect(gravacao.trechos[0].embedding).toHaveLength(EMBEDDINGS.DIMENSOES);
    expect(gravacao.totalTokens).toBeGreaterThan(0);
    expect(logado()).not.toContain(SEGREDO);
  });

  it('gera os embeddings em lotes de 64', async () => {
    const texto = Array.from({ length: DOIS_LOTES }, (_, indice) => `${indice} ${PARAGRAFO}`).join(
      '\n\n',
    );

    vi.mocked(lerOriginal).mockResolvedValue(Buffer.from(texto));

    const relatorio = await processarDocumento(JOB, { dormir });

    expect(relatorio).toMatchObject({ resultado: 'pronto', trechos: DOIS_LOTES });
    expect(provedor.chamadas).toEqual([EMBEDDINGS.LOTE, 1]);
  });

  it('falha transitória do provedor: tenta de novo no lote com espera crescente', async () => {
    provedor.falharCom(new ErroDaIA('http_429', true), DOIS);

    const relatorio = await processarDocumento(JOB, { dormir });

    expect(relatorio.resultado).toBe('pronto');

    expect(dormir.mock.calls.map(([ms]) => ms)).toEqual([
      EMBEDDINGS.ESPERA_INICIAL_MS,
      EMBEDDINGS.ESPERA_INICIAL_MS * EMBEDDINGS.FATOR_DA_ESPERA,
    ]);
  });

  it('transitória que persiste: relança para o BullMQ repetir (sem marcar erro)', async () => {
    provedor.falharCom(new ErroDaIA('http_503', true));

    await expect(processarDocumento(JOB, { dormir })).rejects.toMatchObject({ codigo: 'http_503' });
    expect(marcarErro).not.toHaveBeenCalled();
    expect(gravarTrechos).not.toHaveBeenCalled();
  });

  it('transitória na última tentativa: erro falha_na_ia, sem lançar', async () => {
    provedor.falharCom(new ErroDaIA('http_503', true));

    await expect(processarDocumento(JOB, { dormir, tentativaFinal: true })).resolves.toEqual({
      resultado: 'erro',
      motivo: MOTIVOS_DE_ERRO.FALHA_NA_IA,
    });

    expect(marcarErro).toHaveBeenCalledWith(TENANT, DOCUMENTO, DOIS, MOTIVOS_DE_ERRO.FALHA_NA_IA);
  });

  it.each([
    [
      'arquivo corrompido',
      () => vi.mocked(lerOriginal).mockResolvedValue(Buffer.from('a\u0000b')),
      MOTIVOS_DE_ERRO.ARQUIVO_CORROMPIDO,
    ],
    [
      'sem texto',
      () => vi.mocked(lerOriginal).mockResolvedValue(Buffer.from('   ')),
      MOTIVOS_DE_ERRO.SEM_TEXTO,
    ],
    [
      'original sumiu do C5',
      () =>
        vi.mocked(lerOriginal).mockRejectedValue(new ErroDeLeitura('arquivo_indisponivel', false)),
      MOTIVOS_DE_ERRO.ARQUIVO_INDISPONIVEL,
    ],
    [
      'IA barrada pelo teto',
      () => vi.mocked(gerarEmbeddingsIA).mockResolvedValue({ semIA: true, motivo: 'teto_mensal' }),
      MOTIVOS_DE_ERRO.IA_BLOQUEADA,
    ],
    [
      'IA sem configuração (503 do ponto único)',
      () =>
        vi.mocked(gerarEmbeddingsIA).mockRejectedValue(
          new AppError({
            statusCode: HTTP_STATUS.SERVICE_UNAVAILABLE,
            code: ERROR_CODES.EXTERNAL_SERVICE_UNAVAILABLE,
            message: 'sem configuração',
          }),
        ),
      MOTIVOS_DE_ERRO.IA_NAO_CONFIGURADA,
    ],
    [
      'provedor recusa (4xx)',
      () => provedor.falharCom(new ErroDaIA('http_401', false)),
      MOTIVOS_DE_ERRO.FALHA_NA_IA,
    ],
  ])('%s: erro definitivo, sem lançar nem repetir', async (_caso, preparar, motivo) => {
    preparar();

    await expect(processarDocumento(JOB, { dormir })).resolves.toEqual({
      resultado: 'erro',
      motivo,
    });

    expect(marcarErro).toHaveBeenCalledWith(TENANT, DOCUMENTO, DOIS, motivo);
    expect(gravarTrechos).not.toHaveBeenCalled();
    expect(dormir).not.toHaveBeenCalled();
  });

  it('versão antiga (reprocessado depois) ou documento apagado: obsoleto, sem tocar em nada', async () => {
    vi.mocked(buscarDocumento).mockResolvedValueOnce(documento({ versao: TRES }));
    await expect(processarDocumento(JOB, { dormir })).resolves.toEqual({ resultado: 'obsoleto' });

    vi.mocked(buscarDocumento).mockResolvedValueOnce(null);
    await expect(processarDocumento(JOB, { dormir })).resolves.toEqual({ resultado: 'obsoleto' });

    expect(lerOriginal).not.toHaveBeenCalled();
    expect(marcarErro).not.toHaveBeenCalled();
  });

  it('já pronto nesta versão (job repetido): não refaz nem cobra', async () => {
    vi.mocked(buscarDocumento).mockResolvedValue(documento({ estado: 'pronto' }));

    await expect(processarDocumento(JOB, { dormir })).resolves.toEqual({
      resultado: 'ja_processado',
    });

    expect(gerarEmbeddingsIA).not.toHaveBeenCalled();
  });

  it('reprocessado durante o job: a gravação recusa e o resultado é obsoleto', async () => {
    vi.mocked(gravarTrechos).mockResolvedValue(false);

    await expect(processarDocumento(JOB, { dormir })).resolves.toEqual({ resultado: 'obsoleto' });
  });

  it('erro inesperado na última tentativa: falha_interna', async () => {
    vi.mocked(gravarTrechos).mockRejectedValue(new Error('banco caiu'));

    await expect(processarDocumento(JOB, { dormir })).rejects.toThrow('banco caiu');

    await expect(processarDocumento(JOB, { dormir, tentativaFinal: true })).resolves.toEqual({
      resultado: 'erro',
      motivo: MOTIVOS_DE_ERRO.FALHA_INTERNA,
    });
  });
});
