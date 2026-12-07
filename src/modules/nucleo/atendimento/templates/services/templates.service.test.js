/**
 * @file Testes do serviço de templates (S1-F01): rascunho, edição, exclusão e envio à Meta, com
 * repositório, canal e adaptador mockados (a Meta nunca é chamada).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ErroDoCanal } from '#modules/nucleo/atendimento/canais/erro-do-canal.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import {
  atualizarTemplate,
  buscarTemplate,
  excluirRascunho,
  inserirTemplate,
  reservarEnvio,
} from '../adapters/templates.repository.js';
import {
  criarRascunho,
  editarRascunho,
  enviarParaAprovacao,
  excluirRascunhoDoTenant,
} from './templates.service.js';

const mocks = vi.hoisted(() => ({
  buscarCanal: vi.fn(),
  criarTemplate: vi.fn(),
  listarCampos: vi.fn(),
}));

vi.mock('./campos.service.js', () => ({ listarCamposDoTemplate: mocks.listarCampos }));

vi.mock('#modules/nucleo/atendimento/adapters/canais-cadastro.repository.js', () => ({
  buscarCanal: mocks.buscarCanal,
}));

vi.mock('#modules/nucleo/atendimento/canais/adaptadores.js', () => ({
  obterAdaptador: () => ({ criarTemplate: mocks.criarTemplate }),
}));

vi.mock('../adapters/templates.repository.js', () => ({
  atualizarTemplate: vi.fn(),
  buscarTemplate: vi.fn(),
  excluirRascunho: vi.fn(),
  inserirTemplate: vi.fn(),
  listarTemplates: vi.fn(),
  reservarEnvio: vi.fn(),
}));

const TENANT = '00000000-0000-4000-8000-000000000001';
const USUARIO = '00000000-0000-4000-8000-0000000000a1';
const CANAL = '00000000-0000-4000-8000-0000000000c1';
const TEMPLATE = '00000000-0000-4000-8000-0000000000d1';
const ID_DA_META = '9988776655';
const DATA = new Date('2026-12-06T12:00:00Z');

/** @param {object} [extras] */
const template = (extras = {}) => ({
  id: TEMPLATE,
  canalId: CANAL,
  nome: 'pedido_confirmado',
  idioma: 'pt_BR',
  categoria: 'utility',
  cabecalho: null,
  corpo: 'Olá {{1}}, seu pedido foi confirmado. Obrigado!',
  rodape: null,
  variaveis: [{ posicao: 1, exemplo: 'Maria' }],
  botoes: [{ tipo: 'resposta_rapida', texto: 'Ok' }],
  estado: 'rascunho',
  motivoRejeicao: null,
  erroCodigo: null,
  metaTemplateId: null,
  enviadoEm: null,
  criadoEm: DATA,
  atualizadoEm: DATA,
  ...extras,
});

const canal = (extras = {}) => ({ id: CANAL, tipo: 'whatsapp', wabaId: '123456', ...extras });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.buscarCanal.mockResolvedValue(canal());
  mocks.listarCampos.mockResolvedValue([{ chave: 'nome', rotulo: 'Nome', tipo: 'texto' }]);
  buscarTemplate.mockResolvedValue(template());
  reservarEnvio.mockResolvedValue(template({ estado: 'em_aprovacao' }));
  atualizarTemplate.mockImplementation(async (_t, _id, mudancas) => template(mudancas));

  mocks.criarTemplate.mockResolvedValue({
    metaTemplateId: ID_DA_META,
    status: 'PENDING',
    categoria: 'UTILITY',
  });
});

/** @param {Promise<unknown>} promessa */
const falha = async (promessa) =>
  promessa.then(
    () => null,
    (erro) => erro,
  );

describe('criarRascunho', () => {
  it('grava como rascunho e devolve botões com índice e sub_type', async () => {
    inserirTemplate.mockResolvedValue(template());

    const criado = await criarRascunho(TENANT, USUARIO, { canalId: CANAL });

    expect(criado.estado).toBe('rascunho');
    expect(criado.botoes[0]).toMatchObject({ indice: 0, subType: 'quick_reply' });
    expect(inserirTemplate).toHaveBeenCalledWith(TENANT, USUARIO, { canalId: CANAL });
  });

  it('canal de outro tenant ou inexistente → 404', async () => {
    mocks.buscarCanal.mockResolvedValue(null);

    expect((await falha(criarRascunho(TENANT, USUARIO, { canalId: CANAL }))).statusCode).toBe(
      HTTP_STATUS.NOT_FOUND,
    );

    expect(inserirTemplate).not.toHaveBeenCalled();
  });

  it('nome e idioma repetidos no canal → 409', async () => {
    inserirTemplate.mockRejectedValue({ code: 'P2002' });

    const erro = await falha(criarRascunho(TENANT, USUARIO, { canalId: CANAL }));

    expect(erro.statusCode).toBe(HTTP_STATUS.CONFLICT);
    expect(erro.code).toBe(ERROR_CODES.RESOURCE_CONFLICT);
  });
});

