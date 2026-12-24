/**
 * @file Testes do serviço de envio (S1-A02): grava antes da rede, guarda `external_id`, trata as
 * classes de erro do C9, recusa antes de gravar e usa qualquer adaptador registrado.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AppError } from '#core/errors/app-error.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';

import { CAPACIDADES_DO_WHATSAPP, LIMITES_DO_WHATSAPP } from '../../canais/constants.js';
import { ErroDoCanal, erroDoCanal } from '../../canais/erro-do-canal.js';
import { validarMensagem } from '../../canais/mensagem-de-saida.js';
import { STATUS_DE_ENTREGA, TIPOS_DE_ENVIO } from '../../constants.js';
import { ESTADOS_DO_ENVIO, TIPO_INTERATIVO } from '../constants.js';
import { processarEnvio, registrarMensagemDeSaida } from './envio.service.js';

const mocks = vi.hoisted(() => ({
  obterAdaptador: vi.fn(),
  buscarConversaParaEnvio: vi.fn(),
  buscarArquivoDeSaida: vi.fn(),
  inserirMensagemDeSaida: vi.fn(),
  tomarPosseDoEnvio: vi.fn(),
  concluirEnvio: vi.fn(),
  devolverParaPendente: vi.fn(),
  marcarEnvioComoFalho: vi.fn(),
  lerEstadoDoEnvio: vi.fn(),
  buscarUltimaRecebida: vi.fn(),
  obterApiPublica: vi.fn(),
  podeReceberMarketing: vi.fn(),
  avisarConversa: vi.fn(),
  listarConversasDoArquivo: vi.fn(),
}));

vi.mock('#modules/nucleo/atendimento/inbox/adapters/midia.repository.js', () => ({
  listarConversasDoArquivo: mocks.listarConversasDoArquivo,
  buscarMidiaDaMensagem: vi.fn(),
}));

vi.mock('#modules/nucleo/atendimento/inbox/tempo-real.publico.js', async (importOriginal) => ({
  ...(await importOriginal()),
  avisarConversa: mocks.avisarConversa,
}));

vi.mock('#core/registry/modules.js', () => ({ obterApiPublica: mocks.obterApiPublica }));

vi.mock('../../canais/canal-com-erro.js', () => ({
  marcarCanalComErro: vi.fn(),
  desconectaOCanal: (codigo) => ['token_invalido', 'conta_restrita'].includes(codigo),
}));

vi.mock('../../canais/adaptadores.js', () => ({ obterAdaptador: mocks.obterAdaptador }));

// Sem assinatura configurada: o texto manual sai como foi digitado.
vi.mock('../../assinatura/adapters/assinatura.repository.js', () => ({
  lerSituacaoDaAssinatura: vi.fn(async () => null),
}));

vi.mock('../adapters/envio.repository.js', () => ({
  buscarConversaParaEnvio: mocks.buscarConversaParaEnvio,
  buscarUltimaRecebida: mocks.buscarUltimaRecebida,
  buscarArquivoDeSaida: mocks.buscarArquivoDeSaida,
  inserirMensagemDeSaida: mocks.inserirMensagemDeSaida,
  tomarPosseDoEnvio: mocks.tomarPosseDoEnvio,
  concluirEnvio: mocks.concluirEnvio,
  devolverParaPendente: mocks.devolverParaPendente,
  marcarEnvioComoFalho: mocks.marcarEnvioComoFalho,
  lerEstadoDoEnvio: mocks.lerEstadoDoEnvio,
}));

const HORA_MS = 3_600_000;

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

const TENANT = '00000000-0000-4000-8000-000000000001';
const CONVERSA = '00000000-0000-4000-8000-0000000000c2';
const CANAL = '00000000-0000-4000-8000-0000000000c1';
const PESSOA = '00000000-0000-4000-8000-0000000000e1';
const MENSAGEM = '00000000-0000-4000-8000-0000000000a1';
const ARQUIVO = '00000000-0000-4000-8000-0000000000f1';
const OPERADOR = '00000000-0000-4000-8000-0000000000b1';
const OUTRO_OPERADOR = '00000000-0000-4000-8000-0000000000b2';
const PARA = '5511911112222';
const ID_DA_META = 'wamid.FICTICIO.SAIDA.0001';
const TIPO_FALSO = 'canal_falso';
const ESPERA_MS = 30_000;
const TAMANHO_PEQUENO = 2_000;
const BOTOES_DEMAIS = 4;
const TEXTO_SECRETO = 'Meu CPF é 123';
const DUAS_GRAVACOES = 2;

const TEXTO = { tipo: 'texto', texto: 'Olá, tudo bem?' };

/** Um adaptador que não é o do WhatsApp: o serviço não muda por ele (teste 9 do C9). */
function criarAdaptadorFalso(capacidades = CAPACIDADES_DO_WHATSAPP) {
  return {
    tipo: TIPO_FALSO,
    capacidades,
    limites: LIMITES_DO_WHATSAPP,
    validar: vi.fn((mensagem) =>
      validarMensagem(mensagem, { capacidades, limites: LIMITES_DO_WHATSAPP }),
    ),
    enviar: vi.fn(),
    marcarComoLida: vi.fn(),
    indicarDigitando: vi.fn(),
  };
}

