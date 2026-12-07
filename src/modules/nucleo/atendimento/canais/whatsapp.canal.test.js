import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ErroDaGraph } from '../adapters/graph-api.provider.js';
import { cifrarTokenDoCanal } from '../services/canal-token.service.js';
import { CODIGOS_DO_CANAL } from './constants.js';
import { ErroDoCanal } from './erro-do-canal.js';
import {
  adaptadorWhatsApp,
  codigoDoCanal,
  erroDoCanalDaGraph,
  montarCorpo,
} from './whatsapp.canal.js';

const mocks = vi.hoisted(() => ({
  buscarCanalParaEnvio: vi.fn(),
  moduloAtivo: vi.fn(),
  featureAtiva: vi.fn(),
  enviarMensagemPelaGraph: vi.fn(),
  criarTemplatePelaGraph: vi.fn(),
  editarTemplatePelaGraph: vi.fn(),
  subirMidiaPelaGraph: vi.fn(),
  lerArquivoDeSaida: vi.fn(),
}));

vi.mock('../adapters/canais.repository.js', () => ({
  buscarCanalParaEnvio: mocks.buscarCanalParaEnvio,
}));

vi.mock('#core/tenant/module-access.js', () => ({ moduloAtivo: mocks.moduloAtivo }));
vi.mock('#core/tenant/feature-flags.js', () => ({ featureAtiva: mocks.featureAtiva }));

vi.mock('#core/config/env.js', () => ({
  loadEnv: () => ({ WHATSAPP_GRAPH_URL: 'https://graph.exemplo.test/v23.0' }),
}));

vi.mock('../adapters/graph-api.provider.js', async (original) => ({
  ...(await original()),
  enviarMensagemPelaGraph: mocks.enviarMensagemPelaGraph,
  criarTemplatePelaGraph: mocks.criarTemplatePelaGraph,
  editarTemplatePelaGraph: mocks.editarTemplatePelaGraph,
  subirMidiaPelaGraph: mocks.subirMidiaPelaGraph,
}));

vi.mock('./arquivo-de-saida.js', () => ({ lerArquivoDeSaida: mocks.lerArquivoDeSaida }));

const BYTES_DA_CHAVE = 32;
const TENANT = '00000000-0000-4000-8000-000000000001';
const TENANT_B = '00000000-0000-4000-8000-000000000002';
const CANAL = '00000000-0000-4000-8000-0000000000c1';
const ARQUIVO = '00000000-0000-4000-8000-0000000000f1';
const MENSAGEM = '00000000-0000-4000-8000-0000000000a1';
const NUMERO = '200000000000001';
const PARA = '5511911112222';
const TOKEN = 'EAAG-token-ficticio-secreto-do-canal';
const GRAPH = 'https://graph.exemplo.test/v23.0';
const RETRY_MS = 30_000;
const TOO_MANY = 429;
const BAD_REQUEST = 400;
const OK = 200;
const UNAUTHORIZED = 401;
const INTERNAL = 500;
const TAMANHO_PEQUENO = 1_000;
const CODIGO_DESCONHECIDO = 999;
const META_LIMITE = 130429;
const META_FORA_DA_JANELA = 131047;
const META_TOKEN = 190;
const META_PARAMETRO = 100;
const META_DESCONHECIDO = 131000;
const META_CONTA = 368;
/** Valores públicos da Cloud API citados no C9 (em texto para não virar número mágico). */
const LIMITES_DO_CONTRATO = JSON.parse(
  '{"textoMax":4096,"legendaMax":1024,"botoesMax":3,"tituloBotaoMax":20,' +
    '"itensListaMax":10,"secoesListaMax":10,"tituloItemMax":24,"descricaoItemMax":72}',
);
const ID_DA_META = 'wamid.FICTICIO.SAIDA.0001';
const ambienteOriginal = process.env.CANAL_TOKEN_KEY;

const FIXTURES_DE_ERRO = JSON.parse(
  readFileSync(new URL('./__fixtures__/erros-da-meta.json', import.meta.url), 'utf8'),
);

