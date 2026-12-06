import { beforeEach, describe, expect, it, vi } from 'vitest';

import { HTTP_STATUS } from '#shared/constants/index.js';

import { buscarTeto, inserirUso } from '../adapters/uso-ia.repository.js';
import { PRECOS_IA } from '../constants.js';
import { registrarUsoIA } from './uso-ia.service.js';

vi.mock('../adapters/uso-ia.repository.js', () => ({
  buscarFusoDoTenant: vi.fn(),
  buscarTeto: vi.fn(),
  gravarTeto: vi.fn(),
  inserirUso: vi.fn(),
  liberarAviso: vi.fn(),
  listarUsoDasEmpresas: vi.fn(),
  reservarAviso: vi.fn(),
  somarDoMes: vi.fn(),
  usoDoMesPorModelo: vi.fn(),
}));

const TENANT = '00000000-0000-4000-8000-000000000001';
const DUAS = 2;
const ENTRADA = 1_000;
const SAIDA = 500;
const CACHE = 400;
const CUSTO = 0.27;
const MEIO_MINUTO = 0.5;
const CUSTO_DE_MEIO_MINUTO = 1.8;
const CINCO_CASAS = 0.00001;
const QUATRO_CASAS = 1.2345;
const TENANT_INVALIDO = 'x';

/** O formato da Sprint 0, sem `unidade` nem `quantidade`. */
const CHAMADA_DA_SPRINT_0 = {
  tenantId: TENANT,
  modulo: 'atendimento',
  conversaId: null,
  modelo: 'gpt-4o-mini',
  tokensEntrada: ENTRADA,
  tokensSaida: SAIDA,
  tokensCache: CACHE,
  custoEstimadoCentavos: CUSTO,
};

const MINUTOS = {
  tenantId: TENANT,
  modelo: 'whisper-1',
  unidade: 'minutos',
  quantidade: MEIO_MINUTO,
  custoEstimadoCentavos: CUSTO_DE_MEIO_MINUTO,
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(inserirUso).mockResolvedValue('linha');
  // Sem teto: o aviso sai sem consultar mais nada.
  vi.mocked(buscarTeto).mockResolvedValue(null);
});

/** @param {unknown} promessa */
const rejeitaCom400 = (promessa) =>
  expect(promessa).rejects.toMatchObject({ statusCode: HTTP_STATUS.BAD_REQUEST });

describe('registrarUsoIA: compatibilidade com o formato da Sprint 0', () => {
  it('sem unidade vale tokens e a quantidade é derivada (entrada + saída)', async () => {
    await expect(registrarUsoIA(CHAMADA_DA_SPRINT_0)).resolves.toEqual({ id: 'linha' });

    expect(inserirUso).toHaveBeenCalledTimes(1);

    expect(inserirUso).toHaveBeenCalledWith(
      TENANT,
      expect.objectContaining({
        unidade: 'tokens',
        quantidade: ENTRADA + SAIDA,
        tokensEntrada: ENTRADA,
        tokensSaida: SAIDA,
        tokensCache: CACHE,
        custoCentavos: CUSTO,
        versaoPrecos: PRECOS_IA.VERSAO,
      }),
    );
  });

  it('tokens explícito e quantidade igual à derivada: aceita', async () => {
    await registrarUsoIA({
      ...CHAMADA_DA_SPRINT_0,
      unidade: 'tokens',
      quantidade: ENTRADA + SAIDA,
    });

    expect(inserirUso).toHaveBeenCalledTimes(1);
  });

  it('modelo fora da tabela continua gravando em tokens (só se confere a unidade quando ele está lá)', async () => {
    await registrarUsoIA({ ...CHAMADA_DA_SPRINT_0, modelo: 'modelo-novo' });

    expect(inserirUso).toHaveBeenCalledTimes(1);
  });

  it('tokens com quantidade diferente da soma: 400 e nada gravado', async () => {
    await rejeitaCom400(registrarUsoIA({ ...CHAMADA_DA_SPRINT_0, quantidade: 1 }));
    expect(inserirUso).not.toHaveBeenCalled();
  });

  it('validações antigas seguem valendo (tenant, tokens negativos, custo)', async () => {
    await rejeitaCom400(registrarUsoIA({ ...CHAMADA_DA_SPRINT_0, tenantId: TENANT_INVALIDO }));
    await rejeitaCom400(registrarUsoIA({ ...CHAMADA_DA_SPRINT_0, tokensSaida: -1 }));
    await rejeitaCom400(registrarUsoIA({ ...CHAMADA_DA_SPRINT_0, custoEstimadoCentavos: -1 }));
    expect(inserirUso).not.toHaveBeenCalled();
  });
});

describe('registrarUsoIA: minutos', () => {
  it('grava a quantidade em minutos, sem tokens', async () => {
    await registrarUsoIA(MINUTOS);

    expect(inserirUso).toHaveBeenCalledWith(
      TENANT,
      expect.objectContaining({
        modelo: 'whisper-1',
        unidade: 'minutos',
        quantidade: MEIO_MINUTO,
        tokensEntrada: 0,
        tokensSaida: 0,
        tokensCache: 0,
        custoCentavos: CUSTO_DE_MEIO_MINUTO,
      }),
    );
  });

  it('aceita até 4 casas e a Groq a custo 0', async () => {
    await registrarUsoIA({ ...MINUTOS, quantidade: QUATRO_CASAS });

    await registrarUsoIA({
      ...MINUTOS,
      modelo: 'whisper-large-v3-turbo',
      custoEstimadoCentavos: 0,
    });

    expect(inserirUso).toHaveBeenCalledTimes(DUAS);
  });

  it.each([
    ['quantidade ausente', { quantidade: undefined }, 'quantidade'],
    ['quantidade 0', { quantidade: 0 }, 'quantidade'],
    ['quantidade negativa', { quantidade: -1 }, 'quantidade'],
    ['quantidade NaN', { quantidade: Number.NaN }, 'quantidade'],
    ['quantidade em texto', { quantidade: '1' }, 'quantidade'],
    ['mais de 4 casas', { quantidade: CINCO_CASAS }, 'quantidade'],
    ['tokensEntrada com valor', { tokensEntrada: 1 }, 'tokensEntrada'],
    ['tokensSaida com valor', { tokensSaida: 1 }, 'tokensSaida'],
    ['tokensCache com valor', { tokensCache: 1 }, 'tokensCache'],
    ['modelo de tokens em minutos', { modelo: 'gpt-4o-mini' }, 'unidade'],
    ['unidade desconhecida', { unidade: 'horas' }, 'unidade'],
  ])('%s: 400 no campo certo e nada gravado', async (_nome, troca, campo) => {
    await expect(registrarUsoIA({ ...MINUTOS, ...troca })).rejects.toMatchObject({
      statusCode: HTTP_STATUS.BAD_REQUEST,
      fields: { [campo]: expect.any(Array) },
    });

    expect(inserirUso).not.toHaveBeenCalled();
  });

  it('modelo de minutos com unidade tokens: 400 (unidade diferente da do modelo)', async () => {
    await rejeitaCom400(
      registrarUsoIA({
        ...CHAMADA_DA_SPRINT_0,
        modelo: 'whisper-1',
      }),
    );

    expect(inserirUso).not.toHaveBeenCalled();
  });
});
