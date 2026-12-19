/* eslint-disable no-magic-numbers -- posições das variáveis do template */
/**
 * @file Testes do preparo do envio de template (S1-F03, C10): variáveis do CRM, botões e marketing.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { montarCorpo } from '#modules/nucleo/atendimento/canais/whatsapp.canal.js';
import { normalizarMensagem } from '#modules/nucleo/atendimento/envio/mensagem.js';
import { HTTP_STATUS } from '#shared/constants/index.js';

import { buscarTemplate } from '../adapters/templates.repository.js';
import { prepararEnvioDeTemplate } from './preparo.service.js';

const mocks = vi.hoisted(() => ({
  conversa: vi.fn(),
  api: {
    listarCamposLegiveis: vi.fn(),
    lerContextoPessoa: vi.fn(),
    podeReceberMarketing: vi.fn(),
  },
}));

vi.mock('#core/registry/modules.js', () => ({ obterApiPublica: () => mocks.api }));
vi.mock('#core/tenant/usuario-bot.js', () => ({ buscarUsuarioBot: async () => 'bot-1' }));

vi.mock('#modules/nucleo/atendimento/envio/adapters/envio.repository.js', () => ({
  buscarConversaParaEnvio: mocks.conversa,
}));

vi.mock('../adapters/templates.repository.js', () => ({
  buscarTemplate: vi.fn(),
  listarTemplates: vi.fn(),
}));

const TENANT = '00000000-0000-4000-8000-000000000001';
const TEMPLATE = '00000000-0000-4000-8000-0000000000d1';
const CONVERSA = '00000000-0000-4000-8000-0000000000e1';
const CANAL = '00000000-0000-4000-8000-0000000000c1';
const PESSOA = '00000000-0000-4000-8000-0000000000f1';
const BOT = { tenantId: TENANT, usuarioId: 'bot-1', papel: 'BOT', origem: 'bot' };
const DONO = { tenantId: TENANT, usuarioId: 'dono-1', papel: 'DONO', origem: 'usuario' };
const PEDIDO = { templateId: TEMPLATE, conversaId: CONVERSA };

const template = (extras = {}) => ({
  id: TEMPLATE,
  canalId: CANAL,
  nome: 'boas_vindas',
  idioma: 'pt_BR',
  categoria: 'utility',
  cabecalho: null,
  corpo: 'Olá {{1}}, tudo certo?',
  rodape: null,
  variaveis: [{ posicao: 1, exemplo: 'Nome', campo: 'nome' }],
  botoes: [],
  estado: 'aprovado',
  ...extras,
});

/** @param {Promise<unknown>} promessa */
const falha = (promessa) =>
  promessa.then(
    () => null,
    (erro) => erro,
  );

beforeEach(() => {
  vi.clearAllMocks();
  buscarTemplate.mockResolvedValue(template());
  mocks.conversa.mockResolvedValue({ id: CONVERSA, canalId: CANAL, pessoaId: PESSOA });

  mocks.api.listarCamposLegiveis.mockResolvedValue({
    campos: [{ chave: 'nome', rotulo: 'Nome', tipo: 'texto' }],
  });

  mocks.api.lerContextoPessoa.mockResolvedValue({ campos: { nome: 'Maria' }, situacao: 'ativa' });
  mocks.api.podeReceberMarketing.mockResolvedValue({ permitido: true });
});

