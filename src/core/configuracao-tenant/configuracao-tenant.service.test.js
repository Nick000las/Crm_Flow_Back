import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { encerrarCache } from '#core/cache/cache.js';
import { registrarModulos } from '#core/registry/modules.js';
import { listarModulosAtivos, moduloAtivo } from '#core/tenant/module-access.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import {
  buscarAtualNaTransacao,
  buscarConfiguracaoAtual,
  buscarVersao,
  comTransacaoDaConfiguracao,
  gravarVersao,
  listarVersoes,
  travarChave,
} from './configuracao-tenant.repository.js';
import {
  lerConfiguracao,
  listarHistorico,
  obterConfiguracao,
  obterConfiguracaoDaEmpresa,
  restaurarVersao,
  restaurarVersaoDaEmpresa,
  salvarConfiguracao,
  salvarConfiguracaoDaEmpresa,
} from './configuracao-tenant.service.js';

vi.mock('./configuracao-tenant.repository.js', () => ({
  buscarAtualNaTransacao: vi.fn(),
  buscarConfiguracaoAtual: vi.fn(),
  buscarVersao: vi.fn(),
  comTransacaoDaConfiguracao: vi.fn(),
  gravarVersao: vi.fn(),
  listarVersoes: vi.fn(),
  travarChave: vi.fn(),
}));

vi.mock('#core/tenant/module-access.js', () => ({
  listarModulosAtivos: vi.fn(),
  moduloAtivo: vi.fn(),
}));

const TENANT = '00000000-0000-0000-0000-000000000001';
const OUTRO_TENANT = '00000000-0000-0000-0000-000000000009';
const DONO = '00000000-0000-0000-0000-000000000002';
const TX = { tx: true };
const AGORA = new Date('2026-12-10T12:00:00.000Z');
const LIMITE_GENERICO = 5;
const LIMITE_CLINICA = 8;
const LIMITE_SALVO = 7;
const VERSAO_ANTIGA = 2;
const VERSAO_EM_VIGOR = 3;
const NOVA_VERSAO = 4;
const MULTIPLICADOR = 10;
const DUAS = 2;
const VERSAO_FUTURA = 9;
const ESQUEMA_V2 = 2;

const CHAVE_LIMITE = 'teste.limite';
const CHAVE_V2 = 'teste.nomes';

/** Módulo de teste: uma chave simples e uma na versão 2 do esquema. */
const MODULO_TESTE = {
  key: 'teste',
  name: 'Teste',
  registerRoutes() {},
  configuracoes: [
    {
      id: CHAVE_LIMITE,
      descricao: 'Limite de teste',
      esquema: z.number().int().min(1, 'Use ao menos 1'),
      versaoEsquema: 1,
      padroes: { generico: LIMITE_GENERICO, clinica: LIMITE_CLINICA },
    },
    {
      id: CHAVE_V2,
      descricao: 'Lista de nomes (v1 era texto separado por vírgula)',
      esquema: z.array(z.string()).min(1),
      versaoEsquema: ESQUEMA_V2,
      padroes: { generico: ['a'] },
      migrar: (valor) => String(valor).split(','),
    },
  ],
};

const DONO_ATOR = { tenantId: TENANT, usuarioId: DONO, papel: 'DONO', origem: 'usuario' };

/** @param {Partial<{ versao: number, versaoEsquema: number, valor: unknown }>} dados */
const linha = (dados = {}) => ({
  versao: VERSAO_EM_VIGOR,
  versaoEsquema: 1,
  valor: LIMITE_SALVO,
  atualizadoPor: DONO,
  atualizadoEm: AGORA,
  ...dados,
});

beforeEach(async () => {
  vi.clearAllMocks();
  await encerrarCache();
  registrarModulos([MODULO_TESTE]);
  vi.mocked(listarModulosAtivos).mockResolvedValue(['teste']);
  vi.mocked(moduloAtivo).mockResolvedValue(true);
  vi.mocked(comTransacaoDaConfiguracao).mockImplementation((_tenant, casoDeUso) => casoDeUso(TX));
  vi.mocked(buscarAtualNaTransacao).mockResolvedValue(null);

  vi.mocked(gravarVersao).mockImplementation(async (_tx, versao) => ({
    versao: versao.versao,
    versaoEsquema: versao.versaoEsquema,
    valor: versao.valor,
    atualizadoPor: versao.usuarioId,
    atualizadoEm: AGORA,
  }));
});

