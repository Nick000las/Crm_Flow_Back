/**
 * @file Testes do envio de template pelo inbox (S1-F04): fora da janela, texto na conversa,
 * variáveis, visibilidade, T4 (opt-out) e envio duplo. Preparo e serviço de envio são os reais.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { zerarContador } from '#core/cache/contador-janela.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import { CAPACIDADES_DO_WHATSAPP, LIMITES_DO_WHATSAPP } from '../../canais/constants.js';
import { validarMensagem } from '../../canais/mensagem-de-saida.js';
import { TIPOS_DE_ENVIO } from '../../constants.js';
import {
  enviarTemplatePeloInbox,
  listarTemplatesDaConversa,
  previaDoTemplate,
} from './envio-template.service.js';

const mocks = vi.hoisted(() => ({
  conversa: vi.fn(),
  inserir: vi.fn(),
  lerEstado: vi.fn(),
  falharPendente: vi.fn(),
  enfileirar: vi.fn(),
  buscarTemplate: vi.fn(),
  listarTemplates: vi.fn(),
  contagens: new Map(),
  api: {
    listarCamposLegiveis: vi.fn(),
    lerContextoPessoa: vi.fn(),
    podeReceberMarketing: vi.fn(),
  },
}));

vi.mock('#core/cache/contador-janela.js', () => ({
  incrementarContador: vi.fn(async (chave) => {
    const total = (mocks.contagens.get(chave) ?? 0) + 1;

    mocks.contagens.set(chave, total);

    return { total, restanteMs: 1 };
  }),
  zerarContador: vi.fn(async (chave) => {
    mocks.contagens.delete(chave);
  }),
}));

vi.mock('#core/registry/modules.js', () => ({ obterApiPublica: () => mocks.api }));
vi.mock('#core/tenant/usuario-bot.js', () => ({ buscarUsuarioBot: async () => 'bot-1' }));

vi.mock('#modules/nucleo/atendimento/adapters/filas.repository.js', () => ({
  enfileirarEnvio: mocks.enfileirar,
}));

vi.mock('#modules/nucleo/atendimento/services/avisar-conversa.service.js', () => ({
  avisarSemFalhar: vi.fn(),
}));

vi.mock('../../canais/adaptadores.js', () => ({
  obterAdaptador: () => ({
    capacidades: CAPACIDADES_DO_WHATSAPP,
    limites: LIMITES_DO_WHATSAPP,
    validar: (mensagem) =>
      validarMensagem(mensagem, {
        capacidades: CAPACIDADES_DO_WHATSAPP,
        limites: LIMITES_DO_WHATSAPP,
      }),
  }),
}));

vi.mock('../adapters/envio.repository.js', () => ({
  buscarConversaParaEnvio: mocks.conversa,
  inserirMensagemDeSaida: mocks.inserir,
  lerEstadoDoEnvio: mocks.lerEstado,
  falharEnvioPendente: mocks.falharPendente,
}));

vi.mock('../../templates/adapters/templates.repository.js', () => ({
  buscarTemplate: mocks.buscarTemplate,
  listarTemplates: mocks.listarTemplates,
}));

const TENANT = '00000000-0000-4000-8000-000000000001';
const TEMPLATE = '00000000-0000-4000-8000-0000000000d1';
const CONVERSA = '00000000-0000-4000-8000-0000000000e1';
const CANAL = '00000000-0000-4000-8000-0000000000c1';
const PESSOA = '00000000-0000-4000-8000-0000000000f1';
const USUARIO = '00000000-0000-4000-8000-0000000000a1';
const OUTRO = '00000000-0000-4000-8000-0000000000a2';
const OPERADOR = { tenantId: TENANT, usuarioId: USUARIO, papel: ROLES.OPERADOR };
const UMA_HORA_MS = Number('3600000');
const DUAS_VEZES = Number('2');
/** A posição `{{2}}`, a que o CRM não preenche. */
const SEGUNDA_POSICAO = DUAS_VEZES;
const PEDIDO = {
  conversaId: CONVERSA,
  templateId: TEMPLATE,
  valoresManuais: { [SEGUNDA_POSICAO]: '10h' },
};

const template = (extras = {}) => ({
  id: TEMPLATE,
  canalId: CANAL,
  nome: 'retorno',
  idioma: 'pt_BR',
  categoria: 'utility',
  cabecalho: null,
  corpo: 'Olá {{1}}, podemos falar às {{2}}?',
  rodape: 'Equipe',
  variaveis: [
    { posicao: 1, exemplo: 'Nome', campo: 'nome' },
    { posicao: SEGUNDA_POSICAO, exemplo: '9h' },
  ],
  botoes: [],
  estado: 'aprovado',
  motivoRejeicao: null,
  atualizadoEm: new Date(),
  ...extras,
});

