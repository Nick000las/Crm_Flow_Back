import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AppError } from '#core/errors/app-error.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';

import { ID_DA_SAIDA, PHONE_NUMBER_ID, valueDaFixture, WA_ID } from '../__fixtures__/index.js';
import {
  ANTERIORES_DO_STATUS,
  JANELA_DE_SERVICO_MS,
  MOTIVOS_DE_DESCARTE,
  STATUS_DE_ENTREGA,
  TAMANHO_MAXIMO_DE_TEXTO_DE_SAIDA,
  TIPOS_DA_MENSAGEM,
  TIPOS_DE_ENVIO,
} from '../constants.js';
import { CONFIRMACAO_DO_OPT_OUT } from '../envio/constants.js';
import {
  ehPalavraDeSaida,
  mapearMensagem,
  mapearStatus,
  nomesDosContatos,
  normalizarPalavra,
  processarEntrada,
} from './entrada.service.js';

const mocks = vi.hoisted(() => ({
  buscarCanalPorNumero: vi.fn(),
  gravarMensagemDeEntrada: vi.fn(),
  ligarPessoaAoContato: vi.fn(),
  atualizarStatusDeEntrega: vi.fn(),
  enfileirarMidia: vi.fn(),
  moduloAtivo: vi.fn(),
  featureAtiva: vi.fn(),
  buscarUsuarioBot: vi.fn(),
  obterApiPublica: vi.fn(),
  identificarOuCriarPessoa: vi.fn(),
  registrarOptOut: vi.fn(),
  podeReceberMarketing: vi.fn(),
  lerSaidasDoContato: vi.fn(),
  marcarSaidasAplicadas: vi.fn(),
  enviarMensagem: vi.fn(),
  avisarConversa: vi.fn(),
  pedirRespostaDoBot: vi.fn(),
  listarConversasAbertasDaPessoa: vi.fn(),
  ehWhatsappDeTeste: vi.fn(),
  responderPesquisa: vi.fn(),
  rotearConversaNova: vi.fn(),
}));

vi.mock('../pesquisa-de-satisfacao/services/pesquisa.service.js', () => ({
  responderPesquisa: mocks.responderPesquisa,
}));

vi.mock('../testes-do-bot/whatsapp-de-teste.publico.js', () => ({
  ehWhatsappDeTeste: mocks.ehWhatsappDeTeste,
}));

vi.mock('../roteamento/roteamento.publico.js', () => ({
  rotearConversaNova: mocks.rotearConversaNova,
}));

vi.mock('../bot/services/pedido.service.js', () => ({
  pedirRespostaDoBot: mocks.pedirRespostaDoBot,
}));

vi.mock('../inbox/tempo-real.publico.js', async (importOriginal) => ({
  ...(await importOriginal()),
  avisarConversa: mocks.avisarConversa,
}));

vi.mock('../canais/canal-com-erro.js', () => ({
  marcarCanalComErro: vi.fn(),
  desconectaOCanal: (codigo) => ['token_invalido', 'conta_restrita'].includes(codigo),
}));

vi.mock('../adapters/canais.repository.js', () => ({
  buscarCanalPorNumero: mocks.buscarCanalPorNumero,
}));

vi.mock('../adapters/entrada.repository.js', () => ({
  gravarMensagemDeEntrada: mocks.gravarMensagemDeEntrada,
  ligarPessoaAoContato: mocks.ligarPessoaAoContato,
  atualizarStatusDeEntrega: mocks.atualizarStatusDeEntrega,
  lerSaidasDoContato: mocks.lerSaidasDoContato,
  marcarSaidasAplicadas: mocks.marcarSaidasAplicadas,
}));

vi.mock('../adapters/conversas-da-pessoa.repository.js', () => ({
  listarConversasAbertasDaPessoa: mocks.listarConversasAbertasDaPessoa,
}));

vi.mock('../envio/services/envio.service.js', () => ({ enviarMensagem: mocks.enviarMensagem }));
vi.mock('../adapters/filas.repository.js', () => ({ enfileirarMidia: mocks.enfileirarMidia }));
vi.mock('#core/tenant/module-access.js', () => ({ moduloAtivo: mocks.moduloAtivo }));
vi.mock('#core/tenant/feature-flags.js', () => ({ featureAtiva: mocks.featureAtiva }));
vi.mock('#core/tenant/usuario-bot.js', () => ({ buscarUsuarioBot: mocks.buscarUsuarioBot }));
vi.mock('#core/registry/modules.js', () => ({ obterApiPublica: mocks.obterApiPublica }));

const TENANT = '00000000-0000-4000-8000-000000000001';
const CANAL = '00000000-0000-4000-8000-0000000000c1';
const BOT = '00000000-0000-4000-8000-0000000000b0';
const PESSOA = '00000000-0000-4000-8000-0000000000e1';
const MENSAGEM = '00000000-0000-4000-8000-0000000000a1';
const CONTATO = '00000000-0000-4000-8000-0000000000a2';
const CONVERSA = '00000000-0000-4000-8000-0000000000a3';
const ANTERIOR = '00000000-0000-4000-8000-0000000000a4';
const SEGUNDOS = 1_764_000_000;
const MS = 1_000;
const UMA_HORA_EM_S = 3_600;
const DOBRO = 2;
const CODIGO_DA_META = 131026;
const CODIGO_FORA_DA_TABELA = 999_999;
const AGORA = new Date((SEGUNDOS + UMA_HORA_EM_S) * MS);
const ATOR_BOT = { tenantId: TENANT, usuarioId: BOT, papel: ROLES.BOT, origem: 'bot' };

/** @template T @param {T} valor @returns {T} */
const clonar = (valor) => JSON.parse(JSON.stringify(valor));

/**
 * `gravarMensagemDeEntrada` falso: devolve a mensagem como gravada (tipo e
 * conteúdo do que veio), com `extra` por cima.
 *
 * @param {object} [extra]
 */
const gravada =
  (extra = {}) =>
  async (_tenantId, dados) => ({
    inserida: true,
    mensagemId: MENSAGEM,
    tipo: dados.tipo,
    conteudo: dados.conteudo,
    arquivoId: null,
    erroCodigo: null,
    contato: { id: CONTATO, leadId: null },
    conversa: { id: CONVERSA, leadId: null },
    ...extra,
  });

/** @param {string | null} leadId */
const comPessoa = (leadId, leadDaConversa = leadId) => ({
  contato: { id: CONTATO, leadId },
  conversa: { id: CONVERSA, leadId: leadDaConversa },
});

const ERRO_ESPERADO = () =>
  new AppError({ statusCode: HTTP_STATUS.FORBIDDEN, code: 'MODULE_NOT_ENABLED', message: 'x' });

/** value de texto com o corpo dado. @param {string} corpo */
function valueDeTexto(corpo) {
  const value = clonar(valueDaFixture('texto'));

  value.messages[0].text.body = corpo;

  return value;
}