afterEach(() => encerrarCache());

describe('leitura', () => {
  it('sem nada gravado, devolve o padrão genérico (cópia) com versão 0', async () => {
    vi.mocked(buscarConfiguracaoAtual).mockResolvedValue(null);

    await expect(obterConfiguracao(TENANT, CHAVE_LIMITE)).resolves.toEqual({
      chave: CHAVE_LIMITE,
      valor: LIMITE_GENERICO,
      fonte: 'padrao',
      segmento: 'generico',
      versao: 0,
      versaoEsquema: 1,
      atualizadoEm: null,
      atualizadoPor: null,
    });

    const lista = await lerConfiguracao(TENANT, CHAVE_V2);

    lista.push('mexido');

    await expect(lerConfiguracao(TENANT, CHAVE_V2)).resolves.toEqual(['a']);
  });

  it('usa o padrão do segmento pelo módulo vertical contratado', async () => {
    vi.mocked(buscarConfiguracaoAtual).mockResolvedValue(null);
    vi.mocked(listarModulosAtivos).mockResolvedValue(['crm', 'estetica_capilar']);

    const configuracao = await obterConfiguracao(TENANT, CHAVE_LIMITE);

    expect(configuracao).toMatchObject({ valor: LIMITE_CLINICA, segmento: 'clinica' });
  });

  it('segmento sem padrão próprio cai no genérico', async () => {
    vi.mocked(buscarConfiguracaoAtual).mockResolvedValue(null);
    vi.mocked(listarModulosAtivos).mockResolvedValue(['tatuagem']);

    const configuracao = await obterConfiguracao(TENANT, CHAVE_LIMITE);

    expect(configuracao).toMatchObject({ valor: LIMITE_GENERICO, segmento: 'tatuagem' });
  });

  it('devolve o valor gravado pelo tenant', async () => {
    vi.mocked(buscarConfiguracaoAtual).mockResolvedValue(linha());

    await expect(obterConfiguracao(TENANT, CHAVE_LIMITE)).resolves.toMatchObject({
      valor: LIMITE_SALVO,
      fonte: 'tenant',
      versao: VERSAO_EM_VIGOR,
      atualizadoEm: AGORA.toISOString(),
      atualizadoPor: DONO,
    });
  });

  it('migra na leitura o valor gravado numa versão antiga do esquema', async () => {
    vi.mocked(buscarConfiguracaoAtual).mockResolvedValue(linha({ versaoEsquema: 1, valor: 'x,y' }));

    await expect(lerConfiguracao(TENANT, CHAVE_V2)).resolves.toEqual(['x', 'y']);
  });

  it('valor gravado que não vale mais cai no padrão, sem quebrar', async () => {
    vi.mocked(buscarConfiguracaoAtual).mockResolvedValue(linha({ valor: 'texto' }));

    await expect(obterConfiguracao(TENANT, CHAVE_LIMITE)).resolves.toMatchObject({
      valor: LIMITE_GENERICO,
      fonte: 'padrao',
      versao: VERSAO_EM_VIGOR,
    });
  });

  it('valor gravado por um esquema mais novo que o código cai no padrão', async () => {
    vi.mocked(buscarConfiguracaoAtual).mockResolvedValue(linha({ versaoEsquema: VERSAO_FUTURA }));

    await expect(lerConfiguracao(TENANT, CHAVE_LIMITE)).resolves.toBe(LIMITE_GENERICO);
  });

  it('chave desconhecida → 404 que ensina', async () => {
    await expect(obterConfiguracao(TENANT, 'teste.nao_existe')).rejects.toMatchObject({
      statusCode: HTTP_STATUS.NOT_FOUND,
      code: ERROR_CODES.RESOURCE_NOT_FOUND,
      message: expect.stringContaining('Confira'),
    });
  });
});

