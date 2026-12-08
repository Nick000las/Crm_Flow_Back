import { randomInt, randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { encerrarCache } from '#core/cache/cache.js';
import { getAdminClient, getTenantClient } from '#core/db/tenantClient.js';

import {
  gravarTextosAutomaticos,
  lerTextosAutomaticos,
} from '../configuracao/adapters/textos-automaticos.repository.js';
import { MODULO_ATENDIMENTO } from '../constants.js';
import {
  encerrarConversaInativa,
  listarConversasInativas,
  reservarAvisoAutomatico,
  reservarEncerramento,
  soltarEncerramento,
} from './adapters/avisos-automaticos.repository.js';

/**
 * S1-C09 contra o Postgres (0085): textos por tenant com RLS e CHECK das horas; o aviso só
 * conta como entregue com a mensagem de saída; a lista de inativas e o encerramento uma vez; a
 * inatividade respeita humano na conversa, transbordo pendente, devolução e pausa (S1-D07).
 *
 * GRAVA no banco de `DATABASE_URL` (tenants SMOKE, apagados no fim): só roda com
 * `CRM_DB_TESTS=1`. Exige as migrations 0070 a 0086.
 */

const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const TAMANHO_SUFIXO = 8;
const LIMITE_ALEATORIO = 1_000_000_000;
const PARALELAS = 5;
const POSSE = 120;
const PERIODO = 86_400;
const HORAS = 2;
const HORAS_ATRAS = 3;
const HORAS_DEMAIS = 24;
const LOTE = 10;

rodar('Textos automáticos (S1-C09) no banco (CRM_DB_TESTS=1)', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  let canal = '';
  let contato = '';
  let conversa = '';

  const textos = (extra = {}) => ({
    boasVindas: 'Olá!',
    foraDoHorario: 'Fechado.',
    inatividade: 'Até logo!',
    inatividadeHoras: HORAS,
    usuarioId: null,
    ...extra,
  });

  const mensagem = async ({ direcao = 'entrada', tipoEnvio = null, horasAtras = 0 } = {}) =>
    (
      await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.mensagens
          (tenant_id, conversa_id, canal_id, direcao, tipo, tipo_envio, conteudo, external_id,
           created_at)
        VALUES (${tenantA}::uuid, ${conversa}::uuid, ${canal}::uuid, ${direcao}, 'texto',
                ${tipoEnvio}, 'Oi', ${`wamid.SMOKE.TXT.${randomUUID()}`},
                (now() AT TIME ZONE 'UTC') - make_interval(hours => ${horasAtras}::int))
        RETURNING id::text
      `
    )[0].id;

  const rodada = async () => {
    const mensagemId = await mensagem();

    return (
      await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.rodadas_bot
          (tenant_id, conversa_id, mensagem_id, estado, decisao, tentativa_em)
        VALUES (${tenantA}::uuid, ${conversa}::uuid, ${mensagemId}::uuid, 'concluida',
                'responder', CURRENT_TIMESTAMP)
        RETURNING id::text
      `
    )[0].id;
  };

  const reservar = (rodadaId, extra = {}) =>
    reservarAvisoAutomatico(tenantA, {
      conversaId: conversa,
      rodadaId,
      tipo: 'fora_do_horario',
      chave: '2027-01-11T12:00:00.000Z',
      posseSegundos: POSSE,
      ...extra,
    });

  const inativas = () =>
    listarConversasInativas(tenantA, { horas: HORAS, agora: new Date(), limite: LOTE });

  beforeAll(async () => {
    for (const tenantId of [tenantA, tenantB]) {
      await prisma.tenant.create({
        data: {
          id: tenantId,
          nome: 'SMOKE textos',
          subdomain: `smoke-txt-${tenantId.slice(0, TAMANHO_SUFIXO)}`,
        },
      });

      await prisma.tenantModule.create({ data: { tenantId, moduleKey: MODULO_ATENDIMENTO } });
    }

    canal = (
      await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.canais (tenant_id, tipo, nome, phone_number_id, estado)
        VALUES (${tenantA}::uuid, 'whatsapp', 'Canal dos textos',
                ${`95${randomInt(LIMITE_ALEATORIO)}1`}, 'ativo')
        RETURNING id::text
      `
    )[0].id;

    contato = (
      await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.contatos_canal (tenant_id, canal_id, identificador_externo)
        VALUES (${tenantA}::uuid, ${canal}::uuid, '5511911117777')
        RETURNING id::text
      `
    )[0].id;
  });

  beforeEach(async () => {
    // Conversa nova a cada teste; a anterior fica resolvida (o índice único é da não resolvida).
    await prisma.$executeRaw`
      UPDATE modulo_atendimento.conversas SET status = 'resolvida'
      WHERE tenant_id = ${tenantA}::uuid
    `;

    conversa = (
      await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.conversas
          (tenant_id, canal_id, contato_id, modo_ia, janela_24h_expira_em)
        VALUES (${tenantA}::uuid, ${canal}::uuid, ${contato}::uuid, 'autopilot',
                (now() AT TIME ZONE 'UTC') + interval '20 hours')
        RETURNING id::text
      `
    )[0].id;
  });

  afterAll(async () => {
    await prisma.tenant.deleteMany({ where: { id: { in: [tenantA, tenantB] } } });
    await encerrarCache();
  });

  it('textos: upsert por tenant, RLS e CHECK das horas', async () => {
    await gravarTextosAutomaticos(tenantA, textos());
    await gravarTextosAutomaticos(tenantA, textos({ boasVindas: 'Oi!' }));

    expect(await lerTextosAutomaticos(tenantA)).toMatchObject({
      boasVindas: 'Oi!',
      inatividadeHoras: HORAS,
    });

    expect(await lerTextosAutomaticos(tenantB)).toBeNull();

    const vistas = await getTenantClient(
      tenantB,
      (tx) => tx.$queryRaw`SELECT tenant_id FROM modulo_atendimento.textos_automaticos`,
    );

    expect(vistas).toHaveLength(0);

    await expect(
      gravarTextosAutomaticos(tenantA, textos({ inatividadeHoras: HORAS_DEMAIS })),
    ).rejects.toThrow();
  });

  it('aviso: só bloqueia a próxima rodada depois de entregue', async () => {
    const primeira = await rodada();

    expect(await reservar(primeira)).toBe(true);
    // Retentativa da mesma rodada.
    expect(await reservar(primeira)).toBe(true);

    // Concluída sem mensagem de saída (rascunho descartado, envio recusado): não bloqueia.
    const segunda = await rodada();

    expect(await reservar(segunda)).toBe(true);

    const saida = await mensagem({ direcao: 'saida', tipoEnvio: 'ia' });

    await prisma.$executeRaw`
      UPDATE modulo_atendimento.rodadas_bot SET resposta_mensagem_id = ${saida}::uuid
      WHERE tenant_id = ${tenantA}::uuid AND id = ${segunda}::uuid
    `;

    expect(await reservar(await rodada())).toBe(false);

    // Boas-vindas: conversa que já tem saída não recebe.
    expect(
      await reservar(await rodada(), {
        tipo: 'boas_vindas',
        chave: 'conversa',
        periodoDoContatoSegundos: PERIODO,
      }),
    ).toBe(false);
  });

  it('inativas: só a que espera o cliente há mais que as horas, e encerra uma vez', async () => {
    await mensagem({ horasAtras: HORAS_ATRAS + 1 });
    expect(await inativas()).toEqual([]);

    const chave = await mensagem({ direcao: 'saida', tipoEnvio: 'ia', horasAtras: HORAS_ATRAS });
    const [item] = await inativas();

    expect(item).toMatchObject({ conversaId: conversa, ultimaMensagemId: chave });

    const marcadas = await Promise.all(
      Array.from({ length: PARALELAS }, () =>
        reservarEncerramento(tenantA, { conversaId: conversa, chave }),
      ),
    );

    expect(marcadas.filter(Boolean)).toHaveLength(1);
    expect(await inativas()).toEqual([]);

    await soltarEncerramento(tenantA, { conversaId: conversa, chave });
    expect(await inativas()).toHaveLength(1);

    expect(
      await encerrarConversaInativa(tenantA, { conversaId: conversa, janela: item.janela }),
    ).toBe(true);

    expect(
      await encerrarConversaInativa(tenantA, { conversaId: conversa, janela: item.janela }),
    ).toBe(false);
  });

  it('inativas: o cliente respondeu (ou o atendente entrou) depois da listagem → não reserva', async () => {
    const chave = await mensagem({ direcao: 'saida', tipoEnvio: 'ia', horasAtras: HORAS_ATRAS });
    const [item] = await inativas();

    expect(item).toMatchObject({ conversaId: conversa, ultimaMensagemId: chave });

    // Corrida: a lista já saiu, e o cliente escreve antes da reserva.
    await mensagem();
    expect(await reservarEncerramento(tenantA, { conversaId: conversa, chave })).toBe(false);

    // Novo silêncio na mesma conversa, mas o transbordo chega antes da reserva.
    const outraChave = await mensagem({ direcao: 'saida', tipoEnvio: 'ia' });

    await prisma.$executeRaw`
      UPDATE modulo_atendimento.conversas SET aguardando_humano_desde = CURRENT_TIMESTAMP, transbordo_gatilho = 'pedido_do_cliente',
          transbordo_motivo = 'pedido_do_cliente'
      WHERE tenant_id = ${tenantA}::uuid AND id = ${conversa}::uuid
    `;

    expect(await reservarEncerramento(tenantA, { conversaId: conversa, chave: outraChave })).toBe(
      false,
    );
  });

  it('inativas: humano na conversa, transbordo pendente e pausa ficam de fora; a devolução volta', async () => {
    // Uma pessoa respondeu e depois saiu uma mensagem da IA: humano na conversa.
    await mensagem({ direcao: 'saida', tipoEnvio: 'manual', horasAtras: HORAS_ATRAS + 1 });
    await mensagem({ direcao: 'saida', tipoEnvio: 'ia', horasAtras: HORAS_ATRAS });
    expect(await inativas()).toEqual([]);

    const devolver = () => prisma.$executeRaw`
      UPDATE modulo_atendimento.conversas SET bot_devolvido_em = CURRENT_TIMESTAMP
      WHERE tenant_id = ${tenantA}::uuid AND id = ${conversa}::uuid
    `;

    await devolver();
    expect(await inativas()).toHaveLength(1);

    // A última rodada depois da devolução transbordou (gancho falhou, sem aguardando_humano).
    const doCliente = await mensagem({ horasAtras: HORAS_ATRAS + 1 });

    await prisma.$executeRaw`
      INSERT INTO modulo_atendimento.rodadas_bot
        (tenant_id, conversa_id, mensagem_id, estado, decisao, tentativa_em, created_at)
      VALUES (${tenantA}::uuid, ${conversa}::uuid, ${doCliente}::uuid, 'concluida', 'transbordar',
              CURRENT_TIMESTAMP, CURRENT_TIMESTAMP + interval '1 second')
    `;

    await mensagem({ direcao: 'saida', tipoEnvio: 'ia', horasAtras: HORAS_ATRAS });
    expect(await inativas()).toEqual([]);

    await prisma.$executeRaw`
      UPDATE modulo_atendimento.conversas
      SET bot_devolvido_em = CURRENT_TIMESTAMP + interval '2 seconds'
      WHERE tenant_id = ${tenantA}::uuid AND id = ${conversa}::uuid
    `;

    expect(await inativas()).toHaveLength(1);

    // Pausa com prazo: modo `desativado` com o modo de antes guardado.
    await prisma.$executeRaw`
      UPDATE modulo_atendimento.conversas
      SET modo_ia = 'desativado', modo_ia_antes_da_pausa = 'autopilot',
          bot_pausado_ate = CURRENT_TIMESTAMP + interval '1 hour'
      WHERE tenant_id = ${tenantA}::uuid AND id = ${conversa}::uuid
    `;

    expect(await inativas()).toEqual([]);
  });
});