describe('palavra de saída (normalização)', () => {
  it.each(['PARAR', 'parar', '  Parar  ', 'sair', 'Stop', 'párar\n'])(
    '"%s" é palavra de saída',
    (texto) => {
      expect(ehPalavraDeSaida(texto)).toBe(true);
    },
  );

  it.each([
    'Parar.',
    'parar!',
    'PARAR!!!',
    'Stop 🙏',
    '🛑 parar 🛑',
    '*Sair*',
    '_parar_',
    '"PARAR"',
    '... parar ...',
    'parar 👍🏽',
    'Sair ❤️',
    'stop 👨‍👩‍👧',
  ])('"%s" é palavra de saída (pontuação e emoji nas pontas não contam)', (texto) => {
    expect(ehPalavraDeSaida(texto)).toBe(true);
  });

  it.each([
    'parar agora',
    'quero sair',
    'quero cancelar o pedido',
    'quero cancelar o agendamento',
    'CANCELAR',
    'cancelar',
    'Cancelár',
    'Cancelar, não!',
    'pa.rar',
    'par🙏ar',
    '🙏',
    '!!!',
    'S A I R',
    '',
    'stopp',
    `parar${'!'.repeat(TAMANHO_MAXIMO_DE_TEXTO_DE_SAIDA)}`,
  ])('"%s" não é (tem de ser o texto inteiro)', (texto) => {
    expect(ehPalavraDeSaida(texto)).toBe(false);
  });

  it('não texto nunca é', () => {
    expect(ehPalavraDeSaida(null)).toBe(false);
    expect(ehPalavraDeSaida(undefined)).toBe(false);
  });

  it('normaliza: tira espaços das pontas e acento, maiúsculas', () => {
    expect(normalizarPalavra('  ação ')).toBe('ACAO');
  });
});

describe('mapeamento de tipos da Meta', () => {
  const nomes = nomesDosContatos(valueDaFixture('texto').contacts);

  it('texto: conteúdo = text.body, horário = timestamp (s), janela de 24 h', () => {
    const mensagem = mapearMensagem(valueDaFixture('texto').messages[0], nomes, AGORA);

    expect(mensagem).toEqual({
      externalId: 'wamid.FICTICIO.TEXTO.0001',
      waId: WA_ID,
      nomePerfil: 'Cliente Fictício',
      tipo: TIPOS_DA_MENSAGEM.TEXTO,
      tipoExterno: 'text',
      conteudo: 'Olá, quero saber o preço',
      recebidaEm: new Date(SEGUNDOS * MS),
      janelaAte: new Date(SEGUNDOS * MS + JANELA_DE_SERVICO_MS),
      midia: null,
      respostaId: null,
      origem: null,
    });
  });

  it('imagem: legenda no conteúdo, id e mime da mídia para o job', () => {
    const mensagem = mapearMensagem(valueDaFixture('imagem').messages[0], nomes, AGORA);

    expect(mensagem).toMatchObject({
      tipo: TIPOS_DA_MENSAGEM.IMAGEM,
      tipoExterno: 'image',
      conteudo: 'Foto do produto',
      midia: { mediaId: '300000000000001', mime: 'image/jpeg' },
    });
  });

  it.each([
    ['audio', TIPOS_DA_MENSAGEM.AUDIO],
    ['video', TIPOS_DA_MENSAGEM.VIDEO],
    ['document', TIPOS_DA_MENSAGEM.DOCUMENTO],
  ])('%s → %s, sem legenda: conteúdo nulo', (type, tipo) => {
    const bruta = {
      id: 'w1',
      from: WA_ID,
      timestamp: String(SEGUNDOS),
      type,
      [type]: { id: 'm1' },
    };

    expect(mapearMensagem(bruta, nomes, AGORA)).toMatchObject({
      tipo,
      conteudo: null,
      midia: { mediaId: 'm1', mime: null },
    });
  });

  it.each(['sticker', 'location', 'contacts', 'reaction', 'button', 'interactive', 'unsupported'])(
    '%s → outro, com tipo_externo e sem conteúdo',
    (type) => {
      const bruta = {
        id: 'w1',
        from: WA_ID,
        timestamp: String(SEGUNDOS),
        type,
        [type]: { emoji: 'x', id: 'y' },
      };

      expect(mapearMensagem(bruta, nomes, AGORA)).toMatchObject({
        tipo: TIPOS_DA_MENSAGEM.OUTRO,
        tipoExterno: type,
        conteudo: null,
        midia: null,
        respostaId: null,
      });
    },
  );

  it('figurinha da fixture vira outro', () => {
    const mensagem = mapearMensagem(valueDaFixture('figurinha').messages[0], nomes, AGORA);

    expect(mensagem).toMatchObject({ tipo: TIPOS_DA_MENSAGEM.OUTRO, tipoExterno: 'sticker' });
  });

  it('dado faltando: null (o item é descartado)', () => {
    const base = { id: 'w1', from: WA_ID, timestamp: String(SEGUNDOS), type: 'text' };

    expect(mapearMensagem({ ...base, text: {} }, nomes, AGORA)).toBeNull();

    expect(
      mapearMensagem({ ...base, id: undefined, text: { body: 'x' } }, nomes, AGORA),
    ).toBeNull();

    expect(mapearMensagem({ ...base, from: '', text: { body: 'x' } }, nomes, AGORA)).toBeNull();

    expect(
      mapearMensagem({ ...base, timestamp: 'x', text: { body: 'x' } }, nomes, AGORA),
    ).toBeNull();

    expect(
      mapearMensagem({ ...base, timestamp: '', text: { body: 'x' } }, nomes, AGORA),
    ).toBeNull();

    expect(mapearMensagem({ ...base, type: 'image', image: {} }, nomes, AGORA)).toBeNull();
    expect(mapearMensagem(null, nomes, AGORA)).toBeNull();
  });

  it('timestamp no futuro não passa de agora', () => {
    const bruta = {
      id: 'w1',
      from: WA_ID,
      timestamp: String(SEGUNDOS * DOBRO),
      type: 'text',
      text: { body: 'x' },
    };

    expect(mapearMensagem(bruta, nomes, AGORA)?.recebidaEm).toEqual(AGORA);
  });
});