let adaptador;
let avisos;

/** @param {Record<string, unknown>} [extra] */
const pedido = (extra = {}) => ({
  tenantId: TENANT,
  conversaId: CONVERSA,
  mensagem: TEXTO,
  tipoEnvio: TIPOS_DE_ENVIO.MANUAL,
  usuarioId: OPERADOR,
  leitor: { usuarioId: OPERADOR, papel: ROLES.OPERADOR },
  ...extra,
});

/** O estado gravado que `lerEstadoDoEnvio` devolve. */
const estado = (envioEstado, extra = {}) => ({
  envioEstado,
  conversaId: CONVERSA,
  statusEntrega: STATUS_DE_ENTREGA.ENVIADO,
  externalId: null,
  erroCodigo: null,
  ...extra,
});

/** @param {() => Promise<unknown>} acao */
async function erroDe(acao) {
  try {
    await acao();
  } catch (erro) {
    return erro;
  }

  throw new Error('deveria ter lançado');
}

const logs = () => [...avisos.mock.calls, ...vi.mocked(console.error).mock.calls].flat().join('\n');

beforeEach(() => {
  vi.clearAllMocks();
  avisos = vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});

  adaptador = criarAdaptadorFalso();

  mocks.obterAdaptador.mockImplementation((tipo) => {
    if (tipo !== TIPO_FALSO) {
      throw erroDoCanal('canal_nao_suportado');
    }

    return adaptador;
  });

  mocks.buscarConversaParaEnvio.mockResolvedValue({
    id: CONVERSA,
    canalId: CANAL,
    canalTipo: TIPO_FALSO,
    status: 'aberta',
    responsavelId: null,
    janelaExpiraEm: new Date(Date.now() + HORA_MS),
    pessoaId: PESSOA,
  });

  mocks.obterApiPublica.mockReturnValue({ podeReceberMarketing: mocks.podeReceberMarketing });
  mocks.podeReceberMarketing.mockResolvedValue({ permitido: true });

  mocks.inserirMensagemDeSaida.mockResolvedValue({ id: MENSAGEM, criadaEm: new Date() });

  mocks.tomarPosseDoEnvio.mockImplementation(async (_tenant, mensagemId) => ({
    mensagemId,
    conversaId: CONVERSA,
    canalId: CANAL,
    canalTipo: TIPO_FALSO,
    para: PARA,
    mensagem: mocks.inserirMensagemDeSaida.mock.calls.at(-1)?.[1].conteudoSaida ?? TEXTO,
  }));

  mocks.buscarUltimaRecebida.mockResolvedValue(null);
  mocks.concluirEnvio.mockResolvedValue(true);
  mocks.devolverParaPendente.mockResolvedValue(true);
  mocks.marcarEnvioComoFalho.mockResolvedValue(true);
  mocks.lerEstadoDoEnvio.mockResolvedValue(estado(ESTADOS_DO_ENVIO.PENDENTE));
  mocks.avisarConversa.mockResolvedValue(undefined);

  mocks.buscarArquivoDeSaida.mockResolvedValue({
    modulo: 'atendimento',
    estado: 'disponivel',
    mime: 'image/jpeg',
    tamanho: TAMANHO_PEQUENO,
  });

  mocks.listarConversasDoArquivo.mockResolvedValue([]);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('ao responder: lida e "digitando…" antes de sair (S1-A06)', () => {
  const ID_RECEBIDA = 'wamid.FICTICIO.ENTRADA.0001';

  beforeEach(() => {
    adaptador.enviar.mockResolvedValue({ externalId: ID_DA_META });
    adaptador.indicarDigitando.mockResolvedValue(undefined);
    mocks.buscarUltimaRecebida.mockResolvedValue(ID_RECEBIDA);

    mocks.lerEstadoDoEnvio.mockResolvedValue(
      estado(ESTADOS_DO_ENVIO.ENVIADO, { externalId: ID_DA_META }),
    );
  });

  it('o "digitando" sai antes do envio, com o id da última recebida', async () => {
    await enviarDireto(pedido());

    const digitou = adaptador.indicarDigitando.mock.invocationCallOrder[0];
    const enviou = adaptador.enviar.mock.invocationCallOrder[0];

    expect(adaptador.indicarDigitando).toHaveBeenCalledWith(
      expect.objectContaining({ canalId: CANAL, para: PARA, externalId: ID_RECEBIDA }),
    );

    expect(digitou).toBeLessThan(enviou);
    expect(mocks.concluirEnvio).toHaveBeenCalledWith(TENANT, MENSAGEM, ID_DA_META);
  });

  it('falha no "digitando" não impede a mensagem de sair', async () => {
    adaptador.indicarDigitando.mockRejectedValue(new Error('Meta fora'));

    const resultado = await enviarDireto(pedido());

    expect(adaptador.enviar).toHaveBeenCalledTimes(1);
    expect(resultado.envioEstado).toBe(ESTADOS_DO_ENVIO.ENVIADO);
  });
});