describe('cache', () => {
  it('a segunda leitura vem do cache; a gravação invalida', async () => {
    vi.mocked(buscarConfiguracaoAtual).mockResolvedValue(linha());

    await lerConfiguracao(TENANT, CHAVE_LIMITE);
    await lerConfiguracao(TENANT, CHAVE_LIMITE);

    expect(buscarConfiguracaoAtual).toHaveBeenCalledTimes(1);

    await salvarConfiguracao(TENANT, CHAVE_LIMITE, LIMITE_CLINICA, DONO_ATOR);
    vi.mocked(buscarConfiguracaoAtual).mockResolvedValue(linha({ valor: LIMITE_CLINICA }));

    await expect(lerConfiguracao(TENANT, CHAVE_LIMITE)).resolves.toBe(LIMITE_CLINICA);
    expect(buscarConfiguracaoAtual).toHaveBeenCalledTimes(DUAS);
  });

  it('o cache é por tenant', async () => {
    vi.mocked(buscarConfiguracaoAtual).mockResolvedValue(null);

    await lerConfiguracao(TENANT, CHAVE_LIMITE);
    await lerConfiguracao(OUTRO_TENANT, CHAVE_LIMITE);

    expect(buscarConfiguracaoAtual).toHaveBeenCalledTimes(DUAS);

    expect(buscarConfiguracaoAtual).toHaveBeenCalledWith({
      tenantId: OUTRO_TENANT,
      chave: CHAVE_LIMITE,
    });
  });
});

describe('gravação e versionamento', () => {
  it('primeira gravação é a versão 1, com o autor, sob a trava da chave', async () => {
    const salva = await salvarConfiguracao(TENANT, CHAVE_LIMITE, LIMITE_SALVO, DONO_ATOR);

    expect(travarChave).toHaveBeenCalledWith(TX, { tenantId: TENANT, chave: CHAVE_LIMITE });

    expect(gravarVersao).toHaveBeenCalledWith(TX, {
      tenantId: TENANT,
      chave: CHAVE_LIMITE,
      versao: 1,
      versaoEsquema: 1,
      valor: LIMITE_SALVO,
      usuarioId: DONO,
      origem: 'edicao',
      restauradaDe: null,
    });

    expect(salva).toMatchObject({ valor: LIMITE_SALVO, fonte: 'tenant', versao: 1 });
  });

  it('a próxima versão segue a que está em vigor', async () => {
    vi.mocked(buscarAtualNaTransacao).mockResolvedValue(linha());

    const salva = await salvarConfiguracao(TENANT, CHAVE_LIMITE, LIMITE_CLINICA, DONO_ATOR);

    expect(salva.versao).toBe(NOVA_VERSAO);
  });

  it('valor fora do esquema → 400 com o campo do valor, nada gravado', async () => {
    const erro = await salvarConfiguracao(TENANT, CHAVE_LIMITE, 0, DONO_ATOR).catch((e) => e);

    expect(erro).toMatchObject({
      statusCode: HTTP_STATUS.BAD_REQUEST,
      code: ERROR_CODES.VALIDATION_ERROR,
      fields: { valor: ['Use ao menos 1'] },
    });

    expect(comTransacaoDaConfiguracao).not.toHaveBeenCalled();
  });

  it('erros dentro de listas apontam o caminho do campo', async () => {
    const erro = await salvarConfiguracao(TENANT, CHAVE_V2, ['ok', 1], DONO_ATOR).catch((e) => e);

    expect(Object.keys(erro.fields)).toEqual(['valor.1']);
  });

  it('versaoAtual diferente da em vigor → 409, nada gravado', async () => {
    vi.mocked(buscarAtualNaTransacao).mockResolvedValue(linha());

    const erro = await salvarConfiguracao(TENANT, CHAVE_LIMITE, LIMITE_SALVO, DONO_ATOR, {
      versaoAtual: VERSAO_ANTIGA,
    }).catch((e) => e);

    expect(erro).toMatchObject({
      statusCode: HTTP_STATUS.CONFLICT,
      code: ERROR_CODES.RESOURCE_CONFLICT,
      details: { versaoAtual: VERSAO_EM_VIGOR },
    });

    expect(gravarVersao).not.toHaveBeenCalled();
  });

  it('versaoAtual igual à em vigor grava', async () => {
    vi.mocked(buscarAtualNaTransacao).mockResolvedValue(linha());

    await expect(
      salvarConfiguracao(TENANT, CHAVE_LIMITE, LIMITE_SALVO, DONO_ATOR, {
        versaoAtual: VERSAO_EM_VIGOR,
      }),
    ).resolves.toMatchObject({ versao: NOVA_VERSAO });
  });

  it.each([
    ['OPERADOR', { ...DONO_ATOR, papel: 'OPERADOR' }],
    ['MASTER', { ...DONO_ATOR, papel: 'MASTER' }],
    ['BOT', { ...DONO_ATOR, papel: 'BOT', origem: 'bot' }],
  ])('%s não grava (403)', async (_papel, ator) => {
    await expect(
      salvarConfiguracao(TENANT, CHAVE_LIMITE, LIMITE_SALVO, ator),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.FORBIDDEN, code: ERROR_CODES.FORBIDDEN });

    expect(comTransacaoDaConfiguracao).not.toHaveBeenCalled();
  });

  it('ator de outro tenant não grava (403)', async () => {
    await expect(
      salvarConfiguracao(OUTRO_TENANT, CHAVE_LIMITE, LIMITE_SALVO, DONO_ATOR),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.FORBIDDEN });
  });

  it('o sistema grava sem autor', async () => {
    const sistema = { tenantId: TENANT, usuarioId: DONO, papel: 'DONO', origem: 'sistema' };

    await salvarConfiguracao(TENANT, CHAVE_LIMITE, LIMITE_SALVO, sistema);

    expect(vi.mocked(gravarVersao).mock.calls[0][1].usuarioId).toBeNull();
  });
});

