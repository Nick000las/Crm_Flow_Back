import { randomUUID } from 'node:crypto';
import { setTimeout as esperar } from 'node:timers/promises';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../adapters/tempo-real.repository.js', () => ({
  buscarResponsavelDaConversa: vi.fn(),
  buscarUsuarioDaConexao: vi.fn(),
}));

vi.mock('../adapters/avisos.adapter.js', () => ({
  publicarNoCanal: vi.fn(),
  assinarCanal: vi.fn(),
  encerrarPublicador: vi.fn(),
}));

const { buscarResponsavelDaConversa } = await import('../adapters/tempo-real.repository.js');
const { publicarNoCanal } = await import('../adapters/avisos.adapter.js');
const { CAMPOS_DO_AVISO, CODIGOS_DE_AVISO, TIPOS_DE_AVISO } = await import('../constants.js');
const { avisarConversa, criarAgrupadorDeStatus, lerEnvelope, planejarEntrega, salasDaConexao } =
  await import('./avisos.service.js');
const publico = await import('../tempo-real.publico.js');

const tenantId = randomUUID();
const conversaId = randomUUID();
const mensagemId = randomUUID();
const operadorA = randomUUID();
const operadorB = randomUUID();
const JANELA_MS = 300;
const JANELA_TESTE_MS = 20;
const VERSAO_FUTURA = 2;
/** Conversas com status na janela: uma com mensagens diferentes, outra com a mesma. */
const CONVERSAS_AGRUPADAS = 2;

const gestao = `tenant:${tenantId}:atendimento:gestao`;
const operadores = `tenant:${tenantId}:atendimento:operadores`;
const salaDe = (usuarioId) => `tenant:${tenantId}:user:${usuarioId}`;

/** O envelope que a última chamada publicou. */
const publicado = () => JSON.parse(publicarNoCanal.mock.calls.at(-1)[0]);

let erros;

beforeEach(() => {
  vi.clearAllMocks();
  buscarResponsavelDaConversa.mockResolvedValue({ responsavelId: operadorA });
  publicarNoCanal.mockResolvedValue(undefined);
  erros = vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  erros.mockRestore();
});

