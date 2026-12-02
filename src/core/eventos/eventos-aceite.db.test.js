import { randomUUID } from 'node:crypto';
import { setTimeout } from 'node:timers/promises';

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { MODULES } from '#api/modules.js';
import { getAdminClient } from '#core/db/tenantClient.js';
import { registrarModulos } from '#core/registry/modules.js';
import { publicarEvento } from '#modules/nucleo/crm/adapters/crm-outbox.repository.js';

import { AVISO_DE_EVENTO_FALHO, CONSUMO_DE_EVENTOS, MS_POR_DIA } from './constants.js';
import {
  desregistrarConsumidor,
  limparEventosProcessados,
  processarConsumidor,
  registrarConsumidor,
  reprocessarFalhos,
  sincronizarConsumidores,
} from './eventos.js';
import { esperaDaTentativa } from './regras.js';

/**
 * Aceite do C1 (docs/bot/contratos.md): cinco cenários do contrato mais o
 * começo "do agora" e a lista de falhos, com eventos reais publicados por
 * `publicarEvento` do CRM. GRAVA no banco de `DATABASE_URL` (tenants SMOKE e
 * consumidores de teste, apagados no fim): só roda com `CRM_DB_TESTS=1`.
 */
const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const TAMANHO_SUFIXO = 8;
const TENTATIVAS_DE_LEITURA = 20;
const INTERVALO_MS = 250;
const MS_POR_HORA = 3_600_000;
/** Folga para o evento recém-criado ficar mais velho que `LIMPEZA_DIAS`. */
const DIAS_DE_FOLGA = 1;
const UMA_ENTREGA = 1;
const DUAS_ENTREGAS = 2;
const TRES_ENTREGAS = 3;
const MS_POR_SEGUNDO = 1000;
const UM_SEGUNDO_MS = MS_POR_SEGUNDO;
/** Passa do intervalo de aviso (`AVISO_INTERVALO_HORAS`). */
const HORAS_ALEM_DO_AVISO = CONSUMO_DE_EVENTOS.AVISO_INTERVALO_HORAS + 1;
const PAUSA_COM_TRANSACAO_MS = 250;
const TIPO_DEAL = 'deal.updated';
const ENTIDADE_DEAL = 'deal';