describe('restauração', () => {
  it('cria uma versão NOVA com o conteúdo da antiga (migrado ao esquema atual)', async () => {
    vi.mocked(buscarAtualNaTransacao).mockResolvedValue(linha({ versaoEsquema: ESQUEMA_V2 }));
    vi.mocked(buscarVersao).mockResolvedValue({ versao: 1, versaoEsquema: 1, valor: 'p,q' });

    const restaurada = await restaurarVersao(TENANT, CHAVE_V2, 1, DONO_ATOR);

    expect(buscarVersao).toHaveBeenCalledWith(TX, { tenantId: TENANT, chave: CHAVE_V2, versao: 1 });

    expect(gravarVersao).toHaveBeenCalledWith(TX, {
      tenantId: TENANT,
      chave: CHAVE_V2,
      versao: NOVA_VERSAO,
      versaoEsquema: ESQUEMA_V2,
      valor: ['p', 'q'],
      usuarioId: DONO,
      origem: 'restauracao',
      restauradaDe: 1,
    });

    expect(restaurada).toMatchObject({ versao: NOVA_VERSAO, valor: ['p', 'q'] });
  });

  it('versão inexistente (ou de outro tenant, pela RLS) → 404', async () => {
    vi.mocked(buscarVersao).mockResolvedValue(null);

    await expect(restaurarVersao(TENANT, CHAVE_LIMITE, 1, DONO_ATOR)).rejects.toMatchObject({
      statusCode: HTTP_STATUS.NOT_FOUND,
      fields: { versao: [expect.stringContaining('histórico')] },
    });

    expect(gravarVersao).not.toHaveBeenCalled();
  });

  it('versão que não vale mais com o esquema atual → 400 que ensina', async () => {
    vi.mocked(buscarVersao).mockResolvedValue({ versao: 1, versaoEsquema: 1, valor: -1 });

    await expect(restaurarVersao(TENANT, CHAVE_LIMITE, 1, DONO_ATOR)).rejects.toMatchObject({
      statusCode: HTTP_STATUS.BAD_REQUEST,
      message: expect.stringContaining('Escolha uma versão mais recente'),
    });

    expect(gravarVersao).not.toHaveBeenCalled();
  });

  it('OPERADOR não restaura', async () => {
    await expect(
      restaurarVersao(TENANT, CHAVE_LIMITE, 1, { ...DONO_ATOR, papel: 'OPERADOR' }),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.FORBIDDEN });
  });
});