describe('avisarConversa (C12)', () => {
  it('a porta pública expõe a função, os tipos e os códigos do contrato', () => {
    expect(publico.avisarConversa).toBe(avisarConversa);

    expect(Object.values(publico.TIPOS_DE_AVISO).sort()).toEqual(
      ['aviso', 'atribuicao', 'conversa', 'mensagem', 'rascunho', 'status', 'transbordo'].sort(),
    );

    expect(Object.values(publico.CODIGOS_DE_AVISO).sort()).toEqual(
      ['canal_com_erro', 'escrita_negada', 'pessoa_arquivada'].sort(),
    );
  });

  it('publica pelo worker sem servidor de socket: lê o responsável e manda o envelope', async () => {
    await avisarConversa(tenantId, conversaId, TIPOS_DE_AVISO.MENSAGEM, { mensagemId });

    expect(buscarResponsavelDaConversa).toHaveBeenCalledWith(tenantId, conversaId);
    expect(publicarNoCanal).toHaveBeenCalledTimes(1);

    const envelope = publicado();

    expect(envelope).toMatchObject({ v: 1, tenantId, responsavelId: operadorA });
    expect(envelope.aviso).toMatchObject({ tipo: 'mensagem', conversaId, mensagemId });
    expect(lerEnvelope(JSON.stringify(envelope))).toEqual(envelope);
  });

  it('payload só com as chaves da lista, sem dado pessoal, mesmo se quem chama mandar mais', async () => {
    await avisarConversa(tenantId, conversaId, TIPOS_DE_AVISO.MENSAGEM, {
      mensagemId,
      texto: 'Oi, meu telefone é 11999999999',
    });

    expect(publicarNoCanal).not.toHaveBeenCalled();
    expect(erros.mock.calls[0][0]).toContain('entrada_invalida');
    expect(erros.mock.calls[0][0]).not.toContain('11999999999');

    await avisarConversa(tenantId, conversaId, TIPOS_DE_AVISO.STATUS, {
      mensagemId,
      rascunhoId: randomUUID(),
    });

    const { aviso } = publicado();

    expect(Object.keys(aviso).sort()).toEqual(['conversaId', 'em', 'id', 'mensagemId', 'tipo']);
    expect(Object.keys(aviso).every((chave) => CAMPOS_DO_AVISO.includes(chave))).toBe(true);
    expect(new Date(aviso.em).toISOString()).toBe(aviso.em);
  });

  it.each([
    [TIPOS_DE_AVISO.MENSAGEM, { mensagemId }, ['mensagemId']],
    [TIPOS_DE_AVISO.STATUS, { mensagemId }, ['mensagemId']],
    [TIPOS_DE_AVISO.RASCUNHO, { rascunhoId: randomUUID() }, ['rascunhoId']],
    [TIPOS_DE_AVISO.TRANSBORDO, {}, []],
    [TIPOS_DE_AVISO.ATRIBUICAO, { responsavelAnteriorId: operadorB }, []],
    [TIPOS_DE_AVISO.CONVERSA, {}, []],
    [TIPOS_DE_AVISO.AVISO, { codigo: CODIGOS_DE_AVISO.PESSOA_ARQUIVADA }, ['codigo']],
  ])('tipo %s leva só os extras dele', async (tipo, extras, chavesExtras) => {
    await avisarConversa(tenantId, conversaId, tipo, extras);

    const { aviso } = publicado();

    expect(Object.keys(aviso).sort()).toEqual(
      ['conversaId', 'em', 'id', 'tipo', ...chavesExtras].sort(),
    );
  });

  it('`aviso` sem código não é publicado', async () => {
    await avisarConversa(tenantId, conversaId, TIPOS_DE_AVISO.AVISO);

    expect(publicarNoCanal).not.toHaveBeenCalled();
    expect(erros.mock.calls[0][0]).toContain('entrada_invalida');
  });

  it('tipo desconhecido (lista fechada) vira log, não lança e não publica', async () => {
    await expect(avisarConversa(tenantId, conversaId, 'mensagen')).resolves.toBeUndefined();

    expect(publicarNoCanal).not.toHaveBeenCalled();

    expect(erros.mock.calls[0][0]).toBe(
      `[atendimento] aviso não entregue: conversa ${conversaId} (tenant ${tenantId}): tipo_desconhecido`,
    );
  });

  it('conversa inexistente: log só com ids, sem publicar', async () => {
    buscarResponsavelDaConversa.mockResolvedValue(null);

    await expect(
      avisarConversa(tenantId, conversaId, TIPOS_DE_AVISO.CONVERSA),
    ).resolves.toBeUndefined();

    expect(publicarNoCanal).not.toHaveBeenCalled();
    expect(erros.mock.calls[0][0]).toContain('conversa_inexistente');
  });

  it('banco fora: resolve sem lançar', async () => {
    buscarResponsavelDaConversa.mockRejectedValue(new Error('tenant inexistente'));

    await expect(
      avisarConversa(tenantId, conversaId, TIPOS_DE_AVISO.CONVERSA),
    ).resolves.toBeUndefined();

    expect(erros.mock.calls[0][0]).toContain('leitura_falhou');
  });

  it('Redis fora: resolve sem lançar e só registra o código', async () => {
    publicarNoCanal.mockRejectedValue(new Error('ECONNREFUSED'));

    await expect(
      avisarConversa(tenantId, conversaId, TIPOS_DE_AVISO.MENSAGEM, { mensagemId }),
    ).resolves.toBeUndefined();

    expect(erros.mock.calls[0][0]).toBe(
      `[atendimento] aviso não entregue: conversa ${conversaId} (tenant ${tenantId}): publicacao_falhou`,
    );
  });

  it('ids inválidos nunca vão para o log como vieram', async () => {
    await avisarConversa('Fulano 11999999999', conversaId, TIPOS_DE_AVISO.CONVERSA);

    expect(erros.mock.calls[0][0]).toContain('tenant invalido');
    expect(erros.mock.calls[0][0]).not.toContain('Fulano');
  });
});

