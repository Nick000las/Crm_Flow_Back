import { beforeEach, describe, expect, it, vi } from 'vitest';

import { HTTP_STATUS } from '#shared/constants/index.js';

const repo = vi.hoisted(() => ({
  canaisDaWaba: vi.fn(),
  canaisParaVarrer: vi.fn(),
  comQualidadeTravada: vi.fn(),
  contarSaidasDoCanal: vi.fn(),
  gravarQualidade: vi.fn(),
  lerCanal: vi.fn(),
  lerPausa: vi.fn(),
  lerVerificadoEm: vi.fn(),
  listarQualidadeDoTenant: vi.fn(),
  registrarHistorico: vi.fn(),
}));
const graph = vi.hoisted(() => ({ buscarQualidadeNaGraph: vi.fn() }));
const sino = vi.hoisted(() => ({
  criarNotificacoes: vi.fn(),
  donosAtivosDoTenant: vi.fn(async () => ['dono-1']),
}));
const ligado = vi.hoisted(() => ({ valor: true }));

vi.mock('../adapters/qualidade.repository.js', () => repo);
vi.mock('#modules/nucleo/atendimento/adapters/posse-do-numero.provider.js', () => graph);

vi.mock('#modules/nucleo/atendimento/services/canal-token.service.js', () => ({
  decifrarTokenDoCanal: () => 'token',
}));

vi.mock('#core/notificacoes/notificacoes.js', () => sino);

vi.mock('#core/config/env.js', () => ({
  loadEnv: () => ({ WHATSAPP_GRAPH_URL: 'https://graph.exemplo' }),
}));

vi.mock('#core/tenant/feature-flags.js', () => ({ featureAtiva: async () => ligado.valor }));
vi.mock('#core/tenant/module-access.js', () => ({ moduloAtivo: async () => true }));

const {
  avaliarErrosDoEnvio,
  envioAutomaticoPausado,
  proximoEstado,
  retomarEnviosAutomaticos,
  tratarEventoDeQualidade,
} = await import('./qualidade.service.js');

const TENANT_A = '00000000-0000-4000-8000-00000000000a';
const TENANT_B = '00000000-0000-4000-8000-00000000000b';
const CANAL_A = '00000000-0000-4000-8000-0000000000c1';
const CANAL_B = '00000000-0000-4000-8000-0000000000c2';
const MS = 1_000;
const AGORA = new Date('2026-12-17T12:00:00Z');
const SEGUNDOS = AGORA.getTime() / MS;
const UMA_HORA_S = 3_600;
const UM_DIA_MS = 86_400_000;
const CINCO_S = 5_000;
const DOIS_MIN = 120_000;
const ENVIOS = 30;
const RECUSAS = 10;

/** @returns {import('../adapters/qualidade.repository.js').LinhaDaQualidade} */
const linhaPadrao = (extra = {}) => ({
  canalId: CANAL_A,
  qualidade: 'UNKNOWN',
  qualidadeEm: null,
  qualidadeOrigem: null,
  limite: null,
  limiteEm: null,
  ultimoEvento: null,
  verificadoEm: null,
  errosAltos: false,
  errosEm: null,
  nivel: 'nenhuma',
  nivelDesde: null,
  liberadoAte: null,
  liberadoEm: null,
  liberadoPorId: null,
  ...extra,
});

/** Banco em memória: a linha travada de cada canal. */
let linhas;

const canalDoTenantA = () => [{ tenantId: TENANT_A, canalId: CANAL_A, digitos: '5511900000000' }];

