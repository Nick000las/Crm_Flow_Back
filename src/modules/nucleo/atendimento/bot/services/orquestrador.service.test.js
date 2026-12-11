import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AppError } from '#core/errors/app-error.js';
import { HTTP_STATUS } from '#shared/constants/index.js';

import { MOTIVOS_DA_RODADA, MOTIVOS_PARA_IGNORAR } from '../constants.js';
import { motivoParaIgnorar, responderMensagem } from './orquestrador.service.js';

const mocks = vi.hoisted(() => ({
  lerSituacaoDaRodada: vi.fn(),
  lerHistorico: vi.fn(),
  tomarRodada: vi.fn(),
  liberarRodada: vi.fn(),
  registrarDecisao: vi.fn(),
  concluirEnvioDaRodada: vi.fn(),
  falharEnvioDaRodada: vi.fn(),
  botEstaLigado: vi.fn(),
  obterContextoDoNegocio: vi.fn(),
  haHumanoNoHorario: vi.fn(),
  enviarMensagem: vi.fn(),
  gerarRespostaIA: vi.fn(),
  featureAtiva: vi.fn(),
  obterApiPublica: vi.fn(),
  buscarUsuarioBot: vi.fn(),
  lerContextoPessoa: vi.fn(),
  listarCatalogo: vi.fn(),
  pedirTransbordo: vi.fn(),
  guardarRascunho: vi.fn(),
  botPausadoNaConversa: vi.fn(),
  conferirLoop: vi.fn(),
  avisarClienteSemIA: vi.fn(),
  obsoletarRascunhos: vi.fn(),
  transbordoAntesDaIA: vi.fn(),
  tenantLiberado: vi.fn(),
}));

vi.mock('../adapters/rodadas.repository.js', () => ({
  lerSituacaoDaRodada: mocks.lerSituacaoDaRodada,
  lerHistorico: mocks.lerHistorico,
  tomarRodada: mocks.tomarRodada,
  liberarRodada: mocks.liberarRodada,
  registrarDecisao: mocks.registrarDecisao,
  concluirEnvioDaRodada: mocks.concluirEnvioDaRodada,
  falharEnvioDaRodada: mocks.falharEnvioDaRodada,
}));

vi.mock('../adapters/intencao.repository.js', () => ({ gravarIntencaoDaConversa: vi.fn() }));

vi.mock('../../configuracao/services/bot.service.js', () => ({
  botEstaLigado: mocks.botEstaLigado,
}));

vi.mock('../../conhecimento/contexto.publico.js', () => ({
  obterContextoDoNegocio: mocks.obterContextoDoNegocio,
  haHumanoNoHorario: mocks.haHumanoNoHorario,
  PERSONA_PADRAO: { avisoAssistenteVirtual: 'Sou o assistente virtual da empresa.' },
}));

vi.mock('../../envio/services/envio.service.js', () => ({ enviarMensagem: mocks.enviarMensagem }));
vi.mock('../../services/ia.service.js', () => ({ gerarRespostaIA: mocks.gerarRespostaIA }));
vi.mock('#core/tenant/feature-flags.js', () => ({ featureAtiva: mocks.featureAtiva }));
vi.mock('#core/tenant/status-acesso.js', () => ({ tenantLiberado: mocks.tenantLiberado }));
vi.mock('#core/registry/modules.js', () => ({ obterApiPublica: mocks.obterApiPublica }));
vi.mock('#core/tenant/usuario-bot.js', () => ({ buscarUsuarioBot: mocks.buscarUsuarioBot }));

vi.mock('./ganchos-do-bloco-d.service.js', () => ({
  pedirTransbordo: mocks.pedirTransbordo,
  guardarRascunho: mocks.guardarRascunho,
  obsoletarRascunhos: mocks.obsoletarRascunhos,
  transbordoAntesDaIA: mocks.transbordoAntesDaIA,
}));

vi.mock('./anti-loop.service.js', () => ({
  botPausadoNaConversa: mocks.botPausadoNaConversa,
  conferirLoop: mocks.conferirLoop,
}));

vi.mock('./plano-b.service.js', async (importOriginal) => ({
  ...(await importOriginal()),
  avisarClienteSemIA: mocks.avisarClienteSemIA,
}));

