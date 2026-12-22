/* eslint-disable no-magic-numbers -- casos de banco usam minutos, horas e datas literais */
import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '#api/app.js';
import { encerrarCache } from '#core/cache/cache.js';
import { getAdminClient } from '#core/db/tenantClient.js';
import { obterApiPublica } from '#core/registry/modules.js';
import { invalidarFeatures } from '#core/tenant/feature-flags.js';
import { HTTP_STATUS } from '#shared/constants/index.js';

import { reconciliarTenant } from '../crm/services/reconcile.service.js';
import { AGENDA_FEATURES, MODULO_AGENDA } from './constants.js';
import { definirExpediente } from './services/expediente.service.js';
import { criarRecurso } from './services/recursos.service.js';
import { criarServico, definirRecursosDoServico } from './services/servicos.service.js';

/**
 * S3-A02 no banco (CRM_DB_TESTS=1): o vínculo da reserva com o negócio. Zero, um ou vários
 * negócios em aberto, a lista do painel do negócio, remarcar e cancelar mantendo o vínculo, o
 * negócio intacto, funil oculto e o isolamento entre tenants.
 *
 * GRAVA no banco de `DATABASE_URL` (tenants SMOKE, apagados no fim).
 */
const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const UM_DIA_MS = 86_400_000;
const TAMANHO_SUFIXO = 8;

/** Daqui a `dias` dias, às 15 h UTC. */
const emDias = (dias) => {
  const data = new Date(Date.now() + dias * UM_DIA_MS);

  data.setUTCHours(15, 0, 0, 0);

  return data.toISOString();
};

