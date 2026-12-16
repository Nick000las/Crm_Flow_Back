/**
 * S2-G09: o plano da entrega (citação e partes, com o que vai à auditoria) e o envio das partes
 * seguintes (com espera; uma recusa para as seguintes), e o "ainda está aí?" no simulador.
 */
import { describe, expect, it, vi } from 'vitest';

import { PADRAO_DO_COMPORTAMENTO } from './configuracao.js';
import { aindaEstaAiNoTeste, enviarPartesSeguintes, planejarEntrega } from './entrega.js';

const TENANT = 't';
const CONVERSA = 'c';
const DUAS = 2;
const MINUTOS = 30;

describe('planejarEntrega', () => {
  it('tudo desligado: inteira, sem citação e sem nada na auditoria', async () => {
    const portas = { teste: false, idExternoParaCitar: vi.fn(), mensagensDoBot: vi.fn() };

    await expect(
      planejarEntrega(portas, {
        tenantId: TENANT,
        conversaId: CONVERSA,
        resposta: 'Oi',
        comportamento: PADRAO_DO_COMPORTAMENTO,
        citavel: { mensagemId: 'm1', texto: 'Tem?' },
      }),
    ).resolves.toEqual({ partes: ['Oi'], respondendoA: null, citandoNoTeste: null, fontes: null });

    expect(portas.idExternoParaCitar).not.toHaveBeenCalled();
    expect(portas.mensagensDoBot).not.toHaveBeenCalled();
  });

  it('citação no simulador: o texto, sem ler a Meta; a auditoria só com o id', async () => {
    const plano = await planejarEntrega(
      { teste: true },
      {
        tenantId: TENANT,
        conversaId: CONVERSA,
        resposta: 'Oi',
        comportamento: { ...PADRAO_DO_COMPORTAMENTO, responderCitando: true },
        citavel: { mensagemId: null, texto: 'Tem?' },
      },
    );

    expect(plano).toMatchObject({
      citandoNoTeste: 'Tem?',
      fontes: { citacao: { mensagemId: null } },
    });
  });
});

describe('enviarPartesSeguintes', () => {
  it('espera antes de cada parte e para na primeira recusa', async () => {
    const enviar = vi
      .fn()
      .mockResolvedValueOnce({ mensagemId: 'x' })
      .mockRejectedValueOnce(new Error());
    const esperar = vi.fn(async () => {});

    vi.spyOn(console, 'warn').mockImplementation(() => {});

    await expect(
      enviarPartesSeguintes(
        { enviar, esperar },
        { tenantId: TENANT, conversaId: CONVERSA, rodadaId: 'r', partes: ['a', 'b', 'c', 'd'] },
      ),
    ).resolves.toBe(1);

    expect(enviar).toHaveBeenCalledTimes(DUAS);
    expect(esperar).toHaveBeenCalledTimes(DUAS);
    expect(enviar.mock.calls[0][0]).toEqual({ tenantId: TENANT, conversaId: CONVERSA, texto: 'b' });
  });
});

describe('aindaEstaAiNoTeste', () => {
  const ligado = {
    ...PADRAO_DO_COMPORTAMENTO,
    aindaEstaAi: { ligado: true, minutos: MINUTOS, texto: '' },
  };

  it('rotina em andamento e ligado: o que sairia', () => {
    expect(aindaEstaAiNoTeste(ligado, { situacao: 'seguindo' }, 'Oi?')).toEqual({
      depoisDeMinutos: MINUTOS,
      texto: 'Oi?',
    });
  });

  it('desligado, sem rotina ou rotina concluída: nada', () => {
    expect(aindaEstaAiNoTeste(PADRAO_DO_COMPORTAMENTO, { situacao: 'seguindo' }, 'Oi?')).toBeNull();
    expect(aindaEstaAiNoTeste(ligado, null, 'Oi?')).toBeNull();
    expect(aindaEstaAiNoTeste(ligado, { situacao: 'concluida' }, 'Oi?')).toBeNull();
  });
});
