/**
 * @file Composição do orquestrador na onda 6 (integração de C02/C03, C04/C10, C07/C08, C11/C12,
 * D01/D04, G03 e G06). Prova, com o orquestrador e as regras reais (só banco, IA, envio, CRM e
 * notificações dublados):
 *
 * (a) todo transbordo passa pelo gancho do D04 (`pedirTransbordo`, uma vez) e o cliente recebe no
 *     máximo UMA mensagem (aviso do C07, plano B do C12);
 * (b) mascaramento e delimitação do C11 valem para o pedido final, com os blocos do C04 e do C07;
 * (c) em shadow nada é enviado e o rascunho passa por regras, preço, aviso de assistente virtual
 *     e mascaramento;
 * (d) o simulador não grava, não notifica e não envia nada;
 * (e) a extração só pede e só grava o que o dono marcou (G03).
 *
 * Fora do horário (S1-D06), a regra (a) vale igual: uma mensagem, com a promessa de retorno.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { MARCADORES_SENSIVEIS, PLANO_B, REGRAS_DE_SEGURANCA } from '../protecao/constants.js';
import { AVISO_VAI_VERIFICAR } from '../regras/constants.js';
import { PROMESSA_SEM_DATA } from '../textos/constants.js';
import { responderMensagem } from './orquestrador.service.js';

const mocks = vi.hoisted(() => ({
  rodadas: {
    lerSituacaoDaRodada: vi.fn(),
    lerHistorico: vi.fn(),
    tomarRodada: vi.fn(),
    liberarRodada: vi.fn(),
    registrarDecisao: vi.fn(),
    concluirEnvioDaRodada: vi.fn(),
    falharEnvioDaRodada: vi.fn(),
  },
  protecao: {
    conversaTemPausaAtiva: vi.fn(),
    inserirPausa: vi.fn(),
    encerrarPausa: vi.fn(),
    lerSinaisDeLoop: vi.fn(),
    reservarAvisoSemIA: vi.fn(),
    confirmarAvisoSemIA: vi.fn(),
    desfazerAvisoSemIA: vi.fn(),
  },
  gravarIntencaoDaConversa: vi.fn(),
  lerResponsavelDaConversa: vi.fn(),
  getTenantClient: vi.fn(),
  getAdminClient: vi.fn(),
  botEstaLigado: vi.fn(),
  obterContextoDoNegocio: vi.fn(),
  haHumanoNoHorario: vi.fn(),
  enviarMensagem: vi.fn(),
  gerarRespostaIA: vi.fn(),
  featureAtiva: vi.fn(),
  obterApiPublica: vi.fn(),
  buscarUsuarioBot: vi.fn(),
  criarNotificacoes: vi.fn(),
  donosAtivosDoTenant: vi.fn(),
  avisarSemFalhar: vi.fn(),
  avisarSeRecusadaPorPessoaArquivada: vi.fn(),
  pedirTransbordo: vi.fn(),
  guardarRascunho: vi.fn(),
  obsoletarRascunhos: vi.fn(),
  transbordoAntesDaIA: vi.fn(),
  conferirLoop: vi.fn(),
  botPausadoNaConversa: vi.fn(),
  api: {
    lerContextoPessoa: vi.fn(),
    listarCatalogo: vi.fn(),
    listarCamposDaExtracao: vi.fn(),
    gravarCamposPeloBot: vi.fn(),
    registrarOportunidadeDaAcao: vi.fn(),
  },
}));

// Rotinas (S2-A02): nenhuma ativa, a rodada fica como antes (e o teste não toca o banco).
// Ferramentas (S2-A01): sem ferramenta liberada, o executor não toca o banco nem muda a rodada
// (o teste é do simulador/orquestrador, não do motor de ferramentas).
vi.mock('#modules/nucleo/atendimento/ferramentas/services/executor.service.js', () => ({
  ferramentasParaOModelo: async () => [],
  processarPedidosDaRodada: async () => [],
}));

// S3-A07: os níveis das ações e dos assuntos, sem tocar o banco (nenhuma escolha: como antes).
vi.mock(
  '#modules/nucleo/atendimento/ferramentas/adapters/ferramentas.repository.js',
  async (importOriginal) => ({
    ...(await importOriginal()),
    lerAutonomiasDoTenant: async () => new Map(),
  }),
);

vi.mock('#modules/nucleo/atendimento/rotinas/adapters/rotinas.repository.js', () => ({
  listarRotinasAtivas: async () => [],
  lerUsoRecente: async () => [],
  registrarUsoDaRotina: async () => 0,
}));

vi.mock('../adapters/rodadas.repository.js', () => mocks.rodadas);
vi.mock('../adapters/protecao.repository.js', () => mocks.protecao);

vi.mock('../adapters/intencao.repository.js', () => ({
  gravarIntencaoDaConversa: mocks.gravarIntencaoDaConversa,
}));

vi.mock('../vendas/adapters/vendas.repository.js', () => ({
  lerResponsavelDaConversa: mocks.lerResponsavelDaConversa,
}));

vi.mock('#core/db/tenantClient.js', () => ({
  getTenantClient: mocks.getTenantClient,
  getAdminClient: mocks.getAdminClient,
}));

vi.mock('../../configuracao/services/bot.service.js', () => ({
  botEstaLigado: mocks.botEstaLigado,
}));

vi.mock('../../conhecimento/contexto.publico.js', () => ({
  obterContextoDoNegocio: mocks.obterContextoDoNegocio,
  haHumanoNoHorario: mocks.haHumanoNoHorario,
}));

vi.mock('../../envio/services/envio.service.js', () => ({ enviarMensagem: mocks.enviarMensagem }));
vi.mock('../../services/ia.service.js', () => ({ gerarRespostaIA: mocks.gerarRespostaIA }));
vi.mock('#core/tenant/feature-flags.js', () => ({ featureAtiva: mocks.featureAtiva }));
vi.mock('#core/registry/modules.js', () => ({ obterApiPublica: mocks.obterApiPublica }));
vi.mock('#core/tenant/usuario-bot.js', () => ({ buscarUsuarioBot: mocks.buscarUsuarioBot }));

vi.mock('#core/notificacoes/notificacoes.js', () => ({
  criarNotificacoes: mocks.criarNotificacoes,
  donosAtivosDoTenant: mocks.donosAtivosDoTenant,
}));

vi.mock('#modules/nucleo/atendimento/services/avisar-conversa.service.js', () => ({
  avisarSemFalhar: mocks.avisarSemFalhar,
}));

vi.mock('#modules/nucleo/atendimento/services/avisar-pessoa-arquivada.service.js', () => ({
  avisarSeRecusadaPorPessoaArquivada: mocks.avisarSeRecusadaPorPessoaArquivada,
}));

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

const TENANT = '00000000-0000-4000-8000-000000000001';
const MENSAGEM = '00000000-0000-4000-8000-0000000000a1';
const CONVERSA = '00000000-0000-4000-8000-0000000000b1';
const PESSOA = '00000000-0000-4000-8000-0000000000e1';
const BOT = '00000000-0000-4000-8000-0000000000b0';
const RODADA = '00000000-0000-4000-8000-0000000000d1';
const SAIDA = '00000000-0000-4000-8000-0000000000f1';
const AGORA = new Date('2026-12-07T12:00:00Z');
const DEPOIS = new Date('2026-12-08T10:00:00Z');
const JOB = { tenantId: TENANT, mensagemId: MENSAGEM };
const CPF = '529.982.247-25';
const CPF_DA_PESSOA = '111.444.777-35';
const PRECO_DO_PLANO = 9990;
const AVISO_DO_BOT = 'Sou Ana, assistente virtual da Loja Fictícia.';

const CAMPOS_LIBERADOS = [
  { chave: 'email', rotulo: 'E-mail', tipo: 'email', opcoes: null },
  { chave: 'cidade', rotulo: 'Cidade', tipo: 'texto', opcoes: null },
  { chave: 'empresa', rotulo: 'Empresa', tipo: 'texto', opcoes: null },
];

const contexto = (extra = {}) => ({
  versao: 'v1',
  empresa: { nome: 'Loja Fictícia', fuso: 'America/Sao_Paulo' },
  persona: { nomeAssistente: 'Ana', tom: 'neutro', usarEmoji: false, avisoAssistenteVirtual: '' },
  instrucoes: '',
  faq: [],
  dadosFixos: [],
  horario: null,
  // G03: o dono marcou só o e-mail (obrigatório) e a cidade.
  campos: [
    { chave: 'email', rotulo: 'E-mail', tipo: 'email', obrigatorio: true, opcoes: null },
    { chave: 'cidade', rotulo: 'Cidade', tipo: 'texto', obrigatorio: false, opcoes: null },
  ],
  ...extra,
});

/** @param {{ modoIa?: string, primeira?: boolean }} [opcoes] */
const situacao = ({ modoIa = 'autopilot', primeira = true } = {}) => ({
  mensagem: {
    id: MENSAGEM,
    conversaId: CONVERSA,
    direcao: 'entrada',
    tipo: 'texto',
    texto: `Meu CPF é ${CPF}, quanto custa?`,
  },
  conversa: {
    id: CONVERSA,
    canalId: CONVERSA,
    status: 'aberta',
    modoIa,
    leadId: PESSOA,
    janelaExpiraEm: DEPOIS,
  },
  ultimaSaidaManual: false,
  ultimaDecisao: primeira ? null : 'responder',
  haEntradaMaisNova: false,
});