beforeEach(() => {
  vi.clearAllMocks();
  ligado.valor = true;
  linhas = new Map([[CANAL_A, linhaPadrao()]]);

  repo.comQualidadeTravada.mockImplementation(async (_tenant, canalId, casoDeUso) =>
    casoDeUso({}, linhas.get(canalId) ?? null),
  );

  repo.gravarQualidade.mockImplementation(async (_tx, _tenant, estado) => {
    linhas.set(estado.canalId, { ...estado });
  });

  repo.lerVerificadoEm.mockImplementation(async (_t, canalId) => linhas.get(canalId)?.verificadoEm);

  repo.lerCanal.mockResolvedValue({
    id: CANAL_A,
    nome: 'Recepção',
    phoneNumberId: '111',
    tokenCifrado: 'x',
    estado: 'ativo',
  });

  repo.contarSaidasDoCanal.mockResolvedValue({ envios: 0, recusas: 0, bloqueios: 0 });
  repo.canaisDaWaba.mockImplementation(async () => canalDoTenantA());
});

const evento = (value, extra = {}) => ({
  wabaId: '999',
  eventoEm: SEGUNDOS,
  recebidoEm: AGORA.getTime(),
  value: { display_phone_number: '+55 11 90000-0000', ...value },
  ...extra,
});

