import { describe, expect, it, vi } from 'vitest';

vi.mock('#core/db/tenantClient.js', () => ({
  getAdminClient: () => ({
    $executeRaw: () => Promise.reject(new Error('banco fora do ar')),
  }),
}));

const { dadosDaRequisicao, registrarAcesso } = await import('./acessos.js');
const { EVENTO_ACESSO, LIMITES_ACESSO } = await import('./constants.js');

const MUITO_LONGO = 500;

describe('registrarAcesso', () => {
  it('falha ao gravar não derruba quem chama (o login segue)', async () => {
    const erro = vi.spyOn(console, 'error').mockImplementation(() => {});

    await expect(
      registrarAcesso({ evento: EVENTO_ACESSO.LOGIN_SUCESSO }),
    ).resolves.toBeUndefined();

    expect(erro).toHaveBeenCalledWith(
      '[acessos] não gravou o acesso:',
      EVENTO_ACESSO.LOGIN_SUCESSO,
      'banco fora do ar',
    );

    erro.mockRestore();
  });

  it('da requisição: IP e dispositivo, cortado no tamanho da coluna', () => {
    const { ip, dispositivo } = dadosDaRequisicao({
      ip: '10.0.0.1',
      headers: { 'user-agent': 'x'.repeat(MUITO_LONGO) },
    });

    expect(ip).toBe('10.0.0.1');
    expect(dispositivo).toHaveLength(LIMITES_ACESSO.DISPOSITIVO_MAX);
    expect(dadosDaRequisicao({ headers: {} }).dispositivo).toBeNull();
  });
});
