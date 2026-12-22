/* eslint-disable no-magic-numbers -- contagens, limites e datas de fixture */
import { randomInt, randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildApp } from '#api/app.js';
import { MODULES } from '#api/modules.js';
import { signAccessToken } from '#core/auth/jwt.js';
import { encerrarCache } from '#core/cache/cache.js';
import { loadEnv } from '#core/config/env.js';
import { getAdminClient, getTenantClient } from '#core/db/tenantClient.js';
import { obterApiPublica, registrarModulos } from '#core/registry/modules.js';
import { invalidarFeatures } from '#core/tenant/feature-flags.js';
import { TenantManagement } from '#core/tenant/management.js';
import { invalidarAcessoModulo } from '#core/tenant/module-access.js';
import { garantirUsuarioBot } from '#core/tenant/usuario-bot.js';
import { reconciliarTenant as reconciliarCrm } from '#modules/nucleo/crm/services/reconcile.service.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';

import { substituirHorarioSemanal } from '../conhecimento/adapters/horario.repository.js';
import { atribuirConversa } from '../inbox/services/atribuicao.service.js';
import { registrarTransbordo } from '../transbordo/services/transbordo.service.js';
import {
  apagarFilaDoTenant,
  atualizarFilaDoTenant,
  criarFilaDoTenant,
  definirLimiteDoAtendente,
  definirMinhaPresenca,
  definirRoteamento,
  obterPainelDoRoteamento,
} from './services/equipes.service.js';
import {
  rotearAposTransbordo,
  rotearConversa,
  rotearConversaNova,
} from './services/roteamento.service.js';

/**
 * S3-C01 a S3-C03 contra o Postgres (migration 0210): a regra de ouro (sem ligar, nada muda), a
 * fila padrão, a carteira (dono do negócio aberto e responsável da pessoa, pela API pública do
 * CRM de verdade), a presença, o horário, a distribuição justa, o limite sob concorrência, nunca
 * roubar conversa, a idempotência, o transbordo de ponta a ponta, o aviso da atribuição manual,
 * o filtro por fila no inbox, as rotas e o isolamento entre tenants (RLS).
 *
 * GRAVA no banco de `DATABASE_URL` (tenants SMOKE, apagados no fim): só roda com `CRM_DB_TESTS=1`.
 */

const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;