const TENANT = '00000000-0000-4000-8000-000000000001';
const MENSAGEM = '00000000-0000-4000-8000-0000000000a1';
const CONVERSA = '00000000-0000-4000-8000-0000000000b1';
const CANAL = '00000000-0000-4000-8000-0000000000c1';
const PESSOA = '00000000-0000-4000-8000-0000000000e1';
const BOT = '00000000-0000-4000-8000-0000000000b0';
const RODADA = '00000000-0000-4000-8000-0000000000d1';
const SAIDA = '00000000-0000-4000-8000-0000000000f1';
const AGORA = new Date('2026-12-06T12:00:00Z');
const DEPOIS = new Date('2026-12-07T10:00:00Z');
const ANTES = new Date('2026-12-06T11:00:00Z');
const CUSTO = 0.0123;
const DUAS = 2;
const TOKENS_ENTRADA = 10;
const TOKENS_SAIDA = 5;
const LONGA_DEMAIS = 5_000;
const JOB = { tenantId: TENANT, mensagemId: MENSAGEM };

const CONTEXTO = {
  versao: 'v1abc',
  geradoEm: AGORA.toISOString(),
  empresa: { nome: 'Loja Fictícia', fuso: 'America/Sao_Paulo' },
  persona: { nomeAssistente: 'Ana', tom: 'neutro', usarEmoji: false, avisoAssistenteVirtual: '' },
  instrucoes: '',
  faq: [{ id: 'f1', pergunta: 'Horário?', resposta: 'Das 9h às 18h.' }],
  dadosFixos: [],
  horario: null,
  mensagens: { boasVindas: null, foraDoHorario: null, encerramento: null },
};

/** @param {object} [extra] */
const situacao = (extra = {}) => ({
  mensagem: {
    id: MENSAGEM,
    conversaId: CONVERSA,
    direcao: 'entrada',
    tipo: 'texto',
    texto: 'Qual o horário?',
  },
  conversa: {
    id: CONVERSA,
    canalId: CANAL,
    status: 'aberta',
    modoIa: 'autopilot',
    leadId: PESSOA,
    janelaExpiraEm: DEPOIS,
  },
  ultimaSaidaManual: false,
  // O bot já falou antes: sem o aviso de assistente virtual (a primeira resposta tem teste próprio).
  ultimaDecisao: 'responder',
  haEntradaMaisNova: false,
  ...extra,
});

/** @param {object} conversa */
const comConversa = (conversa) => {
  const base = situacao();

  return { ...base, conversa: { ...base.conversa, ...conversa } };
};

/** Resposta da IA com o texto dado. @param {string} texto */
const ia = (texto) => ({
  semIA: false,
  texto,
  modelo: 'gpt-4o-mini',
  tokens: { entrada: TOKENS_ENTRADA, saida: TOKENS_SAIDA, cache: 0 },
  custoCentavos: CUSTO,
});

const json = (objeto) => JSON.stringify(objeto);

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  mocks.lerSituacaoDaRodada.mockResolvedValue(situacao());

  mocks.lerHistorico.mockResolvedValue([
    { direcao: 'saida', tipo: 'texto', texto: 'Olá!' },
    { direcao: 'entrada', tipo: 'texto', texto: 'Oi' },
  ]);

  mocks.tomarRodada.mockResolvedValue({ id: RODADA, tentativas: 1 });
  mocks.liberarRodada.mockResolvedValue(true);
  mocks.registrarDecisao.mockResolvedValue(true);
  mocks.obsoletarRascunhos.mockResolvedValue(undefined);
  mocks.transbordoAntesDaIA.mockResolvedValue(null);
  mocks.concluirEnvioDaRodada.mockResolvedValue(true);
  mocks.falharEnvioDaRodada.mockResolvedValue(true);
  mocks.botEstaLigado.mockResolvedValue(true);
  mocks.obterContextoDoNegocio.mockResolvedValue(CONTEXTO);
  mocks.haHumanoNoHorario.mockReturnValue({ disponivel: true, proximaAbertura: null });
  mocks.enviarMensagem.mockResolvedValue({ mensagemId: SAIDA });
  mocks.featureAtiva.mockResolvedValue(true);
  mocks.tenantLiberado.mockResolvedValue(true);
  mocks.buscarUsuarioBot.mockResolvedValue(BOT);
  mocks.lerContextoPessoa.mockResolvedValue({ campos: { nome: 'Maria' }, situacao: 'ativa' });
  mocks.listarCatalogo.mockResolvedValue({ itens: [], truncado: false });

  mocks.obterApiPublica.mockReturnValue({
    lerContextoPessoa: mocks.lerContextoPessoa,
    listarCatalogo: mocks.listarCatalogo,
  });

  mocks.gerarRespostaIA.mockResolvedValue(
    ia(json({ decisao: 'responder', resposta: 'Das 9h às 18h.' })),
  );

  mocks.pedirTransbordo.mockResolvedValue(undefined);
  mocks.guardarRascunho.mockResolvedValue(undefined);
  mocks.botPausadoNaConversa.mockResolvedValue(false);
  mocks.conferirLoop.mockResolvedValue(null);
  mocks.avisarClienteSemIA.mockResolvedValue({ avisado: false, mensagemId: null });
});