describe('ordem do status de entrega', () => {
  it('nunca regride: enviado < entregue < lido; falhou só antes de lido', () => {
    expect(ANTERIORES_DO_STATUS[STATUS_DE_ENTREGA.ENVIADO]).toEqual([]);
    expect(ANTERIORES_DO_STATUS[STATUS_DE_ENTREGA.ENTREGUE]).toEqual([STATUS_DE_ENTREGA.ENVIADO]);

    expect(ANTERIORES_DO_STATUS[STATUS_DE_ENTREGA.LIDO]).toEqual([
      STATUS_DE_ENTREGA.ENVIADO,
      STATUS_DE_ENTREGA.ENTREGUE,
    ]);

    expect(ANTERIORES_DO_STATUS[STATUS_DE_ENTREGA.FALHOU]).not.toContain(STATUS_DE_ENTREGA.LIDO);
    expect(ANTERIORES_DO_STATUS[STATUS_DE_ENTREGA.LIDO]).not.toContain(STATUS_DE_ENTREGA.FALHOU);
  });

  it.each([
    ['sent', STATUS_DE_ENTREGA.ENVIADO],
    ['delivered', STATUS_DE_ENTREGA.ENTREGUE],
    ['read', STATUS_DE_ENTREGA.LIDO],
  ])('%s → %s, sem erro', (status, destino) => {
    const valor = valueDaFixture(/** @type {any} */ (`status-${status}`)).statuses[0];

    expect(mapearStatus(valor)).toEqual({
      externalId: ID_DA_SAIDA,
      status: destino,
      anteriores: ANTERIORES_DO_STATUS[destino],
      erroCodigo: null,
      erroExterno: null,
      referencia: null,
    });
  });

  it('failed → falhou, com o código do C9 e o da Meta à parte (decisão 4 do C9)', () => {
    const bruto = { id: 'w1', status: 'failed', errors: [{ code: CODIGO_DA_META, title: 'x' }] };

    expect(mapearStatus(bruto)).toMatchObject({
      status: STATUS_DE_ENTREGA.FALHOU,
      erroCodigo: 'destinatario_invalido',
      erroExterno: `meta:${CODIGO_DA_META}`,
    });
  });

  it('failed com código fora da tabela: mensagem_invalida, com o número cru', () => {
    const bruto = { id: 'w1', status: 'failed', errors: [{ code: CODIGO_FORA_DA_TABELA }] };

    expect(mapearStatus(bruto)).toMatchObject({
      erroCodigo: 'mensagem_invalida',
      erroExterno: 'meta:999999',
    });
  });

  it('failed sem errors[0].code: sem código', () => {
    expect(mapearStatus({ id: 'w1', status: 'failed' })).toMatchObject({
      status: STATUS_DE_ENTREGA.FALHOU,
      erroCodigo: null,
      erroExterno: null,
    });
  });

  it('o código de erro só entra no failed', () => {
    const bruto = { id: 'w1', status: 'delivered', errors: [{ code: CODIGO_DA_META }] };

    expect(mapearStatus(bruto)).toMatchObject({ erroCodigo: null, erroExterno: null });
  });

  it('referencia: o biz_opaque_callback_data só quando é um id (uuid)', () => {
    const referencia = '00000000-0000-4000-8000-0000000000f1';

    expect(
      mapearStatus({ id: 'w1', status: 'sent', biz_opaque_callback_data: referencia }),
    ).toMatchObject({ referencia });

    for (const eco of ['texto livre', CODIGO_DA_META, null, '']) {
      expect(
        mapearStatus({ id: 'w1', status: 'sent', biz_opaque_callback_data: eco }),
      ).toMatchObject({ referencia: null });
    }
  });

  it('status desconhecido ou sem id: null', () => {
    expect(mapearStatus({ id: 'w1', status: 'deleted' })).toBeNull();
    expect(mapearStatus({ id: 'w1', status: 'constructor' })).toBeNull();
    expect(mapearStatus({ status: 'read' })).toBeNull();
  });
});