rodar('aceite C1: consumo de eventos com cursor (CRM_DB_TESTS=1)', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const sufixo = randomUUID().slice(0, TAMANHO_SUFIXO);
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const donoId = randomUUID();
  const meusTenants = [tenantA, tenantB];
  const nomesCriados = [];
  let contador = 0;
  let relogio = Date.now();

  /** Cada rodada num "agora" uma hora à frente: passa de qualquer espera e reserva. */
  const proximaHora = () => {
    relogio += MS_POR_HORA;

    return new Date(relogio);
  };

  /** Consumidor com nome único; só vê eventos dos tenants deste teste. */
  const criarConsumidor = (rotulo, handler) => {
    contador += 1;

    const nome = `teste-c1-${rotulo}-${sufixo}-${contador}`;

    nomesCriados.push(nome);

    registrarConsumidor({
      nome,
      fonte: 'crm',
      tipos: ['deal.*'],
      handler: async (evento, ctx) => {
        if (!meusTenants.includes(ctx.tenantId)) {
          return;
        }

        await handler(evento, ctx);
      },
    });

    return nome;
  };

  /** Publica pelo mesmo caminho do CRM; o `entidadeId` identifica o evento no teste. */
  const publicar = async (tenantId) => {
    const entidadeId = randomUUID();

    await prisma.$transaction((tx) =>
      publicarEvento(tx, tenantId, {
        tipo: TIPO_DEAL,
        entidade: ENTIDADE_DEAL,
        entidadeId,
        payload: { pipelineId: randomUUID() },
      }),
    );

    return entidadeId;
  };

  /** Roda as rodadas até a condição: o horizonte (xmin) pode estar um pouco atrás. */
  const rodarAte = async (condicao, consumidores) => {
    for (let vez = 0; vez < TENTATIVAS_DE_LEITURA && !condicao(); vez += 1) {
      const agora = proximaHora();

      for (const nome of consumidores) {
        await processarConsumidor(nome, { agora });
      }

      if (!condicao()) {
        await setTimeout(INTERVALO_MS);
      }
    }
  };

  const cursorDe = async (consumidor, tenantId) => {
    const [linha] = await prisma.$queryRaw`
      SELECT ultimo_txid::text, tentativas FROM public.evento_cursor
      WHERE consumidor = ${consumidor} AND tenant_id = ${tenantId}::uuid
    `;

    return linha;
  };

  const existem = async (ids) => {
    const linhas = await prisma.$queryRaw`
      SELECT entidade_id::text FROM modulo_crm.crm_event WHERE entidade_id = ANY(${ids}::uuid[])
    `;

    return linhas.map((linha) => linha.entidade_id);
  };

  /** Tira do registro e do banco (cursor e falho caem em cascata). */
  const apagarConsumidores = async () => {
    for (const nome of nomesCriados.splice(0)) {
      desregistrarConsumidor(nome);
      await prisma.$executeRaw`DELETE FROM public.evento_consumidor WHERE nome = ${nome}`;
    }
  };

  beforeAll(async () => {
    registrarModulos(MODULES);

    for (const [id, rotulo] of [
      [tenantA, 'a'],
      [tenantB, 'b'],
    ]) {
      await prisma.tenant.create({
        data: {
          id,
          nome: `SMOKE eventos aceite ${rotulo}`,
          subdomain: `smoke-c1${rotulo}-${sufixo}`,
        },
      });
    }

    await prisma.usuario.create({
      data: {
        id: donoId,
        tenantId: tenantA,
        nome: 'Dono',
        email: `${donoId}@smoke.test`,
        senhaHash: 'test',
        role: 'DONO',
      },
    });

    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(apagarConsumidores);

  afterAll(async () => {
    vi.restoreAllMocks();
    await apagarConsumidores();
    await prisma.$executeRaw`DELETE FROM notificacoes WHERE tenant_id = ANY(${meusTenants}::uuid[])`;
    await prisma.$executeRaw`DELETE FROM modulo_crm.crm_event WHERE tenant_id = ANY(${meusTenants}::uuid[])`;
    await prisma.usuario.deleteMany({ where: { id: donoId } });
    await prisma.tenant.deleteMany({ where: { id: { in: meusTenants } } });
  });

  it('1) dois consumidores recebem o mesmo evento, cada um por conta própria', async () => {
    const vistoPor = { um: [], dois: [] };
    const um = criarConsumidor('um', (e) => void vistoPor.um.push(e.entidade.id));
    const dois = criarConsumidor('dois', (e) => void vistoPor.dois.push(e.entidade.id));

    await sincronizarConsumidores();

    const id = await publicar(tenantA);

    // O primeiro roda sozinho até o fim: o segundo não depende dele.
    await rodarAte(() => vistoPor.um.includes(id), [um]);
    expect(vistoPor.dois).toEqual([]);
    await rodarAte(() => vistoPor.dois.includes(id), [dois]);

    expect(vistoPor.um).toEqual([id]);
    expect(vistoPor.dois).toEqual([id]);
  });

  it('2) falha de um consumidor não atrasa o outro', async () => {
    const recebidos = [];
    let chamadasDoQueFalha = 0;
    const quebrado = criarConsumidor('quebrado', () => {
      chamadasDoQueFalha += 1;

      throw new TypeError('falha de teste');
    });
    const saudavel = criarConsumidor('saudavel', (e) => void recebidos.push(e.entidade.id));

    await sincronizarConsumidores();

    const id = await publicar(tenantA);

    await rodarAte(() => recebidos.includes(id), [quebrado, saudavel]);

    expect(recebidos).toEqual([id]);
    expect(chamadasDoQueFalha).toBeGreaterThan(0);

    const cursorSaudavel = await cursorDe(saudavel, tenantA);
    const cursorQuebrado = await cursorDe(quebrado, tenantA);

    expect(cursorSaudavel.ultimo_txid).not.toBeNull();
    expect(cursorSaudavel.tentativas).toBe(0);
    expect(cursorQuebrado.tentativas).toBeGreaterThan(0);
  });

  it('3) reprocessar não duplica efeito (handler idempotente, entrega repetida)', async () => {
    const efeitos = new Set();
    const entregas = [];
    let jaCaiu = false;
    const nome = criarConsumidor('idempotente', (evento) => {
      entregas.push(evento.id);
      efeitos.add(evento.id);

      // O processo cai depois do efeito e antes do avanço do cursor, uma vez.
      if (!jaCaiu) {
        jaCaiu = true;

        throw new Error('queda entre o handler e o cursor');
      }
    });

    await sincronizarConsumidores();
    await publicar(tenantA);

    await rodarAte(() => entregas.length >= DUAS_ENTREGAS, [nome]);

    expect(entregas.length).toBe(DUAS_ENTREGAS);
    expect(new Set(entregas).size).toBe(UMA_ENTREGA);
    expect(efeitos.size).toBe(UMA_ENTREGA);

    // Já confirmado: rodadas seguidas não reentregam.
    await processarConsumidor(nome, { agora: proximaHora() });
    await processarConsumidor(nome, { agora: proximaHora() });
    expect(entregas.length).toBe(DUAS_ENTREGAS);
  });

  it('4) limpeza guarda o evento do consumidor lento, mesmo velho, e apaga quando todos passaram', async () => {
    const rapidoVisto = [];
    const lentoVisto = [];
    const rapido = criarConsumidor('rapido', (e) => void rapidoVisto.push(e.entidade.id));
    const lento = criarConsumidor('lento', (e) => void lentoVisto.push(e.entidade.id));

    await sincronizarConsumidores();

    const id = await publicar(tenantA);
    // O evento é novo; `agora` no futuro o torna mais velho que `LIMPEZA_DIAS`.
    const noFuturo = () =>
      new Date(relogio + (CONSUMO_DE_EVENTOS.LIMPEZA_DIAS + DIAS_DE_FOLGA) * MS_POR_DIA);

    await rodarAte(() => rapidoVisto.includes(id), [rapido]);

    const antes = await limparEventosProcessados({ tenantIds: [tenantA], agora: noFuturo() });

    expect(antes.falhas).toEqual([]);
    expect(await existem([id])).toEqual([id]);

    await rodarAte(() => lentoVisto.includes(id), [lento]);

    const depois = await limparEventosProcessados({ tenantIds: [tenantA], agora: noFuturo() });

    expect(depois.falhas).toEqual([]);
    expect(depois.tenants).toBe(UMA_ENTREGA);
    expect(await existem([id])).toEqual([]);
  });

  it('5) o tenant A não recebe evento do B', async () => {
    const vistos = [];
    const nome = criarConsumidor('isolamento', (evento, ctx) => {
      vistos.push({ id: evento.entidade.id, doEvento: evento.tenantId, doContexto: ctx.tenantId });
    });

    await sincronizarConsumidores();

    const deA = await publicar(tenantA);
    const deB = await publicar(tenantB);

    await rodarAte(() => vistos.length >= DUAS_ENTREGAS, [nome]);

    const dado = (id) => vistos.find((visto) => visto.id === id);

    expect(dado(deA)).toEqual({ id: deA, doEvento: tenantA, doContexto: tenantA });
    expect(dado(deB)).toEqual({ id: deB, doEvento: tenantB, doContexto: tenantB });
    expect(vistos.every((visto) => visto.doEvento === visto.doContexto)).toBe(true);
  });

  it('consumidor novo começa do "agora": evento anterior ao registro não é entregue', async () => {
    const anterior = await publicar(tenantA);
    const vistos = [];
    const nome = criarConsumidor('novo', (e) => void vistos.push(e.entidade.id));

    await sincronizarConsumidores();

    const posterior = await publicar(tenantA);

    await rodarAte(() => vistos.includes(posterior), [nome]);

    expect(vistos).toContain(posterior);
    expect(vistos).not.toContain(anterior);
  });

  it('após 5 falhas o evento vai para evento_falho, o cursor segue e reprocessarFalhos entrega', async () => {
    const vistos = [];
    let quebrar = true;
    let falhasDoPrimeiro = 0;
    let primeiro = '';
    const nome = criarConsumidor('falhos', (evento) => {
      if (evento.entidade.id === primeiro && quebrar) {
        falhasDoPrimeiro += 1;

        throw new TypeError('falha de teste');
      }

      vistos.push(evento.entidade.id);
    });

    await sincronizarConsumidores();
    primeiro = await publicar(tenantA);

    const segundo = await publicar(tenantA);

    await rodarAte(() => vistos.includes(segundo), [nome]);

    expect(falhasDoPrimeiro).toBe(CONSUMO_DE_EVENTOS.MAX_TENTATIVAS);
    expect(vistos).toEqual([segundo]);

    const falhos = await prisma.$queryRaw`
      SELECT tentativas FROM public.evento_falho
      WHERE consumidor = ${nome} AND tenant_id = ${tenantA}::uuid
        AND evento_id = (SELECT id FROM modulo_crm.crm_event WHERE entidade_id = ${primeiro}::uuid)
    `;

    expect(falhos).toEqual([{ tentativas: CONSUMO_DE_EVENTOS.MAX_TENTATIVAS }]);

    quebrar = false;

    const relatorio = await reprocessarFalhos({ consumidor: nome, tenantId: tenantA });

    expect(relatorio).toEqual({ reprocessados: UMA_ENTREGA, falhas: 0, ausentes: 0 });
    expect(vistos).toContain(primeiro);
  });

  /** Consumidor que lança nos eventos de `quebrar` (por `entidade.id`) e guarda as chamadas. */
  const criarQuebrador = (rotulo, quebrar) => {
    const chamadas = [];
    const nome = criarConsumidor(rotulo, (evento) => {
      chamadas.push(evento.entidade.id);

      if (quebrar.has(evento.entidade.id)) {
        throw new TypeError('falha de teste');
      }
    });

    return { nome, chamadas };
  };

  const contarFalhos = async (consumidor) => {
    const [{ total }] = await prisma.$queryRaw`
      SELECT count(*)::int AS total FROM public.evento_falho
      WHERE consumidor = ${consumidor} AND tenant_id = ${tenantA}::uuid
    `;

    return total;
  };

  const avisosDe = async (consumidor) => {
    const linhas = await prisma.$queryRaw`
      SELECT usuario_id::text FROM notificacoes
      WHERE tenant_id = ${tenantA}::uuid AND tipo = ${AVISO_DE_EVENTO_FALHO.TIPO}
        AND chave_dedup LIKE ${`${AVISO_DE_EVENTO_FALHO.TIPO}:${consumidor}:%`}
    `;

    return linhas.map((linha) => linha.usuario_id);
  };

  it('horizonte: transação aberta segura os eventos acima dela, e depois chegam em ordem', async () => {
    const vistos = [];
    const nome = criarConsumidor('horizonte', (e) => void vistos.push(e.entidade.id));

    await sincronizarConsumidores();

    // E0 já confirmado: o tenant é descoberto por ele e a leitura de E2 depende só do filtro de `txid`.
    const e0 = await publicar(tenantA);
    const e1 = randomUUID();
    let liberar = () => {};
    const segurar = new Promise((resolve) => {
      liberar = resolve;
    });
    let inserido = () => {};
    const aberta = new Promise((resolve) => {
      inserido = resolve;
    });
    const transacao = prisma.$transaction(
      async (tx) => {
        await publicarEvento(tx, tenantA, {
          tipo: TIPO_DEAL,
          entidade: ENTIDADE_DEAL,
          entidadeId: e1,
          payload: {},
        });

        inserido();
        await segurar;
      },
      { timeout: TIMEOUT_MS, maxWait: TIMEOUT_MS },
    );

    await aberta;

    try {
      const e2 = await publicar(tenantA);

      // Rodadas extras depois de E0 aparecer: E2 não pode vir junto.
      for (let vez = 0; vez < TENTATIVAS_DE_LEITURA; vez += 1) {
        await processarConsumidor(nome, { agora: proximaHora() });

        if (vez >= DUAS_ENTREGAS && vistos.length > 0) {
          break;
        }

        await setTimeout(PAUSA_COM_TRANSACAO_MS);
      }

      expect(vistos).toEqual([e0]);
      liberar();
      await transacao;

      const [{ cursor_dentro: cursorDentro }] = await prisma.$queryRaw`
        SELECT (c.ultimo_txid IS NULL OR c.ultimo_txid <= e.txid) AS cursor_dentro
        FROM modulo_crm.crm_event e
        LEFT JOIN public.evento_cursor c ON c.consumidor = ${nome} AND c.tenant_id = ${tenantA}::uuid
        WHERE e.entidade_id = ${e1}::uuid
      `;

      expect(cursorDentro).toBe(true);

      await rodarAte(() => vistos.length >= TRES_ENTREGAS, [nome]);
      expect(vistos).toEqual([e0, e1, e2]);
    } finally {
      liberar();
      await transacao.catch(() => {});
    }
  });

  it('limpeza preserva o evento falho até ele ser reprocessado', async () => {
    let quebrar = true;
    const nome = criarConsumidor('limpa-falho', (e) => {
      if (quebrar && e.entidade.id === id) {
        throw new TypeError('falha de teste');
      }
    });

    await sincronizarConsumidores();

    const id = await publicar(tenantA);
    const noFuturo = () =>
      new Date(relogio + (CONSUMO_DE_EVENTOS.LIMPEZA_DIAS + DIAS_DE_FOLGA) * MS_POR_DIA);

    let total = 0;

    for (let vez = 0; vez < TENTATIVAS_DE_LEITURA && total === 0; vez += 1) {
      await processarConsumidor(nome, { agora: proximaHora() });
      total = await contarFalhos(nome);

      if (total === 0) {
        await setTimeout(INTERVALO_MS);
      }
    }

    expect(total).toBe(UMA_ENTREGA);

    await limparEventosProcessados({ tenantIds: [tenantA], agora: noFuturo() });
    expect(await existem([id])).toEqual([id]);

    quebrar = false;

    const relatorio = await reprocessarFalhos({ consumidor: nome, tenantId: tenantA });

    expect(relatorio.reprocessados).toBe(UMA_ENTREGA);
    await limparEventosProcessados({ tenantIds: [tenantA], agora: noFuturo() });
    expect(await existem([id])).toEqual([]);
  });

  it('espera crescente: não reentrega antes da espera e reentrega depois dela', async () => {
    const quebrar = new Set();
    const { nome, chamadas } = criarQuebrador('espera', quebrar);

    await sincronizarConsumidores();

    const id = await publicar(tenantA);

    quebrar.add(id);

    const base = proximaHora();
    const espera = esperaDaTentativa(UMA_ENTREGA) * MS_POR_SEGUNDO;

    for (let vez = 0; vez < TENTATIVAS_DE_LEITURA && chamadas.length === 0; vez += 1) {
      await processarConsumidor(nome, { agora: base });

      if (chamadas.length === 0) {
        await setTimeout(INTERVALO_MS);
      }
    }

    expect(chamadas).toEqual([id]);

    await processarConsumidor(nome, { agora: base });
    await processarConsumidor(nome, { agora: new Date(base.getTime() + espera - UM_SEGUNDO_MS) });
    expect(chamadas).toEqual([id]);

    await processarConsumidor(nome, { agora: new Date(base.getTime() + espera + UM_SEGUNDO_MS) });
    expect(chamadas).toEqual([id, id]);
  });

  it('aviso ao DONO: no máximo um por 24 h por (consumidor, tenant)', async () => {
    const quebrar = new Set();
    const { nome } = criarQuebrador('aviso', quebrar);

    await sincronizarConsumidores();

    for (let evento = 0; evento < DUAS_ENTREGAS + UMA_ENTREGA; evento += 1) {
      quebrar.add(await publicar(tenantA));
    }

    const rodarAteFalhos = async (quantos) => {
      for (let vez = 0; vez < TENTATIVAS_DE_LEITURA * DUAS_ENTREGAS; vez += 1) {
        if ((await contarFalhos(nome)) >= quantos) {
          return;
        }

        await processarConsumidor(nome, { agora: proximaHora() });
        await setTimeout(INTERVALO_MS);
      }
    };

    await rodarAteFalhos(DUAS_ENTREGAS);
    expect(await contarFalhos(nome)).toBe(DUAS_ENTREGAS);
    expect(await avisosDe(nome)).toEqual([donoId]);

    relogio += HORAS_ALEM_DO_AVISO * MS_POR_HORA;
    await rodarAteFalhos(DUAS_ENTREGAS + UMA_ENTREGA);
    expect(await contarFalhos(nome)).toBe(DUAS_ENTREGAS + UMA_ENTREGA);
    expect(await avisosDe(nome)).toEqual([donoId, donoId]);
  });
});