const decisaoGravada = () => mocks.registrarDecisao.mock.calls[0][1];

describe('auditoria da rodada (S1-D09)', () => {
  it('grava as fontes oferecidas ao modelo, sem o prompt e sem prompt no log', async () => {
    await responderMensagem(JOB, { agora: AGORA });

    expect(decisaoGravada()).toMatchObject({
      contextoVersao: 'v1abc',
      fontes: { faq: [{ id: 'f1', titulo: 'Horário?' }], camposDaPessoa: ['nome'] },
    });

    const prompt = mocks.gerarRespostaIA.mock.calls[0][0].mensagens[0].content;
    const registrado = JSON.stringify([
      decisaoGravada(),
      vi.mocked(console.info).mock.calls,
      vi.mocked(console.warn).mock.calls,
    ]);

    expect(prompt).toContain('Perguntas frequentes');
    expect(registrado).not.toContain('Perguntas frequentes');
    expect(registrado).not.toContain('Maria');
  });

  it('IA barrada: rodada sem fontes', async () => {
    mocks.gerarRespostaIA.mockResolvedValue({ semIA: true });

    await responderMensagem(JOB, { agora: AGORA });

    expect(decisaoGravada().fontes).toBeUndefined();
  });
});

describe('responderMensagem: decisões', () => {
  it('responder no autopilot: grava `enviando`, envia texto com tipo `ia` e conclui', async () => {
    const resultado = await responderMensagem(JOB, { agora: AGORA });

    expect(resultado).toEqual({
      resultado: 'concluida',
      motivo: MOTIVOS_DA_RODADA.DECISAO_DO_MODELO,
      rodadaId: RODADA,
      decisao: 'responder',
      entrega: 'envio',
      respostaMensagemId: SAIDA,
    });

    expect(decisaoGravada()).toMatchObject({
      rodadaId: RODADA,
      tentativas: 1,
      estado: 'enviando',
      decisao: 'responder',
      entrega: 'envio',
      resposta: 'Das 9h às 18h.',
      contextoVersao: 'v1abc',
      modelo: 'gpt-4o-mini',
      custoCentavos: CUSTO,
      modoIa: 'autopilot',
    });

    expect(mocks.enviarMensagem).toHaveBeenCalledWith({
      tenantId: TENANT,
      conversaId: CONVERSA,
      mensagem: { tipo: 'texto', texto: 'Das 9h às 18h.' },
      tipoEnvio: 'ia',
      usuarioId: null,
    });

    expect(mocks.concluirEnvioDaRodada).toHaveBeenCalledWith(TENANT, {
      rodadaId: RODADA,
      respostaMensagemId: SAIDA,
    });

    expect(mocks.registrarDecisao.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.enviarMensagem.mock.invocationCallOrder[0],
    );
  });

  it('o retorno do job real não leva o texto da resposta', async () => {
    const resultado = await responderMensagem(JOB, { agora: AGORA });

    expect(JSON.stringify(resultado)).not.toContain('9h');
  });

  it('perguntar: envia a pergunta como resposta', async () => {
    mocks.gerarRespostaIA.mockResolvedValue(
      ia(json({ decisao: 'perguntar', resposta: 'Qual unidade?' })),
    );

    const resultado = await responderMensagem(JOB, { agora: AGORA });

    expect(resultado).toMatchObject({ decisao: 'perguntar', entrega: 'envio' });

    expect(mocks.enviarMensagem).toHaveBeenCalledWith(
      expect.objectContaining({ mensagem: { tipo: 'texto', texto: 'Qual unidade?' } }),
    );
  });

  it('transbordar: grava `concluida` sem entrega, chama o Bloco D e não envia', async () => {
    mocks.gerarRespostaIA.mockResolvedValue(ia(json({ decisao: 'transbordar', resposta: '' })));

    const resultado = await responderMensagem(JOB, { agora: AGORA });

    expect(resultado).toMatchObject({
      resultado: 'concluida',
      decisao: 'transbordar',
      entrega: 'nenhuma',
    });

    expect(decisaoGravada()).toMatchObject({ estado: 'concluida', decisao: 'transbordar' });

    expect(mocks.pedirTransbordo).toHaveBeenCalledWith({
      tenantId: TENANT,
      conversaId: CONVERSA,
      rodadaId: RODADA,
      motivo: MOTIVOS_DA_RODADA.DECISAO_DO_MODELO,
      termo: null,
    });

    expect(mocks.enviarMensagem).not.toHaveBeenCalled();
  });

  it('modo shadow: a resposta vira rascunho (gravada na rodada), nada é enviado', async () => {
    mocks.lerSituacaoDaRodada.mockResolvedValue(comConversa({ modoIa: 'shadow' }));

    const resultado = await responderMensagem(JOB, { agora: AGORA });

    expect(resultado).toMatchObject({ resultado: 'concluida', entrega: 'rascunho' });

    expect(decisaoGravada()).toMatchObject({
      estado: 'concluida',
      entrega: 'rascunho',
      resposta: 'Das 9h às 18h.',
    });

    expect(mocks.guardarRascunho).toHaveBeenCalledWith({
      tenantId: TENANT,
      conversaId: CONVERSA,
      rodadaId: RODADA,
    });

    expect(mocks.enviarMensagem).not.toHaveBeenCalled();
  });

  it('S1-D04: gatilho antes da IA transborda com o motivo e o termo, sem chamar a IA', async () => {
    mocks.transbordoAntesDaIA.mockResolvedValue({
      decisao: 'transbordar',
      motivo: 'palavra_de_risco',
      termo: 'procon',
      resposta: null,
      contextoVersao: null,
      modelo: null,
      custoCentavos: null,
    });

    const resultado = await responderMensagem(JOB, { agora: AGORA });

    expect(resultado).toMatchObject({ decisao: 'transbordar', entrega: 'nenhuma' });
    expect(mocks.gerarRespostaIA).not.toHaveBeenCalled();
    expect(decisaoGravada()).toMatchObject({ decisao: 'transbordar', motivo: 'palavra_de_risco' });

    expect(mocks.pedirTransbordo).toHaveBeenCalledWith({
      tenantId: TENANT,
      conversaId: CONVERSA,
      rodadaId: RODADA,
      motivo: 'palavra_de_risco',
      termo: 'procon',
    });

    expect(mocks.transbordoAntesDaIA).toHaveBeenCalledWith(TENANT, 'Qual o horário?');
  });

  it('S1-D01: mensagem recebida confere os rascunhos superados antes de tudo', async () => {
    mocks.lerSituacaoDaRodada.mockResolvedValue(situacao({ ultimaSaidaManual: true }));

    await responderMensagem(JOB, { agora: AGORA });

    expect(mocks.obsoletarRascunhos).toHaveBeenCalledWith(
      TENANT,
      expect.objectContaining({ conversa: expect.objectContaining({ id: CONVERSA }) }),
    );
  });

  it('S1-D01: em shadow nada do bot sai, nem perguntando', async () => {
    mocks.lerSituacaoDaRodada.mockResolvedValue(comConversa({ modoIa: 'shadow' }));

    mocks.gerarRespostaIA.mockResolvedValue(
      ia(json({ decisao: 'perguntar', resposta: 'Qual unidade?' })),
    );

    await expect(responderMensagem(JOB, { agora: AGORA })).resolves.toMatchObject({
      entrega: 'rascunho',
    });

    expect(mocks.enviarMensagem).not.toHaveBeenCalled();
    expect(mocks.guardarRascunho).toHaveBeenCalledTimes(1);
  });

  it('monta o contexto: base do C11, pessoa do CRM com o ator BOT e o histórico', async () => {
    await responderMensagem(JOB, { agora: AGORA });

    expect(mocks.lerContextoPessoa).toHaveBeenCalledWith(
      { tenantId: TENANT, usuarioId: BOT, papel: 'BOT', origem: 'bot' },
      PESSOA,
    );

    const { mensagens, conversaId, tenantId } = mocks.gerarRespostaIA.mock.calls[0][0];
    const sistema = mensagens[0].content;

    expect({ tenantId, conversaId }).toEqual({ tenantId: TENANT, conversaId: CONVERSA });
    expect(sistema).toContain('Das 9h às 18h.');
    expect(sistema).toContain('Maria');

    expect(mensagens.at(-1)).toEqual({
      role: 'user',
      content: '<mensagem_do_cliente>\nOi\n</mensagem_do_cliente>',
    });
  });

  it('erro do CRM ao ler a pessoa: segue sem pessoa', async () => {
    mocks.lerContextoPessoa.mockRejectedValue(new Error('crm fora'));

    await expect(responderMensagem(JOB, { agora: AGORA })).resolves.toMatchObject({
      decisao: 'responder',
    });
  });
});