/** @param {object} [extras] */
function canal(extras = {}) {
  return {
    id: CANAL,
    tipo: 'whatsapp',
    estado: 'ativo',
    phoneNumberId: NUMERO,
    tokenCifrado: cifrarTokenDoCanal(TOKEN),
    ...extras,
  };
}

/** @param {object} mensagem */
const pedido = (mensagem) => ({
  tenantId: TENANT,
  canalId: CANAL,
  para: PARA,
  mensagem,
  referencia: MENSAGEM,
});

/** @param {object} detalhes @param {string} [codigo] */
const erroDaGraph = (detalhes, codigo = 'http') =>
  new ErroDaGraph(codigo, false, undefined, detalhes);

let avisos;

beforeEach(() => {
  vi.clearAllMocks();
  avisos = vi.spyOn(console, 'warn').mockImplementation(() => {});
  process.env.CANAL_TOKEN_KEY = randomBytes(BYTES_DA_CHAVE).toString('base64');
  mocks.buscarCanalParaEnvio.mockImplementation(async () => canal());
  mocks.moduloAtivo.mockResolvedValue(true);
  mocks.featureAtiva.mockResolvedValue(true);

  mocks.enviarMensagemPelaGraph.mockResolvedValue({
    messaging_product: 'whatsapp',
    contacts: [{ input: PARA, wa_id: PARA }],
    messages: [{ id: ID_DA_META }],
  });

  mocks.subirMidiaPelaGraph.mockResolvedValue({ id: 'midia-meta-1' });

  mocks.lerArquivoDeSaida.mockResolvedValue({
    mime: 'image/jpeg',
    tamanho: TAMANHO_PEQUENO,
    conteudo: new Uint8Array([1]),
  });
});

afterEach(() => {
  process.env.CANAL_TOKEN_KEY = ambienteOriginal;
});

describe('adaptador do WhatsApp oficial', () => {
  it('declara tipo, capacidades e limites do C9', () => {
    expect(adaptadorWhatsApp.tipo).toBe('whatsapp');

    expect(adaptadorWhatsApp.capacidades).toEqual({
      templates: true,
      janela24h: true,
      botoes: true,
      listas: true,
      digitando: true,
      statusEntrega: true,
      midiaSaida: true,
    });

    expect(adaptadorWhatsApp.limites).toMatchObject(LIMITES_DO_CONTRATO);

    expect(Object.isFrozen(adaptadorWhatsApp.limites)).toBe(true);
  });
});

describe('codigoDoCanal: erros da Meta (fixtures, teste de aceite 4)', () => {
  it.each(FIXTURES_DE_ERRO.map((caso) => [caso.esperado.codigoExterno, caso]))(
    '%s',
    (_, { status, corpo, esperado }) => {
      expect(codigoDoCanal({ status, erro: corpo?.error })).toEqual(esperado);
    },
  );

  it('toda saída tem a classe da tabela', () => {
    for (const { esperado } of FIXTURES_DE_ERRO) {
      expect(CODIGOS_DO_CANAL[esperado.codigo]).toBe(esperado.classe);
    }
  });

  it('cobre todos os códigos que vêm da Meta', () => {
    const cobertos = new Set(FIXTURES_DE_ERRO.map((caso) => caso.esperado.codigo));

    for (const codigo of [
      'indisponivel',
      'limite_taxa',
      'token_invalido',
      'conta_restrita',
      'fora_da_janela',
      'destinatario_invalido',
      'marketing_recusado',
      'limite_da_meta',
      'template_invalido',
      'midia_invalida',
      'mensagem_invalida',
    ]) {
      expect(cobertos.has(codigo)).toBe(true);
    }
  });

  it('erro do webhook (sem status) e código como texto', () => {
    expect(codigoDoCanal({ erro: { code: '131047' } })).toMatchObject({
      codigo: 'fora_da_janela',
      codigoExterno: 'meta:131047',
    });

    expect(codigoDoCanal({ erro: { code: CODIGO_DESCONHECIDO } })).toMatchObject({
      codigo: 'mensagem_invalida',
    });
  });
});