describe('editarRascunho', () => {
  it('rejeitado editado volta para rascunho e limpa o motivo', async () => {
    buscarTemplate.mockResolvedValue(template({ estado: 'rejeitado', motivoRejeicao: 'x' }));

    await editarRascunho(TENANT, TEMPLATE, { corpo: 'Novo texto' });

    expect(atualizarTemplate).toHaveBeenCalledWith(
      TENANT,
      TEMPLATE,
      { corpo: 'Novo texto', estado: 'rascunho', motivoRejeicao: null },
      ['rascunho', 'rejeitado'],
    );
  });

  it.each(['em_aprovacao', 'aprovado', 'pausado', 'desativado'])(
    '%s não é editável → 409',
    async (estado) => {
      buscarTemplate.mockResolvedValue(template({ estado }));

      expect((await falha(editarRascunho(TENANT, TEMPLATE, { corpo: 'x' }))).statusCode).toBe(
        HTTP_STATUS.CONFLICT,
      );

      expect(atualizarTemplate).not.toHaveBeenCalled();
    },
  );

  it('depois de enviado à Meta, nome e idioma não mudam → 400', async () => {
    buscarTemplate.mockResolvedValue(template({ estado: 'rejeitado', metaTemplateId: ID_DA_META }));

    expect((await falha(editarRascunho(TENANT, TEMPLATE, { nome: 'outro' }))).statusCode).toBe(
      HTTP_STATUS.BAD_REQUEST,
    );
  });

  it('template de outro tenant → 404', async () => {
    buscarTemplate.mockResolvedValue(null);

    expect((await falha(editarRascunho(TENANT, TEMPLATE, { corpo: 'x' }))).statusCode).toBe(
      HTTP_STATUS.NOT_FOUND,
    );
  });
});

describe('excluirRascunhoDoTenant', () => {
  it('exclui rascunho que nunca foi à Meta', async () => {
    excluirRascunho.mockResolvedValue(true);

    await expect(excluirRascunhoDoTenant(TENANT, TEMPLATE)).resolves.toEqual({ id: TEMPLATE });
  });

  it.each([{ estado: 'rejeitado' }, { estado: 'rascunho', metaTemplateId: ID_DA_META }])(
    'recusa %j → 409',
    async (extras) => {
      buscarTemplate.mockResolvedValue(template(extras));

      expect((await falha(excluirRascunhoDoTenant(TENANT, TEMPLATE))).statusCode).toBe(
        HTTP_STATUS.CONFLICT,
      );

      expect(excluirRascunho).not.toHaveBeenCalled();
    },
  );
});