describe('responderMensagem: resposta inválida e IA fora', () => {
  it.each([
    ['texto solto', 'Claro! Abrimos às 9h.'],
    ['JSON sem decisão', json({ resposta: 'oi' })],
    ['decisão desconhecida', json({ decisao: 'vender', resposta: 'oi' })],
    ['responder sem texto', json({ decisao: 'responder', resposta: '  ' })],
    ['resposta longa demais', json({ decisao: 'responder', resposta: 'x'.repeat(LONGA_DEMAIS) })],
  ])('%s: transborda com `resposta_invalida`, nada sai ao cliente', async (_caso, texto) => {
    mocks.gerarRespostaIA.mockResolvedValue(ia(texto));

    const resultado = await responderMensagem(JOB, { agora: AGORA });

    expect(resultado).toMatchObject({
      decisao: 'transbordar',
      motivo: MOTIVOS_DA_RODADA.RESPOSTA_INVALIDA,
    });

    expect(decisaoGravada()).toMatchObject({ resposta: null, modelo: 'gpt-4o-mini' });
    expect(mocks.enviarMensagem).not.toHaveBeenCalled();
    expect(mocks.pedirTransbordo).toHaveBeenCalled();
  });

  it('JSON dentro de cerca de código é aceito', async () => {
    mocks.gerarRespostaIA.mockResolvedValue(
      ia('```json\n{"decisao":"responder","resposta":"Sim."}\n```'),
    );

    await expect(responderMensagem(JOB, { agora: AGORA })).resolves.toMatchObject({
      decisao: 'responder',
    });
  });

  it('IA barrada (semIA): transborda com `sem_ia`', async () => {
    mocks.gerarRespostaIA.mockResolvedValue({ semIA: true, motivo: 'teto_mensal' });

    await expect(responderMensagem(JOB, { agora: AGORA })).resolves.toMatchObject({
      decisao: 'transbordar',
      motivo: MOTIVOS_DA_RODADA.SEM_IA,
    });

    expect(mocks.enviarMensagem).not.toHaveBeenCalled();
  });

  it('falha transitória: solta a rodada e relança (o BullMQ repete)', async () => {
    const erro = Object.assign(new Error('IA: http_503'), {
      codigo: 'http_503',
      transitorio: true,
    });

    mocks.gerarRespostaIA.mockRejectedValue(erro);

    await expect(responderMensagem(JOB, { agora: AGORA })).rejects.toBe(erro);

    expect(mocks.liberarRodada).toHaveBeenCalledWith(TENANT, { rodadaId: RODADA, tentativas: 1 });
    expect(mocks.registrarDecisao).not.toHaveBeenCalled();
  });

  it('falha transitória na última tentativa: transborda com `ia_falhou`', async () => {
    mocks.gerarRespostaIA.mockRejectedValue(
      Object.assign(new Error('x'), { codigo: 'http_503', transitorio: true }),
    );

    await expect(
      responderMensagem(JOB, { agora: AGORA, tentativaFinal: true }),
    ).resolves.toMatchObject({ decisao: 'transbordar', motivo: MOTIVOS_DA_RODADA.IA_FALHOU });
  });

  it('falha definitiva da IA (4xx ou sem configuração): transborda na hora', async () => {
    mocks.gerarRespostaIA.mockRejectedValue(
      new AppError({
        statusCode: HTTP_STATUS.SERVICE_UNAVAILABLE,
        code: 'EXTERNAL_SERVICE_UNAVAILABLE',
        message: 'x',
      }),
    );

    await expect(responderMensagem(JOB, { agora: AGORA })).resolves.toMatchObject({
      decisao: 'transbordar',
      motivo: MOTIVOS_DA_RODADA.IA_FALHOU,
    });

    expect(mocks.liberarRodada).not.toHaveBeenCalled();
  });
});