/** @param {object} objeto */
const modelo = (objeto) => ({
  semIA: false,
  texto: JSON.stringify(objeto),
  modelo: 'gpt-4o-mini',
  custoCentavos: 1,
});

const pedidoAoModelo = () => mocks.gerarRespostaIA.mock.calls[0][0].mensagens;
const decisaoGravada = () => mocks.rodadas.registrarDecisao.mock.calls[0][1];
const textosEnviados = () =>
  mocks.enviarMensagem.mock.calls.map(([pedido]) => pedido.mensagem.texto);

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});

  mocks.rodadas.lerSituacaoDaRodada.mockResolvedValue(situacao());

  mocks.rodadas.lerHistorico.mockResolvedValue([
    { direcao: 'entrada', tipo: 'texto', texto: `Meu CPF é ${CPF}, quanto custa?` },
  ]);

  mocks.rodadas.tomarRodada.mockResolvedValue({ id: RODADA, tentativas: 1 });
  mocks.rodadas.registrarDecisao.mockResolvedValue(true);
  mocks.rodadas.concluirEnvioDaRodada.mockResolvedValue(true);
  mocks.rodadas.falharEnvioDaRodada.mockResolvedValue(true);
  mocks.protecao.reservarAvisoSemIA.mockResolvedValue(true);
  mocks.protecao.confirmarAvisoSemIA.mockResolvedValue(true);
  mocks.gravarIntencaoDaConversa.mockResolvedValue(true);
  mocks.lerResponsavelDaConversa.mockResolvedValue(null);
  mocks.donosAtivosDoTenant.mockResolvedValue([BOT]);
  mocks.criarNotificacoes.mockResolvedValue(undefined);
  mocks.botEstaLigado.mockResolvedValue(true);
  mocks.haHumanoNoHorario.mockReturnValue({ disponivel: true, proximaAbertura: null });
  mocks.obterContextoDoNegocio.mockResolvedValue(contexto());
  mocks.enviarMensagem.mockResolvedValue({ mensagemId: SAIDA });
  mocks.featureAtiva.mockResolvedValue(true);
  mocks.buscarUsuarioBot.mockResolvedValue(BOT);
  mocks.pedirTransbordo.mockResolvedValue(undefined);
  mocks.guardarRascunho.mockResolvedValue(undefined);
  mocks.obsoletarRascunhos.mockResolvedValue(undefined);
  mocks.transbordoAntesDaIA.mockResolvedValue(null);
  mocks.conferirLoop.mockResolvedValue(null);
  mocks.botPausadoNaConversa.mockResolvedValue(false);

  mocks.api.lerContextoPessoa.mockResolvedValue({
    campos: { nome: 'Maria Souza', cpf: CPF_DA_PESSOA, email: null, cidade: null },
    situacao: 'ativa',
  });

  mocks.api.listarCatalogo.mockResolvedValue({
    itens: [
      { nome: 'Plano', descricao: null, preco: { centavos: PRECO_DO_PLANO, aPartirDe: false } },
    ],
    truncado: false,
  });

  mocks.api.listarCamposDaExtracao.mockResolvedValue({ campos: CAMPOS_LIBERADOS });

  mocks.api.gravarCamposPeloBot.mockResolvedValue({
    gravados: ['email'],
    pendencias: [],
    recusados: [],
    negacao: null,
  });

  mocks.api.registrarOportunidadeDaAcao.mockResolvedValue({ oportunidadeId: null });
  mocks.obterApiPublica.mockReturnValue(mocks.api);

  mocks.gerarRespostaIA.mockResolvedValue(
    modelo({ decisao: 'responder', resposta: 'O Plano custa R$ 99,90.' }),
  );
});