describe('processarEntrada', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.buscarCanalPorNumero.mockResolvedValue({ id: CANAL, tenantId: TENANT, estado: 'ativo' });
    mocks.moduloAtivo.mockResolvedValue(true);
    mocks.featureAtiva.mockResolvedValue(true);
    mocks.buscarUsuarioBot.mockResolvedValue(BOT);

    mocks.obterApiPublica.mockReturnValue({
      identificarOuCriarPessoa: mocks.identificarOuCriarPessoa,
      registrarOptOut: mocks.registrarOptOut,
      podeReceberMarketing: mocks.podeReceberMarketing,
    });

    mocks.identificarOuCriarPessoa.mockResolvedValue({ pessoaId: PESSOA });
    mocks.ehWhatsappDeTeste.mockResolvedValue(false);
    mocks.responderPesquisa.mockResolvedValue(null);
    mocks.registrarOptOut.mockResolvedValue({ ok: true });
    mocks.podeReceberMarketing.mockResolvedValue({ permitido: true });

    // Como o banco: a mensagem recém-gravada é a única ainda sem marca de aplicada.
    mocks.lerSaidasDoContato.mockImplementation(async () => {
      const { conteudo } = await mocks.gravarMensagemDeEntrada.mock.results.at(-1).value;

      return conteudo ? [{ id: MENSAGEM, conteudo }] : [];
    });

    mocks.marcarSaidasAplicadas.mockResolvedValue(undefined);
    mocks.enviarMensagem.mockResolvedValue({ mensagemId: 'x' });
    mocks.gravarMensagemDeEntrada.mockImplementation(gravada());
    mocks.ligarPessoaAoContato.mockResolvedValue(undefined);
    mocks.enfileirarMidia.mockResolvedValue(undefined);

    mocks.atualizarStatusDeEntrega.mockResolvedValue({
      mensagemId: MENSAGEM,
      conversaId: CONVERSA,
      mudou: true,
    });

    mocks.avisarConversa.mockResolvedValue(undefined);
    mocks.pedirRespostaDoBot.mockResolvedValue(true);
  });

  /** Nenhum log leva telefone, nome ou texto. */
  const logs = () =>
    [console.info, console.warn, console.error]
      .flatMap((fn) => vi.mocked(fn).mock.calls)
      .flat()
      .join(' ');

  it('número desconhecido: descarta, nada gravado, log só com ids', async () => {
    mocks.buscarCanalPorNumero.mockResolvedValue(null);

    const relatorio = await processarEntrada(valueDaFixture('texto'), { agora: AGORA });

    expect(relatorio).toEqual({ descartado: MOTIVOS_DE_DESCARTE.NUMERO_DESCONHECIDO });
    expect(mocks.buscarCanalPorNumero).toHaveBeenCalledWith(PHONE_NUMBER_ID);
    expect(mocks.gravarMensagemDeEntrada).not.toHaveBeenCalled();
    expect(logs()).toContain(PHONE_NUMBER_ID);
    expect(logs()).not.toContain(WA_ID);
  });

  it.each([
    ['módulo inativo', () => mocks.moduloAtivo.mockResolvedValue(false), 'MODULO_INATIVO'],
    [
      'flag do canal desligada',
      () => mocks.featureAtiva.mockResolvedValue(false),
      'CANAL_WHATSAPP_DESLIGADO',
    ],
    [
      'canal inativo',
      () =>
        mocks.buscarCanalPorNumero.mockResolvedValue({
          id: CANAL,
          tenantId: TENANT,
          estado: 'inativo',
        }),
      'CANAL_INATIVO',
    ],
  ])('%s: descarta sem gravar', async (_caso, preparar, motivo) => {
    preparar();

    const relatorio = await processarEntrada(valueDaFixture('texto'), { agora: AGORA });

    expect(relatorio).toEqual({ descartado: MOTIVOS_DE_DESCARTE[motivo] });
    expect(mocks.gravarMensagemDeEntrada).not.toHaveBeenCalled();
    expect(mocks.atualizarStatusDeEntrega).not.toHaveBeenCalled();
  });

  it('sem phone_number_id: descarta', async () => {
    expect(await processarEntrada({ messages: [] })).toEqual({
      descartado: MOTIVOS_DE_DESCARTE.SEM_NUMERO,
    });

    expect(mocks.buscarCanalPorNumero).not.toHaveBeenCalled();
  });

  it('número de teste do dono (S2-A17): grava, pede o bot e NÃO cria nem liga pessoa', async () => {
    mocks.ehWhatsappDeTeste.mockResolvedValue(true);

    const relatorio = await processarEntrada(valueDaFixture('texto'), { agora: AGORA });

    expect(relatorio).toEqual({ gravadas: 1, repetidas: 0, invalidas: 0, statusAtualizados: 0 });
    expect(mocks.ehWhatsappDeTeste).toHaveBeenCalledWith(TENANT, WA_ID);
    expect(mocks.identificarOuCriarPessoa).not.toHaveBeenCalled();
    expect(mocks.ligarPessoaAoContato).not.toHaveBeenCalled();

    expect(mocks.pedirRespostaDoBot).toHaveBeenCalledWith({
      tenantId: TENANT,
      mensagemId: MENSAGEM,
    });
  });

  it('texto novo: grava no tenant do canal e liga a pessoa pelo telefone (ator BOT)', async () => {
    const relatorio = await processarEntrada(valueDaFixture('texto'), { agora: AGORA });

    expect(relatorio).toEqual({ gravadas: 1, repetidas: 0, invalidas: 0, statusAtualizados: 0 });

    expect(mocks.gravarMensagemDeEntrada).toHaveBeenCalledWith(
      TENANT,
      expect.objectContaining({
        canalId: CANAL,
        waId: WA_ID,
        externalId: 'wamid.FICTICIO.TEXTO.0001',
        tipo: TIPOS_DA_MENSAGEM.TEXTO,
      }),
    );

    expect(mocks.identificarOuCriarPessoa).toHaveBeenCalledWith(ATOR_BOT, {
      canal: 'whatsapp',
      telefone: `+${WA_ID}`,
      nome: 'Cliente Fictício',
    });

    expect(mocks.ligarPessoaAoContato).toHaveBeenCalledWith(TENANT, {
      contatoId: CONTATO,
      conversaId: CONVERSA,
      pessoaId: PESSOA,
    });

    expect(mocks.registrarOptOut).not.toHaveBeenCalled();
    expect(mocks.enfileirarMidia).not.toHaveBeenCalled();
    expect(logs()).not.toContain(WA_ID);
    expect(logs()).not.toContain('Cliente');
  });

  it('S3-C02: conversa que nasceu agora pede o roteamento da conversa nova, depois da pessoa', async () => {
    mocks.gravarMensagemDeEntrada.mockImplementation(
      gravada({ conversa: { id: CONVERSA, leadId: null, criada: true } }),
    );

    await processarEntrada(valueDaFixture('texto'), { agora: AGORA });

    expect(mocks.rotearConversaNova).toHaveBeenCalledTimes(1);

    expect(mocks.rotearConversaNova).toHaveBeenCalledWith({
      tenantId: TENANT,
      conversaId: CONVERSA,
      canalId: CANAL,
    });

    expect(mocks.ligarPessoaAoContato.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.rotearConversaNova.mock.invocationCallOrder[0],
    );
  });

  it('S3-C02: mensagem em conversa que já existia não pede o roteamento', async () => {
    await processarEntrada(valueDaFixture('texto'), { agora: AGORA });

    expect(mocks.rotearConversaNova).not.toHaveBeenCalled();
  });

  it('S3-C02: mensagem repetida (nada gravado) não pede o roteamento', async () => {
    mocks.gravarMensagemDeEntrada.mockImplementation(
      gravada({ inserida: false, conversa: { id: CONVERSA, leadId: null, criada: true } }),
    );

    await processarEntrada(valueDaFixture('texto'), { agora: AGORA });

    expect(mocks.rotearConversaNova).not.toHaveBeenCalled();
  });

  it('S1-B11: pessoa arquivada na identificação liga a conversa e avisa o inbox', async () => {
    mocks.identificarOuCriarPessoa.mockResolvedValue({ pessoaId: PESSOA, situacao: 'arquivada' });
    mocks.listarConversasAbertasDaPessoa.mockResolvedValue([CONVERSA]);

    await processarEntrada(valueDaFixture('texto'), { agora: AGORA });

    expect(mocks.ligarPessoaAoContato).toHaveBeenCalled();

    expect(mocks.avisarConversa).toHaveBeenCalledWith(TENANT, CONVERSA, 'aviso', {
      codigo: 'pessoa_arquivada',
    });
  });

  it('pessoa ativa: nenhum aviso de arquivada', async () => {
    mocks.identificarOuCriarPessoa.mockResolvedValue({ pessoaId: PESSOA, situacao: 'ativa' });

    await processarEntrada(valueDaFixture('texto'), { agora: AGORA });

    expect(mocks.listarConversasAbertasDaPessoa).not.toHaveBeenCalled();
  });

  it('sem nome de perfil: cria só com o telefone', async () => {
    mocks.gravarMensagemDeEntrada.mockImplementation(gravada());

    const value = valueDaFixture('texto');

    delete value.contacts[0].profile;

    await processarEntrada(value, { agora: AGORA });

    expect(mocks.identificarOuCriarPessoa).toHaveBeenCalledWith(ATOR_BOT, {
      canal: 'whatsapp',
      telefone: `+${WA_ID}`,
    });
  });

  it('repetida com tudo feito: conta como repetida e não refaz nada', async () => {
    mocks.gravarMensagemDeEntrada.mockImplementation(
      gravada({ inserida: false, ...comPessoa(PESSOA) }),
    );

    const relatorio = await processarEntrada(valueDaFixture('texto'), { agora: AGORA });

    expect(relatorio).toMatchObject({ gravadas: 0, repetidas: 1 });
    expect(mocks.identificarOuCriarPessoa).not.toHaveBeenCalled();
    expect(mocks.ligarPessoaAoContato).not.toHaveBeenCalled();
    expect(mocks.registrarOptOut).not.toHaveBeenCalled();
  });

  it('repetida liga a pessoa que faltou', async () => {
    mocks.gravarMensagemDeEntrada.mockImplementation(gravada({ inserida: false }));
    await processarEntrada(valueDaFixture('texto'), { agora: AGORA });

    expect(mocks.identificarOuCriarPessoa).toHaveBeenCalledWith(ATOR_BOT, {
      canal: 'whatsapp',
      telefone: `+${WA_ID}`,
      nome: 'Cliente Fictício',
    });

    expect(mocks.ligarPessoaAoContato).toHaveBeenCalledWith(TENANT, {
      contatoId: CONTATO,
      conversaId: CONVERSA,
      pessoaId: PESSOA,
    });
  });

  it('repetida refaz o PARAR (o CRM mantém a primeira data)', async () => {
    mocks.gravarMensagemDeEntrada.mockImplementation(
      gravada({ inserida: false, ...comPessoa(PESSOA) }),
    );

    await processarEntrada(valueDeTexto('PARAR'), { agora: AGORA });
    expect(mocks.registrarOptOut).toHaveBeenCalledWith(ATOR_BOT, PESSOA, { origem: 'whatsapp' });
  });

  it('o opt-out usa o conteúdo gravado, não o do payload repetido', async () => {
    mocks.gravarMensagemDeEntrada.mockImplementation(
      gravada({ inserida: false, conteudo: 'oi', ...comPessoa(PESSOA) }),
    );

    await processarEntrada(valueDeTexto('PARAR'), { agora: AGORA });
    expect(mocks.registrarOptOut).not.toHaveBeenCalled();
  });

  it('repetida não reenfileira mídia que já tem arquivo ou erro', async () => {
    for (const extra of [{ arquivoId: 'arq-1' }, { erroCodigo: 'midia_indisponivel' }]) {
      mocks.gravarMensagemDeEntrada.mockImplementation(
        gravada({ inserida: false, ...comPessoa(PESSOA), ...extra }),
      );

      await processarEntrada(valueDaFixture('imagem'), { agora: AGORA });
    }

    expect(mocks.enfileirarMidia).not.toHaveBeenCalled();
  });

  it('repetida de mídia ainda sem arquivo: pede de novo', async () => {
    mocks.gravarMensagemDeEntrada.mockImplementation(
      gravada({ inserida: false, ...comPessoa(PESSOA) }),
    );

    await processarEntrada(valueDaFixture('imagem'), { agora: AGORA });
    expect(mocks.enfileirarMidia).toHaveBeenCalledTimes(1);
  });

  it('contato que já tem pessoa: não pergunta ao CRM', async () => {
    mocks.gravarMensagemDeEntrada.mockImplementation(gravada(comPessoa(PESSOA)));
    await processarEntrada(valueDaFixture('texto'), { agora: AGORA });
    expect(mocks.identificarOuCriarPessoa).not.toHaveBeenCalled();
    expect(mocks.ligarPessoaAoContato).not.toHaveBeenCalled();
  });

  it('contato com pessoa e conversa sem: completa a conversa', async () => {
    mocks.gravarMensagemDeEntrada.mockImplementation(gravada(comPessoa(PESSOA, null)));
    await processarEntrada(valueDaFixture('texto'), { agora: AGORA });
    expect(mocks.identificarOuCriarPessoa).not.toHaveBeenCalled();

    expect(mocks.ligarPessoaAoContato).toHaveBeenCalledWith(TENANT, {
      contatoId: CONTATO,
      conversaId: CONVERSA,
      pessoaId: PESSOA,
    });
  });

  it.each([
    ['sem bot', () => mocks.buscarUsuarioBot.mockResolvedValue(null)],
    [
      'sem a API do CRM',
      () =>
        mocks.obterApiPublica.mockImplementation(() => {
          throw new Error('Módulo "crm" não registrado');
        }),
    ],
    [
      'CRM inativo (AppError)',
      () => mocks.identificarOuCriarPessoa.mockRejectedValue(ERRO_ESPERADO()),
    ],
    [
      'duplicidade sem pessoa',
      () =>
        mocks.identificarOuCriarPessoa.mockResolvedValue({
          pessoaId: null,
          duplicidade: { acao: 'x' },
        }),
    ],
  ])('%s: grava e segue sem ligar', async (_caso, preparar) => {
    preparar();

    const relatorio = await processarEntrada(valueDaFixture('texto'), { agora: AGORA });

    expect(relatorio).toMatchObject({ gravadas: 1 });
    expect(mocks.ligarPessoaAoContato).not.toHaveBeenCalled();
  });

  it('"Parar" de contato com pessoa: opt-out pelo bot com origem whatsapp', async () => {
    await processarEntrada(valueDeTexto('  Parar '), { agora: AGORA });
    expect(mocks.registrarOptOut).toHaveBeenCalledWith(ATOR_BOT, PESSOA, { origem: 'whatsapp' });
  });

  it('palavra de saída sem pessoa ligada: nada no CRM', async () => {
    mocks.identificarOuCriarPessoa.mockResolvedValue({ pessoaId: null });
    await processarEntrada(valueDeTexto('SAIR'), { agora: AGORA });
    expect(mocks.registrarOptOut).not.toHaveBeenCalled();
  });

  describe('S1-B05: confirmação do opt-out ao cliente', () => {
    it('opt-out novo: uma confirmação em texto, pelo envio normal, na conversa da mensagem', async () => {
      await processarEntrada(valueDeTexto('PARAR'), { agora: AGORA });

      expect(mocks.enviarMensagem).toHaveBeenCalledTimes(1);

      expect(mocks.enviarMensagem).toHaveBeenCalledWith({
        tenantId: TENANT,
        conversaId: CONVERSA,
        mensagem: { tipo: 'texto', texto: CONFIRMACAO_DO_OPT_OUT },
        tipoEnvio: TIPOS_DE_ENVIO.AUTOMACAO,
        usuarioId: null,
      });
    });

    it('entrega repetida de PARAR (já em opt-out): nenhuma confirmação nova', async () => {
      mocks.podeReceberMarketing.mockResolvedValue({ permitido: false, motivo: 'opt_out' });
      mocks.gravarMensagemDeEntrada.mockImplementation(gravada({ inserida: false }));

      await processarEntrada(valueDeTexto('PARAR'), { agora: AGORA });

      expect(mocks.enviarMensagem).not.toHaveBeenCalled();
    });

    it('texto comum e pessoa anonimizada: nenhuma confirmação', async () => {
      await processarEntrada(valueDeTexto('Olá'), { agora: AGORA });

      mocks.podeReceberMarketing.mockResolvedValue({ permitido: false, motivo: 'anonimizada' });
      await processarEntrada(valueDeTexto('PARAR'), { agora: AGORA });

      expect(mocks.enviarMensagem).not.toHaveBeenCalled();
    });

    it('vários candidatos: um opt-out em cada, uma só confirmação', async () => {
      mocks.identificarOuCriarPessoa.mockResolvedValue({
        pessoaId: null,
        duplicidade: { candidatos: [PESSOA, '00000000-0000-4000-8000-0000000000e2'] },
      });

      await processarEntrada(valueDeTexto('PARAR'), { agora: AGORA });

      expect(mocks.registrarOptOut).toHaveBeenCalledTimes(DOBRO);
      expect(mocks.enviarMensagem).toHaveBeenCalledTimes(1);
    });

    it('janela fechada ou falha do envio: só log, o opt-out vale e o job segue', async () => {
      mocks.enviarMensagem.mockRejectedValueOnce(ERRO_ESPERADO());

      await expect(
        processarEntrada(valueDeTexto('PARAR'), { agora: AGORA }),
      ).resolves.toMatchObject({
        gravadas: 1,
      });

      mocks.enviarMensagem.mockRejectedValueOnce(new Error('banco'));

      await expect(
        processarEntrada(valueDeTexto('PARAR'), { agora: AGORA }),
      ).resolves.toMatchObject({
        gravadas: 1,
      });

      expect(mocks.registrarOptOut).toHaveBeenCalledTimes(DOBRO);
      expect(logs()).not.toContain('banco');
    });
  });

  describe('S1-B04: "PARAR" sem pessoa, com duplicidade e sem bot', () => {
    const PESSOA_B = '00000000-0000-4000-8000-0000000000e2';
    const PESSOA_C = '00000000-0000-4000-8000-0000000000e3';

    it('contato novo manda PARAR: a pessoa é criada/achada antes, e o opt-out é gravado nela', async () => {
      await processarEntrada(valueDeTexto('PARAR'), { agora: AGORA });

      expect(mocks.identificarOuCriarPessoa).toHaveBeenCalledWith(ATOR_BOT, {
        canal: 'whatsapp',
        telefone: `+${WA_ID}`,
        nome: 'Cliente Fictício',
      });

      expect(mocks.identificarOuCriarPessoa.mock.invocationCallOrder[0]).toBeLessThan(
        mocks.registrarOptOut.mock.invocationCallOrder[0],
      );

      expect(mocks.registrarOptOut).toHaveBeenCalledTimes(1);
      expect(mocks.registrarOptOut).toHaveBeenCalledWith(ATOR_BOT, PESSOA, { origem: 'whatsapp' });
    });

    it('duplicidade avisar (vários candidatos, nenhum escolhido): opt-out em todos, sem ligar', async () => {
      mocks.identificarOuCriarPessoa.mockResolvedValue({
        pessoaId: null,
        criada: false,
        duplicidade: { acao: 'avisar', candidatos: [PESSOA, PESSOA_B, PESSOA_C] },
      });

      await processarEntrada(valueDeTexto('PARAR'), { agora: AGORA });

      expect(mocks.registrarOptOut.mock.calls.map(([, id]) => id)).toEqual([
        PESSOA,
        PESSOA_B,
        PESSOA_C,
      ]);

      expect(mocks.ligarPessoaAoContato).not.toHaveBeenCalled();
    });

    it('duplicidade avisar com texto que não é saída: nenhum opt-out', async () => {
      mocks.identificarOuCriarPessoa.mockResolvedValue({
        pessoaId: null,
        criada: false,
        duplicidade: { acao: 'avisar', candidatos: [PESSOA, PESSOA_B] },
      });

      await processarEntrada(valueDaFixture('texto'), { agora: AGORA });

      expect(mocks.registrarOptOut).not.toHaveBeenCalled();
    });

    it('sem bot: o PARAR fica gravado e vira opt-out quando o bot volta e a pessoa existe', async () => {
      mocks.buscarUsuarioBot.mockResolvedValueOnce(null);
      await processarEntrada(valueDeTexto('PARAR'), { agora: AGORA });

      expect(mocks.gravarMensagemDeEntrada).toHaveBeenCalledTimes(1);
      expect(mocks.registrarOptOut).not.toHaveBeenCalled();

      // Próxima mensagem do contato, já com pessoa e bot: o PARAR anterior é aplicado.
      mocks.gravarMensagemDeEntrada.mockImplementation(gravada(comPessoa(PESSOA)));
      mocks.lerSaidasDoContato.mockResolvedValue([{ id: ANTERIOR, conteudo: 'PARAR' }]);
      await processarEntrada(valueDaFixture('texto'), { agora: AGORA });

      expect(mocks.lerSaidasDoContato).toHaveBeenCalledWith(TENANT, CONTATO);
      expect(mocks.registrarOptOut).toHaveBeenCalledWith(ATOR_BOT, PESSOA, { origem: 'whatsapp' });
    });

    it('PARAR anterior não aplicado, depois de ligar a pessoa: aplica no mesmo passo', async () => {
      mocks.lerSaidasDoContato.mockResolvedValue([{ id: ANTERIOR, conteudo: 'parar' }]);

      await processarEntrada(valueDaFixture('texto'), { agora: AGORA });

      expect(mocks.registrarOptOut).toHaveBeenCalledWith(ATOR_BOT, PESSOA, { origem: 'whatsapp' });
    });

    it('sem palavra de saída no histórico: não consulta o CRM por opt-out', async () => {
      mocks.gravarMensagemDeEntrada.mockImplementation(gravada(comPessoa(PESSOA)));

      await processarEntrada(valueDaFixture('texto'), { agora: AGORA });

      expect(mocks.podeReceberMarketing).not.toHaveBeenCalled();
      expect(mocks.registrarOptOut).not.toHaveBeenCalled();
    });

    it('repetida de PARAR já em opt-out: o CRM não recebe nova gravação', async () => {
      mocks.gravarMensagemDeEntrada.mockImplementation(
        gravada({ inserida: false, ...comPessoa(PESSOA) }),
      );

      mocks.podeReceberMarketing.mockResolvedValue({ permitido: false, motivo: 'opt_out' });

      await processarEntrada(valueDeTexto('PARAR'), { agora: AGORA });

      expect(mocks.podeReceberMarketing).toHaveBeenCalledWith(TENANT, PESSOA);
      expect(mocks.registrarOptOut).not.toHaveBeenCalled();
    });

    it('pessoa arquivada recebe o opt-out (o titular pode parar)', async () => {
      mocks.podeReceberMarketing.mockResolvedValue({ permitido: false, motivo: 'arquivada' });

      await processarEntrada(valueDeTexto('PARAR'), { agora: AGORA });

      expect(mocks.registrarOptOut).toHaveBeenCalledWith(ATOR_BOT, PESSOA, { origem: 'whatsapp' });
    });

    it('pessoa anonimizada não recebe opt-out', async () => {
      mocks.podeReceberMarketing.mockResolvedValue({ permitido: false, motivo: 'anonimizada' });

      await processarEntrada(valueDeTexto('PARAR'), { agora: AGORA });

      expect(mocks.registrarOptOut).not.toHaveBeenCalled();
    });
  });

  describe('palavra de saída só vale enquanto não foi aplicada', () => {
    /** Banco e CRM falsos com estado: o que já foi marcado não volta, e o opt-out se desfaz. */
    let recebidas;
    let optOut;

    beforeEach(() => {
      recebidas = [];
      optOut = false;

      mocks.gravarMensagemDeEntrada.mockImplementation(async (tenantId, dados) => {
        let mensagem = recebidas.find((m) => m.externalId === dados.externalId);
        const inserida = !mensagem;

        if (inserida) {
          mensagem = {
            id: `m${recebidas.length}`,
            externalId: dados.externalId,
            conteudo: dados.conteudo,
            aplicada: false,
          };

          recebidas.push(mensagem);
        }

        return gravada({ inserida, mensagemId: mensagem.id, ...comPessoa(PESSOA) })(
          tenantId,
          dados,
        );
      });

      mocks.lerSaidasDoContato.mockImplementation(async () =>
        recebidas.filter((m) => !m.aplicada).map(({ id, conteudo }) => ({ id, conteudo })),
      );

      mocks.marcarSaidasAplicadas.mockImplementation(async (_tenantId, ids) => {
        recebidas.filter((m) => ids.includes(m.id)).forEach((m) => (m.aplicada = true));
      });

      mocks.podeReceberMarketing.mockImplementation(async () =>
        optOut ? { permitido: false, motivo: 'opt_out' } : { permitido: true },
      );

      mocks.registrarOptOut.mockImplementation(async () => {
        optOut = true;

        return { ok: true };
      });
    });

    const entregar = (corpo, externalId) => {
      const value = valueDeTexto(corpo);

      value.messages[0].id = externalId;

      return processarEntrada(value, { agora: AGORA });
    };

    it('equipe reverte o opt-out: a próxima mensagem não grava de novo nem reconfirma', async () => {
      await entregar('PARAR', 'w1');
      expect(optOut).toBe(true);

      optOut = false;
      await entregar('Bom dia', 'w2');

      expect(optOut).toBe(false);
      expect(mocks.registrarOptOut).toHaveBeenCalledTimes(1);
      expect(mocks.enviarMensagem).toHaveBeenCalledTimes(1);
    });

    it('entrega repetida do PARAR já aplicado, depois da reversão: nada', async () => {
      await entregar('PARAR', 'w1');
      optOut = false;
      await entregar('PARAR', 'w1');

      expect(optOut).toBe(false);
      expect(mocks.registrarOptOut).toHaveBeenCalledTimes(1);
    });

    it('um PARAR novo depois da reversão vale', async () => {
      await entregar('PARAR', 'w1');
      optOut = false;
      await entregar('Parar!', 'w2');

      expect(optOut).toBe(true);
      expect(mocks.enviarMensagem).toHaveBeenCalledTimes(DOBRO);
    });

    it('PARAR de quem já estava em opt-out também fica consumido', async () => {
      optOut = true;
      await entregar('PARAR', 'w1');
      optOut = false;
      await entregar('Oi', 'w2');

      expect(mocks.registrarOptOut).not.toHaveBeenCalled();
    });

    it.each([
      ['erro inesperado (o job falha)', () => new Error('rede')],
      ['AppError do CRM (o job segue)', ERRO_ESPERADO],
    ])('falha no meio, %s: o PARAR não se perde', async (_caso, erro) => {
      mocks.registrarOptOut.mockRejectedValueOnce(erro());
      await entregar('PARAR', 'w1').catch(() => {});

      expect(mocks.marcarSaidasAplicadas).not.toHaveBeenCalled();

      await entregar('Oi', 'w2');
      expect(optOut).toBe(true);
    });

    it('falha ao marcar: a repetição não grava nem confirma de novo, e marca', async () => {
      mocks.marcarSaidasAplicadas.mockRejectedValueOnce(new Error('banco'));
      await expect(entregar('PARAR', 'w1')).rejects.toThrow('banco');
      await entregar('PARAR', 'w1');

      expect(mocks.registrarOptOut).toHaveBeenCalledTimes(1);
      expect(mocks.enviarMensagem).toHaveBeenCalledTimes(1);
      expect(recebidas[0].aplicada).toBe(true);
    });

    it('um candidato que falha deixa a palavra pendente', async () => {
      mocks.identificarOuCriarPessoa.mockResolvedValue({
        pessoaId: null,
        duplicidade: { candidatos: [PESSOA, ANTERIOR] },
      });

      mocks.gravarMensagemDeEntrada.mockImplementation(gravada());
      mocks.lerSaidasDoContato.mockResolvedValue([{ id: MENSAGEM, conteudo: 'PARAR' }]);
      mocks.registrarOptOut.mockRejectedValueOnce(ERRO_ESPERADO());

      await entregar('PARAR', 'w1');

      expect(mocks.marcarSaidasAplicadas).not.toHaveBeenCalled();
    });
  });

  it('AppError do opt-out: só log, o job segue', async () => {
    mocks.registrarOptOut.mockRejectedValue(ERRO_ESPERADO());

    await expect(processarEntrada(valueDeTexto('STOP'), { agora: AGORA })).resolves.toMatchObject({
      gravadas: 1,
    });
  });

  it.each([
    ['no opt-out', () => mocks.registrarOptOut.mockRejectedValue(new Error('rede'))],
    [
      'ao identificar a pessoa',
      () => mocks.identificarOuCriarPessoa.mockRejectedValue(new Error('rede')),
    ],
    ['ao ligar a pessoa', () => mocks.ligarPessoaAoContato.mockRejectedValue(new Error('banco'))],
    ['ao buscar o bot', () => mocks.buscarUsuarioBot.mockRejectedValue(new Error('banco'))],
  ])('erro inesperado %s: relança (o BullMQ refaz)', async (_caso, preparar) => {
    preparar();
    await expect(processarEntrada(valueDeTexto('STOP'), { agora: AGORA })).rejects.toThrow();
  });

  it('imagem com atendimento.midia ligada: enfileira o download', async () => {
    await processarEntrada(valueDaFixture('imagem'), { agora: AGORA });
    expect(mocks.featureAtiva).toHaveBeenCalledWith(TENANT, 'atendimento.midia');

    expect(mocks.enfileirarMidia).toHaveBeenCalledWith({
      tenantId: TENANT,
      canalId: CANAL,
      mensagemId: MENSAGEM,
      mediaId: '300000000000001',
      mime: 'image/jpeg',
    });
  });

  it('imagem com atendimento.midia desligada: grava sem baixar', async () => {
    mocks.featureAtiva.mockImplementation(async (_t, flag) => flag !== 'atendimento.midia');

    const relatorio = await processarEntrada(valueDaFixture('imagem'), { agora: AGORA });

    expect(relatorio).toMatchObject({ gravadas: 1 });
    expect(mocks.enfileirarMidia).not.toHaveBeenCalled();
  });

  it('fila de mídia fora do ar: relança, sem marcar a mídia', async () => {
    mocks.enfileirarMidia.mockRejectedValue(new Error('Redis fora'));

    await expect(processarEntrada(valueDaFixture('imagem'), { agora: AGORA })).rejects.toThrow(
      'Redis fora',
    );
  });

  it('erro de banco na gravação: lança (o BullMQ refaz)', async () => {
    mocks.gravarMensagemDeEntrada.mockRejectedValue(new Error('conexão caiu'));

    await expect(processarEntrada(valueDaFixture('texto'), { agora: AGORA })).rejects.toThrow(
      'conexão caiu',
    );
  });

  it('item com dado faltando é descartado sozinho; os outros seguem', async () => {
    const value = clonar(valueDaFixture('texto'));

    value.messages.unshift({ id: 'wamid.QUEBRADA', type: 'text' });

    const relatorio = await processarEntrada(value, { agora: AGORA });

    expect(relatorio).toMatchObject({ gravadas: 1, invalidas: 1 });
    expect(logs()).toContain('wamid.QUEBRADA');
  });

  it('status: atualiza pelo id da Meta no canal, com a ordem que não regride', async () => {
    const relatorio = await processarEntrada(valueDaFixture('status-read'), { agora: AGORA });

    expect(relatorio).toMatchObject({ statusAtualizados: 1 });

    expect(mocks.atualizarStatusDeEntrega).toHaveBeenCalledWith(TENANT, {
      canalId: CANAL,
      externalId: ID_DA_SAIDA,
      status: STATUS_DE_ENTREGA.LIDO,
      anteriores: ANTERIORES_DO_STATUS[STATUS_DE_ENTREGA.LIDO],
      erroCodigo: null,
      erroExterno: null,
      referencia: null,
    });
  });

  it('status de mensagem desconhecida: ignora com log de ids', async () => {
    mocks.atualizarStatusDeEntrega.mockResolvedValue({ mensagemId: null, mudou: false });

    const relatorio = await processarEntrada(valueDaFixture('status-delivered'), { agora: AGORA });

    expect(relatorio).toMatchObject({ statusAtualizados: 0 });
    expect(logs()).toContain(ID_DA_SAIDA);
    expect(logs()).not.toContain(WA_ID);
  });

  describe('avisos da conversa (C12) depois da gravação', () => {
    it('mensagem recebida gravada agora avisa `mensagem` com a conversa e a mensagem', async () => {
      await processarEntrada(valueDaFixture('texto'), { agora: AGORA });

      expect(mocks.avisarConversa).toHaveBeenCalledWith(TENANT, CONVERSA, 'mensagem', {
        mensagemId: MENSAGEM,
      });
    });

    it('mensagem repetida (nada gravado agora) não avisa', async () => {
      mocks.gravarMensagemDeEntrada.mockImplementation(gravada({ inserida: false }));

      await processarEntrada(valueDaFixture('texto'), { agora: AGORA });

      expect(mocks.avisarConversa).not.toHaveBeenCalled();
    });

    it('status que mudou avisa `status` com a mensagem e a conversa do status', async () => {
      await processarEntrada(valueDaFixture('status-read'), { agora: AGORA });

      expect(mocks.avisarConversa).toHaveBeenCalledWith(TENANT, CONVERSA, 'status', {
        mensagemId: MENSAGEM,
      });
    });

    it('status que não mudou (ordem que não regride) não avisa', async () => {
      mocks.atualizarStatusDeEntrega.mockResolvedValue({
        mensagemId: MENSAGEM,
        conversaId: CONVERSA,
        mudou: false,
      });

      await processarEntrada(valueDaFixture('status-read'), { agora: AGORA });

      expect(mocks.avisarConversa).not.toHaveBeenCalled();
    });

    it('uma falha do aviso não derruba a gravação', async () => {
      mocks.avisarConversa.mockRejectedValue(new Error('redis fora'));

      await expect(
        processarEntrada(valueDaFixture('texto'), { agora: AGORA }),
      ).resolves.toMatchObject({ gravadas: 1 });

      expect(mocks.ligarPessoaAoContato).toHaveBeenCalled();
    });
  });

  describe('S1-C01: pede a rodada do bot depois da gravação', () => {
    it('mensagem nova pede a rodada com o tenant e a mensagem, depois de ligar a pessoa', async () => {
      await processarEntrada(valueDaFixture('texto'), { agora: AGORA });

      expect(mocks.pedirRespostaDoBot).toHaveBeenCalledWith({
        tenantId: TENANT,
        mensagemId: MENSAGEM,
      });

      expect(mocks.ligarPessoaAoContato.mock.invocationCallOrder[0]).toBeLessThan(
        mocks.pedirRespostaDoBot.mock.invocationCallOrder[0],
      );
    });

    it('mensagem repetida não pede de novo', async () => {
      mocks.gravarMensagemDeEntrada.mockImplementation(gravada({ inserida: false }));

      await processarEntrada(valueDaFixture('texto'), { agora: AGORA });

      expect(mocks.pedirRespostaDoBot).not.toHaveBeenCalled();
    });

    it('palavra de saída não pede rodada (já tem a confirmação)', async () => {
      await processarEntrada(valueDeTexto('PARAR'), { agora: AGORA });

      expect(mocks.pedirRespostaDoBot).not.toHaveBeenCalled();
    });
  });

  describe('S2-F04: nota da pesquisa de satisfação', () => {
    it('a nota captada não grava mensagem, não cria pessoa nem pede rodada do bot', async () => {
      mocks.responderPesquisa.mockResolvedValue('nota');

      await expect(processarEntrada(valueDeTexto('4'), { agora: AGORA })).resolves.toMatchObject({
        gravadas: 0,
        repetidas: 1,
      });

      expect(mocks.responderPesquisa).toHaveBeenCalledWith(
        TENANT,
        expect.objectContaining({ canalId: CANAL, waId: WA_ID, conteudo: '4', tipo: 'texto' }),
      );

      expect(mocks.gravarMensagemDeEntrada).not.toHaveBeenCalled();
      expect(mocks.identificarOuCriarPessoa).not.toHaveBeenCalled();
      expect(mocks.pedirRespostaDoBot).not.toHaveBeenCalled();
    });

    it('a nota repetida (entrega dupla ou em dobro) também não segue', async () => {
      mocks.responderPesquisa.mockResolvedValue('repetida');

      await processarEntrada(valueDeTexto('5'), { agora: AGORA });

      expect(mocks.gravarMensagemDeEntrada).not.toHaveBeenCalled();
      expect(mocks.pedirRespostaDoBot).not.toHaveBeenCalled();
    });

    it('outra mensagem (sem nota) segue o fluxo normal', async () => {
      await processarEntrada(valueDeTexto('4 estrelas, mas demorou'), { agora: AGORA });

      expect(mocks.gravarMensagemDeEntrada).toHaveBeenCalled();
      expect(mocks.pedirRespostaDoBot).toHaveBeenCalled();
    });
  });
});
