import { beforeEach, describe, expect, it, vi } from 'vitest';

import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import {
  listarAtividadesDaPessoaParaHistorico,
  listarFormulariosDaPessoaParaHistorico,
  listarOrcamentosDaPessoaParaHistorico,
} from '../adapters/historico-da-pessoa.repository.js';
import { pessoaVisivelParaOPapel } from './api-publica-visibilidade.service.js';
import {
  listarEventosDaPessoaNoCrm,
  TIPOS_DO_HISTORICO_DO_CRM as TIPOS,
} from './historico-da-pessoa.service.js';
import { pipelinesOcultos } from './visibilidade-pipeline.service.js';

vi.mock('../adapters/historico-da-pessoa.repository.js', () => ({
  listarAtividadesDaPessoaParaHistorico: vi.fn(),
  listarFormulariosDaPessoaParaHistorico: vi.fn(),
  listarOrcamentosDaPessoaParaHistorico: vi.fn(),
}));

vi.mock('./api-publica-visibilidade.service.js', () => ({ pessoaVisivelParaOPapel: vi.fn() }));
vi.mock('./visibilidade-pipeline.service.js', () => ({ pipelinesOcultos: vi.fn() }));

const TENANT = '00000000-0000-4000-8000-000000000001';
const PESSOA = '00000000-0000-4000-8000-000000000002';
const INSTANTE = '2026-12-01T10:00:00.000Z';
const QUANTOS = 5;
const NUMERO = 1;
const consulta = {
  papel: ROLES.OPERADOR,
  tipos: Object.values(TIPOS),
  quantos: QUANTOS,
  cursor: null,
};
const pagina = { tenantId: TENANT, pessoaId: PESSOA, quantos: QUANTOS, cursor: null };

beforeEach(() => {
  vi.resetAllMocks();
  pessoaVisivelParaOPapel.mockResolvedValue(true);
  pipelinesOcultos.mockResolvedValue(['oculto']);

  listarAtividadesDaPessoaParaHistorico.mockResolvedValue([
    { id: 'a', instante: INSTANTE, titulo: 'Ligar', tipo: 'tarefa', notas: 'segredo' },
  ]);

  listarOrcamentosDaPessoaParaHistorico.mockResolvedValue([
    { id: 'o', instante: INSTANTE, numero: NUMERO, situacao: 'enviado', total: NUMERO },
  ]);

  listarFormulariosDaPessoaParaHistorico.mockResolvedValue([
    { id: 'f', instante: INSTANTE, formNome: 'Contato', respostas: {} },
  ]);
});

describe('listarEventosDaPessoaNoCrm', () => {
  it('pessoa oculta ou de outro tenant: 404 sem ler eventos', async () => {
    pessoaVisivelParaOPapel.mockResolvedValue(false);

    await expect(listarEventosDaPessoaNoCrm(TENANT, PESSOA, consulta)).rejects.toMatchObject({
      statusCode: HTTP_STATUS.NOT_FOUND,
      code: ERROR_CODES.RESOURCE_NOT_FOUND,
    });

    expect(pessoaVisivelParaOPapel).toHaveBeenCalledWith(TENANT, PESSOA, ROLES.OPERADOR);
    expect(listarAtividadesDaPessoaParaHistorico).not.toHaveBeenCalled();
  });

  it('devolve só o que a linha do tempo mostra', async () => {
    await expect(listarEventosDaPessoaNoCrm(TENANT, PESSOA, consulta)).resolves.toEqual([
      {
        tipo: TIPOS.ATIVIDADE,
        id: 'a',
        instante: INSTANTE,
        titulo: 'Ligar',
        tipoDaAtividade: 'tarefa',
      },
      { tipo: TIPOS.ORCAMENTO, id: 'o', instante: INSTANTE, numero: NUMERO, situacao: 'enviado' },
      { tipo: TIPOS.FORMULARIO, id: 'f', instante: INSTANTE, formNome: 'Contato' },
    ]);

    expect(listarAtividadesDaPessoaParaHistorico).toHaveBeenCalledWith(pagina);
    expect(listarFormulariosDaPessoaParaHistorico).toHaveBeenCalledWith(pagina);
  });

  it('orçamento recebe os funis ocultos ao papel', async () => {
    await listarEventosDaPessoaNoCrm(TENANT, PESSOA, consulta);

    expect(listarOrcamentosDaPessoaParaHistorico).toHaveBeenCalledWith({
      ...pagina,
      ocultos: ['oculto'],
    });
  });

  it('só busca os tipos pedidos', async () => {
    await listarEventosDaPessoaNoCrm(TENANT, PESSOA, { ...consulta, tipos: [TIPOS.FORMULARIO] });

    expect(listarAtividadesDaPessoaParaHistorico).not.toHaveBeenCalled();
    expect(listarOrcamentosDaPessoaParaHistorico).not.toHaveBeenCalled();
    expect(listarFormulariosDaPessoaParaHistorico).toHaveBeenCalled();
  });
});