describe('(a) todo transbordo passa pelo gancho do D04 e o cliente recebe no máximo UMA mensagem', () => {
  /**
   * @type {{ caso: string, preparar: () => void, motivo: string, mensagem: string | null,
   *   chamaIA: boolean }[]}
   */
  const CASOS = [
    {
      caso: 'gatilho antes da IA (D04, pedido de humano)',
      preparar: () =>
        mocks.transbordoAntesDaIA.mockResolvedValue({
          decisao: 'transbordar',
          motivo: 'pedido_do_cliente',
          termo: 'atendente',
          resposta: null,
          contextoVersao: null,
          modelo: null,
          custoCentavos: null,
        }),
      motivo: 'pedido_do_cliente',
      mensagem: null,
      chamaIA: false,
    },
    {
      caso: 'anti-loop (C11)',
      preparar: () => mocks.conferirLoop.mockResolvedValue('limite_de_respostas'),
      motivo: 'limite_de_respostas',
      mensagem: null,
      chamaIA: false,
    },
    {
      caso: 'decisão do modelo sem sinal',
      preparar: () => mocks.gerarRespostaIA.mockResolvedValue(modelo({ decisao: 'transbordar' })),
      motivo: 'decisao_do_modelo',
      mensagem: null,
      chamaIA: true,
    },
    {
      caso: 'sem informação na base (C07): aviso fixo',
      preparar: () =>
        mocks.gerarRespostaIA.mockResolvedValue(
          modelo({ decisao: 'transbordar', motivo: 'sem_informacao', resposta: 'Acho que sim' }),
        ),
      motivo: 'sem_informacao',
      mensagem: `${AVISO_DO_BOT}\n${AVISO_VAI_VERIFICAR}`,
      chamaIA: true,
    },
    {
      caso: 'promessa proibida (C07): aviso fixo, nunca o texto do modelo',
      preparar: () =>
        mocks.gerarRespostaIA.mockResolvedValue(
          modelo({ decisao: 'responder', resposta: 'Te dou 10% de desconto garantido!' }),
        ),
      motivo: 'promessa_proibida',
      mensagem: `${AVISO_DO_BOT}\n${AVISO_VAI_VERIFICAR}`,
      chamaIA: true,
    },
    {
      caso: 'preço fora do catálogo (C10): sem mensagem',
      preparar: () =>
        mocks.gerarRespostaIA.mockResolvedValue(
          modelo({ decisao: 'responder', resposta: 'O Plano custa R$ 49,90.' }),
        ),
      motivo: 'preco_fora_do_catalogo',
      mensagem: null,
      chamaIA: true,
    },
    {
      caso: 'resposta inválida',
      preparar: () =>
        mocks.gerarRespostaIA.mockResolvedValue({ ...modelo({}), texto: 'não é json' }),
      motivo: 'resposta_invalida',
      mensagem: null,
      chamaIA: true,
    },
    {
      caso: 'IA barrada (C12): plano B',
      preparar: () => mocks.gerarRespostaIA.mockResolvedValue({ semIA: true }),
      motivo: 'sem_ia',
      mensagem: PLANO_B.MENSAGEM,
      chamaIA: true,
    },
    {
      caso: 'IA falhou de vez (C12): plano B',
      preparar: () =>
        mocks.gerarRespostaIA.mockRejectedValue(
          Object.assign(new Error('x'), { transitorio: false }),
        ),
      motivo: 'ia_falhou',
      mensagem: PLANO_B.MENSAGEM,
      chamaIA: true,
    },
  ];

  it.each(CASOS)('$caso', async ({ preparar, motivo, mensagem, chamaIA }) => {
    preparar();

    const resultado = await responderMensagem(JOB, { agora: AGORA });

    expect(resultado).toMatchObject({ decisao: 'transbordar', motivo });
    expect(mocks.pedirTransbordo).toHaveBeenCalledTimes(1);

    expect(mocks.pedirTransbordo).toHaveBeenCalledWith(
      expect.objectContaining({ tenantId: TENANT, conversaId: CONVERSA, rodadaId: RODADA, motivo }),
    );

    expect(mocks.gerarRespostaIA).toHaveBeenCalledTimes(chamaIA ? 1 : 0);
    expect(mocks.guardarRascunho).not.toHaveBeenCalled();
    expect(textosEnviados()).toEqual(mensagem ? [mensagem] : []);
  });

  it.each(CASOS)(
    'fora do horário (D06), $caso: no máximo UMA mensagem, com o retorno',
    async ({ preparar, motivo }) => {
      mocks.haHumanoNoHorario.mockReturnValue({ disponivel: false, proximaAbertura: null });

      mocks.obterContextoDoNegocio.mockResolvedValue(
        contexto({ horario: { fuso: 'America/Sao_Paulo', semana: [], feriados: [] } }),
      );

      preparar();

      await responderMensagem(JOB, { agora: AGORA });

      const enviados = textosEnviados();

      expect(mocks.pedirTransbordo).toHaveBeenCalledTimes(1);
      // Anti-loop continua mudo.
      expect(enviados).toHaveLength(motivo === 'limite_de_respostas' ? 0 : 1);

      for (const texto of enviados) {
        expect(texto).toContain(PROMESSA_SEM_DATA);
      }
    },
  );

  it('a mensagem do transbordo sai uma vez só, mesmo com C07 e C12 na mesma conversa', async () => {
    // Sem informação: aviso do C07; o plano B (C12) não dispara porque o motivo não é dele.
    mocks.gerarRespostaIA.mockResolvedValue(
      modelo({ decisao: 'transbordar', motivo: 'sem_informacao' }),
    );

    await responderMensagem(JOB, { agora: AGORA });

    expect(mocks.protecao.reservarAvisoSemIA).not.toHaveBeenCalled();
    expect(mocks.enviarMensagem).toHaveBeenCalledTimes(1);
  });

  it('o plano B sai antes do gancho; o aviso do C07 sai depois de gravar o transbordo', async () => {
    mocks.gerarRespostaIA.mockResolvedValue({ semIA: true });

    await responderMensagem(JOB, { agora: AGORA });

    expect(mocks.enviarMensagem.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.pedirTransbordo.mock.invocationCallOrder[0],
    );

    vi.clearAllMocks();
    mocks.rodadas.registrarDecisao.mockResolvedValue(true);
    mocks.enviarMensagem.mockResolvedValue({ mensagemId: SAIDA });

    mocks.gerarRespostaIA.mockResolvedValue(
      modelo({ decisao: 'transbordar', motivo: 'sem_informacao' }),
    );

    await responderMensagem(JOB, { agora: AGORA });

    expect(mocks.pedirTransbordo.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.enviarMensagem.mock.invocationCallOrder[0],
    );
  });
});