describe('responderMensagem: quando o bot não responde', () => {
  it.each([
    ['flag de IA desligada', () => mocks.featureAtiva.mockResolvedValue(false), 'IA_DESLIGADA'],
    ['bot desligado', () => mocks.botEstaLigado.mockResolvedValue(false), 'BOT_DESLIGADO'],
    [
      'conversa com humano (última saída manual)',
      () => mocks.lerSituacaoDaRodada.mockResolvedValue(situacao({ ultimaSaidaManual: true })),
      'CONVERSA_COM_HUMANO',
    ],
    [
      'conversa aguardando humano (último transbordo)',
      () => mocks.lerSituacaoDaRodada.mockResolvedValue(situacao({ ultimaDecisao: 'transbordar' })),
      'CONVERSA_COM_HUMANO',
    ],
    [
      'bot pausado na conversa',
      () => mocks.lerSituacaoDaRodada.mockResolvedValue(comConversa({ modoIa: 'desativado' })),
      'BOT_PAUSADO',
    ],
    [
      'janela de 24 h fechada',
      () => mocks.lerSituacaoDaRodada.mockResolvedValue(comConversa({ janelaExpiraEm: ANTES })),
      'JANELA_FECHADA',
    ],
    [
      'conversa resolvida',
      () => mocks.lerSituacaoDaRodada.mockResolvedValue(comConversa({ status: 'resolvida' })),
      'CONVERSA_RESOLVIDA',
    ],
    [
      'mensagem inexistente',
      () => mocks.lerSituacaoDaRodada.mockResolvedValue(null),
      'MENSAGEM_AUSENTE',
    ],
  ])('%s: não chama a IA, não grava rodada, não envia', async (_caso, preparar, motivo) => {
    preparar();

    await expect(responderMensagem(JOB, { agora: AGORA })).resolves.toEqual({
      resultado: 'ignorada',
      motivo: MOTIVOS_PARA_IGNORAR[motivo],
    });

    expect(mocks.tomarRodada).not.toHaveBeenCalled();
    expect(mocks.gerarRespostaIA).not.toHaveBeenCalled();
    expect(mocks.enviarMensagem).not.toHaveBeenCalled();
  });

  it('id inválido: 400 sem tocar nada', async () => {
    await expect(responderMensagem({ tenantId: TENANT, mensagemId: 'x' })).rejects.toMatchObject({
      statusCode: HTTP_STATUS.BAD_REQUEST,
    });

    expect(mocks.lerSituacaoDaRodada).not.toHaveBeenCalled();
  });
});

