/**
 * @file Envio de ponta a ponta com o adaptador real do WhatsApp (S1-A02): texto, botões, lista e
 * mídia saem com o corpo da Cloud API e o `external_id` volta; a Graph e o banco são falsos.
 */
import { randomBytes } from 'node:crypto';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ROLES } from '#shared/constants/index.js';

import { cifrarTokenDoCanal } from '../../services/canal-token.service.js';
import { processarEnvio, registrarMensagemDeSaida } from './envio.service.js';

const mocks = vi.hoisted(() => ({
  buscarCanalParaEnvio: vi.fn(),
  moduloAtivo: vi.fn(),
  featureAtiva: vi.fn(),
  enviarMensagemPelaGraph: vi.fn(),
  subirMidiaPelaGraph: vi.fn(),
  lerArquivoDeSaida: vi.fn(),
  buscarConversaParaEnvio: vi.fn(),
  buscarArquivoDeSaida: vi.fn(),
  inserirMensagemDeSaida: vi.fn(),
  tomarPosseDoEnvio: vi.fn(),
  concluirEnvio: vi.fn(),
  devolverParaPendente: vi.fn(),
  marcarEnvioComoFalho: vi.fn(),
  lerEstadoDoEnvio: vi.fn(),
}));

vi.mock('../../inbox/adapters/tempo-real.repository.js', async (importOriginal) => ({
  ...(await importOriginal()),
  buscarResponsavelDaConversa: vi.fn(async () => null),
}));

vi.mock('../../canais/canal-com-erro.js', () => ({
  marcarCanalComErro: vi.fn(),
  desconectaOCanal: (codigo) => ['token_invalido', 'conta_restrita'].includes(codigo),
}));

vi.mock('../../adapters/canais.repository.js', () => ({
  buscarCanalParaEnvio: mocks.buscarCanalParaEnvio,
}));

vi.mock('#core/tenant/module-access.js', () => ({ moduloAtivo: mocks.moduloAtivo }));
vi.mock('#core/tenant/feature-flags.js', () => ({ featureAtiva: mocks.featureAtiva }));

vi.mock('#core/config/env.js', () => ({
  loadEnv: () => ({ WHATSAPP_GRAPH_URL: 'https://graph.exemplo.test/v23.0' }),
}));

vi.mock('../../adapters/graph-api.provider.js', async (original) => ({
  ...(await original()),
  enviarMensagemPelaGraph: mocks.enviarMensagemPelaGraph,
  subirMidiaPelaGraph: mocks.subirMidiaPelaGraph,
}));

vi.mock('#modules/nucleo/atendimento/inbox/adapters/midia.repository.js', () => ({
  listarConversasDoArquivo: async () => [],
  buscarMidiaDaMensagem: async () => null,
}));

vi.mock('../../canais/arquivo-de-saida.js', () => ({
  lerArquivoDeSaida: mocks.lerArquivoDeSaida,
}));

// Sem assinatura configurada: o texto manual sai como foi digitado.
vi.mock('../../assinatura/adapters/assinatura.repository.js', () => ({
  lerSituacaoDaAssinatura: vi.fn(async () => null),
}));

vi.mock('../adapters/envio.repository.js', () => ({
  buscarConversaParaEnvio: mocks.buscarConversaParaEnvio,
  buscarArquivoDeSaida: mocks.buscarArquivoDeSaida,
  inserirMensagemDeSaida: mocks.inserirMensagemDeSaida,
  tomarPosseDoEnvio: mocks.tomarPosseDoEnvio,
  concluirEnvio: mocks.concluirEnvio,
  devolverParaPendente: mocks.devolverParaPendente,
  marcarEnvioComoFalho: mocks.marcarEnvioComoFalho,
  lerEstadoDoEnvio: mocks.lerEstadoDoEnvio,
}));

/**
 * Grava e processa na hora (o que o job da fila faz), sem a fila: o envio
 * pela fila (`enviarMensagem`) está em `fila-de-envio.service.test.js`.
 *
 * @param {Parameters<typeof registrarMensagemDeSaida>[0]} p
 */