rodar(
  'Equipes e roteamento (S3-C01 a S3-C03) no banco (CRM_DB_TESTS=1)',
  { timeout: TIMEOUT_MS },
  () => {
    const prisma = getAdminClient();
    const tenantA = randomUUID();
    const tenantB = randomUUID();
    const dona = randomUUID();
    const ana = randomUUID();
    const bia = randomUUID();
    const caio = randomUUID();
    const inativo = randomUUID();
    const donoB = randomUUID();
    const opB = randomUUID();
    const canais = {};
    const pipelines = {};
    let app;
    const tokens = {};

    const leitor = (userId = dona, role = ROLES.DONO, tenantId = tenantA) => ({
      tenantId,
      userId,
      role,
    });

    /** Pessoa (com responsável opcional) e uma conversa aberta sem dono. */
    const conversa = async ({ tenantId = tenantA, responsavelDaPessoa = null } = {}) => {
      const [{ id: pessoaId }] = await prisma.$queryRaw`
      INSERT INTO modulo_crm.leads (tenant_id, nome, telefone, usuario_responsavel_id)
      VALUES (${tenantId}::uuid, 'Cliente SMOKE', ${`+55119${randomInt(10_000_000, 99_999_999)}`},
              ${responsavelDaPessoa}::uuid)
      RETURNING id::text`;
      const [{ id: contatoId }] = await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.contatos_canal (tenant_id, canal_id, identificador_externo, lead_id)
      VALUES (${tenantId}::uuid, ${canais[tenantId]}::uuid, ${`55119${randomInt(1_000_000_000)}`}, ${pessoaId}::uuid)
      RETURNING id::text`;
      const [{ id: conversaId }] = await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.conversas
        (tenant_id, canal_id, contato_id, lead_id, janela_24h_expira_em, ultima_mensagem_em, status)
      VALUES (${tenantId}::uuid, ${canais[tenantId]}::uuid, ${contatoId}::uuid, ${pessoaId}::uuid,
              now() + interval '1 day', now(), 'aberta')
      RETURNING id::text`;

      return { pessoaId, conversaId };
    };

    const negocio = async (pessoaId, { dono, categoria = 'aberto', arquivado = false, quando }) => {
      await prisma.$executeRaw`
      INSERT INTO modulo_crm.crm_deal
        (tenant_id, lead_id, pipeline_id, status, status_category, owner_id, archived_at,
         won_at, updated_at)
      VALUES (${tenantA}::uuid, ${pessoaId}::uuid, ${pipelines[tenantA]}::uuid, 'novo', ${categoria},
              ${dono}::uuid, ${arquivado ? new Date() : null}::timestamp,
              ${categoria === 'ganho' ? new Date() : null}::timestamp,
              ${quando ?? new Date()}::timestamp)`;
    };

    const linha = async (conversaId) => {
      const [dados] = await prisma.$queryRaw`
      SELECT usuario_atribuido_id::text AS dono, fila_id::text AS fila
      FROM modulo_atendimento.conversas WHERE id = ${conversaId}::uuid`;

      return dados;
    };

    const eventosDe = (conversaId) =>
      prisma.$queryRaw`
      SELECT tipo, autor_id::text AS autor, para_usuario_id::text AS para, nota
      FROM modulo_atendimento.conversa_eventos WHERE conversa_id = ${conversaId}::uuid
      ORDER BY created_at, id`;

    const abertasDe = async (usuarioId) => {
      const [{ total }] = await prisma.$queryRaw`
      SELECT count(*)::int AS total FROM modulo_atendimento.conversas
      WHERE usuario_atribuido_id = ${usuarioId}::uuid AND status <> 'resolvida'`;

      return total;
    };

    const ligar = (limitePadrao = null) =>
      definirRoteamento(leitor(), { ativo: true, limitePadrao });

    const filaPadrao = async () => (await obterPainelDoRoteamento(leitor())).filas[0];

    const inject = (quem, pedido) =>
      app.inject({ ...pedido, headers: { authorization: `Bearer ${tokens[quem]}` } });

    beforeAll(async () => {
      registrarModulos(MODULES);

      for (const [id, dono] of [
        [tenantA, dona],
        [tenantB, donoB],
      ]) {
        await prisma.tenant.create({
          data: {
            id,
            nome: 'SMOKE roteamento C01',
            subdomain: `smoke-c01-${id.slice(0, 8)}`,
            fusoHorario: 'America/Sao_Paulo',
          },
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
        VALUES (${id}::uuid, 'whatsapp', 'Canal SMOKE', ${`96${randomInt(1_000_000_000)}`}, 'ativo')
        RETURNING id::text`;

        canais[id] = canal;

        await reconciliarCrm(id);

        const [{ id: pipeline }] = await prisma.$queryRaw`
        SELECT id::text FROM modulo_crm.crm_pipeline WHERE tenant_id = ${id}::uuid AND is_default`;

        pipelines[id] = pipeline;
      }

      for (const [id, nome, ativo, tenantId] of [
        [ana, 'Ana', true, tenantA],
        [bia, 'Bia', true, tenantA],
        [caio, 'Caio', true, tenantA],
        [inativo, 'Inativo', false, tenantA],
        [opB, 'Op B', true, tenantB],
      ]) {
        await prisma.usuario.create({
          data: { id, tenantId, nome, email: `${id}@smoke.test`, role: ROLES.OPERADOR, ativo },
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

      // Cada teste começa sem conversas, sem configuração, sem filas e sem marca de presença.
      for (const tenantId of [tenantA, tenantB]) {
        await prisma.$executeRaw`DELETE FROM modulo_atendimento.conversas WHERE tenant_id = ${tenantId}::uuid`;
        await prisma.$executeRaw`DELETE FROM modulo_atendimento.roteamento_config WHERE tenant_id = ${tenantId}::uuid`;
        await prisma.$executeRaw`DELETE FROM modulo_atendimento.filas WHERE tenant_id = ${tenantId}::uuid`;
        await prisma.$executeRaw`DELETE FROM modulo_atendimento.atendentes WHERE tenant_id = ${tenantId}::uuid`;
        await prisma.$executeRaw`DELETE FROM modulo_atendimento.horario_atendimento WHERE tenant_id = ${tenantId}::uuid`;
      }
    });

    afterAll(async () => {
      for (const tenantId of [tenantA, tenantB]) {
        await prisma.$executeRaw`DELETE FROM modulo_atendimento.conversas WHERE tenant_id = ${tenantId}::uuid`;
        await prisma.$executeRaw`DELETE FROM modulo_crm.crm_deal WHERE tenant_id = ${tenantId}::uuid`;
        await prisma.$executeRaw`DELETE FROM modulo_crm.leads WHERE tenant_id = ${tenantId}::uuid`;
      }

      await prisma.tenant.deleteMany({ where: { id: { in: [tenantA, tenantB] } } });
      await app?.close();
      await encerrarCache();
    });

    describe('regra de ouro: sem ligar, nada muda', () => {
      it('transbordo e conversa nova não ganham dono nem fila; nada é criado', async () => {
        const { conversaId } = await conversa({ responsavelDaPessoa: ana });

        expect(await rotearAposTransbordo({ tenantId: tenantA, conversaId })).toMatchObject({
          ignorado: 'desligado',
        });

        expect(
          await rotearConversaNova({ tenantId: tenantA, conversaId, canalId: canais[tenantA] }),
        ).toMatchObject({ ignorado: 'desligado' });

        expect(await linha(conversaId)).toEqual({ dono: null, fila: null });
        expect(await eventosDe(conversaId)).toEqual([]);

        const [{ total }] = await prisma.$queryRaw`
        SELECT count(*)::int AS total FROM modulo_atendimento.filas WHERE tenant_id = ${tenantA}::uuid`;

        expect(total).toBe(0);
      });

      it('o transbordo de verdade (S1-D04) segue igual com o roteamento desligado', async () => {
        const { conversaId } = await conversa({ responsavelDaPessoa: ana });

        expect(
          await registrarTransbordo({ tenantId: tenantA, conversaId, motivo: 'pedido_do_cliente' }),
        ).toBe(true);

        expect(await linha(conversaId)).toEqual({ dono: null, fila: null });
      });

      it('desligar depois de ligar não mexe nas conversas já atribuídas', async () => {
        await ligar();

        const { conversaId } = await conversa({ responsavelDaPessoa: ana });

        await rotearAposTransbordo({ tenantId: tenantA, conversaId });
        await definirRoteamento(leitor(), { ativo: false, limitePadrao: null });

        expect((await linha(conversaId)).dono).toBe(ana);

        const outra = await conversa({ responsavelDaPessoa: ana });

        expect(
          await rotearAposTransbordo({ tenantId: tenantA, conversaId: outra.conversaId }),
        ).toMatchObject({ ignorado: 'desligado' });
      });
    });

    describe('fila padrão', () => {
      it('ligar cria a padrão com DONOs e OPERADORes ativos (não o inativo nem o BOT); ligar de novo não duplica', async () => {
        await ligar();
        await ligar();

        const painel = await obterPainelDoRoteamento(leitor());

        expect(painel.ativo).toBe(true);
        expect(painel.filas).toHaveLength(1);
        expect(painel.filas[0]).toMatchObject({ nome: 'Atendimento', padrao: true });
        expect([...painel.filas[0].membros].sort()).toEqual([dona, ana, bia, caio].sort());
      });

      it('ligar em paralelo cria uma padrão só', async () => {
        await Promise.all([ligar(), ligar(), ligar()]);

        const [{ total }] = await prisma.$queryRaw`
        SELECT count(*)::int AS total FROM modulo_atendimento.filas
        WHERE tenant_id = ${tenantA}::uuid AND padrao`;

        expect(total).toBe(1);
      });

      it('a padrão não pode ser apagada; outra fila sai e as conversas dela ficam sem fila', async () => {
        await ligar();

        const padrao = await filaPadrao();

        await expect(apagarFilaDoTenant(leitor(), padrao.id)).rejects.toMatchObject({
          statusCode: HTTP_STATUS.CONFLICT,
        });

        const painel = await criarFilaDoTenant(leitor(), { nome: 'Vendas', membros: [bia] });
        const vendas = painel.filas.find((fila) => fila.nome === 'Vendas');
        const { conversaId } = await conversa();

        await prisma.$executeRaw`UPDATE modulo_atendimento.conversas SET fila_id = ${vendas.id}::uuid
        WHERE id = ${conversaId}::uuid`;

        await apagarFilaDoTenant(leitor(), vendas.id);

        expect((await linha(conversaId)).fila).toBeNull();
      });

      it('nome repetido (sem diferenciar maiúsculas) é 409; membro inativo ou de outro tenant é 400', async () => {
        await ligar();

        await expect(
          criarFilaDoTenant(leitor(), { nome: 'atendimento', membros: [] }),
        ).rejects.toMatchObject({ statusCode: HTTP_STATUS.CONFLICT });

        for (const membro of [inativo, opB, randomUUID()]) {
          await expect(
            criarFilaDoTenant(leitor(), { nome: `Fila ${membro}`, membros: [membro] }),
          ).rejects.toMatchObject({ statusCode: HTTP_STATUS.BAD_REQUEST });
        }
      });
    });

    describe('carteira (TRA-08, responsável do CRM pela API pública)', () => {
      it('a API do CRM: dono do negócio aberto mais recente; sem ele, o responsável da pessoa', async () => {
        const crm = obterApiPublica('crm');
        const { pessoaId } = await conversa({ responsavelDaPessoa: ana });

        expect(await crm.responsavelDaCarteira(tenantA, pessoaId)).toEqual({
          usuarioId: ana,
          origem: 'pessoa',
        });

        await negocio(pessoaId, { dono: bia, quando: new Date('2030-01-01T10:00:00Z') });
        await negocio(pessoaId, { dono: caio, quando: new Date('2030-01-02T10:00:00Z') });
        await negocio(pessoaId, { dono: dona, arquivado: true, quando: new Date('2030-01-03') });
        await negocio(pessoaId, { dono: dona, categoria: 'ganho', quando: new Date('2030-01-04') });

        expect(await crm.responsavelDaCarteira(tenantA, pessoaId)).toEqual({
          usuarioId: caio,
          origem: 'negocio',
        });

        // Outro tenant não enxerga a pessoa.
        expect(await crm.responsavelDaCarteira(tenantB, pessoaId)).toBeNull();
      });

      it('a conversa vai para o responsável do cliente, com evento, outbox e sino', async () => {
        await ligar();

        const { conversaId } = await conversa({ responsavelDaPessoa: caio });
        const resultado = await rotearAposTransbordo({ tenantId: tenantA, conversaId });

        expect(resultado).toMatchObject({ responsavelId: caio, motivo: 'carteira' });
        expect(await linha(conversaId)).toEqual({ dono: caio, fila: (await filaPadrao()).id });

        expect(await eventosDe(conversaId)).toEqual([
          { tipo: 'roteamento', autor: null, para: caio, nota: 'Responsável pelo cliente' },
        ]);

        const outbox = await prisma.$queryRaw`
        SELECT tipo, payload FROM modulo_atendimento.atendimento_event
        WHERE entidade_id = ${conversaId}::uuid AND tipo = 'conversa.atribuida'`;

        expect(outbox).toHaveLength(1);
        expect(outbox[0].payload).toMatchObject({ modo: 'roteamento', responsavelId: caio });
        expect(outbox[0].payload).not.toHaveProperty('autorId');

        const sino = await prisma.$queryRaw`
        SELECT tipo FROM public.notificacoes WHERE usuario_id = ${caio}::uuid
        AND dados->>'conversaId' = ${conversaId}`;

        expect(sino).toEqual([{ tipo: 'conversa_roteada' }]);
      });

      it('carteira ausente: vai para a fila (o de menos conversas abertas)', async () => {
        await ligar();
        await definirMinhaPresenca(leitor(caio, ROLES.OPERADOR), { disponivel: false });

        // Dona, Ana e Bia disponíveis; Ana e a Dona já com conversas.
        await rotearAposTransbordo({
          tenantId: tenantA,
          conversaId: (await conversa({ responsavelDaPessoa: ana })).conversaId,
        });

        await rotearAposTransbordo({
          tenantId: tenantA,
          conversaId: (await conversa({ responsavelDaPessoa: dona })).conversaId,
        });

        const { conversaId } = await conversa({ responsavelDaPessoa: caio });

        expect(await rotearAposTransbordo({ tenantId: tenantA, conversaId })).toMatchObject({
          responsavelId: bia,
          motivo: 'fila',
        });
      });

      it('carteira inativa ou responsável de outro papel: vai para a fila', async () => {
        await ligar();
        await updateMembros([bia]);

        const { conversaId } = await conversa({ responsavelDaPessoa: inativo });

        expect(await rotearAposTransbordo({ tenantId: tenantA, conversaId })).toMatchObject({
          responsavelId: bia,
          motivo: 'fila',
        });
      });
    });

    /** Troca os membros da fila padrão. @param {string[]} membros */
    async function updateMembros(membros) {
      await atualizarFilaDoTenant(leitor(), (await filaPadrao()).id, { membros });
    }

    describe('presença e horário (decisão: marca manual + horário)', () => {
      it('todos ausentes: fica na fila sem dono, visível a todo OPERADOR', async () => {
        await ligar();

        for (const usuarioId of [dona, ana, bia, caio]) {
          await definirMinhaPresenca(leitor(usuarioId, ROLES.OPERADOR), { disponivel: false });
        }

        const { conversaId } = await conversa({ responsavelDaPessoa: ana });

        expect(await rotearAposTransbordo({ tenantId: tenantA, conversaId })).toMatchObject({
          responsavelId: null,
          motivo: 'sem_disponivel',
        });

        expect(await linha(conversaId)).toEqual({ dono: null, fila: (await filaPadrao()).id });

        const lista = await inject('ana', { method: 'GET', url: '/atendimento/conversas' });

        expect(lista.json().data.itens.map((item) => item.id)).toContain(conversaId);
      });

      it('fora do horário da empresa: todos ausentes, mesmo marcados disponíveis', async () => {
        await ligar();
        // Só sábado de manhã; 2030-03-04 é uma segunda.
        await substituirHorarioSemanal(tenantA, [{ dia: 6, inicio: '08:00', fim: '12:00' }]);

        const { conversaId } = await conversa({ responsavelDaPessoa: ana });
        const agora = new Date('2030-03-04T10:00:00-03:00');

        expect(await rotearAposTransbordo({ tenantId: tenantA, conversaId, agora })).toMatchObject({
          responsavelId: null,
          motivo: 'sem_disponivel',
        });

        // No sábado de manhã, a carteira recebe.
        expect(
          await rotearAposTransbordo({
            tenantId: tenantA,
            conversaId,
            agora: new Date('2030-03-09T09:00:00-03:00'),
          }),
        ).toMatchObject({ responsavelId: ana, motivo: 'carteira' });
      });

      it('ficar ausente não tira a conversa de quem já tem', async () => {
        await ligar();

        const { conversaId } = await conversa({ responsavelDaPessoa: ana });

        await rotearAposTransbordo({ tenantId: tenantA, conversaId });
        await definirMinhaPresenca(leitor(ana, ROLES.OPERADOR), { disponivel: false });

        expect((await linha(conversaId)).dono).toBe(ana);
      });
    });

    describe('limite de conversas simultâneas (EQP-04)', () => {
      it('carteira no limite vai para a fila; o limite próprio vence o padrão', async () => {
        await ligar(5);
        await definirLimiteDoAtendente(leitor(), ana, { limite: 1 });

        await rotearAposTransbordo({
          tenantId: tenantA,
          conversaId: (await conversa({ responsavelDaPessoa: ana })).conversaId,
        });

        expect(await abertasDe(ana)).toBe(1);

        const { conversaId } = await conversa({ responsavelDaPessoa: ana });

        expect(await rotearAposTransbordo({ tenantId: tenantA, conversaId })).toMatchObject({
          motivo: 'fila',
        });

        expect((await linha(conversaId)).dono).not.toBe(ana);
      });

      it('concorrência: 8 conversas ao mesmo tempo, 2 atendentes com limite 2, ninguém passa de 2', async () => {
        await ligar(2);
        await updateMembros([ana, bia]);

        const conversas = await Promise.all(Array.from({ length: 8 }, () => conversa()));
        const resultados = await Promise.all(
          conversas.map(({ conversaId }) =>
            rotearAposTransbordo({ tenantId: tenantA, conversaId }),
          ),
        );

        expect(await abertasDe(ana)).toBe(2);
        expect(await abertasDe(bia)).toBe(2);
        expect(resultados.filter((r) => r?.responsavelId).length).toBe(4);
        expect(resultados.filter((r) => r?.motivo === 'sem_disponivel').length).toBe(4);
      });

      it('idempotente: a mesma conversa roteada em paralelo ganha um dono e um evento só', async () => {
        await ligar();

        const { conversaId } = await conversa({ responsavelDaPessoa: bia });

        await Promise.all(
          Array.from({ length: 5 }, () => rotearAposTransbordo({ tenantId: tenantA, conversaId })),
        );

        expect(await eventosDe(conversaId)).toHaveLength(1);
        expect((await linha(conversaId)).dono).toBe(bia);
      });

      it('a atribuição manual passa do limite, com aviso; dentro do limite, sem aviso', async () => {
        await ligar(1);

        const primeira = await conversa();
        const segunda = await conversa();

        const ok = await atribuirConversa(leitor(), primeira.conversaId, { paraUsuarioId: ana });

        expect(ok).not.toHaveProperty('aviso');

        const acima = await atribuirConversa(leitor(), segunda.conversaId, { paraUsuarioId: ana });

        expect(acima).toMatchObject({
          alterou: true,
          aviso: { codigo: 'acima_do_limite', abertas: 2, limite: 1 },
        });
      });
    });

    describe('nunca rouba e respeita o bot', () => {
      it('conversa com dono não muda, nem com a carteira disponível', async () => {
        await ligar();

        const { conversaId } = await conversa({ responsavelDaPessoa: ana });

        await atribuirConversa(leitor(), conversaId, { paraUsuarioId: bia });

        expect(
          await rotearConversa({ tenantId: tenantA, conversaId, origem: 'transbordo' }),
        ).toMatchObject({ ignorado: 'ja_tem_dono' });

        expect((await linha(conversaId)).dono).toBe(bia);
      });

      it('conversa resolvida não é roteada', async () => {
        await ligar();

        const { conversaId } = await conversa({ responsavelDaPessoa: ana });

        await prisma.$executeRaw`UPDATE modulo_atendimento.conversas SET status = 'resolvida'
        WHERE id = ${conversaId}::uuid`;

        expect(await rotearAposTransbordo({ tenantId: tenantA, conversaId })).toMatchObject({
          ignorado: 'conversa_resolvida',
        });

        expect((await linha(conversaId)).dono).toBeNull();
      });

      it('conversa nova com o bot desligado (sem a flag de IA) já vai para uma pessoa', async () => {
        await ligar();

        const { conversaId } = await conversa({ responsavelDaPessoa: caio });

        expect(
          await rotearConversaNova({ tenantId: tenantA, conversaId, canalId: canais[tenantA] }),
        ).toMatchObject({ responsavelId: caio, motivo: 'carteira' });
      });

      it('transbordo de ponta a ponta (S1-D04 → roteamento)', async () => {
        await ligar();

        const { conversaId } = await conversa({ responsavelDaPessoa: ana });

        expect(
          await registrarTransbordo({ tenantId: tenantA, conversaId, motivo: 'pedido_do_cliente' }),
        ).toBe(true);

        expect((await linha(conversaId)).dono).toBe(ana);

        // O segundo transbordo da mesma conversa não muda nada.
        expect(
          await registrarTransbordo({ tenantId: tenantA, conversaId, motivo: 'pedido_do_cliente' }),
        ).toBe(false);

        expect(await eventosDe(conversaId)).toHaveLength(1);
      });
    });

    describe('rotas e inbox', () => {
      it('painel do dono, presença do OPERADOR e filtro por fila no inbox', async () => {
        const ligou = await inject('dona', {
          method: 'PUT',
          url: '/atendimento/roteamento',
          payload: { ativo: true, limitePadrao: 3 },
        });

        expect(ligou.statusCode).toBe(HTTP_STATUS.OK);
        expect(ligou.json().data).toMatchObject({ ativo: true, limitePadrao: 3 });

        const criou = await inject('dona', {
          method: 'POST',
          url: '/atendimento/filas',
          payload: { nome: 'Suporte', membros: [ana] },
        });

        expect(criou.statusCode).toBe(HTTP_STATUS.CREATED);

        const suporte = criou.json().data.filas.find((fila) => fila.nome === 'Suporte');
        const naFila = await conversa();
        const foraDaFila = await conversa();

        await prisma.$executeRaw`UPDATE modulo_atendimento.conversas SET fila_id = ${suporte.id}::uuid
        WHERE id = ${naFila.conversaId}::uuid`;

        const filtrada = await inject('ana', {
          method: 'GET',
          url: `/atendimento/conversas?fila=${suporte.id}`,
        });
        const ids = filtrada.json().data.itens.map((item) => item.id);

        expect(ids).toEqual([naFila.conversaId]);
        expect(ids).not.toContain(foraDaFila.conversaId);
        expect(filtrada.json().data.itens[0].fila).toEqual({ id: suporte.id, nome: 'Suporte' });

        const presenca = await inject('ana', {
          method: 'PUT',
          url: '/atendimento/presenca',
          payload: { disponivel: false },
        });

        expect(presenca.json().data).toMatchObject({
          roteamentoAtivo: true,
          podeMarcar: true,
          disponivel: false,
          disponivelAgora: false,
          limite: 3,
        });

        const filas = await inject('ana', { method: 'GET', url: '/atendimento/filas' });

        expect(filas.json().data.itens.map((fila) => fila.nome)).toEqual([
          'Atendimento',
          'Suporte',
        ]);

        // O OPERADOR não configura.
        expect(
          (await inject('ana', { method: 'GET', url: '/atendimento/roteamento' })).statusCode,
        ).toBe(HTTP_STATUS.FORBIDDEN);

        // Destinos da transferência trazem presença e carga com o roteamento ligado.
        const destinos = await inject('dona', {
          method: 'GET',
          url: '/atendimento/usuarios-para-transferencia',
        });

        expect(destinos.json().data.roteamentoAtivo).toBe(true);

        expect(destinos.json().data.itens.find((item) => item.id === ana)).toMatchObject({
          disponivelAgora: false,
          abertas: 0,
          limite: 3,
        });
      });

      it('isolamento: a fila de um tenant não existe para o outro (rota e RLS)', async () => {
        await ligar();

        const filaA = await filaPadrao();

        for (const pedido of [
          { method: 'PATCH', url: `/atendimento/filas/${filaA.id}`, payload: { nome: 'Roubada' } },
          { method: 'DELETE', url: `/atendimento/filas/${filaA.id}` },
        ]) {
          expect((await inject('donoB', pedido)).statusCode).toBe(HTTP_STATUS.NOT_FOUND);
        }

        const pelaRls = await getTenantClient(
          tenantB,
          (tx) =>
            tx.$queryRaw`SELECT id FROM modulo_atendimento.filas WHERE id = ${filaA.id}::uuid`,
        );

        expect(pelaRls).toEqual([]);

        const doB = await inject('donoB', { method: 'GET', url: '/atendimento/filas' });

        expect(doB.json().data.itens).toEqual([]);

        // Limite de um atendente de outro tenant: 404.
        expect(
          (
            await inject('donoB', {
              method: 'PUT',
              url: `/atendimento/atendentes/${ana}/limite`,
              payload: { limite: 2 },
            })
          ).statusCode,
        ).toBe(HTTP_STATUS.NOT_FOUND);

        // A RLS barra gravar membro em fila de outro tenant mesmo com o id certo.
        await expect(
          getTenantClient(
            tenantB,
            (tx) => tx.$executeRaw`
            INSERT INTO modulo_atendimento.fila_membros (tenant_id, fila_id, usuario_id)
            VALUES (${tenantA}::uuid, ${filaA.id}::uuid, ${ana}::uuid)`,
          ),
        ).rejects.toThrow();
      });

      it('o roteamento de um tenant não usa atendente nem fila de outro', async () => {
        await ligar();

        await definirRoteamento(leitor(donoB, ROLES.DONO, tenantB), {
          ativo: true,
          limitePadrao: null,
        });

        // Pessoa do B cujo responsável gravado é a Ana (do A): nunca recebe no B.
        const { conversaId } = await conversa({ tenantId: tenantB, responsavelDaPessoa: null });

        await prisma.$executeRaw`UPDATE modulo_crm.leads SET usuario_responsavel_id = NULL
        WHERE tenant_id = ${tenantB}::uuid`;

        const resultado = await rotearAposTransbordo({ tenantId: tenantB, conversaId });

        expect([donoB, opB]).toContain(resultado?.responsavelId);
      });
    });
  },
);
