/**
 * @file Textos automáticos na rodada (S1-C09 e S1-D06): onde cada texto entra e quando não
 * entra. O horário é o real (função pura); a base e a marca contra repetição são dublês.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { haHumanoDisponivel } from '../../conhecimento/horario.js';
import { MARCADORES_SENSIVEIS } from '../protecao/constants.js';
import { AVISO_DE_TRANSBORDO_FORA_DO_HORARIO } from '../textos/constants.js';
import { aplicarTextosAutomaticos } from './textos-automaticos.service.js';

const mocks = vi.hoisted(() => ({
  obterContextoDoNegocio: vi.fn(),
  reservarAvisoAutomatico: vi.fn(),
}));

vi.mock('../../conhecimento/contexto.publico.js', async () => ({
  obterContextoDoNegocio: mocks.obterContextoDoNegocio,
  haHumanoNoHorario: (await import('../../conhecimento/horario.js')).haHumanoDisponivel,
  PERSONA_PADRAO: { avisoAssistenteVirtual: 'padrão' },
}));

vi.mock('../adapters/avisos-automaticos.repository.js', () => ({
  reservarAvisoAutomatico: mocks.reservarAvisoAutomatico,
}));

const HORARIO = {
  fuso: 'America/Sao_Paulo',
  semana: [{ dia: 1, intervalos: [{ inicio: '09:00', fim: '18:00' }] }],
  feriados: [],
};
// Segunda-feira, 07/12/2026: 12:00 (aberto) e 22:00 (fechado) em São Paulo.
const ABERTO = new Date('2026-12-07T15:00:00Z');
const FECHADO = new Date('2026-12-08T01:00:00Z');
const PROMESSA = 'Nossa equipe volta a atender na segunda-feira, 14/12, às 09:00.';
const BOAS_VINDAS = 'Bem-vindo à Loja!';
const FORA = 'Estamos fora do horário.';

const contexto = (mensagens = {}) => ({
  empresa: { nome: 'Loja', fuso: HORARIO.fuso },
  persona: { nomeAssistente: 'Ana', avisoAssistenteVirtual: '' },
  instrucoes: '',
  faq: [],
  dadosFixos: [],
  horario: HORARIO,
  mensagens: { boasVindas: BOAS_VINDAS, foraDoHorario: FORA, encerramento: null, ...mensagens },
});

const responder = { decisao: 'responder', resposta: 'Abrimos às 9h.', motivo: 'decisao_do_modelo' };
const transbordarCalado = { decisao: 'transbordar', resposta: null, motivo: 'pedido_do_cliente' };
const transbordarAvisando = {
  decisao: 'transbordar',
  resposta: 'Vou verificar.',
  motivo: 'sem_informacao',
  avisarCliente: true,
};

/** @param {object} decidida @param {{ agora?: Date, modoIa?: string, teste?: boolean }} [opcoes] */
const aplicar = (decidida, { agora = ABERTO, modoIa = 'autopilot', teste = false } = {}) =>
  aplicarTextosAutomaticos({
    tenantId: 't1',
    rodadaId: 'r1',
    situacao: { conversa: { id: 'c1', modoIa }, ultimaDecisao: null },
    decidida,
    agora,
    teste,
  });

const tiposReservados = () => mocks.reservarAvisoAutomatico.mock.calls.map(([, p]) => p.tipo);

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  mocks.obterContextoDoNegocio.mockResolvedValue(contexto());
  mocks.reservarAvisoAutomatico.mockResolvedValue(true);
});

describe('o horário do teste', () => {
  it('aberto e fechado', () => {
    expect(haHumanoDisponivel(HORARIO, ABERTO).disponivel).toBe(true);
    expect(haHumanoDisponivel(HORARIO, FECHADO).disponivel).toBe(false);
  });
});