async function enviarDireto(p) {
  const { mensagemId } = await registrarMensagemDeSaida(p);

  return processarEnvio({ tenantId: p.tenantId, mensagemId });
}

const BYTES_DA_CHAVE = 32;
const HORA_MS = 3_600_000;
const TENANT = '00000000-0000-4000-8000-000000000001';
const CANAL = '00000000-0000-4000-8000-0000000000c1';
const CONVERSA = '00000000-0000-4000-8000-0000000000c2';
const MENSAGEM = '00000000-0000-4000-8000-0000000000a1';
const ARQUIVO = '00000000-0000-4000-8000-0000000000f1';
const DONO = '00000000-0000-4000-8000-0000000000b1';
const NUMERO = '200000000000001';
const PARA = '5511911112222';
const TOKEN = 'EAAG-token-ficticio-secreto-do-canal';
const ID_DA_META = 'wamid.FICTICIO.SAIDA.0001';
const ID_DA_MIDIA = 'midia-meta-1';
const TAMANHO_PEQUENO = 1_000;
const BAD_REQUEST = 400;
const META_DESTINATARIO = 131026;
const ambienteOriginal = process.env.CANAL_TOKEN_KEY;

/** @param {object} mensagem */
const pedido = (mensagem) => ({
  tenantId: TENANT,
  conversaId: CONVERSA,
  mensagem,
  tipoEnvio: 'manual',
  usuarioId: DONO,
  leitor: { usuarioId: DONO, papel: ROLES.DONO },
});

/** O corpo do POST `/messages` que a Meta recebeu. */
const corpoEnviado = () => mocks.enviarMensagemPelaGraph.mock.calls[0][0].corpo;

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  process.env.CANAL_TOKEN_KEY = randomBytes(BYTES_DA_CHAVE).toString('base64');

  mocks.buscarCanalParaEnvio.mockImplementation(async () => ({
    id: CANAL,
    tipo: 'whatsapp',
    estado: 'ativo',
    phoneNumberId: NUMERO,
    tokenCifrado: cifrarTokenDoCanal(TOKEN),
  }));

  mocks.moduloAtivo.mockResolvedValue(true);
  mocks.featureAtiva.mockResolvedValue(true);
  mocks.enviarMensagemPelaGraph.mockResolvedValue({ messages: [{ id: ID_DA_META }] });
  mocks.subirMidiaPelaGraph.mockResolvedValue({ id: ID_DA_MIDIA });

  mocks.lerArquivoDeSaida.mockResolvedValue({
    mime: 'image/png',
    tamanho: TAMANHO_PEQUENO,
    conteudo: new Uint8Array([1]),
  });

  mocks.buscarConversaParaEnvio.mockResolvedValue({
    id: CONVERSA,
    canalId: CANAL,
    canalTipo: 'whatsapp',
    status: 'aberta',
    responsavelId: null,
    janelaExpiraEm: new Date(Date.now() + HORA_MS),
  });

  mocks.buscarArquivoDeSaida.mockResolvedValue({
    modulo: 'atendimento',
    estado: 'disponivel',
    mime: 'image/png',
    tamanho: TAMANHO_PEQUENO,
  });

  mocks.inserirMensagemDeSaida.mockResolvedValue({ id: MENSAGEM, criadaEm: new Date() });

  mocks.tomarPosseDoEnvio.mockImplementation(async () => ({
    mensagemId: MENSAGEM,
    canalId: CANAL,
    canalTipo: 'whatsapp',
    para: PARA,
    mensagem: mocks.inserirMensagemDeSaida.mock.calls.at(-1)[1].conteudoSaida,
  }));

  mocks.concluirEnvio.mockResolvedValue(true);

  mocks.lerEstadoDoEnvio.mockImplementation(async () => ({
    envioEstado: 'enviado',
    statusEntrega: 'enviado',
    externalId: mocks.concluirEnvio.mock.calls.at(-1)?.[2] ?? null,
    erroCodigo: null,
  }));
});

afterEach(() => {
  process.env.CANAL_TOKEN_KEY = ambienteOriginal;
  vi.restoreAllMocks();
});