describe('erroDoCanalDaGraph: transporte', () => {
  it('conexão recusada antes do envio → rede (transitorio)', () => {
    const erro = erroDoCanalDaGraph(erroDaGraph({ antesDoEnvio: true }, 'ECONNREFUSED'));

    expect(erro).toMatchObject({
      codigo: 'rede',
      classe: 'transitorio',
      codigoExterno: 'ECONNREFUSED',
    });
  });

  it('timeout → indisponivel (incerto)', () => {
    const erro = erroDoCanalDaGraph(erroDaGraph({ antesDoEnvio: false }, 'TimeoutError'));

    expect(erro).toMatchObject({ codigo: 'indisponivel', classe: 'incerto' });
  });

  it('corpo ilegível → indisponivel (incerto)', () => {
    const erro = erroDoCanalDaGraph(
      erroDaGraph({ status: OK, corpoIlegivel: true }, 'json_invalido'),
    );

    expect(erro).toMatchObject({ codigo: 'indisponivel', classe: 'incerto' });
  });

  it('429 leva o tentarAposMs', () => {
    const erro = erroDoCanalDaGraph(
      erroDaGraph({ status: TOO_MANY, codigoMeta: META_LIMITE, tentarAposMs: RETRY_MS }),
    );

    expect(erro).toMatchObject({ codigo: 'limite_taxa', tentarAposMs: RETRY_MS });
  });
});

describe('montarCorpo: cada tipo gera o corpo da Cloud API (teste de aceite 2)', () => {
  const base = {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to: PARA,
    biz_opaque_callback_data: MENSAGEM,
  };

  it('texto com citação', () => {
    const corpo = montarCorpo({
      para: PARA,
      referencia: MENSAGEM,
      mensagem: { tipo: 'texto', texto: 'Olá', respondendoA: 'wamid.ENTRADA' },
    });

    expect(corpo).toEqual({
      ...base,
      context: { message_id: 'wamid.ENTRADA' },
      type: 'text',
      text: { body: 'Olá', preview_url: false },
    });
  });

  it('botões', () => {
    const corpo = montarCorpo({
      para: PARA,
      referencia: MENSAGEM,
      mensagem: {
        tipo: 'botoes',
        texto: 'Escolha',
        cabecalho: 'Topo',
        rodape: 'Pé',
        botoes: [{ id: 'sim', titulo: 'Sim' }],
      },
    });

    expect(corpo).toEqual({
      ...base,
      type: 'interactive',
      interactive: {
        type: 'button',
        header: { type: 'text', text: 'Topo' },
        body: { text: 'Escolha' },
        footer: { text: 'Pé' },
        action: { buttons: [{ type: 'reply', reply: { id: 'sim', title: 'Sim' } }] },
      },
    });
  });

  it('lista', () => {
    const corpo = montarCorpo({
      para: PARA,
      referencia: MENSAGEM,
      mensagem: {
        tipo: 'lista',
        texto: 'Escolha',
        rotuloDoBotao: 'Ver',
        secoes: [{ titulo: 'A', itens: [{ id: 'a1', titulo: 'Um', descricao: 'Desc' }] }],
      },
    });

    expect(corpo).toEqual({
      ...base,
      type: 'interactive',
      interactive: {
        type: 'list',
        body: { text: 'Escolha' },
        action: {
          button: 'Ver',
          sections: [{ title: 'A', rows: [{ id: 'a1', title: 'Um', description: 'Desc' }] }],
        },
      },
    });
  });

  it('documento por id da mídia', () => {
    const corpo = montarCorpo({
      para: PARA,
      referencia: MENSAGEM,
      midias: new Map([[ARQUIVO, 'midia-1']]),
      mensagem: {
        tipo: 'midia',
        midia: 'documento',
        arquivoId: ARQUIVO,
        legenda: 'Contrato',
        nomeDoArquivo: 'contrato.pdf',
      },
    });

    expect(corpo).toEqual({
      ...base,
      type: 'document',
      document: { id: 'midia-1', caption: 'Contrato', filename: 'contrato.pdf' },
    });
  });

  it('template com cabeçalho de mídia, corpo e botão', () => {
    const corpo = montarCorpo({
      para: PARA,
      referencia: MENSAGEM,
      midias: new Map([[ARQUIVO, 'midia-1']]),
      mensagem: {
        tipo: 'template',
        nome: 'boas_vindas',
        idioma: 'pt_BR',
        componentes: {
          cabecalho: { tipo: 'midia', midia: 'imagem', arquivoId: ARQUIVO },
          corpo: ['Ana'],
          botoes: [{ indice: 0, valor: 'abc' }],
        },
      },
    });

    expect(corpo).toEqual({
      ...base,
      type: 'template',
      template: {
        name: 'boas_vindas',
        language: { code: 'pt_BR' },
        components: [
          { type: 'header', parameters: [{ type: 'image', image: { id: 'midia-1' } }] },
          { type: 'body', parameters: [{ type: 'text', text: 'Ana' }] },
          {
            type: 'button',
            sub_type: 'url',
            index: '0',
            parameters: [{ type: 'text', text: 'abc' }],
          },
        ],
      },
    });
  });
});

