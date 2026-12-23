/* eslint-disable no-magic-numbers -- casos de banco usam minutos, horas e datas literais */
import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '#api/app.js';
import { encerrarCache } from '#core/cache/cache.js';
import { getAdminClient } from '#core/db/tenantClient.js';
import { invalidarFeatures } from '#core/tenant/feature-flags.js';
import { HTTP_STATUS } from '#shared/constants/index.js';

import { reconciliarTenant } from '../crm/services/reconcile.service.js';
import { AGENDA_FEATURES, MODULO_AGENDA } from './constants.js';
import { definirExpediente } from './services/expediente.service.js';
import { entrarNaListaDeEspera } from './services/lista-de-espera.service.js';
import { criarRecurso } from './services/recursos.service.js';
import { criarServico, definirRecursosDoServico } from './services/servicos.service.js';

/**
 * S2-B08 no banco (CRM_DB_TESTS=1): as rotas da equipe sobre o C14 (listar por pessoa, agendar,
 * cancelar e remarcar), com a visibilidade da pessoa (funil oculto ao operador vira 404), o
 * isolamento entre tenants, a atividade na linha do tempo (melhor esforço), a idempotência e o
 * horário ocupado. A lista de espera segue a mesma visibilidade.
 *
 * GRAVA no banco de `DATABASE_URL` (tenants SMOKE, apagados no fim).
 */
const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const UM_DIA_MS = 86_400_000;
const TAMANHO_SUFIXO = 8;

/** Daqui a `dias` dias, às `hora` UTC (dentro do expediente de 6 h às 22 h em São Paulo). */
const emDias = (dias, hora = 15) => {
  const data = new Date(Date.now() + dias * UM_DIA_MS);

  data.setUTCHours(hora, 0, 0, 0);

  return data.toISOString();
};

