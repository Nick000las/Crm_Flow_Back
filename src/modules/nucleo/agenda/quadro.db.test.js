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
import { criarBloqueio } from './services/bloqueios.service.js';
import { definirExpediente } from './services/expediente.service.js';
import { criarRecurso } from './services/recursos.service.js';
import { criarServico, definirRecursosDoServico } from './services/servicos.service.js';

/**
 * S2-B03 no banco (CRM_DB_TESTS=1): as leituras da tela da agenda (`GET /agenda/reservas` e
 * `GET /agenda/quadro`): janela por período e recurso, limite de 31 dias, ordem estável, estados,
 * bloqueios da unidade e da empresa, nome exibível da pessoa e isolamento entre tenants.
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

  return data;
};
const diaLocal = (data) => data.toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' });

rodar(
  'tela da agenda: reservas por período e quadro (CRM_DB_TESTS=1)',
  { timeout: TIMEOUT_MS },
  () => {
    const prisma = getAdminClient();
    const tenantId = randomUUID();
    const outroTenantId = randomUUID();
    const donoId = randomUUID();
    const outroDonoId = randomUUID();
    let app;
    let ana;
    let sala;
    let unidade;
    let servico;
    let pessoaId;

    async function chamar(
      method,
      url,
      payload,
      { tenant = tenantId, userId = donoId, papel = 'DONO' } = {},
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

    const agendar = (recurso, inicio, extra = {}) =>
      chamar('POST', '/agenda/reservas', {
        pessoaId,
        recursoId: recurso.id,
        servicoId: servico.id,
        inicio: inicio.toISOString(),
        ...extra,
      });

    async function criarTenant(id, dono, features) {
      await prisma.tenant.create({
        data: { id, nome: 'SMOKE quadro', subdomain: `smoke-qdr-${id.slice(0, TAMANHO_SUFIXO)}` },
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

    const novoRecurso = (extra) =>
      criarRecurso(tenantId, {
        tipo: 'profissional',
        descricao: null,
        usuarioId: null,
        unidadeId: null,
        ativo: true,
        ...extra,
      });

    beforeAll(async () => {
      await criarTenant(tenantId, donoId, [[MODULO_AGENDA, AGENDA_FEATURES.BASE]]);
      await criarTenant(outroTenantId, outroDonoId, [[MODULO_AGENDA, AGENDA_FEATURES.BASE]]);

      app = await buildApp({
        config: {
          APP_NAME: 'agenda-quadro',
          NODE_ENV: 'test',
          CORS_ORIGIN: '*',
          JWT_SECRET: 'local-test-secret-access-only',
          JWT_REFRESH_SECRET: 'local-test-secret-refresh-only',
        },
      });

      unidade = await novoRecurso({ tipo: 'unidade', nome: 'Clínica Centro' });
      ana = await novoRecurso({ nome: 'Dra. Ana', unidadeId: unidade.id });
      sala = await novoRecurso({ tipo: 'sala', nome: 'Sala 1' });
      await novoRecurso({ nome: 'Dr. Inativo', ativo: false });

      servico = await criarServico(tenantId, {
        nome: 'Consulta',
        descricao: null,
        duracaoMinutos: 30,
        intervaloMinutos: 0,
        ativo: true,
      });

      await definirRecursosDoServico(tenantId, servico.id, [ana.id, sala.id]);

      for (const recurso of [ana, sala]) {
        await definirExpediente(
          tenantId,
          recurso.id,
          [0, 1, 2, 3, 4, 5, 6].map((diaSemana) => ({ diaSemana, inicio: 360, fim: 1320 })),
        );
      }

      pessoaId = (
        await ok(
          chamar('POST', '/crm/leads', {
            nome: 'Maria Agenda',
            email: `${randomUUID()}@smoke.test`,
          }),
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

    it('sem reservas: lista vazia com o fuso e a janela', async () => {
      const dia = diaLocal(emDias(20));
      const dados = await ok(
        chamar('GET', `/agenda/reservas?de=${dia}&ate=${diaLocal(emDias(21))}`),
      );

      expect(dados).toMatchObject({ itens: [], truncado: false });
      expect(dados.fuso).toBeTruthy();
    });

    it('lista por período e recurso, em ordem estável, com nomes e sem dados pessoais', async () => {
      const tarde = emDias(3, 18);
      const manha = emDias(3, 13);
      const da = await ok(agendar(ana, tarde), HTTP_STATUS.CREATED);
      const daSala = await ok(agendar(sala, manha), HTTP_STATUS.CREATED);
      const de = diaLocal(emDias(3));
      const ate = diaLocal(emDias(4));
      const todas = await ok(chamar('GET', `/agenda/reservas?de=${de}&ate=${ate}`));

      expect(todas.itens.map((r) => r.id)).toEqual([daSala.reserva.id, da.reserva.id]);

      expect(todas.itens[0]).toMatchObject({
        recursoNome: 'Sala 1',
        servicoNome: 'Consulta',
        pessoaNome: 'Maria Agenda',
        estado: 'confirmada',
      });

      expect(JSON.stringify(todas)).not.toMatch(/@smoke\.test|telefone/u);

      const soAna = await ok(
        chamar('GET', `/agenda/reservas?de=${de}&ate=${ate}&recursoId=${ana.id}`),
      );

      expect(soAna.itens.map((r) => r.id)).toEqual([da.reserva.id]);

      const outroDia = await ok(
        chamar('GET', `/agenda/reservas?de=${diaLocal(emDias(5))}&ate=${diaLocal(emDias(6))}`),
      );

      expect(outroDia.itens).toEqual([]);
    });

    it('mostra a cancelada com o estado e o motivo; cancelar aceita motivo do cliente', async () => {
      const inicio = emDias(6, 14);
      const criada = await ok(agendar(ana, inicio), HTTP_STATUS.CREATED);

      await ok(
        chamar('POST', `/agenda/reservas/${criada.reserva.id}/cancelar`, { motivo: 'cliente' }),
      );

      const dados = await ok(
        chamar('GET', `/agenda/reservas?de=${diaLocal(inicio)}&ate=${diaLocal(emDias(7))}`),
      );

      expect(dados.itens).toHaveLength(1);
      expect(dados.itens[0]).toMatchObject({ estado: 'cancelada', motivoCancelamento: 'cliente' });

      const invalido = await chamar('POST', `/agenda/reservas/${criada.reserva.id}/cancelar`, {
        motivo: 'expirada',
      });

      expect(invalido.status).toBe(HTTP_STATUS.BAD_REQUEST);
    });

    it('janela maior que 31 dias, invertida ou com data ruim: 400', async () => {
      const longa = await chamar(
        'GET',
        `/agenda/reservas?de=${diaLocal(emDias(1))}&ate=${diaLocal(emDias(40))}`,
      );
      const invertida = await chamar(
        'GET',
        `/agenda/reservas?de=${diaLocal(emDias(5))}&ate=${diaLocal(emDias(2))}`,
      );
      const ruim = await chamar('GET', '/agenda/reservas?de=ontem&ate=hoje');
      const quadro = await chamar('GET', `/agenda/quadro?data=${diaLocal(emDias(1))}&dias=32`);

      for (const resposta of [longa, invertida, ruim, quadro]) {
        expect(resposta.status).toBe(HTTP_STATUS.BAD_REQUEST);
      }
    });

    it('quadro: dias no fuso, recursos ativos com expediente, bloqueios por escopo e reservas', async () => {
      const dia = emDias(3);
      const data = diaLocal(dia);

      await criarBloqueio(tenantId, {
        recursoId: unidade.id,
        tipo: 'pontual',
        motivo: 'Dedetização',
        inicio: new Date(`${data}T12:00:00-03:00`),
        fim: new Date(`${data}T13:00:00-03:00`),
      });

      await criarBloqueio(tenantId, {
        recursoId: null,
        tipo: 'feriado',
        motivo: 'Feriado',
        inicio: new Date(`${data}T00:00:00-03:00`),
        fim: new Date(`${data}T01:00:00-03:00`),
      });

      const dados = await ok(chamar('GET', `/agenda/quadro?data=${data}&dias=2`));

      expect(dados.dias).toHaveLength(2);
      expect(dados.dias[0]).toMatchObject({ data, inicio: `${data}T03:00:00.000Z` });
      expect(dados.dias[0].fim).toBe(dados.dias[1].inicio);

      const nomes = dados.recursos.map((r) => r.nome);

      expect(nomes).toEqual(expect.arrayContaining(['Dra. Ana', 'Sala 1', 'Clínica Centro']));
      expect(nomes).not.toContain('Dr. Inativo');

      const daAna = dados.recursos.find((r) => r.id === ana.id);
      const daSala = dados.recursos.find((r) => r.id === sala.id);

      expect(daAna.expediente).toHaveLength(7);
      expect(daAna.expediente[0]).toMatchObject({ inicio: '06:00', fim: '22:00' });
      expect(daAna.bloqueios.map((b) => b.escopo).sort()).toEqual(['empresa', 'unidade']);
      expect(daSala.bloqueios.map((b) => b.escopo)).toEqual(['empresa']);
      expect(dados.reservas.length).toBeGreaterThanOrEqual(2);
    });

    it('quadro de um recurso: filtra e recurso de outro tenant é 404', async () => {
      const data = diaLocal(emDias(3));
      const dados = await ok(
        chamar('GET', `/agenda/quadro?data=${data}&dias=1&recursoId=${ana.id}`),
      );

      expect(dados.recursos.map((r) => r.id)).toEqual([ana.id]);
      expect(new Set(dados.reservas.map((r) => r.recursoId))).toEqual(new Set([ana.id]));

      const alheio = await chamar(
        'GET',
        `/agenda/quadro?data=${data}&dias=1&recursoId=${ana.id}`,
        undefined,
        { tenant: outroTenantId, userId: outroDonoId },
      );

      expect(alheio.status).toBe(HTTP_STATUS.NOT_FOUND);
    });

    it('isolamento: o outro tenant não vê reservas nem recursos; MASTER e OPERADOR leem', async () => {
      const data = diaLocal(emDias(3));
      const alheio = await ok(
        chamar('GET', `/agenda/reservas?de=${data}&ate=${diaLocal(emDias(4))}`, undefined, {
          tenant: outroTenantId,
          userId: outroDonoId,
        }),
      );

      expect(alheio.itens).toEqual([]);

      for (const papel of ['MASTER', 'OPERADOR']) {
        const lido = await ok(
          chamar('GET', `/agenda/quadro?data=${data}`, undefined, { papel, userId: randomUUID() }),
        );

        expect(lido.recursos.length).toBeGreaterThan(0);
      }
    });
  },
);