describe('quem recebe cada aviso', () => {
  const envelope = (tipo, { responsavelId, responsavelAnteriorId } = {}) => ({
    v: 1,
    tenantId,
    responsavelId: responsavelId ?? null,
    ...(responsavelAnteriorId && { responsavelAnteriorId }),
    aviso: { id: randomUUID(), tipo, conversaId, em: new Date().toISOString() },
  });

  it.each(Object.values(TIPOS_DE_AVISO))(
    'tipo %s de conversa atribuída: gestão e o responsável',
    (tipo) => {
      // Mesmo dono antes e depois: ninguém perde o acesso, nem na `atribuicao`.
      const plano = planejarEntrega(
        envelope(tipo, { responsavelId: operadorA, responsavelAnteriorId: operadorA }),
      );

      expect(plano.salas.sort()).toEqual([gestao, salaDe(operadorA)].sort());
      expect(plano.revogar).toBeNull();
    },
  );

  it.each(Object.values(TIPOS_DE_AVISO))(
    'tipo %s de conversa sem dono: gestão e operadores',
    (tipo) => {
      const plano = planejarEntrega(envelope(tipo));

      expect(plano.salas.sort()).toEqual([gestao, operadores].sort());
      expect(plano.revogar).toBeNull();
    },
  );

  it('atribuição de A para B: B recebe; A recebe acesso-revogado, menos se for gestão', () => {
    const plano = planejarEntrega(
      envelope(TIPOS_DE_AVISO.ATRIBUICAO, {
        responsavelId: operadorB,
        responsavelAnteriorId: operadorA,
      }),
    );

    expect(plano.salas.sort()).toEqual([gestao, salaDe(operadorB)].sort());
    expect(plano.revogar).toEqual({ sala: salaDe(operadorA), exceto: [gestao] });
  });

  it('atribuição da fila (sem dono) para B: os outros operadores perdem o acesso (S1-E05)', () => {
    const plano = planejarEntrega(
      envelope(TIPOS_DE_AVISO.ATRIBUICAO, { responsavelId: operadorB }),
    );

    expect(plano.salas.sort()).toEqual([gestao, salaDe(operadorB)].sort());
    expect(plano.revogar).toEqual({ sala: operadores, exceto: [gestao, salaDe(operadorB)] });
  });

  it('atribuição devolvida à fila: ninguém perde o acesso', () => {
    const plano = planejarEntrega(
      envelope(TIPOS_DE_AVISO.ATRIBUICAO, { responsavelAnteriorId: operadorA }),
    );

    expect(plano.salas.sort()).toEqual([gestao, operadores].sort());
    expect(plano.revogar).toBeNull();
  });

  it('a revogação só vale para `atribuicao`', () => {
    const plano = planejarEntrega(
      envelope(TIPOS_DE_AVISO.CONVERSA, {
        responsavelId: operadorB,
        responsavelAnteriorId: operadorA,
      }),
    );

    expect(plano.revogar).toBeNull();
  });

  it('salas da conexão: usuário + gestão (DONO, MASTER) ou operadores', () => {
    expect(salasDaConexao({ tenantId, userId: operadorA, role: 'DONO' })).toEqual([
      salaDe(operadorA),
      gestao,
    ]);

    expect(salasDaConexao({ tenantId, userId: operadorA, role: 'MASTER' })).toEqual([
      salaDe(operadorA),
      gestao,
    ]);

    expect(salasDaConexao({ tenantId, userId: operadorA, role: 'OPERADOR' })).toEqual([
      salaDe(operadorA),
      operadores,
    ]);
  });

  it('envelope fora do formato é descartado', () => {
    const valido = envelope(TIPOS_DE_AVISO.MENSAGEM);

    expect(lerEnvelope('não é json')).toBeNull();
    expect(lerEnvelope(JSON.stringify({ ...valido, v: VERSAO_FUTURA }))).toBeNull();

    expect(
      lerEnvelope(JSON.stringify({ ...valido, aviso: { ...valido.aviso, texto: 'Olá' } })),
    ).toBeNull();

    expect(lerEnvelope(JSON.stringify(valido))).toEqual(valido);
  });
});

describe('agrupamento de status (300 ms)', () => {
  const status = (id, conversa = conversaId) => ({
    v: 1,
    tenantId,
    responsavelId: null,
    aviso: {
      id: randomUUID(),
      tipo: TIPOS_DE_AVISO.STATUS,
      conversaId: conversa,
      mensagemId: id,
      em: new Date().toISOString(),
    },
  });

  it('um aviso por conversa na janela; mensagemId some quando são mensagens diferentes', async () => {
    const entregar = vi.fn();
    const agrupador = criarAgrupadorDeStatus({ janelaMs: JANELA_TESTE_MS, entregar });
    const outraConversa = randomUUID();

    agrupador.receber(status(mensagemId));
    agrupador.receber(status(randomUUID()));
    agrupador.receber(status(mensagemId, outraConversa));
    agrupador.receber(status(mensagemId, outraConversa));
    expect(entregar).not.toHaveBeenCalled();

    await esperar(JANELA_TESTE_MS + JANELA_TESTE_MS);

    expect(entregar).toHaveBeenCalledTimes(CONVERSAS_AGRUPADAS);

    const [misturado, mesmo] = entregar.mock.calls.map(([envelope]) => envelope.aviso);

    expect(misturado).not.toHaveProperty('mensagemId');
    expect(mesmo.mensagemId).toBe(mensagemId);
  });

  it('os outros tipos passam na hora', () => {
    const entregar = vi.fn();
    const agrupador = criarAgrupadorDeStatus({ janelaMs: JANELA_MS, entregar });
    const mensagem = status(mensagemId);

    mensagem.aviso.tipo = TIPOS_DE_AVISO.MENSAGEM;
    agrupador.receber(mensagem);

    expect(entregar).toHaveBeenCalledWith(mensagem);
    agrupador.encerrar();
  });
});