describe('enviarParaAprovacao', () => {
  it('manda o payload da Meta, guarda o id e fica em_aprovacao (teste de aceite 1)', async () => {
    const enviado = await enviarParaAprovacao(TENANT, TEMPLATE);

    expect(mocks.criarTemplate).toHaveBeenCalledWith({
      tenantId: TENANT,
      canalId: CANAL,
      metaTemplateId: null,
      template: expect.objectContaining({
        name: 'pedido_confirmado',
        language: 'pt_BR',
        category: 'UTILITY',
      }),
    });

    expect(atualizarTemplate).toHaveBeenCalledWith(
      TENANT,
      TEMPLATE,
      expect.objectContaining({
        estado: 'em_aprovacao',
        metaTemplateId: ID_DA_META,
        motivoRejeicao: null,
      }),
      ['em_aprovacao'],
    );

    expect(enviado.estado).toBe('em_aprovacao');
    expect(enviado.metaTemplateId).toBe(ID_DA_META);
  });

  it('vale a categoria que a Meta devolve e o estado APPROVED', async () => {
    mocks.criarTemplate.mockResolvedValue({
      metaTemplateId: ID_DA_META,
      status: 'APPROVED',
      categoria: 'MARKETING',
    });

    await enviarParaAprovacao(TENANT, TEMPLATE);

    expect(atualizarTemplate).toHaveBeenCalledWith(
      TENANT,
      TEMPLATE,
      expect.objectContaining({ estado: 'aprovado', categoria: 'marketing' }),
      ['em_aprovacao'],
    );
  });

  it('template já editado na Meta (rejeitado com id) reenvia pela edição, só com components', async () => {
    buscarTemplate.mockResolvedValue(template({ estado: 'rejeitado', metaTemplateId: ID_DA_META }));

    await enviarParaAprovacao(TENANT, TEMPLATE);

    const pedido = mocks.criarTemplate.mock.calls[0][0];

    expect(pedido.metaTemplateId).toBe(ID_DA_META);
    expect(pedido.template).not.toHaveProperty('name');
    expect(pedido.template).toHaveProperty('components');
  });

  it('validação forte antes da rede: 400 com os campos e sem chamar a Meta', async () => {
    buscarTemplate.mockResolvedValue(template({ variaveis: [] }));

    const erro = await falha(enviarParaAprovacao(TENANT, TEMPLATE));

    expect(erro.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(Object.keys(erro.fields)).toEqual(['variaveis']);
    expect(reservarEnvio).not.toHaveBeenCalled();
    expect(mocks.criarTemplate).not.toHaveBeenCalled();
  });

  it.each(['em_aprovacao', 'aprovado', 'pausado', 'desativado'])(
    '%s com id da Meta não reenvia → 409',
    async (estado) => {
      buscarTemplate.mockResolvedValue(template({ estado, metaTemplateId: ID_DA_META }));

      expect((await falha(enviarParaAprovacao(TENANT, TEMPLATE))).statusCode).toBe(
        HTTP_STATUS.CONFLICT,
      );

      expect(mocks.criarTemplate).not.toHaveBeenCalled();
    },
  );

  it('canal sem waba_id → 503 sem chamar a Meta', async () => {
    mocks.buscarCanal.mockResolvedValue(canal({ wabaId: null }));

    expect((await falha(enviarParaAprovacao(TENANT, TEMPLATE))).statusCode).toBe(
      HTTP_STATUS.SERVICE_UNAVAILABLE,
    );

    expect(mocks.criarTemplate).not.toHaveBeenCalled();
  });

  it('segundo envio ao mesmo tempo perde a reserva → 409 e não chama a Meta', async () => {
    reservarEnvio.mockResolvedValue(null);

    expect((await falha(enviarParaAprovacao(TENANT, TEMPLATE))).statusCode).toBe(
      HTTP_STATUS.CONFLICT,
    );

    expect(mocks.criarTemplate).not.toHaveBeenCalled();
  });

  describe('erro da Meta (classificado pelo C9)', () => {
    it('recusa de conteúdo: rejeitado, motivo e códigos gravados, 400 com o motivo', async () => {
      mocks.criarTemplate.mockRejectedValue(
        new ErroDoCanal({ codigo: 'mensagem_invalida', codigoExterno: 'meta:100:2388023' }),
      );

      const erro = await falha(enviarParaAprovacao(TENANT, TEMPLATE));

      expect(erro.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);

      expect(erro.details).toMatchObject({
        templateId: TEMPLATE,
        estado: 'rejeitado',
        codigo: 'mensagem_invalida',
      });

      expect(atualizarTemplate).toHaveBeenCalledWith(TENANT, TEMPLATE, {
        estado: 'rejeitado',
        motivoRejeicao: 'Já existe na Meta um template com este nome neste idioma.',
        erroCodigo: 'mensagem_invalida',
        erroExterno: 'meta:100:2388023',
      });
    });

    it.each(['rede', 'indisponivel', 'token_invalido', 'conta_restrita', 'limite_taxa'])(
      '%s: volta ao estado anterior, guarda só o código e dá 503',
      async (codigo) => {
        mocks.criarTemplate.mockRejectedValue(
          new ErroDoCanal({ codigo, codigoExterno: 'http_503' }),
        );

        const erro = await falha(enviarParaAprovacao(TENANT, TEMPLATE));

        expect(erro.statusCode).toBe(HTTP_STATUS.SERVICE_UNAVAILABLE);

        expect(atualizarTemplate).toHaveBeenCalledWith(TENANT, TEMPLATE, {
          estado: 'rascunho',
          erroCodigo: codigo,
          erroExterno: 'http_503',
        });
      },
    );

    it('erro inesperado devolve o estado anterior e sobe', async () => {
      mocks.criarTemplate.mockRejectedValue(new Error('bug'));

      await expect(enviarParaAprovacao(TENANT, TEMPLATE)).rejects.toThrow('bug');
      expect(atualizarTemplate).toHaveBeenCalledWith(TENANT, TEMPLATE, { estado: 'rascunho' });
    });
  });
});

describe('variáveis do CRM no cadastro (S1-F03)', () => {
  it('{{nome}} é gravado como {{1}} ligado ao campo', async () => {
    inserirTemplate.mockResolvedValue(template());

    await criarRascunho(TENANT, USUARIO, {
      canalId: CANAL,
      corpo: 'Olá {{nome}}, tudo bem?',
      variaveis: [],
    });

    expect(inserirTemplate).toHaveBeenCalledWith(TENANT, USUARIO, {
      canalId: CANAL,
      corpo: 'Olá {{1}}, tudo bem?',
      variaveis: [{ posicao: 1, exemplo: 'Nome', campo: 'nome' }],
    });
  });

  it('campo que o BOT não lê → 400 e nada é gravado', async () => {
    const erro = await falha(
      criarRascunho(TENANT, USUARIO, { canalId: CANAL, corpo: 'Seu {{cpf}} ok', variaveis: [] }),
    );

    expect(erro.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(Object.keys(erro.fields)).toEqual(['variaveis']);
    expect(inserirTemplate).not.toHaveBeenCalled();
  });

  it('campo que deixou de ser liberado impede o envio para aprovação', async () => {
    mocks.listarCampos.mockResolvedValue([]);

    buscarTemplate.mockResolvedValue(
      template({ variaveis: [{ posicao: 1, exemplo: 'Maria', campo: 'nome' }] }),
    );

    expect((await falha(enviarParaAprovacao(TENANT, TEMPLATE))).statusCode).toBe(
      HTTP_STATUS.BAD_REQUEST,
    );

    expect(mocks.criarTemplate).not.toHaveBeenCalled();
  });
});