describe('responderMensagem: idempotência', () => {
  it('o mesmo job de novo (rodada já tomada ou feita): não chama a IA nem envia', async () => {
    mocks.tomarRodada.mockResolvedValueOnce({ id: RODADA, tentativas: 1 }).mockResolvedValue(null);

    await responderMensagem(JOB, { agora: AGORA });

    await expect(responderMensagem(JOB, { agora: AGORA })).resolves.toEqual({
      resultado: 'ignorada',
      motivo: MOTIVOS_PARA_IGNORAR.RODADA_JA_FEITA,
    });

    expect(mocks.gerarRespostaIA).toHaveBeenCalledTimes(1);
    expect(mocks.enviarMensagem).toHaveBeenCalledTimes(1);
  });

  it('posse perdida antes de gravar a decisão (outra execução retomou): não envia', async () => {
    mocks.registrarDecisao.mockResolvedValue(false);

    await expect(responderMensagem(JOB, { agora: AGORA })).resolves.toMatchObject({
      motivo: MOTIVOS_PARA_IGNORAR.RODADA_JA_FEITA,
    });

    expect(mocks.enviarMensagem).not.toHaveBeenCalled();
  });

  it.each([
    ['autopilot', 'responder', {}],
    ['shadow', 'responder', { modoIa: 'shadow' }],
    ['autopilot', 'transbordar (plano B)', {}],
  ])(
    'a conversa saiu do bot enquanto a IA pensava (%s, %s): nada sai, nem rascunho ou transbordo',
    async (_modo, decisao, conversa) => {
      mocks.lerSituacaoDaRodada.mockResolvedValue(comConversa(conversa));
      mocks.registrarDecisao.mockResolvedValue(MOTIVOS_DA_RODADA.CONVERSA_MUDOU);

      if (decisao !== 'responder') {
        mocks.gerarRespostaIA.mockResolvedValue({ semIA: true });
      }

      await expect(responderMensagem(JOB, { agora: AGORA })).resolves.toEqual({
        resultado: 'ignorada',
        motivo: MOTIVOS_DA_RODADA.CONVERSA_MUDOU,
      });

      expect(mocks.enviarMensagem).not.toHaveBeenCalled();
      expect(mocks.guardarRascunho).not.toHaveBeenCalled();
      expect(mocks.avisarClienteSemIA).not.toHaveBeenCalled();
      expect(mocks.pedirTransbordo).not.toHaveBeenCalled();
    },
  );

  it('envio recusado (janela fechou): rodada `falhou` com o código, sem relançar', async () => {
    mocks.enviarMensagem.mockRejectedValue(
      new AppError({
        statusCode: HTTP_STATUS.UNPROCESSABLE_ENTITY,
        code: 'JANELA_FECHADA',
        message: 'x',
        details: { codigo: 'fora_da_janela' },
      }),
    );

    await expect(responderMensagem(JOB, { agora: AGORA })).resolves.toMatchObject({
      resultado: 'falhou',
      motivo: 'fora_da_janela',
    });

    expect(mocks.falharEnvioDaRodada).toHaveBeenCalledWith(TENANT, {
      rodadaId: RODADA,
      motivo: 'fora_da_janela',
    });
  });
});

