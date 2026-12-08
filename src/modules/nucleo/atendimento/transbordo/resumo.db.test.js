import { randomInt, randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { getAdminClient } from '#core/db/tenantClient.js';

import { lerConversaDoResumo, lerMensagensAteOTransbordo } from './adapters/resumo.repository.js';
import { marcarAguardandoHumano } from './adapters/transbordo.repository.js';

/**
 * S1-D05 contra o Postgres: as leituras do resumo trazem o transbordo em vigor, só as
 * mensagens anteriores a ele (em ordem) e a RLS isola o tenant.
 *
 * GRAVA no banco de `DATABASE_URL` (tenants SMOKE, apagados no fim): só roda com
 * `CRM_DB_TESTS=1`. Exige as migrations 0070 a 0082.
 */
const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const TAMANHO_SUFIXO = 8;
const LIMITE_ALEATORIO = 1_000_000_000;
const TUDO = 20;
const FOLGA_EM_MINUTOS = 10;
const DOIS = 2;

rodar('Resumo do transbordo (S1-D05) no banco (CRM_DB_TESTS=1)', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  let canal = '';
  let conversa = '';

  /** @param {string} direcao @param {string} conteudo @param {number} minutos relativo a agora */
  const gravarMensagem = (direcao, conteudo, minutos) =>
    prisma.$executeRaw`
      INSERT INTO modulo_atendimento.mensagens (tenant_id, conversa_id, canal_id, direcao, conteudo, created_at)
      VALUES (${tenantA}::uuid, ${conversa}::uuid, ${canal}::uuid, ${direcao}, ${conteudo},
        LOCALTIMESTAMP + make_interval(mins => ${minutos}::int))
    `;

  beforeAll(async () => {
    for (const [tenantId, nome] of [
      [tenantA, 'SMOKE resumo A'],
      [tenantB, 'SMOKE resumo B'],
    ]) {
      await prisma.tenant.create({
        data: { id: tenantId, nome, subdomain: `smoke-res-${tenantId.slice(0, TAMANHO_SUFIXO)}` },
      });
    }

    canal = (
      await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.canais (tenant_id, tipo, nome, phone_number_id, estado)
        VALUES (${tenantA}::uuid, 'whatsapp', 'Canal SMOKE', ${`95${randomInt(LIMITE_ALEATORIO)}`}, 'ativo')
        RETURNING id::text
      `
    )[0].id;

    const contato = (
      await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.contatos_canal (tenant_id, canal_id, identificador_externo)
        VALUES (${tenantA}::uuid, ${canal}::uuid, ${`55119${randomInt(LIMITE_ALEATORIO)}`})
        RETURNING id::text
      `
    )[0].id;

    conversa = (
      await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.conversas (tenant_id, canal_id, contato_id, modo_ia)
        VALUES (${tenantA}::uuid, ${canal}::uuid, ${contato}::uuid, 'autopilot')
        RETURNING id::text
      `
    )[0].id;

    await gravarMensagem('entrada', 'primeira', -FOLGA_EM_MINUTOS);
    await gravarMensagem('saida', 'resposta', -FOLGA_EM_MINUTOS / DOIS);

    await marcarAguardandoHumano(tenantA, {
      conversaId: conversa,
      rodadaId: null,
      gatilho: 'pedido_do_cliente',
      motivo: 'pedido_do_cliente',
      termo: 'atendente',
    });

    await gravarMensagem('entrada', 'depois do transbordo', FOLGA_EM_MINUTOS);
  });

  afterAll(async () => {
    await prisma.tenant.deleteMany({ where: { id: { in: [tenantA, tenantB] } } });
  });

  it('1. traz o estado e o registro do transbordo', async () => {
    const lida = await lerConversaDoResumo(tenantA, conversa);

    expect(lida).toMatchObject({
      gatilho: 'pedido_do_cliente',
      motivo: 'pedido_do_cliente',
      termo: 'atendente',
      responsavelId: null,
      pessoaId: null,
    });

    expect(lida?.desde).toBeInstanceOf(Date);
    expect(lida?.transbordoId).toBeTruthy();
  });

  it('2. só as mensagens até o transbordo, da mais antiga para a mais nova', async () => {
    const mensagens = await lerMensagensAteOTransbordo(tenantA, conversa, TUDO);

    expect(mensagens.map((mensagem) => mensagem.conteudo)).toEqual(['primeira', 'resposta']);
  });

  it('3. RLS: o tenant B não lê a conversa nem as mensagens de A', async () => {
    await expect(lerConversaDoResumo(tenantB, conversa)).resolves.toBeNull();
    await expect(lerMensagensAteOTransbordo(tenantB, conversa, TUDO)).resolves.toEqual([]);
  });
});