describe('a mensagem sai e recebe o external_id', () => {
  beforeEach(() => {
    adaptador.enviar.mockResolvedValue({ externalId: ID_DA_META });

    mocks.lerEstadoDoEnvio.mockResolvedValue(
      estado(ESTADOS_DO_ENVIO.ENVIADO, { externalId: ID_DA_META }),
    );
  });

  it('grava pendente ANTES de chamar o adaptador e conclui com o id da Meta', async () => {
    const resultado = await enviarDireto(pedido());

    expect(mocks.inserirMensagemDeSaida).toHaveBeenCalledWith(TENANT, {
      conversaId: CONVERSA,
      canalId: CANAL,
      usuarioId: OPERADOR,
      tipo: 'texto',
      tipoEnvio: TIPOS_DE_ENVIO.MANUAL,
      conteudo: TEXTO.texto,
      conteudoSaida: TEXTO,
      arquivoId: null,
    });

    const gravou = mocks.inserirMensagemDeSaida.mock.invocationCallOrder[0];
    const tomouPosse = mocks.tomarPosseDoEnvio.mock.invocationCallOrder[0];
    const enviou = adaptador.enviar.mock.invocationCallOrder[0];

    expect(gravou).toBeLessThan(tomouPosse);
    expect(tomouPosse).toBeLessThan(enviou);
    expect(mocks.concluirEnvio).toHaveBeenCalledWith(TENANT, MENSAGEM, ID_DA_META);

    expect(resultado).toEqual({
      mensagemId: MENSAGEM,
      conversaId: CONVERSA,
      envioEstado: ESTADOS_DO_ENVIO.ENVIADO,
      statusEntrega: STATUS_DE_ENTREGA.ENVIADO,
      externalId: ID_DA_META,
      erroCodigo: null,
    });
  });

  it('o adaptador recebe canal e destinatário da conversa gravada e a referencia = id da linha', async () => {
    await enviarDireto(pedido({ tenantId: TENANT }));

    expect(adaptador.enviar).toHaveBeenCalledWith({
      tenantId: TENANT,
      canalId: CANAL,
      para: PARA,
      mensagem: TEXTO,
      referencia: MENSAGEM,
    });
  });

  it('valida duas vezes: antes de gravar (serviço) e no envio (adaptador)', async () => {
    await enviarDireto(pedido());

    expect(adaptador.validar).toHaveBeenCalledTimes(1);

    expect(adaptador.validar.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.inserirMensagemDeSaida.mock.invocationCallOrder[0],
    );
  });

  it('botões e lista: tipo interativo, texto legível e só os campos do contrato', async () => {
    const botoes = {
      tipo: 'botoes',
      texto: 'Qual horário?',
      botoes: [
        { id: 'manha', titulo: 'Manhã' },
        { id: 'tarde', titulo: 'Tarde' },
      ],
      canalId: 'de-fora',
    };

    await enviarDireto(pedido({ mensagem: botoes }));

    const gravada = mocks.inserirMensagemDeSaida.mock.calls[0][1];

    expect(gravada).toMatchObject({ tipo: TIPO_INTERATIVO, conteudo: 'Qual horário?' });
    expect(gravada.conteudoSaida).not.toHaveProperty('canalId');
    expect(adaptador.enviar.mock.calls[0][0].mensagem).toEqual(gravada.conteudoSaida);
  });

  it('mídia: confere o arquivo no tenant e grava tipo, legenda e arquivo_id', async () => {
    const midia = { tipo: 'midia', midia: 'imagem', arquivoId: ARQUIVO, legenda: 'Foto' };

    await enviarDireto(pedido({ mensagem: midia }));

    expect(mocks.buscarArquivoDeSaida).toHaveBeenCalledWith(TENANT, ARQUIVO);

    expect(mocks.inserirMensagemDeSaida.mock.calls[0][1]).toMatchObject({
      tipo: 'imagem',
      conteudo: 'Foto',
      arquivoId: ARQUIVO,
    });
  });

  it('o bot (sem leitor) envia como ia, sem usuário', async () => {
    await enviarDireto(
      pedido({ leitor: undefined, usuarioId: undefined, tipoEnvio: TIPOS_DE_ENVIO.IA }),
    );

    expect(mocks.inserirMensagemDeSaida.mock.calls[0][1]).toMatchObject({
      usuarioId: null,
      tipoEnvio: TIPOS_DE_ENVIO.IA,
    });
  });
});