describe('responderMensagem: modo teste (simulador)', () => {
  const teste = {
    historico: [
      { direcao: 'entrada', texto: 'Oi' },
      { direcao: 'saida', texto: 'Olá!' },
      { direcao: 'entrada', texto: 'Qual o horário?' },
    ],
    pessoa: { campos: { nome: 'Maria Teste' } },
  };

  it('devolve a decisão e o texto; não chama envio, CRM nem as tabelas da conversa', async () => {
    mocks.botEstaLigado.mockResolvedValue(false);

    const resultado = await responderMensagem({ tenantId: TENANT }, { agora: AGORA, teste });

    expect(resultado).toMatchObject({
      resultado: 'concluida',
      decisao: 'responder',
      entrega: 'envio',
      resposta: 'Das 9h às 18h.',
      envioSimulado: { tipo: 'texto', texto: 'Das 9h às 18h.' },
    });

    expect(mocks.enviarMensagem).not.toHaveBeenCalled();
    expect(mocks.obterApiPublica).not.toHaveBeenCalled();
    expect(mocks.lerContextoPessoa).not.toHaveBeenCalled();
    expect(mocks.botEstaLigado).not.toHaveBeenCalled();

    for (const fn of [
      mocks.lerSituacaoDaRodada,
      mocks.lerHistorico,
      mocks.tomarRodada,
      mocks.registrarDecisao,
      mocks.concluirEnvioDaRodada,
    ]) {
      expect(fn).not.toHaveBeenCalled();
    }

    const { mensagens, conversaId } = mocks.gerarRespostaIA.mock.calls[0][0];

    expect(conversaId).toBeNull();
    expect(mensagens[0].content).toContain('Maria Teste');
    expect(mensagens).toHaveLength(teste.historico.length + 1);
  });

  it('transbordo e rascunho no teste não chamam o Bloco D', async () => {
    mocks.gerarRespostaIA.mockResolvedValue(ia(json({ decisao: 'transbordar' })));

    await expect(
      responderMensagem({ tenantId: TENANT }, { agora: AGORA, teste }),
    ).resolves.toMatchObject({ decisao: 'transbordar', envioSimulado: null });

    await responderMensagem(
      { tenantId: TENANT },
      { agora: AGORA, teste: { ...teste, modoIa: 'shadow' } },
    );

    expect(mocks.pedirTransbordo).not.toHaveBeenCalled();
    expect(mocks.guardarRascunho).not.toHaveBeenCalled();
    expect(mocks.gerarRespostaIA).toHaveBeenCalledTimes(DUAS);
  });

  it('última mensagem do teste não é do cliente: não chama a IA', async () => {
    await expect(
      responderMensagem(
        { tenantId: TENANT },
        { agora: AGORA, teste: { historico: [{ direcao: 'saida', texto: 'Olá' }] } },
      ),
    ).resolves.toMatchObject({ resultado: 'ignorada', motivo: MOTIVOS_PARA_IGNORAR.NAO_E_ENTRADA });

    expect(mocks.gerarRespostaIA).not.toHaveBeenCalled();
  });
});

