import { beforeEach, describe, expect, it, vi } from 'vitest';

import { criarNotificacoes, donosAtivosDoTenant } from '#core/notificacoes/notificacoes.js';
import { registrarModulos } from '#core/registry/modules.js';

import { processarPendencias, registrarPendencias } from './anonimizacao.js';
import {
  concluirPendencia,
  inserirPendencias,
  listarVencidas,
  registrarFalhaDaPendencia,
  reservarPendencia,
} from './anonimizacao.repository.js';
import {
  ANONIMIZACAO_PENDENTE,
  AVISO_DE_ANONIMIZACAO_PENDENTE,
  ERRO_MODULO_SEM_GANCHO,
  ERRO_RESPOSTA_INVALIDA,
} from './constants.js';

vi.mock('./anonimizacao.repository.js', () => ({
  inserirPendencias: vi.fn().mockResolvedValue(0),
  listarVencidas: vi.fn().mockResolvedValue([]),
  reservarPendencia: vi.fn(),
  concluirPendencia: vi.fn().mockResolvedValue(true),
  registrarFalhaDaPendencia: vi.fn().mockResolvedValue({ registrada: true, avisarAgora: false }),
  listarPendentesDoTenant: vi.fn().mockResolvedValue([]),
}));

vi.mock('#core/notificacoes/notificacoes.js', () => ({
  criarNotificacoes: vi.fn().mockResolvedValue(1),
  donosAtivosDoTenant: vi.fn().mockResolvedValue([]),
}));

const TENANT = '00000000-0000-4000-8000-000000000001';
const PESSOA = '00000000-0000-4000-8000-0000000000a1';
const OUTRA_PESSOA = '00000000-0000-4000-8000-0000000000a2';
const PENDENCIA = '00000000-0000-4000-8000-0000000000b1';
const DONO = '00000000-0000-4000-8000-0000000000d1';
const LOTE = 7;
const DUAS = 2;
const TRES = 3;
const DADO_PESSOAL = 'Maria da Silva 11 99999-0000';

const base = { name: 'Módulo', registerRoutes: () => {} };
const gancho = vi.fn();

/** @param {Partial<import('./anonimizacao.repository.js').PendenciaReservada>} [extra] */
const reservada = (extra = {}) => ({
  id: PENDENCIA,
  pessoaId: PESSOA,
  modulo: 'atendimento',
  tentativas: 0,
  avisada: false,
  ...extra,
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});

  registrarModulos([
    { ...base, key: 'crm' },
    { ...base, key: 'atendimento', anonimizarTitular: gancho },
  ]);

  vi.mocked(listarVencidas).mockResolvedValue([{ id: PENDENCIA, tenantId: TENANT }]);
  vi.mocked(reservarPendencia).mockResolvedValue(reservada());
});

describe('registrarPendencias', () => {
  it('uma por pessoa × módulo com gancho, na transação recebida, sem repetir pessoa', async () => {
    const tx = { marca: 'tx' };

    vi.mocked(inserirPendencias).mockResolvedValueOnce(DUAS);

    const entraram = await registrarPendencias(/** @type {any} */ (tx), {
      tenantId: TENANT,
      pessoaIds: [PESSOA, OUTRA_PESSOA, PESSOA],
    });

    expect(entraram).toBe(DUAS);

    expect(inserirPendencias).toHaveBeenCalledWith(tx, {
      tenantId: TENANT,
      pessoaIds: [PESSOA, OUTRA_PESSOA],
      modulos: ['atendimento'],
    });
  });

  it('sem módulo com gancho ou sem pessoa, não grava nada', async () => {
    registrarModulos([{ ...base, key: 'crm' }]);

    expect(
      await registrarPendencias(/** @type {any} */ ({}), { tenantId: TENANT, pessoaIds: [PESSOA] }),
    ).toBe(0);

    registrarModulos([{ ...base, key: 'atendimento', anonimizarTitular: gancho }]);

    expect(
      await registrarPendencias(/** @type {any} */ ({}), { tenantId: TENANT, pessoaIds: [] }),
    ).toBe(0);

    expect(inserirPendencias).not.toHaveBeenCalled();
  });
});

