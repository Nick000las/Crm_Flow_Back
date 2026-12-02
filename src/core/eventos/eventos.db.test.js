import { randomUUID } from 'node:crypto';
import { setTimeout } from 'node:timers/promises';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { MODULES } from '#api/modules.js';
import { getAdminClient } from '#core/db/tenantClient.js';
import { registrarModulos } from '#core/registry/modules.js';

import { AVISO_DE_EVENTO_FALHO, CONSUMO_DE_EVENTOS } from './constants.js';
import {
  confirmarLote,
  desregistrarConsumidor,
  limparEventosProcessados,
  processarConsumidor,
  registrarConsumidor,
  reprocessarFalhos,
  reservarLote,
  sincronizarConsumidores,
} from './eventos.js';

/**
 * B1: fumaça do consumo com cursor, sobre o outbox real do CRM. GRAVA no
 * banco de `DATABASE_URL` (tenant SMOKE e consumidores de teste, apagados no
 * fim): só roda com `CRM_DB_TESTS=1`. Os testes de aceite do C1 ficam à parte.
 */
const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const TAMANHO_SUFIXO = 8;
const TENTATIVAS_DE_LEITURA = 20;
const INTERVALO_MS = 250;
const MS_POR_HORA = 3_600_000;
const DIAS_ATRAS = 8;
const LIMITE = 50;
const DOIS = 2;
const NA_MESMA_TRANSACAO = 5;