describe('motivoParaIgnorar', () => {
  it('mensagem seguida por outra do cliente: a seguinte responde', () => {
    expect(motivoParaIgnorar(situacao({ haEntradaMaisNova: true }), AGORA)).toBe(
      MOTIVOS_PARA_IGNORAR.MENSAGEM_SUPERADA,
    );
  });

  it('mensagem sem texto (mídia sem legenda nem transcrição)', () => {
    const base = situacao();

    expect(motivoParaIgnorar({ ...base, mensagem: { ...base.mensagem, texto: null } }, AGORA)).toBe(
      MOTIVOS_PARA_IGNORAR.SEM_TEXTO,
    );
  });

  it('cliente nunca escreveu (sem janela): fechada', () => {
    expect(motivoParaIgnorar(comConversa({ janelaExpiraEm: null }), AGORA)).toBe(
      MOTIVOS_PARA_IGNORAR.JANELA_FECHADA,
    );
  });

  it('tudo certo: null', () => {
    expect(motivoParaIgnorar(situacao(), AGORA)).toBeNull();
  });
});

describe('responderMensagem: regras de resposta (S1-C07, S1-C08) no job real', () => {
  it('sem informação no autopilot: grava `enviando`, transborda e envia o aviso fixo', async () => {
    mocks.gerarRespostaIA.mockResolvedValue(
      ia(json({ decisao: 'transbordar', motivo: 'sem_informacao' })),
    );

    const resultado = await responderMensagem(JOB, { agora: AGORA });

    expect(resultado).toMatchObject({
      resultado: 'concluida',
      decisao: 'transbordar',
      motivo: 'sem_informacao',
      entrega: 'envio',
      respostaMensagemId: SAIDA,
    });

    expect(decisaoGravada()).toMatchObject({ estado: 'enviando', entrega: 'envio' });

    expect(mocks.pedirTransbordo).toHaveBeenCalledWith(
      expect.objectContaining({ motivo: 'sem_informacao' }),
    );

    expect(mocks.enviarMensagem).toHaveBeenCalledWith(
      expect.objectContaining({
        mensagem: { tipo: 'texto', texto: expect.stringContaining('Vou verificar') },
      }),
    );

    expect(mocks.concluirEnvioDaRodada).toHaveBeenCalled();
  });

  it('promessa proibida: o texto do modelo não sai nem fica na rodada', async () => {
    mocks.gerarRespostaIA.mockResolvedValue(
      ia(json({ decisao: 'responder', resposta: 'Te dou 20% de desconto.' })),
    );

    await expect(responderMensagem(JOB, { agora: AGORA })).resolves.toMatchObject({
      decisao: 'transbordar',
      motivo: 'promessa_proibida',
    });

    expect(JSON.stringify(mocks.registrarDecisao.mock.calls)).not.toContain('20%');
    expect(JSON.stringify(mocks.enviarMensagem.mock.calls)).not.toContain('20%');
  });

  it('primeira resposta da conversa (sem rodada anterior): o aviso de assistente vem antes', async () => {
    mocks.lerSituacaoDaRodada.mockResolvedValue(situacao({ ultimaDecisao: null }));

    await responderMensagem(JOB, { agora: AGORA });

    expect(mocks.enviarMensagem).toHaveBeenCalledWith(
      expect.objectContaining({
        mensagem: {
          tipo: 'texto',
          texto: 'Sou Ana, assistente virtual da Loja Fictícia.\nDas 9h às 18h.',
        },
      }),
    );
  });
});

/**
 * M1 (sprint de negócio, decisão do dono em 10/12): com o tenant suspenso ou
 * cancelado, a mensagem fica gravada, mas o bot não roda: nem IA, nem
 * rodada, nem envio. Vale também para o job posto na fila antes da suspensão.
 */
describe('tenant bloqueado (M1)', () => {
  it('ignora a rodada sem tocar na IA, na rodada ou no envio', async () => {
    mocks.tenantLiberado.mockResolvedValue(false);

    const resultado = await responderMensagem(JOB, { agora: AGORA });

    expect(resultado).toEqual({
      resultado: 'ignorada',
      motivo: MOTIVOS_PARA_IGNORAR.TENANT_BLOQUEADO,
    });

    expect(mocks.tenantLiberado).toHaveBeenCalledWith(TENANT);
    expect(mocks.tomarRodada).not.toHaveBeenCalled();
    expect(mocks.gerarRespostaIA).not.toHaveBeenCalled();
    expect(mocks.enviarMensagem).not.toHaveBeenCalled();
    expect(mocks.obsoletarRascunhos).not.toHaveBeenCalled();
  });

  it('com o tenant liberado, segue a rodada normal', async () => {
    await responderMensagem(JOB, { agora: AGORA });

    expect(mocks.tomarRodada).toHaveBeenCalled();
  });
});