describe('enviar', () => {
  it('envia texto e devolve o external_id da resposta', async () => {
    const resultado = await adaptadorWhatsApp.enviar(pedido({ tipo: 'texto', texto: 'Olá' }));

    expect(resultado).toEqual({ externalId: ID_DA_META });
    expect(mocks.buscarCanalParaEnvio).toHaveBeenCalledWith(TENANT, CANAL);

    expect(mocks.enviarMensagemPelaGraph).toHaveBeenCalledWith({
      graphUrl: GRAPH,
      phoneNumberId: NUMERO,
      token: TOKEN,
      corpo: expect.objectContaining({ to: PARA, biz_opaque_callback_data: MENSAGEM }),
    });
  });

  it('mídia: lê do C5 no tenant do pedido, sobe e envia por id', async () => {
    await adaptadorWhatsApp.enviar(
      pedido({ tipo: 'midia', midia: 'imagem', arquivoId: ARQUIVO, legenda: 'Foto' }),
    );

    expect(mocks.lerArquivoDeSaida).toHaveBeenCalledWith({ tenantId: TENANT, arquivoId: ARQUIVO });

    expect(mocks.subirMidiaPelaGraph).toHaveBeenCalledWith(
      expect.objectContaining({ phoneNumberId: NUMERO, mime: 'image/jpeg', token: TOKEN }),
    );

    expect(mocks.enviarMensagemPelaGraph.mock.calls[0][0].corpo.image).toEqual({
      id: 'midia-meta-1',
      caption: 'Foto',
    });
  });

  it('mensagem inválida não lê canal nem chama a Meta', async () => {
    const erro = await adaptadorWhatsApp
      .enviar(pedido({ tipo: 'botoes', texto: 'x', botoes: [] }))
      .catch((e) => e);

    expect(erro).toMatchObject({ codigo: 'mensagem_invalida' });
    expect(mocks.buscarCanalParaEnvio).not.toHaveBeenCalled();
    expect(mocks.enviarMensagemPelaGraph).not.toHaveBeenCalled();
  });

  it('referência ausente → mensagem_invalida', async () => {
    const erro = await adaptadorWhatsApp
      .enviar({ ...pedido({ tipo: 'texto', texto: 'x' }), referencia: '' })
      .catch((e) => e);

    expect(erro).toMatchObject({ codigo: 'mensagem_invalida', campo: 'referencia' });
  });

  it('contato anonimizado → destinatario_invalido sem rede', async () => {
    const erro = await adaptadorWhatsApp
      .enviar({ ...pedido({ tipo: 'texto', texto: 'x' }), para: `anonimizado:${CANAL}` })
      .catch((e) => e);

    expect(erro).toMatchObject({ codigo: 'destinatario_invalido' });
    expect(mocks.buscarCanalParaEnvio).not.toHaveBeenCalled();
  });

  it('tenant A não envia pelo canal do tenant B (teste de aceite 5)', async () => {
    mocks.buscarCanalParaEnvio.mockResolvedValue(null);

    const erro = await adaptadorWhatsApp
      .enviar({ ...pedido({ tipo: 'texto', texto: 'x' }), tenantId: TENANT_B })
      .catch((e) => e);

    expect(erro).toMatchObject({ codigo: 'canal_nao_encontrado', classe: 'definitivo' });
    expect(mocks.buscarCanalParaEnvio).toHaveBeenCalledWith(TENANT_B, CANAL);
    expect(mocks.enviarMensagemPelaGraph).not.toHaveBeenCalled();
  });

  it('canalId que não é uuid → canal_nao_encontrado sem consultar', async () => {
    const erro = await adaptadorWhatsApp
      .enviar({ ...pedido({ tipo: 'texto', texto: 'x' }), canalId: 'x' })
      .catch((e) => e);

    expect(erro).toMatchObject({ codigo: 'canal_nao_encontrado' });
    expect(mocks.buscarCanalParaEnvio).not.toHaveBeenCalled();
  });

  it('arquivo de outro tenant → midia_invalida, sem chamar a Meta (teste de aceite 5)', async () => {
    mocks.lerArquivoDeSaida.mockRejectedValue(
      new ErroDoCanal({ codigo: 'midia_invalida', codigoExterno: 'arquivo_indisponivel' }),
    );

    const erro = await adaptadorWhatsApp
      .enviar(pedido({ tipo: 'midia', midia: 'imagem', arquivoId: ARQUIVO }))
      .catch((e) => e);

    expect(erro).toMatchObject({ codigo: 'midia_invalida' });
    expect(mocks.subirMidiaPelaGraph).not.toHaveBeenCalled();
    expect(mocks.enviarMensagemPelaGraph).not.toHaveBeenCalled();
  });

  it('arquivo com MIME fora dos limites → midia_invalida antes do upload', async () => {
    mocks.lerArquivoDeSaida.mockResolvedValue({
      mime: 'application/pdf',
      tamanho: TAMANHO_PEQUENO,
      conteudo: new Uint8Array([1]),
    });

    const erro = await adaptadorWhatsApp
      .enviar(pedido({ tipo: 'midia', midia: 'imagem', arquivoId: ARQUIVO }))
      .catch((e) => e);

    expect(erro).toMatchObject({ codigo: 'midia_invalida', campo: 'mime' });
    expect(mocks.subirMidiaPelaGraph).not.toHaveBeenCalled();
  });

  it('upload com timeout vira rede (transitorio): a mensagem ainda não foi pedida', async () => {
    mocks.subirMidiaPelaGraph.mockRejectedValue(
      erroDaGraph({ antesDoEnvio: false }, 'TimeoutError'),
    );

    const erro = await adaptadorWhatsApp
      .enviar(pedido({ tipo: 'midia', midia: 'imagem', arquivoId: ARQUIVO }))
      .catch((e) => e);

    expect(erro).toMatchObject({
      codigo: 'rede',
      classe: 'transitorio',
      codigoExterno: 'upload:TimeoutError',
    });

    expect(mocks.enviarMensagemPelaGraph).not.toHaveBeenCalled();
  });

  it.each([
    ['inativo', { estado: 'inativo' }, 'estado_inativo'],
    ['erro', { estado: 'erro' }, 'estado_erro'],
  ])('canal %s não chama a Meta (teste de aceite 6)', async (_, extras, codigoExterno) => {
    mocks.buscarCanalParaEnvio.mockResolvedValue(canal(extras));

    const erro = await adaptadorWhatsApp
      .enviar(pedido({ tipo: 'texto', texto: 'x' }))
      .catch((e) => e);

    expect(erro).toMatchObject({ codigo: 'canal_inativo', codigoExterno });
    expect(mocks.enviarMensagemPelaGraph).not.toHaveBeenCalled();
  });

  it('módulo inativo ou flag desligada → canal_inativo', async () => {
    mocks.moduloAtivo.mockResolvedValueOnce(false);

    await expect(
      adaptadorWhatsApp.enviar(pedido({ tipo: 'texto', texto: 'x' })),
    ).rejects.toMatchObject({
      codigo: 'canal_inativo',
      codigoExterno: 'modulo_inativo',
    });

    mocks.featureAtiva.mockResolvedValueOnce(false);

    await expect(
      adaptadorWhatsApp.enviar(pedido({ tipo: 'texto', texto: 'x' })),
    ).rejects.toMatchObject({
      codigo: 'canal_inativo',
      codigoExterno: 'flag_canal_whatsapp_desligada',
    });

    expect(mocks.enviarMensagemPelaGraph).not.toHaveBeenCalled();
  });

  it('canal de outro tipo → canal_nao_suportado', async () => {
    mocks.buscarCanalParaEnvio.mockResolvedValue(canal({ tipo: 'instagram' }));

    await expect(
      adaptadorWhatsApp.enviar(pedido({ tipo: 'texto', texto: 'x' })),
    ).rejects.toMatchObject({
      codigo: 'canal_nao_suportado',
    });
  });

  it('canal sem token ou com token adulterado → token_invalido', async () => {
    mocks.buscarCanalParaEnvio.mockResolvedValueOnce(canal({ tokenCifrado: null }));

    await expect(
      adaptadorWhatsApp.enviar(pedido({ tipo: 'texto', texto: 'x' })),
    ).rejects.toMatchObject({
      codigo: 'token_invalido',
      codigoExterno: 'canal_sem_token',
    });

    mocks.buscarCanalParaEnvio.mockResolvedValueOnce(
      canal({ tokenCifrado: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' }),
    );

    await expect(
      adaptadorWhatsApp.enviar(pedido({ tipo: 'texto', texto: 'x' })),
    ).rejects.toMatchObject({
      codigo: 'token_invalido',
      codigoExterno: 'token_ilegivel',
    });
  });

  it('servidor sem CANAL_TOKEN_KEY → canal_nao_suportado (configuração)', async () => {
    const guardado = canal();

    mocks.buscarCanalParaEnvio.mockResolvedValue(guardado);
    delete process.env.CANAL_TOKEN_KEY;

    await expect(
      adaptadorWhatsApp.enviar(pedido({ tipo: 'texto', texto: 'x' })),
    ).rejects.toMatchObject({
      codigo: 'canal_nao_suportado',
      codigoExterno: 'sem_chave_do_token',
    });
  });

  it('erro da Meta vira o código do C9', async () => {
    mocks.enviarMensagemPelaGraph.mockRejectedValue(
      erroDaGraph({ status: BAD_REQUEST, codigoMeta: META_FORA_DA_JANELA }),
    );

    await expect(
      adaptadorWhatsApp.enviar(pedido({ tipo: 'texto', texto: 'x' })),
    ).rejects.toMatchObject({
      codigo: 'fora_da_janela',
      classe: 'definitivo',
      codigoExterno: 'meta:131047',
    });
  });

  it('2xx sem id da mensagem → indisponivel (incerto)', async () => {
    mocks.enviarMensagemPelaGraph.mockResolvedValue({ messages: [] });

    await expect(
      adaptadorWhatsApp.enviar(pedido({ tipo: 'texto', texto: 'x' })),
    ).rejects.toMatchObject({
      codigo: 'indisponivel',
      classe: 'incerto',
    });
  });

  it('o token não aparece em erro, retorno nem log (teste de aceite 7)', async () => {
    const erros = vi.spyOn(console, 'error').mockImplementation(() => {});
    const resultado = await adaptadorWhatsApp.enviar(pedido({ tipo: 'texto', texto: 'x' }));

    mocks.enviarMensagemPelaGraph.mockRejectedValue(
      erroDaGraph({ status: UNAUTHORIZED, codigoMeta: META_TOKEN }),
    );

    const erro = await adaptadorWhatsApp
      .enviar(pedido({ tipo: 'texto', texto: 'x' }))
      .catch((e) => e);

    await adaptadorWhatsApp
      .marcarComoLida({ tenantId: TENANT, canalId: CANAL, externalId: 'x' })
      .catch(() => {});

    mocks.enviarMensagemPelaGraph.mockRejectedValue(
      erroDaGraph({ status: BAD_REQUEST, codigoMeta: META_PARAMETRO }),
    );

    await adaptadorWhatsApp.marcarComoLida({ tenantId: TENANT, canalId: CANAL, externalId: 'x' });

    const tudo = JSON.stringify([
      resultado,
      erro.message,
      erro.stack,
      { ...erro },
      erro.cause ?? null,
      avisos.mock.calls,
      erros.mock.calls,
    ]);

    expect(tudo).not.toContain(TOKEN);
    expect(tudo).not.toContain(PARA);
    expect(avisos).toHaveBeenCalled();
  });
});

describe('marcarComoLida e indicarDigitando', () => {
  it('marcarComoLida manda status read com o id recebido', async () => {
    await adaptadorWhatsApp.marcarComoLida({
      tenantId: TENANT,
      canalId: CANAL,
      externalId: 'wamid.ENTRADA',
    });

    expect(mocks.enviarMensagemPelaGraph.mock.calls[0][0].corpo).toEqual({
      messaging_product: 'whatsapp',
      status: 'read',
      message_id: 'wamid.ENTRADA',
    });
  });

  it('indicarDigitando vai junto com o read (decisão 3)', async () => {
    await adaptadorWhatsApp.indicarDigitando({
      tenantId: TENANT,
      canalId: CANAL,
      para: PARA,
      externalId: 'wamid.ENTRADA',
    });

    expect(mocks.enviarMensagemPelaGraph.mock.calls[0][0].corpo).toEqual({
      messaging_product: 'whatsapp',
      status: 'read',
      message_id: 'wamid.ENTRADA',
      typing_indicator: { type: 'text' },
    });
  });

  it('falha comum é logada com código e ignorada', async () => {
    mocks.enviarMensagemPelaGraph.mockRejectedValue(
      erroDaGraph({ status: INTERNAL, codigoMeta: META_DESCONHECIDO }),
    );

    await expect(
      adaptadorWhatsApp.marcarComoLida({ tenantId: TENANT, canalId: CANAL, externalId: 'w' }),
    ).resolves.toBeUndefined();

    expect(avisos.mock.calls[0][0]).toContain('indisponivel (meta:131000)');
  });

  it('canal inativo também só loga', async () => {
    mocks.buscarCanalParaEnvio.mockResolvedValue(canal({ estado: 'inativo' }));

    await expect(
      adaptadorWhatsApp.indicarDigitando({
        tenantId: TENANT,
        canalId: CANAL,
        para: PARA,
        externalId: 'w',
      }),
    ).resolves.toBeUndefined();

    expect(mocks.enviarMensagemPelaGraph).not.toHaveBeenCalled();
  });

  it.each([
    [META_TOKEN, 'token_invalido'],
    [META_CONTA, 'conta_restrita'],
  ])('Meta %s → relança %s (S1-A07)', async (codigoMeta, codigo) => {
    mocks.enviarMensagemPelaGraph.mockRejectedValue(
      erroDaGraph({ status: BAD_REQUEST, codigoMeta }),
    );

    await expect(
      adaptadorWhatsApp.marcarComoLida({ tenantId: TENANT, canalId: CANAL, externalId: 'w' }),
    ).rejects.toMatchObject({ codigo });
  });
});

describe('criarTemplate (S1-F01, C10): POST /{waba_id}/message_templates', () => {
  const WABA = '555000111';
  const SUBCODIGO = 2388023;
  const template = { name: 'pedido_ok', language: 'pt_BR', category: 'UTILITY', components: [] };

  beforeEach(() => {
    mocks.buscarCanalParaEnvio.mockImplementation(async () => canal({ wabaId: WABA }));

    mocks.criarTemplatePelaGraph.mockResolvedValue({
      id: '777',
      status: 'PENDING',
      category: 'UTILITY',
    });
  });

  it('chama a Graph com a WABA do canal e o token decifrado; devolve id, status e categoria', async () => {
    const resposta = await adaptadorWhatsApp.criarTemplate({
      tenantId: TENANT,
      canalId: CANAL,
      template,
    });

    expect(resposta).toEqual({ metaTemplateId: '777', status: 'PENDING', categoria: 'UTILITY' });

    expect(mocks.criarTemplatePelaGraph).toHaveBeenCalledWith({
      graphUrl: GRAPH,
      wabaId: WABA,
      token: TOKEN,
      corpo: template,
    });
  });

  it('com id da Meta, edita em vez de criar', async () => {
    mocks.editarTemplatePelaGraph.mockResolvedValue({ success: true });

    const resposta = await adaptadorWhatsApp.criarTemplate({
      tenantId: TENANT,
      canalId: CANAL,
      template,
      metaTemplateId: '777',
    });

    expect(resposta.metaTemplateId).toBe('777');
    expect(mocks.criarTemplatePelaGraph).not.toHaveBeenCalled();

    expect(mocks.editarTemplatePelaGraph).toHaveBeenCalledWith({
      graphUrl: GRAPH,
      templateId: '777',
      token: TOKEN,
      corpo: template,
    });
  });

  it('canal sem waba_id não chama a Meta', async () => {
    mocks.buscarCanalParaEnvio.mockImplementation(async () => canal({ wabaId: null }));

    await expect(
      adaptadorWhatsApp.criarTemplate({ tenantId: TENANT, canalId: CANAL, template }),
    ).rejects.toMatchObject({ codigo: 'canal_inativo', codigoExterno: 'canal_sem_waba' });

    expect(mocks.criarTemplatePelaGraph).not.toHaveBeenCalled();
  });

  it('canal inativo ou flag desligada falham antes da rede', async () => {
    mocks.featureAtiva.mockResolvedValue(false);

    await expect(
      adaptadorWhatsApp.criarTemplate({ tenantId: TENANT, canalId: CANAL, template }),
    ).rejects.toMatchObject({ codigo: 'canal_inativo' });

    expect(mocks.criarTemplatePelaGraph).not.toHaveBeenCalled();
  });

  it('erro da Meta vira código do C9 com o subcódigo no codigoExterno', async () => {
    mocks.criarTemplatePelaGraph.mockRejectedValue(
      erroDaGraph({ status: BAD_REQUEST, codigoMeta: META_PARAMETRO, subcodigoMeta: SUBCODIGO }),
    );

    const erro = await adaptadorWhatsApp
      .criarTemplate({ tenantId: TENANT, canalId: CANAL, template })
      .catch((e) => e);

    expect(erro).toBeInstanceOf(ErroDoCanal);
    expect(erro.codigo).toBe('mensagem_invalida');
    expect(erro.codigoExterno).toBe(`meta:${META_PARAMETRO}:${SUBCODIGO}`);
  });

  it('Meta fora (5xx) e token vencido seguem a tabela do C9', async () => {
    mocks.criarTemplatePelaGraph.mockRejectedValueOnce(erroDaGraph({ status: INTERNAL }));

    mocks.criarTemplatePelaGraph.mockRejectedValueOnce(
      erroDaGraph({ status: UNAUTHORIZED, codigoMeta: META_TOKEN }),
    );

    await expect(
      adaptadorWhatsApp.criarTemplate({ tenantId: TENANT, canalId: CANAL, template }),
    ).rejects.toMatchObject({ codigo: 'indisponivel', classe: 'incerto' });

    await expect(
      adaptadorWhatsApp.criarTemplate({ tenantId: TENANT, canalId: CANAL, template }),
    ).rejects.toMatchObject({ codigo: 'token_invalido' });
  });

  it('2xx sem id é incerto', async () => {
    mocks.criarTemplatePelaGraph.mockResolvedValue({});

    await expect(
      adaptadorWhatsApp.criarTemplate({ tenantId: TENANT, canalId: CANAL, template }),
    ).rejects.toMatchObject({ codigo: 'indisponivel', codigoExterno: 'sem_id_do_template' });
  });
});
