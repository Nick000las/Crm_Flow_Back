/* eslint-disable no-magic-numbers -- prazos e datas de fixture */
import { randomInt, randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildApp } from '#api/app.js';
import { MODULES } from '#api/modules.js';
import { signAccessToken } from '#core/auth/jwt.js';
import { encerrarCache } from '#core/cache/cache.js';
import { loadEnv } from '#core/config/env.js';
import { getAdminClient } from '#core/db/tenantClient.js';
import { registrarModulos } from '#core/registry/modules.js';
import { invalidarFeatures } from '#core/tenant/feature-flags.js';
import { TenantManagement } from '#core/tenant/management.js';
import { invalidarAcessoModulo } from '#core/tenant/module-access.js';
import { garantirUsuarioBot } from '#core/tenant/usuario-bot.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';

import { substituirHorarioSemanal } from '../conhecimento/adapters/horario.repository.js';
import { definirRoteamento } from '../roteamento/services/equipes.service.js';
import { devolverAFila, listarEsperasDasConversas } from './adapters/sla.repository.js';
import { slaDasConversas } from './services/selo.service.js';
import { definirSla, obterSla, varrerSlaDoTenant } from './services/sla.service.js';

/**
 * S3-C04 e S3-C05 contra o Postgres (migration 0211): desligado por padrão, quem conta como
 * esperando, o sino, o reencaminhamento, as corridas (resposta junto, duas varreduras), sem
 * ping-pong, as rotas e o isolamento entre tenants.
 *
 * GRAVA no banco de `DATABASE_URL` (tenants SMOKE, apagados no fim): só roda com `CRM_DB_TESTS=1`.
 */
const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