describe('resposta (S1-C09)', () => {
  it('dentro do horário: só as boas-vindas', async () => {
    const { resposta } = await aplicar(responder);

    expect(resposta).toBe(`${BOAS_VINDAS}\n\nAbrimos às 9h.`);
  });

  it('fora do horário: boas-vindas, resposta e o aviso com a data de retorno', async () => {
    const { resposta } = await aplicar(responder, { agora: FECHADO });

    expect(resposta).toBe(`${BOAS_VINDAS}\n\nAbrimos às 9h.\n\n${FORA}\n${PROMESSA}`);
  });

  it('já entregue: a decisão não muda', async () => {
    mocks.reservarAvisoAutomatico.mockResolvedValue(false);

    expect(await aplicar(responder, { agora: FECHADO })).toBe(responder);
  });

  it('sem textos do dono: nada muda nem reserva', async () => {
    mocks.obterContextoDoNegocio.mockResolvedValue(
      contexto({ boasVindas: null, foraDoHorario: null }),
    );

    expect(await aplicar(responder, { agora: FECHADO })).toBe(responder);
    expect(mocks.reservarAvisoAutomatico).not.toHaveBeenCalled();
  });

  it('shadow: os textos vão no rascunho', async () => {
    const { resposta } = await aplicar(responder, { modoIa: 'shadow' });

    expect(resposta).toContain(BOAS_VINDAS);
  });

  it('texto do dono passa pelo mascaramento', async () => {
    mocks.obterContextoDoNegocio.mockResolvedValue(
      contexto({ boasVindas: 'Meu CPF é 529.982.247-25' }),
    );

    const { resposta } = await aplicar(responder);

    expect(resposta).toContain(MARCADORES_SENSIVEIS.CPF);
    expect(resposta).not.toContain('529.982.247-25');
  });

  it('simulador não reserva nada no banco', async () => {
    const { resposta } = await aplicar(responder, { teste: true });

    expect(resposta).toContain(BOAS_VINDAS);
    expect(mocks.reservarAvisoAutomatico).not.toHaveBeenCalled();
  });

  it('falha na leitura: a decisão segue como estava', async () => {
    mocks.obterContextoDoNegocio.mockRejectedValue(new Error('banco'));

    expect(await aplicar(responder)).toBe(responder);
  });
});

describe('transbordo (S1-D06)', () => {
  it('fora do horário sem aviso: ganha uma mensagem com o texto do dono e a promessa', async () => {
    mocks.obterContextoDoNegocio.mockResolvedValue(contexto({ boasVindas: null }));

    expect(await aplicar(transbordarCalado, { agora: FECHADO })).toMatchObject({
      resposta: `${FORA}\n${PROMESSA}`,
      avisarCliente: true,
    });
  });

  it('sem texto do dono, a promessa sai do mesmo jeito', async () => {
    mocks.obterContextoDoNegocio.mockResolvedValue(
      contexto({ boasVindas: null, foraDoHorario: null }),
    );

    const { resposta } = await aplicar(transbordarCalado, { agora: FECHADO });

    expect(resposta).toBe(`${AVISO_DE_TRANSBORDO_FORA_DO_HORARIO}\n${PROMESSA}`);
  });

  it('com o aviso do C07: a promessa entra nele, sem o texto do dono nem reserva dele', async () => {
    const { resposta } = await aplicar(transbordarAvisando, { agora: FECHADO });

    expect(resposta).toBe(`${BOAS_VINDAS}\n\nVou verificar.\n\n${PROMESSA}`);
    expect(tiposReservados()).toEqual(['boas_vindas']);
  });

  it('plano B (sem_ia, ia_falhou): só o complemento, sem segunda mensagem', async () => {
    for (const motivo of ['sem_ia', 'ia_falhou']) {
      const decidida = await aplicar({ ...transbordarCalado, motivo }, { agora: FECHADO });

      expect(decidida).toMatchObject({ complemento: PROMESSA, resposta: null });
      expect(decidida.avisarCliente).toBeUndefined();
    }
  });

  it('dentro do horário: o transbordo não muda', async () => {
    expect(await aplicar(transbordarCalado)).toBe(transbordarCalado);
  });

  it.each(['limite_de_respostas', 'eco', 'repeticao'])('anti-loop (%s): nada', async (motivo) => {
    const decidida = { ...transbordarCalado, motivo };

    expect(await aplicar(decidida, { agora: FECHADO })).toBe(decidida);
  });

  it('shadow: nada sai', async () => {
    expect(await aplicar(transbordarCalado, { agora: FECHADO, modoIa: 'shadow' })).toBe(
      transbordarCalado,
    );
  });
});