describe('(b) o C11 vale para o pedido final, com os blocos do C04 e do C07', () => {
  it('pessoa e histórico mascarados, cliente delimitado, segurança depois de vendas e regras', async () => {
    await responderMensagem(JOB, { agora: AGORA });

    const mensagens = pedidoAoModelo();
    const sistema = mensagens[0].content;
    const tudo = JSON.stringify(mensagens);

    expect(tudo).not.toContain(CPF);
    expect(tudo).not.toContain(CPF_DA_PESSOA);
    expect(tudo).toContain(MARCADORES_SENSIVEIS.CPF);

    // C07 (regras) e C04 (vendas) estão no sistema, e as regras de segurança vêm por último.
    const regras = sistema.indexOf('sem_informacao');
    const vendas = sistema.indexOf('Vendas:');
    const seguranca = sistema.indexOf(REGRAS_DE_SEGURANCA);

    expect(regras).toBeGreaterThan(-1);
    expect(vendas).toBeGreaterThan(regras);
    expect(seguranca).toBeGreaterThan(vendas);
    expect(sistema.endsWith(REGRAS_DE_SEGURANCA)).toBe(true);

    for (const mensagem of mensagens.filter((m) => m.role === 'user')) {
      expect(mensagem.content.startsWith('<mensagem_do_cliente>\n')).toBe(true);
      expect(mensagem.content.endsWith('\n</mensagem_do_cliente>')).toBe(true);
    }
  });

  it('a resposta final (com o aviso do C07) sai mascarada e grava mascarada', async () => {
    mocks.gerarRespostaIA.mockResolvedValue(
      modelo({ decisao: 'responder', resposta: `Anotei o CPF ${CPF}.` }),
    );

    await responderMensagem(JOB, { agora: AGORA });

    const esperada = `${AVISO_DO_BOT}\nAnotei o CPF ${MARCADORES_SENSIVEIS.CPF}.`;

    expect(decisaoGravada().resposta).toBe(esperada);
    expect(textosEnviados()).toEqual([esperada]);
  });

  it('valor com marcador de dado ocultado não vai ao CRM', async () => {
    mocks.gerarRespostaIA.mockResolvedValue(
      modelo({
        decisao: 'responder',
        resposta: 'Obrigada!',
        dados: { email: 'maria@exemplo.com', cidade: MARCADORES_SENSIVEIS.CPF },
      }),
    );

    await responderMensagem(JOB, { agora: AGORA });

    expect(mocks.api.gravarCamposPeloBot).toHaveBeenCalledTimes(1);
    expect(mocks.api.gravarCamposPeloBot.mock.calls[0][2]).toEqual({ email: 'maria@exemplo.com' });
  });
});