describe('histórico', () => {
  it('devolve as versões com autor e data ISO, com o limite pedido', async () => {
    vi.mocked(listarVersoes).mockResolvedValue([
      {
        versao: DUAS,
        versaoEsquema: 1,
        valor: LIMITE_SALVO,
        origem: 'restauracao',
        restauradaDe: 1,
        usuarioId: DONO,
        usuarioNome: 'Dona Ana',
        criadoEm: AGORA,
      },
      {
        versao: 1,
        versaoEsquema: 1,
        valor: LIMITE_SALVO,
        origem: 'edicao',
        restauradaDe: null,
        usuarioId: null,
        usuarioNome: null,
        criadoEm: AGORA,
      },
    ]);

    const historico = await listarHistorico(TENANT, CHAVE_LIMITE, { limite: MULTIPLICADOR });

    expect(listarVersoes).toHaveBeenCalledWith({
      tenantId: TENANT,
      chave: CHAVE_LIMITE,
      limite: MULTIPLICADOR,
    });

    expect(historico).toEqual([
      {
        versao: DUAS,
        versaoEsquema: 1,
        valor: LIMITE_SALVO,
        origem: 'restauracao',
        restauradaDe: 1,
        autor: { id: DONO, nome: 'Dona Ana' },
        criadoEm: AGORA.toISOString(),
      },
      {
        versao: 1,
        versaoEsquema: 1,
        valor: LIMITE_SALVO,
        origem: 'edicao',
        restauradaDe: null,
        autor: null,
        criadoEm: AGORA.toISOString(),
      },
    ]);
  });
});

describe('pela tela (contexto do token)', () => {
  const contexto = (role) => ({ tenantId: TENANT, userId: DONO, role });

  it('OPERADOR lê', async () => {
    vi.mocked(buscarConfiguracaoAtual).mockResolvedValue(null);

    await expect(
      obterConfiguracaoDaEmpresa(contexto('OPERADOR'), CHAVE_LIMITE),
    ).resolves.toMatchObject({ valor: LIMITE_GENERICO });
  });

  it('OPERADOR não edita: 403 que explica, antes de olhar a chave', async () => {
    await expect(
      salvarConfiguracaoDaEmpresa(contexto('OPERADOR'), 'teste.nao_existe', { valor: 1 }),
    ).rejects.toMatchObject({
      statusCode: HTTP_STATUS.FORBIDDEN,
      message: expect.stringContaining('Peça ao dono'),
    });
  });

  it('MASTER (ou sem empresa) não lê: 403', async () => {
    await expect(
      obterConfiguracaoDaEmpresa({ tenantId: null, userId: DONO, role: 'MASTER' }, CHAVE_LIMITE),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.FORBIDDEN });
  });

  it('módulo dono da chave não contratado → 403 MODULE_NOT_ENABLED', async () => {
    vi.mocked(moduloAtivo).mockResolvedValue(false);

    await expect(obterConfiguracaoDaEmpresa(contexto('DONO'), CHAVE_LIMITE)).rejects.toMatchObject({
      statusCode: HTTP_STATUS.FORBIDDEN,
      code: ERROR_CODES.MODULE_NOT_ENABLED,
      details: { moduleKey: 'teste' },
    });

    expect(moduloAtivo).toHaveBeenCalledWith(TENANT, 'teste');
  });

  it('DONO grava e restaura com o ator do token', async () => {
    vi.mocked(buscarVersao).mockResolvedValue({ versao: 1, versaoEsquema: 1, valor: LIMITE_SALVO });

    await salvarConfiguracaoDaEmpresa(contexto('DONO'), CHAVE_LIMITE, { valor: LIMITE_SALVO });
    await restaurarVersaoDaEmpresa(contexto('DONO'), CHAVE_LIMITE, { versao: 1 });

    expect(gravarVersao).toHaveBeenCalledTimes(DUAS);

    expect(vi.mocked(gravarVersao).mock.calls[1][1]).toMatchObject({
      usuarioId: DONO,
      origem: 'restauracao',
      restauradaDe: 1,
    });
  });
});