rodar('Prazo de primeira resposta no banco (CRM_DB_TESTS=1)', { timeout: 120_000 }, () => {
  const prisma = getAdminClient();
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const dona = randomUUID();
  const ana = randomUUID();
  const bia = randomUUID();
  const donoB = randomUUID();
  const canais = {};
  const tokens = {};
  let app;

  const leitor = (userId = dona, tenantId = tenantA) => ({ tenantId, userId, role: ROLES.DONO });
  const minutosAtras = (minutos) => new Date(Date.now() - minutos * 60_000);

  const conversa = async ({ dono = null, tenantId = tenantA } = {}) => {
    const [{ id: contatoId }] = await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.contatos_canal (tenant_id, canal_id, identificador_externo)
      VALUES (${tenantId}::uuid, ${canais[tenantId]}::uuid, ${`55119${randomInt(1_000_000_000)}`})
      RETURNING id::text`;
    const [{ id }] = await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.conversas
        (tenant_id, canal_id, contato_id, janela_24h_expira_em, ultima_mensagem_em, status,
         usuario_atribuido_id)
      VALUES (${tenantId}::uuid, ${canais[tenantId]}::uuid, ${contatoId}::uuid,
              now() + interval '1 day', now(), 'aberta', ${dono}::uuid)
      RETURNING id::text`;

    return id;
  };

  const mensagem = (
    conversaId,
    { minutos, direcao = 'entrada', tipoEnvio = null, usuarioId = null, status = 'enviado' },
    cliente = prisma,
  ) => cliente.$executeRaw`
    INSERT INTO modulo_atendimento.mensagens
      (tenant_id, conversa_id, canal_id, direcao, tipo, tipo_envio, usuario_id, conteudo,
       status_entrega, created_at)
    VALUES (${tenantA}::uuid, ${conversaId}::uuid, ${canais[tenantA]}::uuid, ${direcao}, 'texto',
            ${tipoEnvio}, ${usuarioId}::uuid, 'x', ${status},
            ${minutosAtras(minutos).toISOString()}::timestamptz AT TIME ZONE 'UTC')`;

  /** Liga o prazo e finge que foi ligado há um dia. */
  const ligar = async ({ reencaminhar = false, maximo = 1 } = {}) => {
    await definirSla(leitor(), {
      prazoMinutos: 30,
      reencaminhar,
      maxReencaminhamentos: maximo,
    });

    await prisma.$executeRaw`
      UPDATE modulo_atendimento.sla_config
      SET ativo_desde = now() - interval '1 day',
          reencaminhar_desde = CASE WHEN reencaminhar THEN now() - interval '1 day' END
      WHERE tenant_id = ${tenantA}::uuid`;
  };

  const roteamento = () => definirRoteamento(leitor(), { ativo: true, limitePadrao: null });
  const donoDe = async (id) => {
    const [linha] = await prisma.$queryRaw`
      SELECT usuario_atribuido_id::text AS dono FROM modulo_atendimento.conversas
      WHERE id = ${id}::uuid`;

    return linha.dono;
  };
  const eventosDe = (id) => prisma.$queryRaw`
    SELECT tipo, de_usuario_id::text AS de, para_usuario_id::text AS para
    FROM modulo_atendimento.conversa_eventos WHERE conversa_id = ${id}::uuid
    ORDER BY created_at, id`;
  const sino = async (tipo) => {
    const linhas = await prisma.$queryRaw`
      SELECT usuario_id::text AS usuario FROM notificacoes
      WHERE tenant_id = ${tenantA}::uuid AND tipo = ${tipo}`;

    return linhas.map((linha) => linha.usuario).sort();
  };
  const varrer = () => varrerSlaDoTenant(tenantA, new Date());
  const esperando = async (ids) =>
    (await listarEsperasDasConversas(tenantA, ids)).map((espera) => espera.conversaId);
  /** Faz a entrega ao dono atual parecer antiga. */
  const envelhecer = (id) => prisma.$executeRaw`
    UPDATE modulo_atendimento.conversa_eventos SET created_at = created_at - interval '45 minutes'
    WHERE conversa_id = ${id}::uuid AND tipo <> 'reencaminhamento'`;

  beforeAll(async () => {
    registrarModulos(MODULES);

    for (const [id, dono] of [
      [tenantA, dona],
      [tenantB, donoB],
    ]) {
      await prisma.tenant.create({
        data: { id, nome: 'SMOKE sla C04', subdomain: `smoke-c04-${id.slice(0, 8)}` },
      });

      await prisma.usuario.create({
        data: {
          id: dono,
          tenantId: id,
          nome: 'Dona',
          email: `${dono}@smoke.test`,
          role: ROLES.DONO,
        },
      });

      await prisma.tenantModule.createMany({
        data: ['atendimento', 'crm'].map((moduleKey) => ({ tenantId: id, moduleKey })),
      });

      await TenantManagement.atualizarFeaturesTenant(id, [
        'atendimento.canal_whatsapp',
        'atendimento.inbox',
      ]);

      await garantirUsuarioBot(id);
      await invalidarFeatures(id);
      await invalidarAcessoModulo(id);

      const [{ id: canal }] = await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.canais (tenant_id, tipo, nome, phone_number_id, estado)
        VALUES (${id}::uuid, 'whatsapp', 'Canal SMOKE', ${`95${randomInt(1_000_000_000)}`}, 'ativo')
        RETURNING id::text`;

      canais[id] = canal;
    }

    for (const [id, nome] of [
      [ana, 'Ana'],
      [bia, 'Bia'],
    ]) {
      await prisma.usuario.create({
        data: {
          id,
          tenantId: tenantA,
          nome,
          email: `${id}@smoke.test`,
          role: ROLES.OPERADOR,
          ativo: true,
        },
      });
    }

    app = await buildApp({
      config: loadEnv({
        NODE_ENV: 'test',
        JWT_SECRET: 'access-secret-with-at-least-32-characters',
        JWT_REFRESH_SECRET: 'refresh-secret-with-at-least-32-characters',
      }),
      logger: false,
    });

    tokens.dona = signAccessToken(app, { tenantId: tenantA, userId: dona, role: 'DONO' });
    tokens.ana = signAccessToken(app, { tenantId: tenantA, userId: ana, role: 'OPERADOR' });
    tokens.donoB = signAccessToken(app, { tenantId: tenantB, userId: donoB, role: 'DONO' });
  });

  beforeEach(async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});

    for (const tabela of [
      'conversas',
      'sla_config',
      'roteamento_config',
      'filas',
      'atendentes',
      'horario_atendimento',
    ]) {
      await prisma.$executeRawUnsafe(
        `DELETE FROM modulo_atendimento.${tabela} WHERE tenant_id IN ('${tenantA}', '${tenantB}')`,
      );
    }

    await prisma.$executeRaw`DELETE FROM notificacoes WHERE tenant_id = ${tenantA}::uuid`;
  });

  afterAll(async () => {
    await prisma.$executeRaw`DELETE FROM modulo_atendimento.conversas
      WHERE tenant_id IN (${tenantA}::uuid, ${tenantB}::uuid)`;

    await prisma.tenant.deleteMany({ where: { id: { in: [tenantA, tenantB] } } });
    await app?.close();
    await encerrarCache();
  });

  it('desligado por padrão: sem selo, sem aviso, sem troca', async () => {
    await roteamento();

    const id = await conversa({ dono: ana });

    await mensagem(id, { minutos: 500 });

    expect((await slaDasConversas(tenantA, [id])).size).toBe(0);
    expect(await varrer()).toEqual({ avisos: 0, reencaminhadas: 0, falhas: 0 });
    expect(await donoDe(id)).toBe(ana);
    expect(await obterSla(leitor())).toMatchObject({ prazoMinutos: null, reencaminhar: false });
  });

  it('só espera quem não teve resposta de uma pessoa', async () => {
    await ligar();

    const [pendente, comBot, comPessoa, soAutomacao, falhou, transbordada, respondida] = [
      await conversa(),
      await conversa(),
      await conversa(),
      await conversa(),
      await conversa(),
      await conversa(),
      await conversa(),
    ];
    const saida = (extra) => ({ direcao: 'saida', minutos: 5, ...extra });

    for (const id of [pendente, comBot, comPessoa, soAutomacao, falhou, transbordada, respondida]) {
      await mensagem(id, { minutos: 40 });
    }

    await mensagem(comBot, saida({ tipoEnvio: 'ia' }));
    await mensagem(comPessoa, saida({ tipoEnvio: 'manual', usuarioId: ana }));
    // Depois da primeira resposta, uma nova pergunta não reabre o prazo.
    await mensagem(comPessoa, { minutos: 1 });
    await mensagem(soAutomacao, saida({ tipoEnvio: 'automacao' }));
    await mensagem(falhou, saida({ tipoEnvio: 'manual', usuarioId: ana, status: 'falhou' }));
    await mensagem(transbordada, saida({ tipoEnvio: 'ia' }));
    await mensagem(respondida, saida({ tipoEnvio: 'manual', usuarioId: ana }));

    for (const id of [transbordada, respondida]) {
      await prisma.$executeRaw`
        UPDATE modulo_atendimento.conversas
        SET aguardando_humano_desde = ${minutosAtras(20).toISOString()}::timestamptz AT TIME ZONE 'UTC',
            transbordo_gatilho = 'regra', transbordo_motivo = 'x'
        WHERE id = ${id}::uuid`;
    }

    const ids = [pendente, comBot, comPessoa, soAutomacao, falhou, transbordada, respondida];

    expect((await esperando(ids)).sort()).toEqual(
      [pendente, soAutomacao, falhou, transbordada].sort(),
    );

    const selo = (await slaDasConversas(tenantA, ids)).get(pendente);

    expect(Date.parse(selo.prazoEm) - Date.parse(selo.desde)).toBe(30 * 60_000);
    expect(Date.parse(selo.pertoEm) - Date.parse(selo.desde)).toBe(24 * 60_000);
  });

  it('o que já estava parado antes de ligar não conta', async () => {
    const id = await conversa({ dono: ana });

    await mensagem(id, { minutos: 100 });
    await definirSla(leitor(), { prazoMinutos: 30, reencaminhar: false, maxReencaminhamentos: 1 });

    expect((await slaDasConversas(tenantA, [id])).size).toBe(0);
    expect((await varrer()).avisos).toBe(0);
  });

  it('sino: perto para o dono, estourado para o dono e a gestão, sem repetir', async () => {
    await ligar();

    const id = await conversa({ dono: ana });

    await mensagem(id, { minutos: 26 });
    await Promise.all([varrer(), varrer()]);

    expect(await sino('sla_perto')).toEqual([ana]);
    expect(await sino('sla_estourado')).toEqual([]);

    await prisma.$executeRaw`UPDATE modulo_atendimento.mensagens
      SET created_at = created_at - interval '10 minutes' WHERE conversa_id = ${id}::uuid`;

    await varrer();
    await varrer();

    expect(await sino('sla_estourado')).toEqual([ana, dona].sort());
  });

  it('reencaminha uma vez, mesmo com duas varreduras juntas, e respeita o máximo', async () => {
    await roteamento();
    await ligar({ reencaminhar: true });

    const id = await conversa({ dono: ana });

    await mensagem(id, { minutos: 40 });

    const rodadas = await Promise.all([varrer(), varrer(), varrer()]);

    expect(rodadas.reduce((soma, rodada) => soma + rodada.reencaminhadas, 0)).toBe(1);

    const novo = await donoDe(id);

    expect([bia, dona]).toContain(novo);

    expect(await eventosDe(id)).toEqual([
      { tipo: 'reencaminhamento', de: ana, para: null },
      { tipo: 'roteamento', de: null, para: novo },
    ]);

    const [{ total }] = await prisma.$queryRaw`
      SELECT count(*)::int AS total FROM modulo_atendimento.atendimento_event
      WHERE tenant_id = ${tenantA}::uuid AND tipo = 'conversa.atribuida'
        AND payload->>'conversaId' = ${id}`;

    expect(total).toBe(2);
    expect(await sino('conversa_reencaminhada')).toEqual([ana]);

    // O novo dono tem o prazo todo; depois do máximo, ninguém mais tira dele.
    expect((await varrer()).reencaminhadas).toBe(0);
    await envelhecer(id);
    expect((await varrer()).reencaminhadas).toBe(0);
    expect(await donoDe(id)).toBe(novo);
  });

  it('sem ping-pong: quem já deixou passar não recebe de novo', async () => {
    await roteamento();

    await prisma.$executeRaw`DELETE FROM modulo_atendimento.fila_membros
      WHERE tenant_id = ${tenantA}::uuid AND usuario_id = ${dona}::uuid`;

    await ligar({ reencaminhar: true, maximo: 5 });

    const id = await conversa({ dono: ana });

    await mensagem(id, { minutos: 40 });
    await varrer();
    expect(await donoDe(id)).toBe(bia);

    await envelhecer(id);
    expect((await varrer()).reencaminhadas).toBe(1);
    expect(await donoDe(id)).toBeNull();
    expect((await varrer()).reencaminhadas).toBe(0);
  });

  it('resposta chegando junto: a devolução espera a gravação e não tira a conversa', async () => {
    await roteamento();
    await ligar({ reencaminhar: true });

    const id = await conversa({ dono: ana });

    await mensagem(id, { minutos: 40 });

    const [espera] = await listarEsperasDasConversas(tenantA, [id]);
    let gravou;
    const inserida = new Promise((resolve) => {
      gravou = resolve;
    });
    const resposta = prisma.$transaction(
      async (tx) => {
        await mensagem(
          id,
          { minutos: 0, direcao: 'saida', tipoEnvio: 'manual', usuarioId: ana },
          tx,
        );

        gravou();
        await tx.$executeRaw`SELECT pg_sleep(1.5)::text`;
      },
      { timeout: 20_000 },
    );

    await inserida;

    const devolvida = await devolverAFila(tenantA, { espera, maximo: 1, nota: 'x' });

    await resposta;

    expect(devolvida).toBe(false);
    expect(await donoDe(id)).toBe(ana);
    expect(await eventosDe(id)).toEqual([]);
  });

  it('dono trocado à mão entre a leitura e a devolução: não mexe', async () => {
    await ligar();

    const id = await conversa({ dono: ana });

    await mensagem(id, { minutos: 40 });

    const [espera] = await listarEsperasDasConversas(tenantA, [id]);

    await prisma.$executeRaw`UPDATE modulo_atendimento.conversas
      SET usuario_atribuido_id = ${bia}::uuid WHERE id = ${id}::uuid`;

    expect(await devolverAFila(tenantA, { espera, maximo: 1, nota: 'x' })).toBe(false);
    expect(await donoDe(id)).toBe(bia);
  });

  it('fora do horário não reencaminha', async () => {
    await roteamento();
    await ligar({ reencaminhar: true });

    const id = await conversa({ dono: ana });

    await mensagem(id, { minutos: 3 * 24 * 60 });

    await prisma.$executeRaw`UPDATE modulo_atendimento.sla_config
      SET ativo_desde = now() - interval '10 days', reencaminhar_desde = now() - interval '10 days'
      WHERE tenant_id = ${tenantA}::uuid`;

    // Aberto só num dia da semana que não é hoje.
    await substituirHorarioSemanal(tenantA, [
      { dia: (new Date().getUTCDay() + 3) % 7, inicio: '00:00', fim: '23:59' },
    ]);

    expect((await varrer()).reencaminhadas).toBe(0);
    expect(await donoDe(id)).toBe(ana);
  });

  it('rotas: só o DONO muda, corpo estrito e cada tenant vê o seu', async () => {
    const pedir = (quem, method, payload) =>
      app.inject({
        method,
        url: '/atendimento/sla',
        payload,
        headers: { authorization: `Bearer ${tokens[quem]}` },
      });
    const corpo = { prazoMinutos: 30 };

    expect((await pedir('ana', 'PUT', corpo)).statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    expect((await pedir('dona', 'PUT', { ...corpo, x: 1 })).statusCode).toBe(400);
    expect((await pedir('dona', 'PUT', { prazoMinutos: 1 })).statusCode).toBe(400);

    expect(
      (await pedir('dona', 'PUT', { prazoMinutos: null, reencaminhar: true })).statusCode,
    ).toBe(400);

    expect((await pedir('dona', 'PUT', { ...corpo, reencaminhar: true })).statusCode).toBe(409);
    expect((await pedir('dona', 'PUT', corpo)).statusCode).toBe(200);
    expect((await pedir('donoB', 'GET')).json().data.prazoMinutos).toBeNull();
    expect((await pedir('dona', 'GET')).json().data.prazoMinutos).toBe(30);
  });
});