rodar('reserva vinculada ao negócio (CRM_DB_TESTS=1)', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const tenants = [
    { id: randomUUID(), dono: randomUUID() },
    { id: randomUUID(), dono: randomUUID() },
  ];
  const [a, b] = tenants;
  const operadorId = randomUUID();
  let app;
  let recurso;
  let servico;

  async function chamar(method, url, payload, { papel = 'DONO', de = a, userId = de.dono } = {}) {
    const token = app.jwt.access.sign({ tenantId: de.id, userId, role: papel });
    const resposta = await app.inject({
      method,
      url,
      payload,
      headers: { authorization: `Bearer ${token}` },
    });
    const corpo = resposta.body ? JSON.parse(resposta.body) : null;

    return { status: resposta.statusCode, corpo, dados: corpo?.data };
  }

  const ok = async (promessa, status = HTTP_STATUS.OK) => {
    const resposta = await promessa;

    expect(resposta.status, JSON.stringify(resposta.corpo)).toBe(status);

    return resposta.dados;
  };

  const novaPessoa = async () =>
    (
      await ok(
        chamar('POST', '/crm/leads', {
          nome: 'Maria Vínculo',
          email: `${randomUUID()}@smoke.test`,
        }),
        HTTP_STATUS.CREATED,
      )
    ).id;

  const negocios = (pessoaId) => ok(chamar('GET', `/crm/leads/${pessoaId}/oportunidades`));
  const unica = (pessoaId, tenantId = a.id) =>
    obterApiPublica('crm').oportunidadeAbertaUnicaDaPessoa(tenantId, pessoaId);
  const doNegocio = (id, opcoes) =>
    chamar('GET', `/agenda/oportunidades/${id}/reservas`, undefined, opcoes);
  const reservar = (pessoaId, oportunidadeId, dias) =>
    obterApiPublica('agenda').reservarHorario(a.id, {
      recursoId: recurso.id,
      servicoId: servico.id,
      pessoaId,
      oportunidadeId,
      inicio: emDias(dias),
      origem: 'bot',
      chaveDeIdempotencia: randomUUID(),
    });

  beforeAll(async () => {
    for (const { id, dono } of tenants) {
      await prisma.tenant.create({
        data: { id, nome: 'SMOKE vínculo', subdomain: `smoke-vnc-${id.slice(0, TAMANHO_SUFIXO)}` },
      });

      await prisma.usuario.create({
        data: {
          id: dono,
          tenantId: id,
          nome: 'Dono',
          email: `${dono}@smoke.test`,
          senhaHash: 'test',
          role: 'DONO',
        },
      });

      await prisma.tenantModule.createMany({
        data: [
          { tenantId: id, moduleKey: 'crm' },
          { tenantId: id, moduleKey: MODULO_AGENDA },
        ],
      });

      await prisma.tenantModuleFeature.create({
        data: { tenantId: id, moduleKey: MODULO_AGENDA, featureKey: AGENDA_FEATURES.BASE },
      });

      await invalidarFeatures(id);
      await reconciliarTenant(id);
    }

    await prisma.usuario.create({
      data: {
        id: operadorId,
        tenantId: a.id,
        nome: 'Operador',
        email: `${operadorId}@smoke.test`,
        senhaHash: 'test',
        role: 'OPERADOR',
      },
    });

    app = await buildApp({
      config: {
        APP_NAME: 'agenda-vinculo',
        NODE_ENV: 'test',
        CORS_ORIGIN: '*',
        JWT_SECRET: 'local-test-secret-access-only',
        JWT_REFRESH_SECRET: 'local-test-secret-refresh-only',
      },
    });

    recurso = await criarRecurso(a.id, {
      tipo: 'profissional',
      nome: 'Dra. Ana',
      descricao: null,
      usuarioId: null,
      unidadeId: null,
      ativo: true,
    });

    servico = await criarServico(a.id, {
      nome: 'Consulta',
      descricao: null,
      duracaoMinutos: 30,
      intervaloMinutos: 0,
      ativo: true,
    });

    await definirRecursosDoServico(a.id, servico.id, [recurso.id]);

    await definirExpediente(
      a.id,
      recurso.id,
      [0, 1, 2, 3, 4, 5, 6].map((diaSemana) => ({ diaSemana, inicio: 360, fim: 1320 })),
    );
  });

  afterAll(async () => {
    const ids = tenants.map((t) => t.id);

    await app?.close();
    await prisma.$executeRaw`DELETE FROM modulo_crm.leads WHERE tenant_id = ANY (${ids}::uuid[])`;
    await prisma.tenant.deleteMany({ where: { id: { in: ids } } });
    await encerrarCache();
  });

  it('um negócio em aberto é o vínculo; dois ou nenhum ficam sem; outro tenant não vê', async () => {
    const pessoaId = await novaPessoa();
    const [primeiro] = await negocios(pessoaId);

    expect(await unica(pessoaId)).toBe(primeiro.id);
    expect(await unica(pessoaId, b.id)).toBeNull();

    const segundo = await ok(
      chamar('POST', `/crm/leads/${pessoaId}/oportunidades`, { pipelineId: primeiro.pipelineId }),
      HTTP_STATUS.CREATED,
    );

    expect(await unica(pessoaId)).toBeNull();

    await ok(chamar('POST', `/crm/oportunidades/${segundo.id}/excluir`));
    await ok(chamar('POST', `/crm/oportunidades/${primeiro.id}/excluir`));

    expect(await unica(pessoaId)).toBeNull();
  });

  it('o painel lista o vínculo; remarcar mantém; cancelar vai para o histórico; negócio intacto', async () => {
    const pessoaId = await novaPessoa();
    const [negocio] = await negocios(pessoaId);
    const { reserva } = await reservar(pessoaId, negocio.id, 2);

    await reservar(pessoaId, null, 3);

    expect(reserva.oportunidadeId).toBe(negocio.id);

    let lista = await ok(doNegocio(negocio.id));

    expect(lista.proximas.map((r) => r.id)).toEqual([reserva.id]);
    expect(lista.passadas).toEqual([]);

    await ok(chamar('POST', `/agenda/reservas/${reserva.id}/remarcar`, { inicio: emDias(4) }));
    lista = await ok(doNegocio(negocio.id));

    expect(lista.proximas).toMatchObject([{ id: reserva.id, oportunidadeId: negocio.id }]);

    await ok(chamar('POST', `/agenda/reservas/${reserva.id}/cancelar`));
    lista = await ok(doNegocio(negocio.id));

    expect(lista.proximas).toEqual([]);

    expect(lista.passadas).toMatchObject([
      { id: reserva.id, estado: 'cancelada', oportunidadeId: negocio.id },
    ]);

    const [depois] = await negocios(pessoaId);

    expect(depois.status).toBe(negocio.status);
  });

  it('pela equipe: único vincula, vários ficam sem, o escolhido vale e o de outra pessoa é 404', async () => {
    const pessoaId = await novaPessoa();
    const [negocio] = await negocios(pessoaId);
    const [alheio] = await negocios(await novaPessoa());
    const agendar = (dias, extra = {}) =>
      chamar('POST', '/agenda/reservas', {
        pessoaId,
        recursoId: recurso.id,
        servicoId: servico.id,
        inicio: emDias(dias),
        ...extra,
      });
    const feita = async (dias, extra) =>
      (await ok(agendar(dias, extra), HTTP_STATUS.CREATED)).reserva.oportunidadeId;

    expect(await feita(10)).toBe(negocio.id);

    const segundo = await ok(
      chamar('POST', `/crm/leads/${pessoaId}/oportunidades`, { pipelineId: negocio.pipelineId }),
      HTTP_STATUS.CREATED,
    );

    expect(await feita(11)).toBeNull();
    expect(await feita(12, { oportunidadeId: segundo.id })).toBe(segundo.id);
    expect((await agendar(13, { oportunidadeId: alheio.id })).status).toBe(HTTP_STATUS.NOT_FOUND);

    const [depois] = (await negocios(pessoaId)).filter((item) => item.id === segundo.id);

    expect(depois.status).toBe(segundo.status);
  });

  it('isolamento e visibilidade: outro tenant e funil oculto ao operador são 404', async () => {
    const pessoaId = await novaPessoa();
    const [negocio] = await negocios(pessoaId);

    await reservar(pessoaId, negocio.id, 5);

    expect((await doNegocio(negocio.id, { de: b })).status).toBe(HTTP_STATUS.NOT_FOUND);
    expect((await doNegocio(randomUUID())).status).toBe(HTTP_STATUS.NOT_FOUND);
    expect((await doNegocio('abc')).status).toBe(HTTP_STATUS.BAD_REQUEST);

    const operador = { papel: 'OPERADOR', userId: operadorId };

    expect((await doNegocio(negocio.id, operador)).status).toBe(HTTP_STATUS.OK);

    await ok(
      chamar('PUT', `/crm/configuracoes/pipelines/${negocio.pipelineId}`, {
        visivelOperador: false,
      }),
    );

    expect((await doNegocio(negocio.id, operador)).status).toBe(HTTP_STATUS.NOT_FOUND);
    expect((await doNegocio(negocio.id)).status).toBe(HTTP_STATUS.OK);
  });
});