/** Janela fechada: a última recebida passou há mais de 24 h. */
const conversa = (extras = {}) => ({
  id: CONVERSA,
  canalId: CANAL,
  canalTipo: 'whatsapp',
  responsavelId: null,
  janelaExpiraEm: new Date(Date.now() - UMA_HORA_MS),
  pessoaId: PESSOA,
  ...extras,
});

/** @param {Promise<unknown>} promessa */
const falha = (promessa) =>
  promessa.then(
    () => null,
    (erro) => erro,
  );

/** @param {Record<string, unknown>} extras */
const usarTemplate = (extras) => {
  mocks.buscarTemplate.mockResolvedValue(template(extras));
  mocks.listarTemplates.mockResolvedValue([template(extras)]);
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.contagens.clear();
  usarTemplate({});
  mocks.conversa.mockResolvedValue(conversa());
  mocks.inserir.mockResolvedValue({ id: 'm1', criadaEm: new Date() });
  mocks.enfileirar.mockResolvedValue(undefined);
  mocks.falharPendente.mockResolvedValue(true);
  mocks.lerEstado.mockResolvedValue({ conversaId: CONVERSA, envioEstado: 'pendente' });

  mocks.api.listarCamposLegiveis.mockResolvedValue({
    campos: [{ chave: 'nome', rotulo: 'Nome', tipo: 'texto' }],
  });

  mocks.api.lerContextoPessoa.mockResolvedValue({ campos: { nome: 'Maria' }, situacao: 'ativa' });
  mocks.api.podeReceberMarketing.mockResolvedValue({ permitido: true });
});

describe('enviarTemplatePeloInbox', () => {
  it('fora da janela, grava o texto renderizado como resposta manual e enfileira', async () => {
    const resultado = await enviarTemplatePeloInbox(OPERADOR, PEDIDO);

    expect(resultado.envioEstado).toBe('pendente');

    expect(mocks.inserir).toHaveBeenCalledWith(
      TENANT,
      expect.objectContaining({
        tipo: 'template',
        tipoEnvio: TIPOS_DE_ENVIO.MANUAL,
        usuarioId: USUARIO,
        conteudo: 'Olá Maria, podemos falar às 10h?\n\nEquipe',
        conteudoSaida: {
          tipo: 'template',
          nome: 'retorno',
          idioma: 'pt_BR',
          componentes: { corpo: ['Maria', '10h'] },
        },
      }),
    );

    expect(mocks.enfileirar).toHaveBeenCalledWith({ tenantId: TENANT, mensagemId: 'm1' });
  });

  it('T4: marketing para quem está em opt-out não é gravado nem enfileirado', async () => {
    usarTemplate({ categoria: 'marketing' });
    mocks.api.podeReceberMarketing.mockResolvedValue({ permitido: false, motivo: 'opt_out' });

    const erro = await falha(enviarTemplatePeloInbox(OPERADOR, PEDIDO));

    expect(erro).toMatchObject({
      statusCode: HTTP_STATUS.UNPROCESSABLE_ENTITY,
      code: ERROR_CODES.MARKETING_RECUSADO,
      details: { motivo: 'opt_out' },
    });

    expect(mocks.inserir).not.toHaveBeenCalled();
    expect(mocks.enfileirar).not.toHaveBeenCalled();
  });

  it('T4: opt-out que entra entre o preparo e o envio também barra e libera a trava', async () => {
    usarTemplate({ categoria: 'marketing' });

    mocks.api.podeReceberMarketing
      .mockResolvedValueOnce({ permitido: true })
      .mockResolvedValueOnce({ permitido: false, motivo: 'opt_out' });

    const erro = await falha(enviarTemplatePeloInbox(OPERADOR, PEDIDO));

    expect(erro.code).toBe(ERROR_CODES.MARKETING_RECUSADO);
    expect(mocks.inserir).not.toHaveBeenCalled();
    expect(zerarContador).toHaveBeenCalled();
  });

  it('utilidade sai para quem está em opt-out', async () => {
    mocks.api.podeReceberMarketing.mockResolvedValue({ permitido: false, motivo: 'opt_out' });

    await enviarTemplatePeloInbox(OPERADOR, PEDIDO);

    expect(mocks.inserir).toHaveBeenCalledTimes(1);
  });

  it('conversa de outra pessoa: 404 sem gravar', async () => {
    mocks.conversa.mockResolvedValue(conversa({ responsavelId: OUTRO }));

    const erro = await falha(enviarTemplatePeloInbox(OPERADOR, PEDIDO));

    expect(erro.statusCode).toBe(HTTP_STATUS.NOT_FOUND);
    expect(mocks.inserir).not.toHaveBeenCalled();
  });

  it('o mesmo envio repetido (inclusive simultâneo) sai uma vez: 409', async () => {
    const resultados = await Promise.allSettled([
      enviarTemplatePeloInbox(OPERADOR, PEDIDO),
      enviarTemplatePeloInbox(OPERADOR, PEDIDO),
    ]);
    const recusado = resultados.find((r) => r.status === 'rejected');

    expect(recusado.reason).toMatchObject({
      statusCode: HTTP_STATUS.CONFLICT,
      details: { motivo: 'envio_repetido' },
    });

    expect(mocks.inserir).toHaveBeenCalledTimes(1);
  });

  it('valores diferentes são outra mensagem', async () => {
    await enviarTemplatePeloInbox(OPERADOR, PEDIDO);

    await enviarTemplatePeloInbox(OPERADOR, {
      ...PEDIDO,
      valoresManuais: { [SEGUNDA_POSICAO]: '11h' },
    });

    expect(mocks.inserir).toHaveBeenCalledTimes(DUAS_VEZES);
  });

  it('fila fora: a mensagem falha e a repetição é liberada', async () => {
    mocks.enfileirar.mockRejectedValue(new Error('redis'));
    mocks.lerEstado.mockResolvedValue({ conversaId: CONVERSA, envioEstado: 'falhou' });

    await enviarTemplatePeloInbox(OPERADOR, PEDIDO);
    await enviarTemplatePeloInbox(OPERADOR, PEDIDO);

    expect(mocks.inserir).toHaveBeenCalledTimes(DUAS_VEZES);
  });

  it('erro inesperado mantém a trava: não se sabe se saiu', async () => {
    mocks.inserir.mockRejectedValueOnce(new Error('banco'));

    await falha(enviarTemplatePeloInbox(OPERADOR, PEDIDO));

    const erro = await falha(enviarTemplatePeloInbox(OPERADOR, PEDIDO));

    expect(erro.details.motivo).toBe('envio_repetido');
  });
});