describe('prepararEnvioDeTemplate', () => {
  it('preenche a variável com o campo do CRM, lido com o ator BOT, e manda a categoria', async () => {
    const preparado = await prepararEnvioDeTemplate(DONO, PEDIDO);

    expect(preparado.mensagem).toEqual({
      tipo: 'template',
      nome: 'boas_vindas',
      idioma: 'pt_BR',
      categoria: 'utility',
      componentes: { corpo: ['Maria'] },
    });

    expect(preparado.textoRenderizado).toBe('Olá Maria, tudo certo?');

    expect(mocks.api.lerContextoPessoa).toHaveBeenCalledWith(
      expect.objectContaining({ papel: 'BOT' }),
      PESSOA,
      { campos: ['nome'] },
    );

    expect(mocks.api.podeReceberMarketing).not.toHaveBeenCalled();
  });

  it('campo vazio: o BOT não envia, mesmo com valor manual; a pessoa completa à mão', async () => {
    mocks.api.lerContextoPessoa.mockResolvedValue({ campos: {}, situacao: 'ativa' });

    const erro = await falha(
      prepararEnvioDeTemplate(BOT, { ...PEDIDO, valoresManuais: { 1: 'x' } }),
    );

    expect(erro.statusCode).toBe(HTTP_STATUS.CONFLICT);
    expect(erro.details).toEqual({ motivo: 'variavel_sem_valor', posicoes: [1] });

    const manual = await prepararEnvioDeTemplate(DONO, { ...PEDIDO, valoresManuais: { 1: 'Ana' } });

    expect(manual.mensagem.componentes.corpo).toEqual(['Ana']);
  });

  // M6.3: o lembrete de tarefa dá os valores do sistema (nome, data, hora, empresa).
  it('valores do sistema (só do BOT): valem mais que o campo do CRM, e o resto vem do CRM', async () => {
    buscarTemplate.mockResolvedValue(
      template({
        corpo: 'Olá {{1}}, sua visita é em {{2}}.',
        variaveis: [
          { posicao: 1, exemplo: 'Nome', campo: 'nome' },
          { posicao: 2, exemplo: 'Data', campo: null },
        ],
      }),
    );

    const preparado = await prepararEnvioDeTemplate(BOT, {
      ...PEDIDO,
      valoresDoSistema: { 2: '20/12/2026' },
    });

    expect(preparado.mensagem.componentes.corpo).toEqual(['Maria', '20/12/2026']);

    const preparadoDoSistema = await prepararEnvioDeTemplate(BOT, {
      ...PEDIDO,
      valoresDoSistema: { 1: 'Ana', 2: '20/12/2026' },
    });

    expect(preparadoDoSistema.textoRenderizado).toBe('Olá Ana, sua visita é em 20/12/2026.');
  });

  it('valor do sistema não cobre a posição e o CRM também não: variavel_sem_valor', async () => {
    buscarTemplate.mockResolvedValue(
      template({
        corpo: 'Olá {{1}}, sua visita é em {{2}}.',
        variaveis: [
          { posicao: 1, exemplo: 'Nome', campo: 'nome' },
          { posicao: 2, exemplo: 'Data', campo: null },
        ],
      }),
    );

    const erro = await falha(
      prepararEnvioDeTemplate(BOT, { ...PEDIDO, valoresDoSistema: { 1: 'Ana' } }),
    );

    expect(erro.details).toEqual({ motivo: 'variavel_sem_valor', posicoes: [2] });
  });

  it('a pessoa logada não passa valores do sistema: são ignorados', async () => {
    const preparado = await prepararEnvioDeTemplate(DONO, {
      ...PEDIDO,
      valoresDoSistema: { 1: 'Invasor' },
    });

    expect(preparado.mensagem.componentes.corpo).toEqual(['Maria']);
  });

  it('T4: marketing em opt-out: 422 MARKETING_RECUSADO sem ler a pessoa', async () => {
    buscarTemplate.mockResolvedValue(template({ categoria: 'marketing' }));
    mocks.api.podeReceberMarketing.mockResolvedValue({ permitido: false, motivo: 'opt_out' });

    const erro = await falha(prepararEnvioDeTemplate(BOT, PEDIDO));

    expect(erro.code).toBe('MARKETING_RECUSADO');
    expect(erro.details).toEqual({ motivo: 'opt_out' });
    expect(mocks.api.lerContextoPessoa).not.toHaveBeenCalled();
  });

  it.each(['rascunho', 'em_aprovacao', 'rejeitado', 'pausado', 'desativado'])(
    '%s não é enviado',
    async (estado) => {
      buscarTemplate.mockResolvedValue(template({ estado }));

      expect((await falha(prepararEnvioDeTemplate(BOT, PEDIDO))).details.motivo).toBe(
        'template_nao_aprovado',
      );
    },
  );

  it('pessoa que não é a da conversa e conversa de outro canal são recusadas', async () => {
    const outra = await falha(prepararEnvioDeTemplate(DONO, { ...PEDIDO, pessoaId: TENANT }));

    expect(outra.details.motivo).toBe('pessoa_diferente');

    mocks.conversa.mockResolvedValue({ id: CONVERSA, canalId: TENANT, pessoaId: PESSOA });

    expect((await falha(prepararEnvioDeTemplate(DONO, PEDIDO))).details.motivo).toBe(
      'canal_diferente',
    );
  });

  it('botões: sub_type de cada tipo chega ao corpo da Meta; telefone não leva parâmetro', async () => {
    buscarTemplate.mockResolvedValue(
      template({
        botoes: [
          { tipo: 'resposta_rapida', texto: 'Quero' },
          { tipo: 'url', texto: 'Abrir', url: 'https://ex.com/{{1}}' },
          { tipo: 'telefone', texto: 'Ligar', telefone: '+5511999990000' },
        ],
      }),
    );

    const semFinal = await falha(prepararEnvioDeTemplate(DONO, PEDIDO));

    expect(semFinal.details).toEqual({ motivo: 'botao_sem_valor', botoes: [1] });

    const { mensagem } = await prepararEnvioDeTemplate(DONO, {
      ...PEDIDO,
      valoresDosBotoes: { 1: 'abc' },
    });
    const corpo = montarCorpo({
      para: '5511999990000',
      mensagem: normalizarMensagem(mensagem),
      referencia: 'r',
    });

    expect(corpo.template.components.slice(1)).toEqual([
      {
        type: 'button',
        sub_type: 'quick_reply',
        index: '0',
        parameters: [{ type: 'payload', payload: 'Quero' }],
      },
      { type: 'button', sub_type: 'url', index: '1', parameters: [{ type: 'text', text: 'abc' }] },
    ]);
  });
});