describe('recusa antes de gravar (nada vai à Meta)', () => {
  const nadaGravado = () => {
    expect(mocks.inserirMensagemDeSaida).not.toHaveBeenCalled();
    expect(adaptador.enviar).not.toHaveBeenCalled();
  };

  it.each([
    ['texto vazio', { tipo: 'texto', texto: '   ' }, 'texto'],
    [
      '4 botões',
      {
        tipo: 'botoes',
        texto: 'x',
        botoes: Array.from({ length: BOTOES_DEMAIS }, (_, i) => ({ id: `b${i}`, titulo: 'B' })),
      },
      'botoes',
    ],
    ['tipo desconhecido', { tipo: 'figurinha' }, 'tipo'],
  ])('%s → 400 com o campo', async (_nome, mensagem, campo) => {
    const erro = await erroDe(() => enviarDireto(pedido({ mensagem })));

    expect(erro).toBeInstanceOf(AppError);
    expect(erro.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(Object.keys(erro.fields)[0]).toBe(campo);
    nadaGravado();
  });

  it('tipo fora das capacidades do canal → 400 nao_suportado', async () => {
    adaptador = criarAdaptadorFalso({ ...CAPACIDADES_DO_WHATSAPP, listas: false });

    const lista = {
      tipo: 'lista',
      texto: 'x',
      rotuloDoBotao: 'Ver',
      secoes: [{ itens: [{ id: 'a', titulo: 'A' }] }],
    };
    const erro = await erroDe(() => enviarDireto(pedido({ mensagem: lista })));

    expect(erro.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(erro.fields.tipo).toEqual(['nao_suportado']);
    nadaGravado();
  });

  it.each([
    ['inexistente ou de outro tenant', null],
    ['de outro módulo', { modulo: 'crm', estado: 'disponivel', mime: 'image/jpeg', tamanho: 1 }],
    [
      'indisponível',
      { modulo: 'atendimento', estado: 'indisponivel', mime: 'image/jpeg', tamanho: 1 },
    ],
    [
      'MIME fora da lista do canal',
      { modulo: 'atendimento', estado: 'disponivel', mime: 'application/pdf', tamanho: 1 },
    ],
    [
      'acima do limite do canal',
      {
        modulo: 'atendimento',
        estado: 'disponivel',
        mime: 'image/jpeg',
        tamanho: LIMITES_DO_WHATSAPP.midiaMaxBytes.imagem + 1,
      },
    ],
  ])('arquivo %s → 400 midia_invalida', async (_nome, arquivo) => {
    mocks.buscarArquivoDeSaida.mockResolvedValue(arquivo);

    const midia = { tipo: 'midia', midia: 'imagem', arquivoId: ARQUIVO };
    const erro = await erroDe(() => enviarDireto(pedido({ mensagem: midia })));

    expect(erro.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(Object.values(erro.fields)[0]).toEqual(['midia_invalida']);
    nadaGravado();
  });

  it('conversa inexistente (ou de outro tenant, pela RLS) → 404', async () => {
    mocks.buscarConversaParaEnvio.mockResolvedValue(null);

    const erro = await erroDe(() => enviarDireto(pedido()));

    expect(erro.statusCode).toBe(HTTP_STATUS.NOT_FOUND);
    nadaGravado();
  });

  it('id de conversa fora do formato → 404 sem ir ao banco', async () => {
    const erro = await erroDe(() => enviarDireto(pedido({ conversaId: 'abc' })));

    expect(erro.statusCode).toBe(HTTP_STATUS.NOT_FOUND);
    expect(mocks.buscarConversaParaEnvio).not.toHaveBeenCalled();
  });

  it('OPERADOR não envia em conversa de outro operador (EQP-06) → 404', async () => {
    mocks.buscarConversaParaEnvio.mockResolvedValue({
      id: CONVERSA,
      canalId: CANAL,
      canalTipo: TIPO_FALSO,
      status: 'aberta',
      responsavelId: OUTRO_OPERADOR,
    });

    const erro = await erroDe(() => enviarDireto(pedido()));

    expect(erro.statusCode).toBe(HTTP_STATUS.NOT_FOUND);
    nadaGravado();
  });

  it('canal sem adaptador registrado → 503, com log só do código', async () => {
    mocks.buscarConversaParaEnvio.mockResolvedValue({
      id: CONVERSA,
      canalId: CANAL,
      canalTipo: 'whatsapp_nao_oficial',
      status: 'aberta',
      responsavelId: null,
    });

    const erro = await erroDe(() => enviarDireto(pedido()));

    expect(erro.statusCode).toBe(HTTP_STATUS.SERVICE_UNAVAILABLE);
    expect(logs()).toContain('canal_nao_suportado');
    nadaGravado();
  });
});

describe('janela de 24 h (S1-A08)', () => {
  const comJanela = (janelaExpiraEm) =>
    mocks.buscarConversaParaEnvio.mockResolvedValue({
      id: CONVERSA,
      canalId: CANAL,
      canalTipo: TIPO_FALSO,
      status: 'aberta',
      responsavelId: null,
      janelaExpiraEm,
    });

  const LIVRES = [
    ['texto', TEXTO],
    ['botões', { tipo: 'botoes', texto: 'x', botoes: [{ id: 'b1', titulo: 'Sim' }] }],
    ['mídia', { tipo: 'midia', midia: 'imagem', arquivoId: ARQUIVO }],
  ];

  it.each([
    ['vencida', new Date(Date.now() - HORA_MS)],
    ['nunca aberta', null],
  ])(
    'texto livre com a janela %s → 422 JANELA_FECHADA, nada gravado nem enviado',
    async (_n, expira) => {
      comJanela(expira);

      for (const [, mensagem] of LIVRES) {
        const erro = await erroDe(() => enviarDireto(pedido({ mensagem })));

        expect(erro).toBeInstanceOf(AppError);
        expect(erro.statusCode).toBe(HTTP_STATUS.UNPROCESSABLE_ENTITY);
        expect(erro.code).toBe('JANELA_FECHADA');
        expect(erro.details.codigo).toBe('fora_da_janela');
      }

      expect(mocks.inserirMensagemDeSaida).not.toHaveBeenCalled();
      expect(adaptador.enviar).not.toHaveBeenCalled();
    },
  );

  it('janela aberta → grava normalmente', async () => {
    comJanela(new Date(Date.now() + HORA_MS));

    await expect(registrarMensagemDeSaida(pedido())).resolves.toEqual({
      mensagemId: MENSAGEM,
      conversaId: CONVERSA,
    });
  });

  it('template passa com a janela fechada (exceção do C10)', async () => {
    comJanela(null);

    const modelo = { tipo: 'template', nome: 'aviso', idioma: 'pt_BR' };

    const erro = await erroDe(() => registrarMensagemDeSaida(pedido({ mensagem: modelo })));

    expect(erro.code).not.toBe('JANELA_FECHADA');
  });

  it('canal sem janela de 24 h não confere', async () => {
    adaptador = criarAdaptadorFalso({ ...CAPACIDADES_DO_WHATSAPP, janela24h: false });
    comJanela(null);

    await expect(registrarMensagemDeSaida(pedido())).resolves.toEqual({
      mensagemId: MENSAGEM,
      conversaId: CONVERSA,
    });
  });
});

describe('T4: template de marketing nunca sai para quem está em opt-out (C7, C10)', () => {
  const modelo = (categoria) => ({
    tipo: 'template',
    nome: 'oferta',
    idioma: 'pt_BR',
    componentes: {},
    ...(categoria ? { categoria } : {}),
  });

  const recusa = (mensagem) => erroDe(() => registrarMensagemDeSaida(pedido({ mensagem })));

  it('T4: marketing para pessoa em opt-out: 422 MARKETING_RECUSADO e nada é gravado', async () => {
    mocks.podeReceberMarketing.mockResolvedValue({ permitido: false, motivo: 'opt_out' });

    const erro = await recusa(modelo('marketing'));

    expect(erro).toBeInstanceOf(AppError);
    expect(erro.statusCode).toBe(HTTP_STATUS.UNPROCESSABLE_ENTITY);
    expect(erro.code).toBe('MARKETING_RECUSADO');
    expect(erro.details).toEqual({ motivo: 'opt_out' });
    expect(mocks.podeReceberMarketing).toHaveBeenCalledWith(TENANT, PESSOA);
    expect(mocks.inserirMensagemDeSaida).not.toHaveBeenCalled();
    expect(adaptador.enviar).not.toHaveBeenCalled();
  });

  it.each(['anonimizada', 'arquivada'])(
    'T4: marketing com motivo %s também é recusado',
    async (motivo) => {
      mocks.podeReceberMarketing.mockResolvedValue({ permitido: false, motivo });

      expect((await recusa(modelo('marketing'))).details).toEqual({ motivo });
    },
  );

  it('T4: marketing sem pessoa ligada ou com o CRM fora: recusado (na dúvida, não sai)', async () => {
    mocks.buscarConversaParaEnvio.mockResolvedValueOnce({
      ...(await mocks.buscarConversaParaEnvio()),
      pessoaId: null,
    });

    expect((await recusa(modelo('marketing'))).details).toEqual({ motivo: 'sem_pessoa' });

    mocks.obterApiPublica.mockImplementation(() => {
      throw new Error('sem crm');
    });

    expect((await recusa(modelo('marketing'))).details).toEqual({ motivo: 'crm_indisponivel' });
    expect(mocks.inserirMensagemDeSaida).not.toHaveBeenCalled();
  });

  it('marketing para quem pode receber: grava, sem a categoria na cópia gravada', async () => {
    await expect(
      registrarMensagemDeSaida(pedido({ mensagem: modelo('marketing') })),
    ).resolves.toMatchObject({
      mensagemId: MENSAGEM,
    });

    expect(mocks.inserirMensagemDeSaida.mock.calls[0][1].conteudoSaida).not.toHaveProperty(
      'categoria',
    );
  });

  it('utilidade sai para pessoa em opt-out e nem consulta o CRM', async () => {
    mocks.podeReceberMarketing.mockResolvedValue({ permitido: false, motivo: 'opt_out' });

    await expect(
      registrarMensagemDeSaida(pedido({ mensagem: modelo('utility') })),
    ).resolves.toMatchObject({
      mensagemId: MENSAGEM,
    });

    expect(mocks.podeReceberMarketing).not.toHaveBeenCalled();
  });

  it('texto livre para pessoa em opt-out segue (resposta a quem escreveu)', async () => {
    mocks.podeReceberMarketing.mockResolvedValue({ permitido: false, motivo: 'opt_out' });

    await expect(registrarMensagemDeSaida(pedido())).resolves.toMatchObject({
      mensagemId: MENSAGEM,
    });

    expect(mocks.podeReceberMarketing).not.toHaveBeenCalled();
  });
});

describe('erros do canal no envio, pela classe do C9', () => {
  it('definitivo → falhou com o código do C9 e o código externo à parte', async () => {
    adaptador.enviar.mockRejectedValue(
      erroDoCanal('fora_da_janela', { codigoExterno: 'meta:131047' }),
    );

    mocks.lerEstadoDoEnvio.mockResolvedValue(
      estado(ESTADOS_DO_ENVIO.FALHOU, {
        statusEntrega: STATUS_DE_ENTREGA.FALHOU,
        erroCodigo: 'fora_da_janela',
      }),
    );

    const resultado = await enviarDireto(pedido());

    expect(mocks.marcarEnvioComoFalho).toHaveBeenCalledWith(TENANT, MENSAGEM, {
      erroCodigo: 'fora_da_janela',
      erroExterno: 'meta:131047',
    });

    expect(mocks.concluirEnvio).not.toHaveBeenCalled();
    expect(mocks.devolverParaPendente).not.toHaveBeenCalled();
    expect(resultado).toMatchObject({ envioEstado: 'falhou', erroCodigo: 'fora_da_janela' });
  });

  it('canal inativo (local, antes da rede) → falhou com canal_inativo', async () => {
    adaptador.enviar.mockRejectedValue(
      erroDoCanal('canal_inativo', { codigoExterno: 'estado_inativo' }),
    );

    await enviarDireto(pedido());

    expect(mocks.marcarEnvioComoFalho).toHaveBeenCalledWith(TENANT, MENSAGEM, {
      erroCodigo: 'canal_inativo',
      erroExterno: 'estado_inativo',
    });
  });

  it('transitorio → volta a pendente (para a fila repetir), com a espera do canal', async () => {
    adaptador.enviar.mockRejectedValue(
      new ErroDoCanal({ codigo: 'limite_taxa', tentarAposMs: ESPERA_MS }),
    );

    const resultado = await enviarDireto(pedido());

    expect(mocks.devolverParaPendente).toHaveBeenCalledWith(TENANT, MENSAGEM);
    expect(mocks.marcarEnvioComoFalho).not.toHaveBeenCalled();

    expect(resultado).toMatchObject({
      envioEstado: 'pendente',
      tentarAposMs: ESPERA_MS,
      codigoTransitorio: 'limite_taxa',
    });
  });

  it('incerto → fica enviando: nem falha, nem volta, nem conclui', async () => {
    adaptador.enviar.mockRejectedValue(erroDoCanal('indisponivel', { codigoExterno: 'http_503' }));
    mocks.lerEstadoDoEnvio.mockResolvedValue(estado(ESTADOS_DO_ENVIO.ENVIANDO));

    const resultado = await enviarDireto(pedido());

    expect(mocks.marcarEnvioComoFalho).not.toHaveBeenCalled();
    expect(mocks.devolverParaPendente).not.toHaveBeenCalled();
    expect(mocks.concluirEnvio).not.toHaveBeenCalled();
    expect(resultado.envioEstado).toBe(ESTADOS_DO_ENVIO.ENVIANDO);
  });

  it('canal da mensagem sem adaptador na hora do envio → falhou canal_nao_suportado', async () => {
    mocks.tomarPosseDoEnvio.mockResolvedValue({
      mensagemId: MENSAGEM,
      canalId: CANAL,
      canalTipo: 'removido',
      para: PARA,
      mensagem: TEXTO,
    });

    await processarEnvio({ tenantId: TENANT, mensagemId: MENSAGEM });

    expect(mocks.marcarEnvioComoFalho).toHaveBeenCalledWith(TENANT, MENSAGEM, {
      erroCodigo: 'canal_nao_suportado',
      erroExterno: null,
    });
  });

  it('erro que não é do canal relança e deixa a mensagem enviando', async () => {
    adaptador.enviar.mockRejectedValue(new Error('bug'));

    await expect(enviarDireto(pedido())).rejects.toThrow('bug');
    expect(mocks.marcarEnvioComoFalho).not.toHaveBeenCalled();
    expect(mocks.devolverParaPendente).not.toHaveBeenCalled();
  });

  it('o log leva tenant, mensagem e código; nunca o destinatário nem o texto', async () => {
    adaptador.enviar.mockRejectedValue(erroDoCanal('destinatario_invalido'));

    await enviarDireto(pedido({ mensagem: { tipo: 'texto', texto: TEXTO_SECRETO } }));

    expect(logs()).toContain(MENSAGEM);
    expect(logs()).toContain('destinatario_invalido');
    expect(logs()).not.toContain(PARA);
    expect(logs()).not.toContain(TEXTO_SECRETO);
  });
});

describe('processarEnvio (o passo da fila do S1-A03)', () => {
  it('sem posse (outra execução pegou ou já terminou) não chama o adaptador', async () => {
    mocks.tomarPosseDoEnvio.mockResolvedValue(null);

    mocks.lerEstadoDoEnvio.mockResolvedValue(
      estado(ESTADOS_DO_ENVIO.ENVIADO, { externalId: ID_DA_META }),
    );

    const resultado = await processarEnvio({ tenantId: TENANT, mensagemId: MENSAGEM });

    expect(adaptador.enviar).not.toHaveBeenCalled();
    expect(resultado).toMatchObject({ envioEstado: 'enviado', externalId: ID_DA_META });
  });

  it('o webhook resolveu antes (concluir não muda nada): devolve o estado gravado', async () => {
    adaptador.enviar.mockResolvedValue({ externalId: ID_DA_META });
    mocks.concluirEnvio.mockResolvedValue(false);

    mocks.lerEstadoDoEnvio.mockResolvedValue(
      estado(ESTADOS_DO_ENVIO.ENVIADO, {
        externalId: ID_DA_META,
        statusEntrega: STATUS_DE_ENTREGA.ENTREGUE,
      }),
    );

    const resultado = await processarEnvio({ tenantId: TENANT, mensagemId: MENSAGEM });

    expect(resultado).toMatchObject({ externalId: ID_DA_META, statusEntrega: 'entregue' });
  });

  it('registrar sozinho só grava (a fila chama o envio depois)', async () => {
    const { mensagemId } = await registrarMensagemDeSaida(pedido());

    expect(mensagemId).toBe(MENSAGEM);
    expect(mocks.tomarPosseDoEnvio).not.toHaveBeenCalled();
    expect(adaptador.enviar).not.toHaveBeenCalled();
  });
});

describe('avisos da conversa (C12) depois da gravação', () => {
  const TIPOS = { MENSAGEM: 'mensagem', STATUS: 'status' };

  beforeEach(() => {
    adaptador.enviar.mockResolvedValue({ externalId: ID_DA_META });
  });

  it('a mensagem de saída gravada avisa `mensagem` com a conversa e a mensagem', async () => {
    await registrarMensagemDeSaida(pedido());

    expect(mocks.avisarConversa).toHaveBeenCalledWith(TENANT, CONVERSA, TIPOS.MENSAGEM, {
      mensagemId: MENSAGEM,
    });
  });

  it('enviado (concluirEnvio) avisa `status` com a mensagem e a conversa da posse', async () => {
    await enviarDireto(pedido());

    expect(mocks.avisarConversa).toHaveBeenCalledWith(TENANT, CONVERSA, TIPOS.STATUS, {
      mensagemId: MENSAGEM,
    });
  });

  it('enviado que perdeu a corrida (concluirEnvio false) não avisa de novo', async () => {
    mocks.concluirEnvio.mockResolvedValue(false);

    await enviarDireto(pedido());

    expect(mocks.avisarConversa.mock.calls.map(([, , tipo]) => tipo)).toEqual([TIPOS.MENSAGEM]);
  });

  it('falha definitiva marca `falhou` e avisa `status`', async () => {
    adaptador.enviar.mockRejectedValue(erroDoCanal('fora_da_janela', { codigoExterno: 'meta:1' }));

    await enviarDireto(pedido());

    expect(mocks.avisarConversa).toHaveBeenLastCalledWith(TENANT, CONVERSA, TIPOS.STATUS, {
      mensagemId: MENSAGEM,
    });
  });

  it('falha transitória volta para pendente e não avisa `status`', async () => {
    adaptador.enviar.mockRejectedValue(erroDoCanal('rede'));

    await enviarDireto(pedido());

    expect(mocks.avisarConversa.mock.calls.map(([, , tipo]) => tipo)).toEqual([TIPOS.MENSAGEM]);
  });

  it('uma falha do aviso não derruba o envio nem a gravação', async () => {
    mocks.avisarConversa.mockRejectedValue(new Error('redis fora'));

    mocks.lerEstadoDoEnvio.mockResolvedValue(
      estado(ESTADOS_DO_ENVIO.ENVIADO, { externalId: ID_DA_META }),
    );

    await expect(enviarDireto(pedido())).resolves.toMatchObject({
      mensagemId: MENSAGEM,
      envioEstado: ESTADOS_DO_ENVIO.ENVIADO,
    });

    expect(mocks.concluirEnvio).toHaveBeenCalledWith(TENANT, MENSAGEM, ID_DA_META);
  });
});

describe('quem envia, por papel (EQP-06, S1-E05)', () => {
  const MIDIA = { tipo: 'midia', midia: 'imagem', arquivoId: ARQUIVO };

  /** @param {string | null} responsavelId */
  const conversaCom = (responsavelId) =>
    mocks.buscarConversaParaEnvio.mockResolvedValue({
      id: CONVERSA,
      canalId: CANAL,
      canalTipo: TIPO_FALSO,
      status: 'aberta',
      responsavelId,
      janelaExpiraEm: new Date(Date.now() + HORA_MS),
      pessoaId: PESSOA,
    });

  it.each([
    [ROLES.DONO, OUTRO_OPERADOR],
    [ROLES.OPERADOR, OPERADOR],
    [ROLES.OPERADOR, null],
  ])('%s grava na conversa com responsável %s', async (papel, responsavelId) => {
    conversaCom(responsavelId);

    await registrarMensagemDeSaida(pedido({ leitor: { usuarioId: OPERADOR, papel } }));

    expect(mocks.inserirMensagemDeSaida).toHaveBeenCalledTimes(1);
  });

  it.each([
    [ROLES.OPERADOR, OUTRO_OPERADOR],
    [ROLES.BOT, null],
  ])('%s em conversa com responsável %s: 404, nada gravado', async (papel, responsavelId) => {
    conversaCom(responsavelId);

    const erro = await erroDe(() =>
      registrarMensagemDeSaida(pedido({ leitor: { usuarioId: OPERADOR, papel } })),
    );

    expect(erro.statusCode).toBe(HTTP_STATUS.NOT_FOUND);
    expect(mocks.inserirMensagemDeSaida).not.toHaveBeenCalled();
  });

  it('arquivo já usado em conversa de outro operador: 400 midia_invalida, nada gravado', async () => {
    mocks.listarConversasDoArquivo.mockResolvedValue([
      { conversaId: OUTRO_OPERADOR, responsavelId: OUTRO_OPERADOR },
    ]);

    const erro = await erroDe(() => registrarMensagemDeSaida(pedido({ mensagem: MIDIA })));

    expect(erro.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(Object.values(erro.fields)[0]).toEqual(['midia_invalida']);
    expect(mocks.listarConversasDoArquivo).toHaveBeenCalledWith(TENANT, ARQUIVO);
    expect(mocks.inserirMensagemDeSaida).not.toHaveBeenCalled();
  });

  it('o DONO reenvia arquivo de qualquer conversa; o bot (sem leitor) não confere', async () => {
    mocks.listarConversasDoArquivo.mockResolvedValue([
      { conversaId: OUTRO_OPERADOR, responsavelId: OUTRO_OPERADOR },
    ]);

    await registrarMensagemDeSaida(
      pedido({ mensagem: MIDIA, leitor: { usuarioId: OPERADOR, papel: ROLES.DONO } }),
    );

    await registrarMensagemDeSaida(
      pedido({ mensagem: MIDIA, leitor: undefined, tipoEnvio: TIPOS_DE_ENVIO.IA }),
    );

    expect(mocks.inserirMensagemDeSaida).toHaveBeenCalledTimes(DUAS_GRAVACOES);
    expect(mocks.listarConversasDoArquivo).toHaveBeenCalledTimes(1);
  });
});