describe('webhook phone_number_quality_update', () => {
  it('lê a qualidade na Graph, pausa e avisa o DONO uma vez', async () => {
    graph.buscarQualidadeNaGraph.mockResolvedValue({ qualityRating: 'RED' });

    const resultado = await tratarEventoDeQualidade(evento({ event: 'THROUGHPUT_UPGRADE' }), {
      agora: AGORA,
    });

    expect(resultado).toEqual({ atualizados: 1 });
    expect(linhas.get(CANAL_A)).toMatchObject({ qualidade: 'RED', nivel: 'total' });
    expect(repo.registrarHistorico).toHaveBeenCalledTimes(1);

    expect(sino.criarNotificacoes).toHaveBeenCalledWith(TENANT_A, [
      expect.objectContaining({
        usuarioId: 'dono-1',
        tipo: 'qualidade_do_numero',
        dados: { canalId: CANAL_A, pausa: 'total', rota: '/atendimento/canais' },
      }),
    ]);
  });

  it('repetido: a Graph não é chamada de novo em menos de 1 min e nada muda nem avisa', async () => {
    graph.buscarQualidadeNaGraph.mockResolvedValue({ qualityRating: 'YELLOW' });

    await tratarEventoDeQualidade(evento({}), { agora: AGORA });
    vi.clearAllMocks();

    await tratarEventoDeQualidade(evento({}), { agora: new Date(AGORA.getTime() + CINCO_S) });

    expect(graph.buscarQualidadeNaGraph).not.toHaveBeenCalled();
    expect(repo.registrarHistorico).not.toHaveBeenCalled();
    expect(sino.criarNotificacoes).not.toHaveBeenCalled();
    expect(linhas.get(CANAL_A)?.qualidade).toBe('YELLOW');
  });

  it('fora de ordem: FLAGGED mais velho que a leitura da Graph não derruba o verde', async () => {
    linhas.set(CANAL_A, linhaPadrao({ qualidade: 'GREEN', qualidadeEm: AGORA }));
    graph.buscarQualidadeNaGraph.mockRejectedValue(new Error('rede'));

    await tratarEventoDeQualidade(
      evento({ event: 'FLAGGED' }, { eventoEm: SEGUNDOS - UMA_HORA_S }),
      {
        agora: new Date(AGORA.getTime() + DOIS_MIN),
      },
    );

    expect(linhas.get(CANAL_A)).toMatchObject({ qualidade: 'GREEN', nivel: 'nenhuma' });
    expect(sino.criarNotificacoes).not.toHaveBeenCalled();
  });

  it('FLAGGED novo com a Graph fora: vale o webhook (vermelho)', async () => {
    graph.buscarQualidadeNaGraph.mockRejectedValue(new Error('rede'));

    await tratarEventoDeQualidade(evento({ event: 'FLAGGED' }), { agora: AGORA });

    expect(linhas.get(CANAL_A)).toMatchObject({
      qualidade: 'RED',
      qualidadeOrigem: 'webhook',
      nivel: 'total',
    });
  });

  it('número de outro tenant na mesma WABA: só o canal do número bate', async () => {
    repo.canaisDaWaba.mockResolvedValue([
      { tenantId: TENANT_B, canalId: CANAL_B, digitos: '5511988887777' },
      ...canalDoTenantA(),
    ]);

    graph.buscarQualidadeNaGraph.mockResolvedValue({ qualityRating: 'YELLOW' });

    await tratarEventoDeQualidade(evento({}), { agora: AGORA });

    expect(repo.comQualidadeTravada).toHaveBeenCalledTimes(1);
    expect(repo.comQualidadeTravada).toHaveBeenCalledWith(TENANT_A, CANAL_A, expect.any(Function));
  });

  it('número que não é de nenhum canal da WABA (tenant errado): descartado', async () => {
    repo.canaisDaWaba.mockResolvedValue([
      { tenantId: TENANT_B, canalId: CANAL_B, digitos: '5511988887777' },
    ]);

    expect(await tratarEventoDeQualidade(evento({}), { agora: AGORA })).toEqual({
      descartado: 'numero_desconhecido',
    });

    expect(repo.comQualidadeTravada).not.toHaveBeenCalled();
  });

  it('payload malformado: descartado sem tocar no banco', async () => {
    for (const ruim of [
      null,
      {},
      { wabaId: '999' },
      { wabaId: 'abc', value: { display_phone_number: '5511900000000' } },
      { wabaId: '999', value: 'texto' },
      { wabaId: { $ne: 1 }, value: { display_phone_number: '5511900000000' } },
    ]) {
      expect(await tratarEventoDeQualidade(ruim, { agora: AGORA })).toEqual({
        descartado: 'formato',
      });
    }

    expect(repo.canaisDaWaba).not.toHaveBeenCalled();
  });

  it('atendimento desligado no tenant: não aplica', async () => {
    ligado.valor = false;

    expect(await tratarEventoDeQualidade(evento({}), { agora: AGORA })).toEqual({ atualizados: 0 });
    expect(repo.comQualidadeTravada).not.toHaveBeenCalled();
  });

  it('volta ao verde na Graph: retoma sozinho, limpa a liberação e avisa', async () => {
    linhas.set(
      CANAL_A,
      linhaPadrao({
        qualidade: 'RED',
        qualidadeEm: new Date(AGORA.getTime() - UM_DIA_MS),
        nivel: 'total',
        liberadoAte: 'parcial',
        liberadoEm: AGORA,
        liberadoPorId: 'dono-1',
      }),
    );

    graph.buscarQualidadeNaGraph.mockResolvedValue({ qualityRating: 'GREEN' });

    await tratarEventoDeQualidade(evento({}), { agora: AGORA });

    expect(linhas.get(CANAL_A)).toMatchObject({
      nivel: 'nenhuma',
      liberadoAte: null,
      liberadoPorId: null,
    });

    expect(sino.criarNotificacoes.mock.calls[0][1][0].dados.pausa).toBe('nenhuma');
  });
});

describe('Graph sem sinal (sem rating ou NA)', () => {
  const vermelho = () =>
    linhaPadrao({
      qualidade: 'RED',
      qualidadeEm: new Date(AGORA.getTime() - UM_DIA_MS),
      nivel: 'total',
    });

  it.each([undefined, 'NA'])('rating %s mantém o número vermelho pausado', async (rating) => {
    linhas.set(CANAL_A, vermelho());
    graph.buscarQualidadeNaGraph.mockResolvedValue({ qualityRating: rating });

    await tratarEventoDeQualidade(evento({}), { agora: AGORA });

    expect(linhas.get(CANAL_A)).toMatchObject({ qualidade: 'RED', nivel: 'total' });
    expect(sino.criarNotificacoes).not.toHaveBeenCalled();
  });

  it('com NA na Graph, o FLAGGED do webhook ainda derruba', async () => {
    graph.buscarQualidadeNaGraph.mockResolvedValue({ qualityRating: 'NA' });

    await tratarEventoDeQualidade(evento({ event: 'FLAGGED' }), { agora: AGORA });

    expect(linhas.get(CANAL_A)).toMatchObject({ qualidade: 'RED', nivel: 'total' });
  });
});