describe('listar e prévia', () => {
  it('lista os aprovados do canal da conversa, sem categoria não aceita', async () => {
    mocks.listarTemplates.mockResolvedValue([
      template(),
      template({ id: 'otp', categoria: 'authentication' }),
    ]);

    const lista = await listarTemplatesDaConversa(OPERADOR, CONVERSA);

    expect(lista.map((item) => item.id)).toEqual([TEMPLATE]);

    expect(mocks.listarTemplates).toHaveBeenCalledWith(TENANT, {
      canalId: CANAL,
      estado: 'aprovado',
    });
  });

  it('conversa invisível: 404 sem listar', async () => {
    mocks.conversa.mockResolvedValue(conversa({ responsavelId: OUTRO }));

    const erro = await falha(listarTemplatesDaConversa(OPERADOR, CONVERSA));

    expect(erro.statusCode).toBe(HTTP_STATUS.NOT_FOUND);
    expect(mocks.listarTemplates).not.toHaveBeenCalled();
  });

  it('separa o que o CRM preenche do que falta, sem gravar', async () => {
    const previa = await previaDoTemplate(OPERADOR, {
      conversaId: CONVERSA,
      templateId: TEMPLATE,
    });

    expect(previa).toEqual({
      categoria: 'utility',
      valores: { 1: 'Maria' },
      pendentes: [SEGUNDA_POSICAO],
    });

    expect(mocks.inserir).not.toHaveBeenCalled();
  });

  it('link dinâmico não impede a prévia', async () => {
    usarTemplate({
      botoes: [{ tipo: 'url', texto: 'Ver', url: 'https://x.test/{{1}}' }],
    });

    const previa = await previaDoTemplate(OPERADOR, {
      conversaId: CONVERSA,
      templateId: TEMPLATE,
    });

    expect(previa.pendentes).toEqual([SEGUNDA_POSICAO]);
  });

  it('a prévia já mostra a recusa de marketing', async () => {
    usarTemplate({ categoria: 'marketing' });
    mocks.api.podeReceberMarketing.mockResolvedValue({ permitido: false, motivo: 'opt_out' });

    const erro = await falha(
      previaDoTemplate(OPERADOR, { conversaId: CONVERSA, templateId: TEMPLATE }),
    );

    expect(erro.code).toBe(ERROR_CODES.MARKETING_RECUSADO);
  });
});