describe('(c) shadow: nada sai e o rascunho passa por todas as conferências', () => {
  beforeEach(() => {
    mocks.rodadas.lerSituacaoDaRodada.mockResolvedValue(situacao({ modoIa: 'shadow' }));
  });

  it('rascunho com aviso de assistente virtual e mascarado; nada é enviado', async () => {
    mocks.gerarRespostaIA.mockResolvedValue(
      modelo({ decisao: 'responder', resposta: `O Plano custa R$ 99,90. CPF ${CPF}.` }),
    );

    const resultado = await responderMensagem(JOB, { agora: AGORA });

    expect(resultado).toMatchObject({ decisao: 'responder', entrega: 'rascunho' });

    expect(decisaoGravada()).toMatchObject({
      entrega: 'rascunho',
      estado: 'concluida',
      resposta: `${AVISO_DO_BOT}\nO Plano custa R$ 99,90. CPF ${MARCADORES_SENSIVEIS.CPF}.`,
    });

    expect(mocks.guardarRascunho).toHaveBeenCalledTimes(1);
    expect(mocks.enviarMensagem).not.toHaveBeenCalled();
  });

  it.each([
    ['promessa proibida', 'Reembolso garantido em 24h!', 'promessa_proibida'],
    ['preço fora do catálogo', 'Sai por R$ 10,00.', 'preco_fora_do_catalogo'],
  ])('%s: não vira rascunho; transborda sem mensagem', async (_caso, resposta, motivo) => {
    mocks.gerarRespostaIA.mockResolvedValue(modelo({ decisao: 'responder', resposta }));

    const resultado = await responderMensagem(JOB, { agora: AGORA });

    expect(resultado).toMatchObject({ decisao: 'transbordar', motivo, entrega: 'nenhuma' });
    expect(mocks.guardarRascunho).not.toHaveBeenCalled();
    expect(mocks.pedirTransbordo).toHaveBeenCalledTimes(1);
    expect(mocks.enviarMensagem).not.toHaveBeenCalled();
  });

  it('IA barrada em shadow: transborda sem plano B', async () => {
    mocks.gerarRespostaIA.mockResolvedValue({ semIA: true });

    await responderMensagem(JOB, { agora: AGORA });

    expect(mocks.pedirTransbordo).toHaveBeenCalledTimes(1);
    expect(mocks.enviarMensagem).not.toHaveBeenCalled();
  });
});