describe('taxa de erro dos envios', () => {
  it('recusa da Meta com erros altos pausa as automações (parcial)', async () => {
    repo.contarSaidasDoCanal.mockResolvedValue({ envios: ENVIOS, recusas: RECUSAS, bloqueios: 0 });

    await avaliarErrosDoEnvio(TENANT_A, CANAL_A, 'marketing_recusado', { agora: AGORA });

    expect(linhas.get(CANAL_A)).toMatchObject({ errosAltos: true, nivel: 'parcial' });
  });

  it('erro nosso (formato, rede) não conta e não lê o banco', async () => {
    await avaliarErrosDoEnvio(TENANT_A, CANAL_A, 'mensagem_invalida');
    await avaliarErrosDoEnvio(TENANT_A, null, 'limite_da_meta');

    expect(repo.contarSaidasDoCanal).not.toHaveBeenCalled();
  });

  it('falha do banco não sobe para o envio', async () => {
    repo.contarSaidasDoCanal.mockRejectedValue(new Error('banco fora'));

    await expect(avaliarErrosDoEnvio(TENANT_A, CANAL_A, 'limite_da_meta')).resolves.toBeUndefined();
  });
});

describe('retomada manual e trava dos envios', () => {
  it('DONO retoma: a pausa efetiva some até piorar', async () => {
    linhas.set(CANAL_A, linhaPadrao({ qualidade: 'YELLOW', nivel: 'parcial' }));
    repo.listarQualidadeDoTenant.mockImplementation(async () => [linhas.get(CANAL_A)]);

    const estado = await retomarEnviosAutomaticos(
      { tenantId: TENANT_A, userId: 'dono-1' },
      CANAL_A,
      { agora: AGORA },
    );

    expect(estado).toMatchObject({ pausa: 'nenhuma', liberadoAte: 'parcial' });

    const { novo } = proximoEstado(linhas.get(CANAL_A), {
      agora: new Date(AGORA.getTime() + MS),
      graph: { qualidade: 'RED', consultou: true },
      evento: null,
      erros: null,
    });

    expect(novo).toMatchObject({ nivel: 'total', liberadoAte: 'parcial' });
  });

  it('sem pausa: 409; canal de outro tenant (sem linha): 404', async () => {
    await expect(
      retomarEnviosAutomaticos({ tenantId: TENANT_A, userId: 'dono-1' }, CANAL_A),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.CONFLICT });

    await expect(
      retomarEnviosAutomaticos({ tenantId: TENANT_A, userId: 'dono-1' }, CANAL_B),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.NOT_FOUND });
  });

  it('trava: automação para no amarelo; lembrete só no vermelho e fora da janela', async () => {
    const pausado = (envio) => envioAutomaticoPausado(TENANT_A, envio);

    repo.lerPausa.mockResolvedValue({ canalId: CANAL_A, nivel: 'parcial', liberadoAte: null });

    expect(await pausado({ canalId: CANAL_A, tipo: 'automacao' })).toBe(true);
    expect(await pausado({ conversaId: 'c', tipo: 'lembrete' })).toBe(false);

    repo.lerPausa.mockResolvedValue({ canalId: CANAL_A, nivel: 'total', liberadoAte: null });

    expect(await pausado({ conversaId: 'c', tipo: 'lembrete', janelaAberta: true })).toBe(false);
    expect(await pausado({ conversaId: 'c', tipo: 'lembrete' })).toBe(true);

    repo.lerPausa.mockResolvedValue(null);

    expect(await pausado({ canalId: CANAL_A, tipo: 'automacao' })).toBe(false);
  });
});