describe('envio pelo WhatsApp oficial (adaptador real)', () => {
  it('texto: corpo da Cloud API com a referencia e o external_id guardado', async () => {
    const resultado = await enviarDireto(pedido({ tipo: 'texto', texto: 'Olá!' }));

    expect(corpoEnviado()).toEqual({
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: PARA,
      type: 'text',
      text: { body: 'Olá!', preview_url: false },
      biz_opaque_callback_data: MENSAGEM,
    });

    expect(mocks.concluirEnvio).toHaveBeenCalledWith(TENANT, MENSAGEM, ID_DA_META);
    expect(resultado).toMatchObject({ envioEstado: 'enviado', externalId: ID_DA_META });
  });

  it('botões (ENT-06): interactive button com os ids e títulos', async () => {
    await enviarDireto(
      pedido({
        tipo: 'botoes',
        texto: 'Confirma o horário?',
        botoes: [
          { id: 'sim', titulo: 'Sim' },
          { id: 'nao', titulo: 'Não' },
        ],
      }),
    );

    expect(corpoEnviado()).toMatchObject({
      type: 'interactive',
      interactive: {
        type: 'button',
        body: { text: 'Confirma o horário?' },
        action: {
          buttons: [
            { type: 'reply', reply: { id: 'sim', title: 'Sim' } },
            { type: 'reply', reply: { id: 'nao', title: 'Não' } },
          ],
        },
      },
    });
  });

  it('lista (ENT-06): interactive list com seções e itens', async () => {
    await enviarDireto(
      pedido({
        tipo: 'lista',
        texto: 'Escolha',
        rotuloDoBotao: 'Ver opções',
        secoes: [{ titulo: 'Serviços', itens: [{ id: 'corte', titulo: 'Corte' }] }],
      }),
    );

    expect(corpoEnviado()).toMatchObject({
      type: 'interactive',
      interactive: {
        type: 'list',
        action: {
          button: 'Ver opções',
          sections: [{ title: 'Serviços', rows: [{ id: 'corte', title: 'Corte' }] }],
        },
      },
    });
  });

  it('mídia: lida do armazenamento (C5), subida à Meta e enviada por id', async () => {
    await enviarDireto(
      pedido({ tipo: 'midia', midia: 'imagem', arquivoId: ARQUIVO, legenda: 'Catálogo' }),
    );

    expect(mocks.lerArquivoDeSaida).toHaveBeenCalledWith({ tenantId: TENANT, arquivoId: ARQUIVO });

    expect(corpoEnviado()).toMatchObject({
      type: 'image',
      image: { id: ID_DA_MIDIA, caption: 'Catálogo' },
    });
  });

  it('a Meta recusa (131026): falhou com o código do C9 e o da Meta à parte', async () => {
    const { ErroDaGraph } = await import('../../adapters/graph-api.provider.js');

    mocks.enviarMensagemPelaGraph.mockRejectedValue(
      new ErroDaGraph('http_400', false, undefined, {
        status: BAD_REQUEST,
        codigoMeta: META_DESTINATARIO,
      }),
    );

    await enviarDireto(pedido({ tipo: 'texto', texto: 'Oi' }));

    expect(mocks.marcarEnvioComoFalho).toHaveBeenCalledWith(TENANT, MENSAGEM, {
      erroCodigo: 'destinatario_invalido',
      erroExterno: 'meta:131026',
    });
  });

  it('canal inativo: não chama a Meta e a mensagem falha com canal_inativo', async () => {
    mocks.buscarCanalParaEnvio.mockImplementation(async () => ({
      id: CANAL,
      tipo: 'whatsapp',
      estado: 'inativo',
      phoneNumberId: NUMERO,
      tokenCifrado: cifrarTokenDoCanal(TOKEN),
    }));

    await enviarDireto(pedido({ tipo: 'texto', texto: 'Oi' }));

    expect(mocks.enviarMensagemPelaGraph).not.toHaveBeenCalled();

    expect(mocks.marcarEnvioComoFalho).toHaveBeenCalledWith(TENANT, MENSAGEM, {
      erroCodigo: 'canal_inativo',
      erroExterno: 'estado_inativo',
    });
  });
});