rodar('consumo de eventos com cursor (CRM_DB_TESTS=1)', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const tenantId = randomUUID();
  const donoId = randomUUID();
  const sufixo = randomUUID().slice(0, TAMANHO_SUFIXO);
  const principal = `teste-b1-${sufixo}`;
  const lote = `teste-b1-lote-${sufixo}`;
  const recebidos = [];
  let falhar = true;
  let relogio = Date.now();
  /** Cada rodada num "agora" uma hora à frente: passa de qualquer espera e reserva. */
  const proximaHora = () => {
    relogio += MS_POR_HORA;

    return new Date(relogio);
  };

  const gravar = async (tipo, { diasAtras = 0 } = {}) => {
    const [{ id }] = await prisma.$queryRaw`
      INSERT INTO modulo_crm.crm_event (tenant_id, tipo, entidade, entidade_id, payload, occurred_at)
      VALUES (
        ${tenantId}::uuid, ${tipo}, 'deal', ${randomUUID()}::uuid, '{"pipelineId":"p1"}'::jsonb,
        CURRENT_TIMESTAMP - make_interval(days => ${diasAtras}::int)
      )
      RETURNING id::text
    `;

    return id;
  };
  /** Roda até o evento aparecer: o horizonte (xmin) pode estar um pouco atrás. */
  const processarAte = async (condicao) => {
    for (let vez = 0; vez < TENTATIVAS_DE_LEITURA && !condicao(); vez += 1) {
      await processarConsumidor(principal, { agora: proximaHora() });

      if (!condicao()) {
        await setTimeout(INTERVALO_MS);
      }
    }
  };

  beforeAll(async () => {
    registrarModulos(MODULES);

    await prisma.tenant.create({
      data: { id: tenantId, nome: 'SMOKE eventos', subdomain: `smoke-ev-${sufixo}` },
    });

    await prisma.usuario.create({
      data: {
        id: donoId,
        tenantId,
        nome: 'Dono',
        email: `${donoId}@smoke.test`,
        senhaHash: 'test',
        role: 'DONO',
      },
    });

    // Antes do consumidor existir: não é entregue (o novo começa do "agora").
    await gravar('deal.antigo');

    registrarConsumidor({
      nome: principal,
      fonte: 'crm',
      tipos: ['deal.*'],
      handler: async (evento, { tenantId: deQuem }) => {
        if (deQuem !== tenantId) {
          return;
        }

        if (evento.tipo === 'deal.falha' && falhar) {
          throw new TypeError('dado pessoal aqui');
        }

        recebidos.push(evento);
      },
    });

    registrarConsumidor({ nome: lote, fonte: 'crm', tipos: ['deal.lote'], retemEventos: false });
    await sincronizarConsumidores();
  });

  afterAll(async () => {
    desregistrarConsumidor(principal);
    desregistrarConsumidor(lote);
    await prisma.$executeRaw`DELETE FROM public.evento_consumidor WHERE nome IN (${principal}, ${lote})`;
    await prisma.$executeRaw`DELETE FROM modulo_crm.crm_event WHERE tenant_id = ${tenantId}::uuid`;
    await prisma.tenant.deleteMany({ where: { id: tenantId } });
  });

  it('entrega em ordem, só os tipos do consumidor, e nada de antes dele', async () => {
    const primeiro = await gravar('deal.updated');

    await gravar('person.updated');

    const segundo = await gravar('deal.created');

    await processarAte(() => recebidos.length >= DOIS);

    expect(recebidos.map((evento) => evento.id)).toEqual([primeiro, segundo]);

    expect(recebidos[0]).toMatchObject({
      tenantId,
      tipo: 'deal.updated',
      entidade: { tipo: 'deal' },
      chaves: { pipelineId: 'p1' },
    });

    expect(recebidos[0]).not.toHaveProperty('txid');
  });

  it('eventos da mesma transação chegam na ordem em que foram gravados', async () => {
    // Com o desempate pelo id (uuid aleatório), a chance de vir certo por acaso
    // seria 1 em 5! = 120.
    const ids = await prisma.$transaction(async (tx) => {
      const gravados = [];

      for (let ordem = 0; ordem < NA_MESMA_TRANSACAO; ordem += 1) {
        const [{ id }] = await tx.$queryRaw`
          INSERT INTO modulo_crm.crm_event (tenant_id, tipo, entidade, entidade_id, payload)
          VALUES (${tenantId}::uuid, 'deal.mesma_tx', 'deal', ${randomUUID()}::uuid, '{}'::jsonb)
          RETURNING id::text
        `;

        gravados.push(id);
      }

      return gravados;
    });
    const daTransacao = () => recebidos.filter((evento) => evento.tipo === 'deal.mesma_tx');

    await processarAte(() => daTransacao().length >= NA_MESMA_TRANSACAO);

    expect(daTransacao().map((evento) => evento.id)).toEqual(ids);
  });

  it('na 5ª falha vai para os falhos, sem a mensagem, avisa o DONO e o cursor segue', async () => {
    const falho = await gravar('deal.falha');
    const depois = await gravar('deal.depois');

    for (
      let vez = 0;
      vez < CONSUMO_DE_EVENTOS.MAX_TENTATIVAS + CONSUMO_DE_EVENTOS.MAX_TENTATIVAS;
      vez += 1
    ) {
      await processarConsumidor(principal, { agora: proximaHora() });

      if (recebidos.some((evento) => evento.id === depois)) {
        break;
      }

      await setTimeout(INTERVALO_MS);
    }

    const falhos = await prisma.$queryRaw`
      SELECT evento_id::text, erro_codigo, tentativas FROM public.evento_falho
      WHERE consumidor = ${principal} AND tenant_id = ${tenantId}::uuid
    `;

    expect(falhos).toEqual([
      { evento_id: falho, erro_codigo: 'TypeError', tentativas: CONSUMO_DE_EVENTOS.MAX_TENTATIVAS },
    ]);

    expect(recebidos.map((evento) => evento.id)).toContain(depois);

    const avisos = await prisma.$queryRaw`
      SELECT titulo FROM notificacoes WHERE tenant_id = ${tenantId}::uuid AND usuario_id = ${donoId}::uuid
    `;

    expect(avisos).toEqual([{ titulo: AVISO_DE_EVENTO_FALHO.TITULO }]);

    falhar = false;

    expect(await reprocessarFalhos({ consumidor: principal, tenantId })).toEqual({
      reprocessados: 1,
      falhas: 0,
      ausentes: 0,
    });
  });

  it('reservarLote/confirmarLote: sem confirmar, a reserva prende; confirmado, não volta', async () => {
    const id = await gravar('deal.lote');
    const agora = proximaHora();
    let lotes = [];

    for (let vez = 0; vez < TENTATIVAS_DE_LEITURA && lotes.length === 0; vez += 1) {
      lotes = (await reservarLote(lote, LIMITE, { agora })).filter((l) => l.tenantId === tenantId);

      if (lotes.length === 0) {
        await setTimeout(INTERVALO_MS);
      }
    }

    expect(lotes[0].eventos.map((evento) => evento.id)).toEqual([id]);

    const presos = await reservarLote(lote, LIMITE, { agora });

    expect(presos.filter((l) => l.tenantId === tenantId)).toEqual([]);

    await confirmarLote(lotes[0].token, { agora });

    const depois = await reservarLote(lote, LIMITE, { agora: proximaHora() });

    expect(depois.filter((l) => l.tenantId === tenantId)).toEqual([]);
  });

  it('limpeza apaga o velho já consumido e guarda o pendente', async () => {
    const consumido = await gravar('deal.velho', { diasAtras: DIAS_ATRAS });

    await processarAte(() => recebidos.some((evento) => evento.id === consumido));

    const pendente = await gravar('deal.velho', { diasAtras: DIAS_ATRAS });

    const relatorio = await limparEventosProcessados({ tenantIds: [tenantId] });

    const restantes = await prisma.$queryRaw`
      SELECT id::text FROM modulo_crm.crm_event WHERE id IN (${consumido}::uuid, ${pendente}::uuid)
    `;

    expect(restantes.map((linha) => linha.id)).toEqual([pendente]);
    expect(relatorio).toMatchObject({ tenants: 1, falhas: [] });
    expect(relatorio.apagados).toBeGreaterThanOrEqual(1);
  });
});
