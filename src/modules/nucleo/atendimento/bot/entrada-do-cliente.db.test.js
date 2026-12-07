import { randomInt, randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { getAdminClient } from '#core/db/tenantClient.js';

import { gravarIntencaoDaConversa } from './adapters/intencao.repository.js';
import { lerHistorico, lerSituacaoDaRodada } from './adapters/rodadas.repository.js';
import { INTENCOES_DO_CLIENTE } from './constants.js';

/**
 * S1-C02 e S1-C03 contra o Postgres: só mensagem com texto supera a anterior, a reação sai do
 * histórico, a figurinha sai com tipo próprio, e `conversas.intencao` (0078) respeita o CHECK
 * e a RLS.
 *
 * GRAVA no banco de `DATABASE_URL` (tenants SMOKE, apagados no fim): só roda com
 * `CRM_DB_TESTS=1`. Exige as migrations 0070 a 0078.
 */

const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const TAMANHO_SUFIXO = 8;
const LIMITE_ALEATORIO = 1_000_000_000;
const LIMITE_DO_HISTORICO = 20;

rodar('Entrada do cliente no bot (S1-C02/C03) no banco', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  let canal = '';
  let conversa = '';
  let sequencia = 0;
  let pergunta = '';
  let ultima = '';

  /** Uma mensagem recebida, um segundo depois da anterior. */
  const receber = async (tipo, tipoExterno, conteudo) =>
    (
      await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.mensagens
          (tenant_id, conversa_id, canal_id, direcao, tipo, tipo_externo, conteudo, external_id,
           created_at)
        VALUES (${tenantA}::uuid, ${conversa}::uuid, ${canal}::uuid, 'entrada', ${tipo},
                ${tipoExterno}, ${conteudo}, ${`wamid.SMOKE.C03.${randomInt(LIMITE_ALEATORIO)}`},
                CURRENT_TIMESTAMP + make_interval(secs => ${(sequencia += 1)}))
        RETURNING id::text
      `
    )[0].id;

  const intencaoGravada = async () =>
    (
      await prisma.$queryRaw`
        SELECT intencao FROM modulo_atendimento.conversas
        WHERE tenant_id = ${tenantA}::uuid AND id = ${conversa}::uuid
      `
    )[0].intencao;

  beforeAll(async () => {
    for (const [tenantId, nome] of [
      [tenantA, 'SMOKE entrada A'],
      [tenantB, 'SMOKE entrada B'],
    ]) {
      await prisma.tenant.create({
        data: { id: tenantId, nome, subdomain: `smoke-ent-${tenantId.slice(0, TAMANHO_SUFIXO)}` },
      });
    }

    canal = (
      await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.canais (tenant_id, tipo, nome, phone_number_id, estado)
        VALUES (${tenantA}::uuid, 'whatsapp', 'Canal', ${`96${randomInt(LIMITE_ALEATORIO)}1`},
                'ativo')
        RETURNING id::text
      `
    )[0].id;

    const contato = (
      await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.contatos_canal (tenant_id, canal_id, identificador_externo)
        VALUES (${tenantA}::uuid, ${canal}::uuid, '5511911116666')
        RETURNING id::text
      `
    )[0].id;

    conversa = (
      await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.conversas (tenant_id, canal_id, contato_id)
        VALUES (${tenantA}::uuid, ${canal}::uuid, ${contato}::uuid)
        RETURNING id::text
      `
    )[0].id;

    pergunta = await receber('texto', 'text', 'qto custa?');
    await receber('outro', 'sticker', null);
    ultima = await receber('outro', 'reaction', null);
  });

  afterAll(async () => {
    await prisma.tenant.deleteMany({ where: { id: { in: [tenantA, tenantB] } } });
  });

  it('figurinha e reação depois da pergunta não a superam', async () => {
    expect(await lerSituacaoDaRodada(tenantA, pergunta)).toMatchObject({
      haEntradaMaisNova: false,
    });

    expect((await lerSituacaoDaRodada(tenantA, ultima)).mensagem.texto).toBeNull();
  });

  it('histórico: sem a reação e com a figurinha marcada', async () => {
    const historico = await lerHistorico(tenantA, {
      conversaId: conversa,
      limite: LIMITE_DO_HISTORICO,
    });

    expect(historico.map((m) => m.tipo)).toEqual(['texto', 'figurinha']);
  });

  it('outra mensagem com texto supera a anterior', async () => {
    await receber('texto', 'text', 'o corte?');

    expect(await lerSituacaoDaRodada(tenantA, pergunta)).toMatchObject({
      haEntradaMaisNova: true,
    });
  });

  it('intenção: todos os valores da lista passam no CHECK; fora dela, recusa', async () => {
    for (const intencao of Object.values(INTENCOES_DO_CLIENTE)) {
      await gravarIntencaoDaConversa(tenantA, { conversaId: conversa, intencao });
      expect(await intencaoGravada()).toBe(intencao);
    }

    await expect(
      gravarIntencaoDaConversa(tenantA, { conversaId: conversa, intencao: 'fofoca' }),
    ).rejects.toThrow();
  });

  it('RLS: o tenant B não grava na conversa do A', async () => {
    expect(
      await gravarIntencaoDaConversa(tenantB, { conversaId: conversa, intencao: 'duvida' }),
    ).toBe(false);
  });
});
