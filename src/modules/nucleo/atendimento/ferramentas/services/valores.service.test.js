/* eslint-disable no-magic-numbers -- percentuais e centavos literais nos casos */
/**
 * @file Os valores do pedido contra o teto do tenant (S2-A10): quando o teto é lido e o que passa.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { lerConfiguracao } from '#core/configuracao-tenant/configuracao-tenant.service.js';

import { CHAVES_DO_MOTOR } from '../configuracoes.js';
import { CODIGOS_DA_FERRAMENTA } from '../constants.js';
import { conferirValoresDoPedido, lerTetoDeDesconto } from './valores.service.js';

vi.mock('#core/configuracao-tenant/configuracao-tenant.service.js');

const TENANT = '00000000-0000-4000-8000-000000000001';
const comValor = { valores: () => [{ tipo: 'valor', campo: 'preco', centavos: 1_000 }] };

beforeEach(() => {
  vi.resetAllMocks();
});

describe('lerTetoDeDesconto', () => {
  it('lê a chave do teto do tenant', async () => {
    const teto = { percentualMaximo: 10, porProduto: [] };

    vi.mocked(lerConfiguracao).mockResolvedValue(teto);

    await expect(lerTetoDeDesconto(TENANT)).resolves.toEqual(teto);
    expect(lerConfiguracao).toHaveBeenCalledWith(TENANT, CHAVES_DO_MOTOR.TETO_DE_DESCONTO);
  });
});

describe('conferirValoresDoPedido', () => {
  it('ferramenta sem valores: nada a conferir, sem consultar o banco', async () => {
    await expect(conferirValoresDoPedido(TENANT, {}, {})).resolves.toEqual({
      valores: [],
      descontos: [],
    });

    expect(lerConfiguracao).not.toHaveBeenCalled();
  });

  it('valor sem desconto é conferido sem ler o teto', async () => {
    await expect(conferirValoresDoPedido(TENANT, comValor, {})).resolves.toEqual({
      valores: [1_000],
      descontos: [],
    });

    expect(lerConfiguracao).not.toHaveBeenCalled();
  });

  it('ferramenta de desconto sem teto do dono é recusada', async () => {
    vi.mocked(lerConfiguracao).mockResolvedValue({ percentualMaximo: null, porProduto: [] });

    await expect(
      conferirValoresDoPedido(TENANT, { concedeDesconto: true }, {}),
    ).rejects.toMatchObject({ codigo: CODIGOS_DA_FERRAMENTA.SEM_TETO_DE_DESCONTO });
  });

  it('erro ao ler o teto não libera o pedido', async () => {
    vi.mocked(lerConfiguracao).mockRejectedValue(new Error('banco'));

    await expect(conferirValoresDoPedido(TENANT, { concedeDesconto: true }, {})).rejects.toThrow(
      'banco',
    );
  });
});