describe('processarPendencias', () => {
  it('sucesso: chama o gancho com tenant e pessoa e conclui com as contagens', async () => {
    gancho.mockResolvedValueOnce({
      afetados: { mensagens: TRES, conversas: 1, nome: DADO_PESSOAL },
    });

    const relatorio = await processarPendencias({ lote: LOTE });

    expect(listarVencidas).toHaveBeenCalledWith({
      agora: undefined,
      lote: LOTE,
      tenantIds: undefined,
    });

    expect(reservarPendencia).toHaveBeenCalledWith(TENANT, PENDENCIA, {
      agora: undefined,
      reservaSegundos: ANONIMIZACAO_PENDENTE.RESERVA_SEGUNDOS,
    });

    expect(gancho).toHaveBeenCalledWith({ tenantId: TENANT, pessoaId: PESSOA });

    expect(concluirPendencia).toHaveBeenCalledWith(TENANT, {
      ...reservada(),
      afetados: { mensagens: TRES, conversas: 1 },
      agora: undefined,
    });

    expect(relatorio).toEqual({ tentadas: 1, concluidas: 1, avisos: 0, falhas: [] });
  });

  it('outra instância reservou antes: pula, sem chamar o gancho', async () => {
    vi.mocked(reservarPendencia).mockResolvedValueOnce(null);

    const relatorio = await processarPendencias();

    expect(gancho).not.toHaveBeenCalled();
    expect(relatorio.tentadas).toBe(0);
  });

  it('já concluída por outra instância: não conta de novo', async () => {
    gancho.mockResolvedValueOnce({ afetados: {} });
    vi.mocked(concluirPendencia).mockResolvedValueOnce(false);

    const relatorio = await processarPendencias();

    expect(relatorio).toMatchObject({ tentadas: 1, concluidas: 0 });
  });

  it('falha: grava só o código, a tentativa e a espera da tabela; o log não leva a mensagem', async () => {
    gancho.mockRejectedValueOnce(Object.assign(new Error(DADO_PESSOAL), { code: 'P1001' }));

    const relatorio = await processarPendencias();

    expect(registrarFalhaDaPendencia).toHaveBeenCalledWith(TENANT, {
      id: PENDENCIA,
      tentativas: 1,
      ultimoErro: 'P1001',
      esperaSegundos:
        ANONIMIZACAO_PENDENTE.ESPERAS_MINUTOS[0] * ANONIMIZACAO_PENDENTE.SEGUNDOS_POR_MINUTO,
      avisar: false,
      agora: undefined,
    });

    expect(relatorio).toEqual({
      tentadas: 1,
      concluidas: 0,
      avisos: 0,
      falhas: [{ tenantId: TENANT, erro: 'atendimento/P1001' }],
    });

    expect(concluirPendencia).not.toHaveBeenCalled();

    const logs = vi.mocked(console.warn).mock.calls.flat().join(' ');

    expect(logs).not.toContain(DADO_PESSOAL);
    expect(logs).toContain(PENDENCIA);
  });

  it('5ª falha: avisa os DONOs uma vez, com o texto aprovado e o id da pendência', async () => {
    const limite = ANONIMIZACAO_PENDENTE.FALHAS_ATE_O_AVISO;

    gancho.mockRejectedValueOnce(new TypeError(DADO_PESSOAL));
    vi.mocked(reservarPendencia).mockResolvedValueOnce(reservada({ tentativas: limite - 1 }));

    vi.mocked(registrarFalhaDaPendencia).mockResolvedValueOnce({
      registrada: true,
      avisarAgora: true,
    });

    vi.mocked(donosAtivosDoTenant).mockResolvedValueOnce([DONO]);

    const relatorio = await processarPendencias();

    expect(registrarFalhaDaPendencia).toHaveBeenCalledWith(
      TENANT,
      expect.objectContaining({ tentativas: limite, avisar: true, ultimoErro: 'TypeError' }),
    );

    const { MODULO, TIPO, TITULO, CORPO } = AVISO_DE_ANONIMIZACAO_PENDENTE;

    expect(criarNotificacoes).toHaveBeenCalledWith(TENANT, [
      {
        usuarioId: DONO,
        modulo: MODULO,
        tipo: TIPO,
        titulo: 'Anonimização pendente',
        corpo: CORPO,
        dados: { pendenciaId: PENDENCIA },
        chaveDedup: `${TIPO}:${PENDENCIA}`,
      },
    ]);

    expect(TITULO).toBe('Anonimização pendente');
    expect(JSON.stringify(vi.mocked(criarNotificacoes).mock.calls)).not.toContain(DADO_PESSOAL);
    expect(relatorio.avisos).toBe(1);
  });

  it('falha depois do aviso: espera 6 h e não avisa de novo', async () => {
    const limite = ANONIMIZACAO_PENDENTE.FALHAS_ATE_O_AVISO;

    gancho.mockRejectedValueOnce(new Error('x'));

    vi.mocked(reservarPendencia).mockResolvedValueOnce(
      reservada({ tentativas: limite, avisada: true }),
    );

    await processarPendencias();

    expect(registrarFalhaDaPendencia).toHaveBeenCalledWith(
      TENANT,
      expect.objectContaining({
        tentativas: limite + 1,
        avisar: false,
        esperaSegundos: ANONIMIZACAO_PENDENTE.ESPERA_DEPOIS_DO_AVISO_SEGUNDOS,
      }),
    );

    expect(criarNotificacoes).not.toHaveBeenCalled();
  });

  it('o aviso falhar não perde a falha nem derruba a rodada', async () => {
    gancho.mockRejectedValueOnce(new Error('x'));

    vi.mocked(registrarFalhaDaPendencia).mockResolvedValueOnce({
      registrada: true,
      avisarAgora: true,
    });

    vi.mocked(donosAtivosDoTenant).mockRejectedValueOnce(new Error('banco'));

    const relatorio = await processarPendencias();

    expect(relatorio).toMatchObject({ tentadas: 1, avisos: 0 });
  });

  it('módulo sem gancho no processo ou resposta fora do contrato viram falha com código', async () => {
    vi.mocked(reservarPendencia).mockResolvedValueOnce(reservada({ modulo: 'sumiu' }));
    await processarPendencias();

    expect(registrarFalhaDaPendencia).toHaveBeenLastCalledWith(
      TENANT,
      expect.objectContaining({ ultimoErro: ERRO_MODULO_SEM_GANCHO }),
    );

    gancho.mockResolvedValueOnce({ tudo: 'certo' });
    await processarPendencias();

    expect(registrarFalhaDaPendencia).toHaveBeenLastCalledWith(
      TENANT,
      expect.objectContaining({ ultimoErro: ERRO_RESPOSTA_INVALIDA }),
    );
  });
});
