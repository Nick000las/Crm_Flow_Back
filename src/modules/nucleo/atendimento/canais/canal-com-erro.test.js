/**
 * @file Testes do alerta de canal desconectado (OPS-06): avisa DONO e MASTER uma vez por ciclo,
 * sem segredo no texto.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  mudarCanalParaErro: vi.fn(),
  listarMasterAtivos: vi.fn(),
  criarNotificacoes: vi.fn(),
  donosAtivosDoTenant: vi.fn(),
}));

vi.mock('../adapters/canal-com-erro.repository.js', () => ({
  mudarCanalParaErro: mocks.mudarCanalParaErro,
  listarMasterAtivos: mocks.listarMasterAtivos,
}));

vi.mock('#core/notificacoes/notificacoes.js', () => ({
  criarNotificacoes: mocks.criarNotificacoes,
  donosAtivosDoTenant: mocks.donosAtivosDoTenant,
}));

const { marcarCanalComErro, desconectaOCanal } = await import('./canal-com-erro.js');

const TENANT = '00000000-0000-4000-8000-000000000001';
const TENANT_MASTER = '00000000-0000-4000-8000-000000000009';
const CANAL = '00000000-0000-4000-8000-0000000000c1';
const DONO = '00000000-0000-4000-8000-0000000000d1';
const MASTER = '00000000-0000-4000-8000-0000000000e1';
const DOIS_AVISOS = 2;
const PEDIDO = { tenantId: TENANT, canalId: CANAL, codigo: 'token_invalido' };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.donosAtivosDoTenant.mockResolvedValue([DONO]);
  mocks.listarMasterAtivos.mockResolvedValue([{ id: MASTER, tenantId: TENANT_MASTER }]);
});

describe('marcarCanalComErro', () => {
  it('muda para erro e avisa o DONO no tenant e o MASTER no tenant dele', async () => {
    mocks.mudarCanalParaErro.mockResolvedValue({ nome: 'Vendas', versao: '10' });

    await expect(marcarCanalComErro(PEDIDO)).resolves.toEqual({ mudou: true });

    expect(mocks.criarNotificacoes).toHaveBeenCalledTimes(DOIS_AVISOS);

    const [tenantDono, paraDono] = mocks.criarNotificacoes.mock.calls[0];
    const [tenantMaster, paraMaster] = mocks.criarNotificacoes.mock.calls[1];

    expect(tenantDono).toBe(TENANT);
    expect(paraDono).toHaveLength(1);

    expect(paraDono[0]).toMatchObject({
      usuarioId: DONO,
      modulo: 'atendimento',
      chaveDedup: `canal_com_erro:${CANAL}:10`,
      dados: { canalId: CANAL, codigo: 'token_invalido' },
    });

    expect(tenantMaster).toBe(TENANT_MASTER);
    expect(paraMaster[0].usuarioId).toBe(MASTER);
    expect(paraMaster[0].corpo).toContain('Vendas');
  });

  it('já em erro (ou canal inexistente): não avisa de novo', async () => {
    mocks.mudarCanalParaErro.mockResolvedValue(null);

    await expect(marcarCanalComErro(PEDIDO)).resolves.toEqual({ mudou: false });

    expect(mocks.criarNotificacoes).not.toHaveBeenCalled();
  });

  it('novo ciclo (canal reativado) tem outra chave e avisa outra vez', async () => {
    mocks.mudarCanalParaErro
      .mockResolvedValueOnce({ nome: 'Vendas', versao: '10' })
      .mockResolvedValueOnce({ nome: 'Vendas', versao: '20' });

    await marcarCanalComErro(PEDIDO);
    await marcarCanalComErro(PEDIDO);

    const chaves = mocks.criarNotificacoes.mock.calls
      .filter(([tenant]) => tenant === TENANT)
      .map(([, itens]) => itens[0].chaveDedup);

    expect(new Set(chaves).size).toBe(DOIS_AVISOS);
  });

  it('falha ao avisar não derruba o chamador e o log não leva segredo', async () => {
    const erro = vi.spyOn(console, 'error').mockImplementation(() => {});

    mocks.mudarCanalParaErro.mockResolvedValue({ nome: 'Vendas', versao: '10' });
    mocks.criarNotificacoes.mockRejectedValue(new Error('token=SEGREDO'));

    await expect(marcarCanalComErro(PEDIDO)).resolves.toEqual({ mudou: true });

    expect(erro.mock.calls.flat().join('')).not.toContain('SEGREDO');

    erro.mockRestore();
  });
});

describe('desconectaOCanal', () => {
  it('só token inválido e conta restrita', () => {
    expect(desconectaOCanal('token_invalido')).toBe(true);
    expect(desconectaOCanal('conta_restrita')).toBe(true);
    expect(desconectaOCanal('rede')).toBe(false);
    expect(desconectaOCanal('fora_da_janela')).toBe(false);
  });
});
