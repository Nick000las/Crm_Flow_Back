import { beforeEach, describe, expect, it, vi } from 'vitest';

import { featureAtiva } from '#core/tenant/feature-flags.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import { buscarOportunidadesAbertasDaPessoa } from '../adapters/crm-oportunidades.repository.js';
import { listarUltimosOrcamentosDosNegocios } from '../adapters/crm-orcamentos.repository.js';
import { buscarLeadPorId } from '../adapters/leads.repository.js';
import { MOEDA_DA_OPORTUNIDADE } from '../constants.js';
import { oportunidadeParaOPapel } from './oportunidades.service.js';
import { hojeDoTenant } from './orcamentos.service.js';
import { obterSchemaDoPapel } from './permissoes.service.js';
import {
  LIMITE_DO_RESUMO_PARA_CONVERSA,
  resumirPessoaParaConversa,
} from './resumo-para-conversa.service.js';
import { pipelinesOcultos } from './visibilidade-pipeline.service.js';

vi.mock('#core/tenant/feature-flags.js', () => ({
  featureAtiva: vi.fn(),
  garantirFeature: vi.fn(),
}));

vi.mock('../adapters/crm-oportunidades.repository.js', () => ({
  buscarOportunidadesAbertasDaPessoa: vi.fn(),
}));

vi.mock('../adapters/crm-orcamentos.repository.js', () => ({
  listarUltimosOrcamentosDosNegocios: vi.fn(),
}));

vi.mock('../adapters/leads.repository.js', () => ({ buscarLeadPorId: vi.fn() }));
vi.mock('./oportunidades.service.js', () => ({ oportunidadeParaOPapel: vi.fn() }));
vi.mock('./orcamentos.service.js', () => ({ hojeDoTenant: vi.fn() }));
vi.mock('./permissoes.service.js', () => ({ obterSchemaDoPapel: vi.fn() }));
vi.mock('./visibilidade-pipeline.service.js', () => ({ pipelinesOcultos: vi.fn() }));

const TENANT = '00000000-0000-4000-8000-000000000001';
const PESSOA = '00000000-0000-4000-8000-000000000002';
const VALOR = 100;
const NUMERO = 3;
const TOTAL = 500;
const EXCEDENTE = 2;
const linha = (id, extra = {}) => ({
  id,
  pipeline_nome: 'Vendas',
  etapa_nome: 'Proposta',
  ...extra,
});

beforeEach(() => {
  vi.resetAllMocks();
  buscarLeadPorId.mockResolvedValue({ id: PESSOA });
  obterSchemaDoPapel.mockResolvedValue({ campos: [] });
  pipelinesOcultos.mockResolvedValue(['oculto']);
  featureAtiva.mockResolvedValue(true);
  hojeDoTenant.mockResolvedValue('2026-12-24');
  buscarOportunidadesAbertasDaPessoa.mockResolvedValue([linha('d1')]);
  listarUltimosOrcamentosDosNegocios.mockResolvedValue([]);

  oportunidadeParaOPapel.mockImplementation((l) => ({
    id: l.id,
    pipelineId: 'p',
    status: 'proposta',
    valor: VALOR,
  }));
});

const resumir = () => resumirPessoaParaConversa(TENANT, PESSOA, { papel: ROLES.OPERADOR });

describe('resumirPessoaParaConversa', () => {
  it('pessoa inexistente ou de outro tenant: 404', async () => {
    buscarLeadPorId.mockResolvedValue(null);

    await expect(resumir()).rejects.toMatchObject({
      statusCode: HTTP_STATUS.NOT_FOUND,
      code: ERROR_CODES.RESOURCE_NOT_FOUND,
    });

    expect(buscarOportunidadesAbertasDaPessoa).not.toHaveBeenCalled();
  });

  it('aplica papel: funis ocultos e schema', async () => {
    const resposta = await resumir();

    expect(obterSchemaDoPapel).toHaveBeenCalledWith(TENANT, ROLES.OPERADOR);
    expect(buscarOportunidadesAbertasDaPessoa).toHaveBeenCalledWith(TENANT, PESSOA, ['oculto']);

    expect(resposta).toEqual({
      pessoaId: PESSOA,
      total: 1,
      comOrcamentos: true,
      oportunidades: [
        {
          id: 'd1',
          funilId: 'p',
          funilNome: 'Vendas',
          etapaId: 'proposta',
          etapaNome: 'Proposta',
          valor: VALOR,
          moeda: MOEDA_DA_OPORTUNIDADE,
          orcamento: null,
        },
      ],
    });
  });

  it('etapa e valor ocultos ao papel saem como null', async () => {
    oportunidadeParaOPapel.mockReturnValue({ id: 'd1', pipelineId: 'p' });

    const { oportunidades } = await resumir();

    expect(oportunidades[0]).toMatchObject({ etapaId: null, etapaNome: null, valor: null });
  });

  it('orçamento vencido sai como expirado', async () => {
    listarUltimosOrcamentosDosNegocios.mockResolvedValue([
      {
        id: 'o',
        deal_id: 'd1',
        numero: NUMERO,
        situacao: 'enviado',
        validade: new Date('2026-12-23T00:00:00Z'),
        total_centavos: TOTAL,
        moeda: 'BRL',
      },
    ]);

    const { oportunidades } = await resumir();

    expect(oportunidades[0].orcamento).toEqual({
      id: 'o',
      numero: NUMERO,
      situacao: 'expirado',
      validade: '2026-12-23',
      totalCentavos: TOTAL,
      moeda: 'BRL',
    });
  });

  it('flag de orçamentos desligada: não consulta orçamento', async () => {
    featureAtiva.mockResolvedValue(false);

    await expect(resumir()).resolves.toMatchObject({ comOrcamentos: false });
    expect(listarUltimosOrcamentosDosNegocios).not.toHaveBeenCalled();
  });

  it('limita as mostradas e informa o total', async () => {
    const total = LIMITE_DO_RESUMO_PARA_CONVERSA + EXCEDENTE;

    buscarOportunidadesAbertasDaPessoa.mockResolvedValue(
      Array.from({ length: total }, (_, i) => linha(`d${i}`)),
    );

    const resposta = await resumir();

    expect(resposta.total).toBe(total);
    expect(resposta.oportunidades).toHaveLength(LIMITE_DO_RESUMO_PARA_CONVERSA);

    expect(listarUltimosOrcamentosDosNegocios.mock.calls[0][1]).toHaveLength(
      LIMITE_DO_RESUMO_PARA_CONVERSA,
    );
  });
});