describe('(d) o simulador não grava, não notifica e não envia nada', () => {
  const nadaSaiu = () => {
    for (const fn of [
      ...Object.values(mocks.rodadas),
      ...Object.values(mocks.protecao),
      ...Object.values(mocks.api),
      mocks.gravarIntencaoDaConversa,
      mocks.lerResponsavelDaConversa,
      mocks.getTenantClient,
      mocks.getAdminClient,
      mocks.enviarMensagem,
      mocks.obterApiPublica,
      mocks.criarNotificacoes,
      mocks.avisarSemFalhar,
      mocks.avisarSeRecusadaPorPessoaArquivada,
      mocks.pedirTransbordo,
      mocks.guardarRascunho,
      mocks.obsoletarRascunhos,
      mocks.conferirLoop,
      mocks.botPausadoNaConversa,
    ]) {
      expect(fn).not.toHaveBeenCalled();
    }
  };
  const historico = [{ direcao: 'entrada', texto: `Quero fechar. Meu CPF é ${CPF}` }];

  it.each([
    [
      'lead quente com dados (C04/C10)',
      modelo({
        decisao: 'responder',
        resposta: 'Perfeito!',
        intencao: 'compra',
        dados: { email: 'maria@exemplo.com', empresa: 'ACME' },
        leadQuente: true,
        resumoDoLead: 'Quer fechar o plano.',
      }),
      'autopilot',
    ],
    ['IA barrada (C12)', { semIA: true }, 'autopilot'],
    [
      'sem informação (C07)',
      modelo({ decisao: 'transbordar', motivo: 'sem_informacao' }),
      'autopilot',
    ],
    ['rascunho (shadow)', modelo({ decisao: 'responder', resposta: 'Oi!' }), 'shadow'],
  ])('%s', async (_caso, respostaDaIA, modoIa) => {
    mocks.gerarRespostaIA.mockResolvedValue(respostaDaIA);

    const resultado = await responderMensagem(
      { tenantId: TENANT },
      { teste: { historico, modoIa } },
    );

    expect(resultado.resultado).toBe('concluida');
    nadaSaiu();
  });

  it('roda sem `camposDaExtracao`: valem os campos marcados no contexto, e só simula', async () => {
    mocks.gerarRespostaIA.mockResolvedValue(
      modelo({
        decisao: 'responder',
        resposta: 'Anotado!',
        dados: { email: 'maria@exemplo.com', empresa: 'ACME' },
      }),
    );

    const resultado = await responderMensagem({ tenantId: TENANT }, { teste: { historico } });

    expect(pedidoAoModelo()[0].content).toContain('- email: E-mail (email; vazio; obrigatório)');
    expect(pedidoAoModelo()[0].content).not.toContain('- empresa:');

    expect(resultado.vendas).toEqual({
      dados: { gravaria: { email: 'maria@exemplo.com' }, paraRevisar: [] },
    });

    nadaSaiu();
  });
});