rodar('reservas da equipe na ficha da pessoa (CRM_DB_TESTS=1)', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const tenantId = randomUUID();
  const outroTenantId = randomUUID();
  const donoId = randomUUID();
  const operadorId = randomUUID();
  const outroDonoId = randomUUID();
  let app;
  let recurso;
  let servico;
  let pessoaId;
  let pessoaOcultaId;
  let funilOculto;

  async function chamar(
    method,
    url,
    payload,
    { papel = 'DONO', userId = donoId, tenant = tenantId } = {},
  ) {
    const token = app.jwt.access.sign({ tenantId: tenant, userId, role: papel });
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

  const operador = { papel: 'OPERADOR', userId: operadorId };
  const lista = (id, opcoes) => chamar('GET', `/agenda/pessoas/${id}/reservas`, undefined, opcoes);
  const agendar = (extra = {}, opcoes) =>
    chamar(
      'POST',
      '/agenda/reservas',
      {
        pessoaId,
        recursoId: recurso.id,
        servicoId: servico.id,
        inicio: emDias(2),
        ...extra,
      },
      opcoes,
    );

  async function criarTenant(id, dono, features) {
    await prisma.tenant.create({
      data: { id, nome: 'SMOKE reservas', subdomain: `smoke-rsv-${id.slice(0, TAMANHO_SUFIXO)}` },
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

    for (const [moduleKey, featureKey] of features) {
      await prisma.tenantModuleFeature.create({ data: { tenantId: id, moduleKey, featureKey } });
    }

    await invalidarFeatures(id);
    await reconciliarTenant(id);
  }

  beforeAll(async () => {
    await criarTenant(tenantId, donoId, [
      [MODULO_AGENDA, AGENDA_FEATURES.BASE],
      ['crm', 'crm.atividades'],
    ]);

    await criarTenant(outroTenantId, outroDonoId, [[MODULO_AGENDA, AGENDA_FEATURES.BASE]]);

    await prisma.usuario.create({
      data: {
        id: operadorId,
        tenantId,
        nome: 'Operador',
        email: `${operadorId}@smoke.test`,
        senhaHash: 'test',
        role: 'OPERADOR',
      },
    });

    app = await buildApp({
      config: {
        APP_NAME: 'agenda-reservas',
        NODE_ENV: 'test',
        CORS_ORIGIN: '*',
        JWT_SECRET: 'local-test-secret-access-only',
        JWT_REFRESH_SECRET: 'local-test-secret-refresh-only',
      },
    });

    recurso = await criarRecurso(tenantId, {
      tipo: 'profissional',
      nome: 'Dra. Ana',
      descricao: null,
      usuarioId: null,
      unidadeId: null,
      ativo: true,
    });

    servico = await criarServico(tenantId, {
      nome: 'Consulta',
      descricao: null,
      duracaoMinutos: 30,
      intervaloMinutos: 0,
      ativo: true,
    });

    await definirRecursosDoServico(tenantId, servico.id, [recurso.id]);

    await definirExpediente(
      tenantId,
      recurso.id,
      [0, 1, 2, 3, 4, 5, 6].map((diaSemana) => ({ diaSemana, inicio: 360, fim: 1320 })),
    );

    pessoaId = (
      await ok(
        chamar('POST', '/crm/leads', {
          nome: 'Maria Agenda',
          email: `${randomUUID()}@smoke.test`,
        }),
        HTTP_STATUS.CREATED,
      )
    ).id;

    // Pessoa cujo único negócio fica num funil oculto ao operador.
    funilOculto = await ok(
      chamar('POST', '/crm/configuracoes/pipelines', { nome: 'Reservado', tipo: 'sales' }),
      HTTP_STATUS.CREATED,
    );

    pessoaOcultaId = (
      await ok(
        chamar('POST', '/crm/leads', { nome: 'Oculta', email: `${randomUUID()}@smoke.test` }),
        HTTP_STATUS.CREATED,
      )
    ).id;
  });

  afterAll(async () => {
    for (const id of [tenantId, outroTenantId]) {
      await prisma.$executeRaw`DELETE FROM modulo_agenda.reserva WHERE tenant_id = ${id}::uuid`;
      await prisma.$executeRaw`DELETE FROM modulo_crm.crm_deal WHERE tenant_id = ${id}::uuid`;
      await prisma.$executeRaw`DELETE FROM modulo_crm.leads WHERE tenant_id = ${id}::uuid`;
      await prisma.$executeRaw`DELETE FROM modulo_crm.crm_event WHERE tenant_id = ${id}::uuid`;
      await prisma.tenant.deleteMany({ where: { id } });
    }

    await app?.close();
    await encerrarCache();
  });

  it('sem reservas: listas vazias com o fuso do tenant', async () => {
    const dados = await ok(lista(pessoaId));

    expect(dados).toMatchObject({ proximas: [], passadas: [] });
    expect(dados.fuso).toBeTruthy();
  });

  it('agenda: 201, confirmada, origem equipe, com nomes e atividade na linha do tempo', async () => {
    const dados = await ok(agendar({ chaveDeIdempotencia: 'chave-1' }), HTTP_STATUS.CREATED);

    expect(dados.criada).toBe(true);
    expect(dados.atividadeRegistrada).toBe(true);

    expect(dados.reserva).toMatchObject({
      pessoaId,
      recursoId: recurso.id,
      servicoId: servico.id,
      estado: 'confirmada',
      origem: 'equipe',
      criadoPorId: donoId,
      recursoNome: 'Dra. Ana',
      servicoNome: 'Consulta',
    });

    const proximas = (await ok(lista(pessoaId))).proximas;

    expect(proximas.map((reserva) => reserva.id)).toEqual([dados.reserva.id]);

    const atividades = await ok(chamar('GET', `/crm/leads/${pessoaId}/atividades`));
    const titulos = JSON.stringify(atividades);

    expect(titulos).toContain('Agendamento: Consulta com Dra. Ana');
  });

  it('a mesma chave devolve a mesma reserva (200, criada: false)', async () => {
    const repetida = await ok(agendar({ chaveDeIdempotencia: 'chave-1' }));

    expect(repetida.criada).toBe(false);
    expect((await ok(lista(pessoaId))).proximas).toHaveLength(1);
  });

  it('horário ocupado: 409 com o motivo', async () => {
    const resposta = await agendar({ inicio: emDias(2), chaveDeIdempotencia: 'chave-2' });

    expect(resposta.status).toBe(HTTP_STATUS.CONFLICT);
    expect(resposta.corpo.error.details.motivo).toBe('ocupado');
  });

  it('remarca para outro horário e cancela; o cancelado vai para o histórico', async () => {
    const { reserva } = await ok(
      agendar({ inicio: emDias(3), chaveDeIdempotencia: 'chave-3' }),
      HTTP_STATUS.CREATED,
    );
    const remarcada = await ok(
      chamar('POST', `/agenda/reservas/${reserva.id}/remarcar`, { inicio: emDias(4) }),
    );

    expect(remarcada.mudou).toBe(true);
    expect(remarcada.reserva.inicio).toBe(emDias(4));

    const mesmo = await ok(
      chamar('POST', `/agenda/reservas/${reserva.id}/remarcar`, { inicio: emDias(4) }),
    );

    expect(mesmo.mudou).toBe(false);

    const cancelada = await ok(chamar('POST', `/agenda/reservas/${reserva.id}/cancelar`));

    expect(cancelada).toMatchObject({ mudou: true });

    expect(cancelada.reserva).toMatchObject({
      estado: 'cancelada',
      motivoCancelamento: 'equipe',
      canceladaPorId: donoId,
    });

    const dados = await ok(lista(pessoaId));

    expect(dados.proximas.map((item) => item.id)).not.toContain(reserva.id);
    expect(dados.passadas.map((item) => item.id)).toContain(reserva.id);

    const denovo = await ok(chamar('POST', `/agenda/reservas/${reserva.id}/cancelar`));

    expect(denovo.mudou).toBe(false);
  });

  it('o operador agenda e vê; o horário livre voltou depois do cancelamento', async () => {
    const dados = await ok(
      agendar({ inicio: emDias(3), chaveDeIdempotencia: 'chave-4' }, operador),
      HTTP_STATUS.CREATED,
    );

    expect(dados.reserva.criadoPorId).toBe(operadorId);
    expect((await ok(lista(pessoaId, operador))).proximas.length).toBeGreaterThan(1);
  });

  it('corpo inválido: 400 (início sem fuso, campo a mais)', async () => {
    expect((await agendar({ inicio: '2030-01-01T10:00' })).status).toBe(HTTP_STATUS.BAD_REQUEST);
    expect((await agendar({ total: 1 })).status).toBe(HTTP_STATUS.BAD_REQUEST);
    expect((await lista('abc')).status).toBe(HTTP_STATUS.BAD_REQUEST);
  });

  it('funil oculto ao operador: 404 para ele em listar, agendar, cancelar e remarcar', async () => {
    await ok(
      chamar('PUT', `/crm/configuracoes/pipelines/${funilOculto.id}`, { visivelOperador: false }),
    );

    // A pessoa oculta só tem negócio no funil padrão; move o negócio dela para o funil oculto.
    const [deal] = await ok(chamar('GET', `/crm/leads/${pessoaOcultaId}/oportunidades`));

    await ok(
      chamar('POST', `/crm/oportunidades/${deal.id}/mover-funil`, {
        pipelineId: funilOculto.id,
        status: await buscarPrimeiraEtapa(funilOculto.id),
        expectedUpdatedAt: deal.atualizadaEm,
      }),
    );

    try {
      const reserva = await ok(
        agendar({ pessoaId: pessoaOcultaId, inicio: emDias(5), chaveDeIdempotencia: 'oculta-1' }),
        HTTP_STATUS.CREATED,
      );

      // Lista de espera (S3-B02): a entrada da pessoa oculta não aparece nem conta, e não sai da lista.
      const naEspera = async (id) =>
        (
          await entrarNaListaDeEspera(tenantId, {
            pessoaId: id,
            servicoId: servico.id,
            dataDe: emDias(8).slice(0, 10),
            origem: 'equipe',
            chaveDeIdempotencia: randomUUID(),
          })
        ).entrada.id;
      const visivel = await naEspera(pessoaId);
      const oculta = await naEspera(pessoaOcultaId);
      const espera = async (opcoes, extra = '') => {
        const dados = await ok(
          chamar('GET', `/agenda/lista-de-espera?porPagina=1${extra}`, undefined, opcoes),
        );

        return { total: dados.total, ids: dados.itens.map((item) => item.id) };
      };
      const remover = (id, opcoes) =>
        chamar('POST', `/agenda/lista-de-espera/${id}/remover`, undefined, opcoes);

      expect(await espera(operador)).toEqual({ total: 1, ids: [visivel] });
      expect(await espera(operador, '&pagina=2')).toEqual({ total: 1, ids: [] });
      expect(await espera()).toEqual({ total: 2, ids: [oculta] });
      expect((await remover(oculta, operador)).status).toBe(HTTP_STATUS.NOT_FOUND);
      expect(await espera()).toEqual({ total: 2, ids: [oculta] });
      expect((await ok(remover(visivel, operador))).mudou).toBe(true);
      expect((await ok(remover(oculta))).mudou).toBe(true);

      expect((await lista(pessoaOcultaId, operador)).status).toBe(HTTP_STATUS.NOT_FOUND);

      expect(
        (
          await agendar(
            { pessoaId: pessoaOcultaId, inicio: emDias(6), chaveDeIdempotencia: 'oculta-2' },
            operador,
          )
        ).status,
      ).toBe(HTTP_STATUS.NOT_FOUND);

      expect(
        (
          await chamar(
            'POST',
            `/agenda/reservas/${reserva.reserva.id}/cancelar`,
            undefined,
            operador,
          )
        ).status,
      ).toBe(HTTP_STATUS.NOT_FOUND);

      expect(
        (
          await chamar(
            'POST',
            `/agenda/reservas/${reserva.reserva.id}/remarcar`,
            { inicio: emDias(7) },
            operador,
          )
        ).status,
      ).toBe(HTTP_STATUS.NOT_FOUND);

      expect((await lista(pessoaOcultaId)).status).toBe(HTTP_STATUS.OK);
    } finally {
      await ok(
        chamar('PUT', `/crm/configuracoes/pipelines/${funilOculto.id}`, { visivelOperador: true }),
      );
    }
  });

  async function buscarPrimeiraEtapa(pipelineId) {
    const funis = await ok(chamar('GET', '/crm/configuracoes/pipelines'));
    const funil = funis.find((item) => item.id === pipelineId);

    return funil.status.find((etapa) => etapa.category === 'aberto').key;
  }

  it('isolamento: outro tenant não vê nem muda; pessoa e reserva alheias são 404', async () => {
    const fora = { userId: outroDonoId, tenant: outroTenantId };
    const { reserva } = await ok(
      agendar({ inicio: emDias(8), chaveDeIdempotencia: 'iso-1' }),
      HTTP_STATUS.CREATED,
    );

    expect((await lista(pessoaId, fora)).status).toBe(HTTP_STATUS.NOT_FOUND);
    expect((await agendar({ inicio: emDias(9) }, fora)).status).toBe(HTTP_STATUS.NOT_FOUND);

    expect(
      (await chamar('POST', `/agenda/reservas/${reserva.id}/cancelar`, undefined, fora)).status,
    ).toBe(HTTP_STATUS.NOT_FOUND);

    expect(
      (await chamar('POST', `/agenda/reservas/${reserva.id}/remarcar`, { inicio: emDias(9) }, fora))
        .status,
    ).toBe(HTTP_STATUS.NOT_FOUND);
  });

  it('sem a flag agenda.base: 403', async () => {
    const sem = await chamar('GET', `/agenda/pessoas/${randomUUID()}/reservas`, undefined, {
      userId: outroDonoId,
      tenant: outroTenantId,
    });

    // O outro tenant TEM a flag; o 404 prova que passou por ela. Sem flag seria 403.
    expect(sem.status).toBe(HTTP_STATUS.NOT_FOUND);
    await prisma.tenantModuleFeature.deleteMany({ where: { tenantId: outroTenantId } });
    await invalidarFeatures(outroTenantId);

    const semFlag = await chamar('GET', `/agenda/pessoas/${randomUUID()}/reservas`, undefined, {
      userId: outroDonoId,
      tenant: outroTenantId,
    });

    expect(semFlag.status).toBe(HTTP_STATUS.FORBIDDEN);
  });
});