describe('(e) a extração só pede e só grava o que o dono marcou (G03)', () => {
  it('o pedido lista só os marcados (com o obrigatório) e a gravação só leva esses', async () => {
    mocks.gerarRespostaIA.mockResolvedValue(
      modelo({
        decisao: 'responder',
        resposta: 'Anotado!',
        dados: { email: 'maria@exemplo.com', cidade: 'Curitiba', empresa: 'ACME' },
      }),
    );

    await responderMensagem(JOB, { agora: AGORA });

    const sistema = pedidoAoModelo()[0].content;

    expect(sistema).toContain('- email: E-mail (email; vazio; obrigatório)');
    expect(sistema).toContain('- cidade: Cidade (texto; vazio)');
    expect(sistema).not.toContain('- empresa:');
    expect(mocks.api.gravarCamposPeloBot).toHaveBeenCalledTimes(1);

    expect(mocks.api.gravarCamposPeloBot.mock.calls[0][2]).toEqual({
      email: 'maria@exemplo.com',
      cidade: 'Curitiba',
    });
  });

  it('marcado pelo dono mas não liberado pelo CRM: fica de fora', async () => {
    mocks.api.listarCamposDaExtracao.mockResolvedValue({ campos: [CAMPOS_LIBERADOS[1]] });

    await responderMensagem(JOB, { agora: AGORA });

    const sistema = pedidoAoModelo()[0].content;

    expect(sistema).not.toContain('- email:');
    expect(sistema).toContain('- cidade:');
  });

  it('nada marcado: o bot não pede nem grava nenhum campo (lado conservador)', async () => {
    mocks.obterContextoDoNegocio.mockResolvedValue(contexto({ campos: [] }));

    mocks.gerarRespostaIA.mockResolvedValue(
      modelo({ decisao: 'responder', resposta: 'Ok!', dados: { email: 'maria@exemplo.com' } }),
    );

    await responderMensagem(JOB, { agora: AGORA });

    const sistema = pedidoAoModelo()[0].content;

    expect(sistema).not.toContain('Campos do cadastro que você pode preencher');
    expect(sistema).not.toContain('"dados"');
    expect(mocks.api.gravarCamposPeloBot).not.toHaveBeenCalled();
  });
});
