/* eslint-disable no-magic-numbers -- datas, horas e contagens de fixture */
import { randomInt, randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildApp } from '#api/app.js';
import { MODULES } from '#api/modules.js';
import { signAccessToken } from '#core/auth/jwt.js';
import { encerrarCache } from '#core/cache/cache.js';
import { loadEnv } from '#core/config/env.js';
import { getAdminClient, getTenantClient } from '#core/db/tenantClient.js';
import { registrarModulos } from '#core/registry/modules.js';
import { invalidarFeatures } from '#core/tenant/feature-flags.js';
import { TenantManagement } from '#core/tenant/management.js';
import { invalidarAcessoModulo } from '#core/tenant/module-access.js';
import { buscarUsuarioBot, garantirUsuarioBot } from '#core/tenant/usuario-bot.js';
import { apiPublicaDaAgenda as agenda } from '#modules/nucleo/agenda/public-api.js';
import { definirExpediente } from '#modules/nucleo/agenda/services/expediente.service.js';
import { criarRecurso } from '#modules/nucleo/agenda/services/recursos.service.js';
import { definirRegraPadrao } from '#modules/nucleo/agenda/services/regras.service.js';
import {
  cancelarReserva,
  remarcarReserva,
  reservarHorario,
} from '#modules/nucleo/agenda/services/reservas.service.js';
import {
  criarServico,
  definirRecursosDoServico,
} from '#modules/nucleo/agenda/services/servicos.service.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';

import { obterFerramenta } from '../ferramentas/catalogo.js';
import { processarVaga } from './services/avisos.service.js';
import { definirConfiguracaoDaListaDeEspera } from './services/configuracao.service.js';
import { criarTratadorDaListaDeEspera } from './services/consumidor.service.js';

/**
 * S3-B02 (AG-05) contra o Postgres (migration 0209): entrar na lista, a vaga liberada pelo
 * cancelamento e pela remarcação, o aviso por ordem de entrada em lote com janela de resposta, a
 * idempotência, a concorrência (duas vagas, dois interessados; a mesma vaga em paralelo), a janela
 * de 24 h e o template, o contato bloqueado e o opt-out, o horário de atendimento, a antecedência,
 * a entrada atendida e expirada e o isolamento entre tenants. O relógio e o provedor de envio são
 * dublês; agenda, banco e RLS são de verdade; o CRM é dublado.
 *
 * GRAVA no banco de `DATABASE_URL` (tenants SMOKE, apagados no fim): só roda com `CRM_DB_TESTS=1`.
 */

const dublas = vi.hoisted(() => ({ crm: null }));

vi.mock('#core/registry/modules.js', async (original) => {
  const real = await original();

  return {
    ...real,
    obterApiPublica: (nome) => (nome === 'crm' ? dublas.crm : real.obterApiPublica(nome)),
  };
});

const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const FUSO = 'America/Sao_Paulo';
/** 2030-03-04 é uma segunda-feira. */
const em = (iso) => new Date(`${iso}-03:00`);
const AGORA = em('2030-03-04T10:00');

rodar('Lista de espera (S3-B02) no banco (CRM_DB_TESTS=1)', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const dona = randomUUID();
  const operador = randomUUID();
  const donoB = randomUUID();
  const canais = {};
  const cadastro = {};
  let app;
  let tokenDono;
  let tokenOperador;
  let chave = 0;

  const enviados = [];
  const provedor = {
    enviar: async (pedido) => {
      enviados.push(pedido);

      const [{ id }] = await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.mensagens
          (tenant_id, conversa_id, canal_id, direcao, tipo, tipo_envio, conteudo)
        SELECT ${pedido.tenantId}::uuid, c.id, c.canal_id, 'saida', 'texto', 'automacao', 'x'
        FROM modulo_atendimento.conversas c WHERE c.id = ${pedido.conversaId}::uuid
        RETURNING id::text`;

      return { mensagemId: id, envioEstado: 'pendente' };
    },
  };
  const optOut = new Set();
  const opcoes = (agora = AGORA) => ({ agora, provedor });

  /** Pessoa com conversa de WhatsApp (janela aberta até `janelaAte`). */
  const pessoa = async ({ tenantId = tenantA, janelaAte = em('2030-03-05T09:00') } = {}) => {
    const [{ id: pessoaId }] = await prisma.$queryRaw`
      INSERT INTO modulo_crm.leads (tenant_id, nome, telefone)
      VALUES (${tenantId}::uuid, 'Maria da Silva', ${`+55119${randomInt(10_000_000, 99_999_999)}`})
      RETURNING id::text`;
    const [{ id: contatoId }] = await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.contatos_canal (tenant_id, canal_id, identificador_externo, lead_id)
      VALUES (${tenantId}::uuid, ${canais[tenantId]}::uuid, ${`55119${randomInt(1_000_000_000)}`}, ${pessoaId}::uuid)
      RETURNING id::text`;
    const [{ id: conversaId }] = await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.conversas
        (tenant_id, canal_id, contato_id, lead_id, modo_ia, janela_24h_expira_em, ultima_mensagem_em, status)
      VALUES (${tenantId}::uuid, ${canais[tenantId]}::uuid, ${contatoId}::uuid, ${pessoaId}::uuid,
              'shadow', ${janelaAte}::timestamptz, now(), 'aberta')
      RETURNING id::text`;

    return { pessoaId, conversaId, contatoId };
  };

  /** Entra na lista (pela API pública, como o bot). */
  const entrar = (pessoaId, extra = {}, tenantId = tenantA, agora = AGORA) => {
    chave += 1;

    return agenda.entrarNaListaDeEspera(
      tenantId,
      {
        pessoaId,
        servicoId: cadastro[tenantId].servico,
        dataDe: '2030-03-05',
        dataAte: '2030-03-05',
        origem: 'bot',
        chaveDeIdempotencia: `teste:${chave}:${randomUUID()}`,
        ...extra,
      },
      { agora },
    );
  };

  const reservar = async (pessoaId, hora, { tenantId = tenantA, recurso } = {}) => {
    chave += 1;

    const { reserva } = await reservarHorario(
      tenantId,
      {
        recursoId: recurso ?? cadastro[tenantId].recurso,
        servicoId: cadastro[tenantId].servico,
        inicio: `2030-03-05T${hora}`,
        pessoaId,
        origem: 'equipe',
        chaveDeIdempotencia: `reserva:${chave}:${randomUUID()}`,
      },
      { agora: em('2030-03-01T08:00') },
    );

    return reserva;
  };

  /** O último evento da reserva no outbox, no formato do C1. */
  const eventoDa = async (reservaId, tipo) => {
    const [linha] = await prisma.$queryRaw`
      SELECT tipo, entidade_id::text AS id, payload FROM modulo_agenda.agenda_event
      WHERE entidade_id = ${reservaId}::uuid AND tipo = ${tipo}
      ORDER BY seq DESC LIMIT 1`;
    const chaves = Object.fromEntries(
      Object.entries(linha.payload).filter(([, valor]) => typeof valor === 'string'),
    );

    return { tipo: linha.tipo, entidade: { tipo: 'reserva', id: linha.id }, chaves };
  };

  const cancelarELiberar = async (reserva, tenantId = tenantA, agora = AGORA) => {
    await cancelarReserva(tenantId, { reservaId: reserva.id, motivo: 'cliente' }, { agora });

    const evento = await eventoDa(reserva.id, 'agenda.reserva_cancelada');

    await criarTratadorDaListaDeEspera(opcoes(agora))(evento, { tenantId });

    return evento;
  };

  const avisos = (tenantId = tenantA) =>
    prisma.$queryRaw`
      SELECT a.entrada_id::text, a.pessoa_id::text, a.vaga_id::text, a.estado, a.motivo, a.forma,
             a.rodada, a.pendente
      FROM modulo_atendimento.lista_de_espera_avisos a
      WHERE a.tenant_id = ${tenantId}::uuid ORDER BY a.created_at, a.id`;

  const vagas = (tenantId = tenantA) =>
    prisma.$queryRaw`
      SELECT id::text, estado, motivo, rodadas, proxima_rodada_em
      FROM modulo_atendimento.lista_de_espera_vagas WHERE tenant_id = ${tenantId}::uuid
      ORDER BY created_at, id`;

  const configurar = (corpo = {}, tenantId = tenantA, usuarioId = dona) =>
    definirConfiguracaoDaListaDeEspera(
      tenantId,
      {
        avisosAtivos: true,
        lote: 1,
        janelaRespostaMinutos: 60,
        validadeDias: 30,
        template: null,
        ...corpo,
      },
      usuarioId,
    );

  beforeAll(async () => {
    registrarModulos(MODULES);

    for (const [id, dono] of [
      [tenantA, dona],
      [tenantB, donoB],
    ]) {
      await prisma.tenant.create({
        data: {
          id,
          nome: 'SMOKE lista de espera B02',
          subdomain: `smoke-b02-${id.slice(0, 8)}`,
          fusoHorario: FUSO,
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
        data: ['atendimento', 'agenda', 'crm'].map((moduleKey) => ({ tenantId: id, moduleKey })),
      });

      await TenantManagement.atualizarFeaturesTenant(id, [
        'agenda.base',
        'atendimento.canal_whatsapp',
        'atendimento.inbox',
      ]);

      await garantirUsuarioBot(id);
      await invalidarFeatures(id);
      await invalidarAcessoModulo(id);

      const [{ id: canal }] = await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.canais (tenant_id, tipo, nome, phone_number_id, estado)
        VALUES (${id}::uuid, 'whatsapp', 'Canal SMOKE', ${`97${randomInt(1_000_000_000)}`}, 'ativo')
        RETURNING id::text`;

      canais[id] = canal;

      const base = { descricao: null, usuarioId: null, unidadeId: null, ativo: true };
      const recurso = await criarRecurso(id, { ...base, tipo: 'profissional', nome: 'Dra. Ana' });
      const outro = await criarRecurso(id, { ...base, tipo: 'profissional', nome: 'Dr. Beto' });
      const servico = await criarServico(id, {
        nome: 'Consulta',
        descricao: null,
        duracaoMinutos: 30,
        intervaloMinutos: 0,
        ativo: true,
      });

      await definirRecursosDoServico(id, servico.id, [recurso.id, outro.id]);

      await definirRegraPadrao(id, {
        antecedenciaMinimaMinutos: 0,
        antecedenciaMaximaDias: null,
        limitePorDia: null,
      });

      for (const r of [recurso.id, outro.id]) {
        await definirExpediente(
          id,
          r,
          [1, 2, 3, 4, 5].map((diaSemana) => ({ diaSemana, inicio: 480, fim: 1080 })),
        );
      }

      cadastro[id] = { recurso: recurso.id, outro: outro.id, servico: servico.id };
    }

    await prisma.usuario.create({
      data: {
        id: operador,
        tenantId: tenantA,
        nome: 'Op',
        email: `${operador}@smoke.test`,
        role: ROLES.OPERADOR,
      },
    });

    app = await buildApp({
      config: loadEnv({
        NODE_ENV: 'test',
        JWT_SECRET: 'access-secret-with-at-least-32-characters',
        JWT_REFRESH_SECRET: 'refresh-secret-with-at-least-32-characters',
      }),
      logger: false,
    });

    tokenDono = signAccessToken(app, { tenantId: tenantA, userId: dona, role: 'DONO' });

    tokenOperador = signAccessToken(app, {
      tenantId: tenantA,
      userId: operador,
      role: 'OPERADOR',
    });
  });

  beforeEach(async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'info').mockImplementation(() => {});
    enviados.length = 0;
    optOut.clear();

    dublas.crm = {
      podeReceberMarketing: async (_tenant, pessoaId) =>
        optOut.has(pessoaId) ? { permitido: false, motivo: 'opt_out' } : { permitido: true },
      pessoaVisivelParaOPapel: async () => true,
      pessoasVisiveisParaOPapel: async (_tenant, ids) => new Set(ids),
      lerContextoPessoa: async () => ({ campos: { nome: 'Maria da Silva' } }),
      buscarPessoasParaVinculo: async (_ator, { ids }) => ({
        itens: ids.map((pessoaId) => ({ pessoaId, nome: 'Maria da Silva' })),
      }),
    };

    // Cada teste começa sem reservas, entradas, vagas nem avisos (o cadastro fica).
    for (const tenantId of [tenantA, tenantB]) {
      await prisma.$executeRaw`DELETE FROM modulo_atendimento.lista_de_espera_vagas WHERE tenant_id = ${tenantId}::uuid`;
      await prisma.$executeRaw`DELETE FROM modulo_agenda.lista_de_espera WHERE tenant_id = ${tenantId}::uuid`;
      await prisma.$executeRaw`DELETE FROM modulo_agenda.reserva WHERE tenant_id = ${tenantId}::uuid`;
      await prisma.$executeRaw`DELETE FROM modulo_atendimento.lista_de_espera_config WHERE tenant_id = ${tenantId}::uuid`;
    }
  });

  afterAll(async () => {
    await prisma.$executeRaw`DELETE FROM modulo_agenda.lista_de_espera WHERE tenant_id IN (${tenantA}::uuid, ${tenantB}::uuid)`;
    await prisma.$executeRaw`DELETE FROM modulo_agenda.reserva WHERE tenant_id IN (${tenantA}::uuid, ${tenantB}::uuid)`;
    await prisma.$executeRaw`DELETE FROM modulo_crm.leads WHERE tenant_id IN (${tenantA}::uuid, ${tenantB}::uuid)`;
    await prisma.tenant.deleteMany({ where: { id: { in: [tenantA, tenantB] } } });
    await app?.close();
    await encerrarCache();
  });

  describe('entrar na lista', () => {
    it('é idempotente pela chave e pelo pedido, limita por pessoa e recusa período passado', async () => {
      const { pessoaId } = await pessoa();
      const chaveFixa = `fixa:${randomUUID()}`;
      const primeira = await entrar(pessoaId, { chaveDeIdempotencia: chaveFixa });
      const mesmaChave = await entrar(pessoaId, {
        chaveDeIdempotencia: chaveFixa,
        dataAte: '2030-03-09',
      });
      const mesmoPedido = await entrar(pessoaId);

      expect(primeira.criada).toBe(true);

      expect(primeira.entrada).toMatchObject({
        estado: 'aguardando',
        periodo: 'qualquer',
        avisos: 0,
      });

      expect(mesmaChave).toMatchObject({ criada: false, entrada: { id: primeira.entrada.id } });
      expect(mesmoPedido).toMatchObject({ criada: false, entrada: { id: primeira.entrada.id } });

      // Expira no fim do último dia (antes da validade de 30 dias).
      expect(new Date(primeira.entrada.expiraEm)).toEqual(em('2030-03-06T00:00'));

      for (const periodo of ['manha', 'tarde', 'noite', 'qualquer']) {
        await entrar(pessoaId, { periodo, dataAte: '2030-03-08' });
      }

      await expect(entrar(pessoaId, { dataAte: '2030-03-07' })).rejects.toMatchObject({
        statusCode: HTTP_STATUS.CONFLICT,
        details: { motivo: 'limite_da_pessoa' },
      });

      const { pessoaId: outra } = await pessoa();

      await expect(
        entrar(outra, { dataDe: '2030-03-01', dataAte: '2030-03-02' }),
      ).rejects.toMatchObject({ details: { motivo: 'periodo_passado' } });

      // O primeiro dia que já passou vira hoje.
      const ajustada = await entrar(outra, { dataDe: '2030-03-01', dataAte: '2030-03-06' });

      expect(ajustada.entrada.dataDe).toBe('2030-03-04');
    });

    it('recusa profissional que não faz o serviço e unidade que não é do profissional', async () => {
      const { pessoaId } = await pessoa();
      const avulso = await criarServico(tenantA, {
        nome: `Avulso ${randomUUID().slice(0, 6)}`,
        descricao: null,
        duracaoMinutos: 30,
        intervaloMinutos: 0,
        ativo: true,
      });

      await expect(
        entrar(pessoaId, { servicoId: avulso.id, recursoId: cadastro[tenantA].recurso }),
      ).rejects.toMatchObject({ statusCode: HTTP_STATUS.BAD_REQUEST });

      await expect(
        entrar(pessoaId, { unidadeId: cadastro[tenantA].recurso }),
      ).rejects.toMatchObject({ statusCode: HTTP_STATUS.BAD_REQUEST });
    });
  });

  describe('aviso da vaga', () => {
    it('cancelamento avisa o primeiro da fila, um por vez, e o mesmo evento não avisa de novo', async () => {
      await configurar();

      const dono = await pessoa();
      const primeira = await pessoa();
      const segunda = await pessoa();
      const reserva = await reservar(dono.pessoaId, '14:00');

      await entrar(primeira.pessoaId);
      await entrar(segunda.pessoaId, { periodo: 'tarde' });
      // Quem pediu manhã não serve para as 14:00; o dono da reserva também não é avisado.
      await entrar((await pessoa()).pessoaId, { periodo: 'manha' });
      await entrar(dono.pessoaId);

      const evento = await cancelarELiberar(reserva);

      expect(enviados).toHaveLength(1);

      expect(enviados[0]).toMatchObject({
        conversaId: primeira.conversaId,
        tipoEnvio: 'automacao',
        mensagem: { tipo: 'texto' },
      });

      expect(enviados[0].mensagem.texto).toContain('ter, 05/03/2030 às 14:00');
      expect(enviados[0].mensagem.texto).toContain('só fica reservado depois');

      // O mesmo evento de novo (o C1 entrega pelo menos uma vez): nada novo.
      await criarTratadorDaListaDeEspera(opcoes())(evento, { tenantId: tenantA });
      expect(enviados).toHaveLength(1);
      expect(await vagas()).toHaveLength(1);

      // Antes de vencer a janela de resposta, a rodada não avisa ninguém.
      const [vaga] = await vagas();

      expect(await processarVaga(tenantA, vaga.id, opcoes(em('2030-03-04T10:30')))).toMatchObject({
        tentou: false,
      });

      // Venceu: a segunda é avisada, a primeira nunca de novo.
      await processarVaga(tenantA, vaga.id, opcoes(em('2030-03-04T11:01')));
      expect(enviados.map((p) => p.conversaId)).toEqual([primeira.conversaId, segunda.conversaId]);

      // Venceu de novo e ninguém mais serve: a vaga encerra.
      expect(await processarVaga(tenantA, vaga.id, opcoes(em('2030-03-04T12:02')))).toMatchObject({
        encerrada: 'sem_interessados',
      });

      expect(enviados).toHaveLength(2);

      const [entradaDaPrimeira] = await prisma.$queryRaw`
        SELECT avisos, ultimo_aviso_em FROM modulo_agenda.lista_de_espera
        WHERE tenant_id = ${tenantA}::uuid AND pessoa_id = ${primeira.pessoaId}::uuid`;

      expect(entradaDaPrimeira.avisos).toBe(1);
    });

    it('janela fechada sem template fica nao_enviado e a vez passa; com template sai o template', async () => {
      await configurar({ lote: 1 });

      const fechada = await pessoa({ janelaAte: em('2030-03-01T09:00') });
      const aberta = await pessoa();

      await entrar(fechada.pessoaId);
      await entrar(aberta.pessoaId);
      await cancelarELiberar(await reservar((await pessoa()).pessoaId, '15:00'));

      expect((await avisos()).map((a) => [a.estado, a.motivo])).toEqual([
        ['nao_enviado', 'janela_fechada'],
        ['enviado', null],
      ]);

      expect(enviados.map((p) => p.conversaId)).toEqual([aberta.conversaId]);

      await configurar({
        template: {
          nome: 'vaga_na_lista_de_espera',
          idioma: 'pt_BR',
          variaveis: ['nome', 'servico', 'data', 'hora'],
        },
      });

      enviados.length = 0;

      const outraFechada = await pessoa({ janelaAte: null });

      await entrar(outraFechada.pessoaId, { dataAte: '2030-03-06' });
      await cancelarELiberar(await reservar((await pessoa()).pessoaId, '16:00'));

      // A primeira da fila (janela fechada, antes sem template) agora recebe o template; a de
      // janela aberta ainda espera a resposta da outra vaga e não é avisada de novo.
      expect(enviados).toHaveLength(1);

      expect(enviados[0]).toMatchObject({
        conversaId: fechada.conversaId,
        mensagem: {
          tipo: 'template',
          nome: 'vaga_na_lista_de_espera',
          componentes: { corpo: ['Maria', 'Consulta', 'ter, 05/03/2030', '16:00'] },
        },
      });
    });

    it('contato bloqueado e opt-out não recebem; o lote avisa até N enviados', async () => {
      await configurar({ lote: 2 });

      const bloqueada = await pessoa();
      const semPermissao = await pessoa();
      const a = await pessoa();
      const b = await pessoa();
      const c = await pessoa();

      await prisma.$executeRaw`
        UPDATE modulo_atendimento.contatos_canal SET bloqueado_em = now()
        WHERE id = ${bloqueada.contatoId}::uuid`;

      optOut.add(semPermissao.pessoaId);

      for (const p of [bloqueada, semPermissao, a, b, c]) {
        await entrar(p.pessoaId);
      }

      await cancelarELiberar(await reservar((await pessoa()).pessoaId, '09:00'));

      expect((await avisos()).map((x) => x.motivo ?? x.estado)).toEqual([
        'contato_bloqueado',
        'opt_out',
        'enviado',
        'enviado',
      ]);

      expect(enviados.map((p) => p.conversaId)).toEqual([a.conversaId, b.conversaId]);
    });

    it('remarcação libera o horário anterior; vaga ocupada encerra como preenchida', async () => {
      await configurar();

      const interessada = await pessoa();
      const outra = await pessoa();
      const reserva = await reservar((await pessoa()).pessoaId, '10:30');

      await entrar(interessada.pessoaId);
      await entrar(outra.pessoaId);

      await remarcarReserva(
        tenantA,
        { reservaId: reserva.id, inicio: '2030-03-05T11:30' },
        {
          agora: AGORA,
        },
      );

      const evento = await eventoDa(reserva.id, 'agenda.reserva_remarcada');

      await criarTratadorDaListaDeEspera(opcoes())(evento, { tenantId: tenantA });
      expect(enviados).toHaveLength(1);
      expect(enviados[0].mensagem.texto).toContain('às 10:30');

      // A interessada agendou o horário (a confirmada dá a entrada como atendida).
      const agendada = await reservar(interessada.pessoaId, '10:30');

      await criarTratadorDaListaDeEspera(opcoes())(
        await eventoDa(agendada.id, 'agenda.reserva_confirmada').catch(() => ({
          tipo: 'agenda.reserva_confirmada',
          entidade: { tipo: 'reserva', id: agendada.id },
          chaves: {},
        })),
        { tenantId: tenantA },
      );

      const [entrada] = await prisma.$queryRaw`
        SELECT estado, reserva_id::text FROM modulo_agenda.lista_de_espera
        WHERE tenant_id = ${tenantA}::uuid AND pessoa_id = ${interessada.pessoaId}::uuid`;

      expect(entrada).toEqual({ estado: 'atendida', reserva_id: agendada.id });

      const [vaga] = await vagas();

      expect(await processarVaga(tenantA, vaga.id, opcoes(em('2030-03-04T11:05')))).toMatchObject({
        encerrada: 'preenchida',
      });

      expect(enviados).toHaveLength(1);
    });

    it('fora do horário de atendimento espera; em cima da hora encerra', async () => {
      await configurar();
      await entrar((await pessoa()).pessoaId, { dataDe: '2030-03-04', dataAte: '2030-03-05' });

      const noite = em('2030-03-04T22:00');

      await cancelarELiberar(await reservar((await pessoa()).pessoaId, '08:00'), tenantA, noite);
      expect(enviados).toHaveLength(0);

      const [vaga] = await vagas();

      expect(vaga.estado).toBe('aberta');
      expect(new Date(vaga.proxima_rodada_em).getTime()).toBeGreaterThan(noite.getTime());

      // Às 07:50 do dia, faltam 10 minutos: não vale mais avisar.
      expect(await processarVaga(tenantA, vaga.id, opcoes(em('2030-03-05T07:50')))).toMatchObject({
        encerrada: 'passou',
      });

      expect(enviados).toHaveLength(0);
    });

    it('a regra de antecedência vale: horário que não pode mais ser marcado não é oferecido', async () => {
      await configurar();

      await definirRegraPadrao(tenantA, {
        antecedenciaMinimaMinutos: 60 * 48,
        antecedenciaMaximaDias: null,
        limitePorDia: null,
      });

      try {
        await entrar((await pessoa()).pessoaId);
        await cancelarELiberar(await reservar((await pessoa()).pessoaId, '17:00'));

        expect(enviados).toHaveLength(0);
        expect((await vagas())[0]).toMatchObject({ estado: 'encerrada', motivo: 'preenchida' });
      } finally {
        await definirRegraPadrao(tenantA, {
          antecedenciaMinimaMinutos: 0,
          antecedenciaMaximaDias: null,
          limitePorDia: null,
        });
      }
    });

    it('avisos desligados pelo dono não enviam', async () => {
      await configurar({ avisosAtivos: false });
      await entrar((await pessoa()).pessoaId);
      await cancelarELiberar(await reservar((await pessoa()).pessoaId, '13:00'));

      expect(enviados).toHaveLength(0);
      expect((await vagas())[0]).toMatchObject({ estado: 'encerrada', motivo: 'desligado' });
    });
  });

  describe('concorrência', () => {
    it('a mesma vaga em paralelo avisa uma vez só', async () => {
      await configurar();
      await entrar((await pessoa()).pessoaId);

      const reserva = await reservar((await pessoa()).pessoaId, '11:00');

      await cancelarReserva(tenantA, { reservaId: reserva.id, motivo: 'equipe' }, { agora: AGORA });

      const evento = await eventoDa(reserva.id, 'agenda.reserva_cancelada');

      await Promise.all(
        Array.from({ length: 4 }, () =>
          criarTratadorDaListaDeEspera(opcoes())(evento, { tenantId: tenantA }),
        ),
      );

      expect(enviados).toHaveLength(1);
      expect(await avisos()).toHaveLength(1);
      expect(await vagas()).toHaveLength(1);
    });

    it('duas vagas e dois interessados: cada um é avisado de uma vaga, sem repetir', async () => {
      await configurar();

      const p1 = await pessoa();
      const p2 = await pessoa();

      await entrar(p1.pessoaId);
      await entrar(p2.pessoaId);

      const r1 = await reservar((await pessoa()).pessoaId, '09:30');
      const r2 = await reservar((await pessoa()).pessoaId, '09:30', {
        recurso: cadastro[tenantA].outro,
      });

      await cancelarReserva(tenantA, { reservaId: r1.id, motivo: 'cliente' }, { agora: AGORA });
      await cancelarReserva(tenantA, { reservaId: r2.id, motivo: 'cliente' }, { agora: AGORA });

      const eventos = [
        await eventoDa(r1.id, 'agenda.reserva_cancelada'),
        await eventoDa(r2.id, 'agenda.reserva_cancelada'),
      ];

      await Promise.all(
        eventos.map((evento) =>
          criarTratadorDaListaDeEspera(opcoes())(evento, { tenantId: tenantA }),
        ),
      );

      // Quem perdeu a disputa da trava volta na rodada (adiada); roda até assentar.
      for (const vaga of await vagas()) {
        await processarVaga(tenantA, vaga.id, opcoes(em('2030-03-04T10:20')));
      }

      const lidos = await avisos();
      const enviadosPorPessoa = lidos
        .filter((a) => a.estado === 'enviado')
        .map((a) => a.pessoa_id)
        .sort();

      expect(enviadosPorPessoa).toEqual([p1.pessoaId, p2.pessoaId].sort());
      expect(new Set(lidos.map((a) => a.vaga_id)).size).toBe(2);
      expect(enviados).toHaveLength(2);
    });
  });

  describe('isolamento e expiração', () => {
    it('a vaga de um tenant nunca avisa entrada de outro, e a RLS esconde as entradas', async () => {
      await configurar({}, tenantA);
      await configurar({}, tenantB, donoB);

      const deB = await pessoa({ tenantId: tenantB });

      await entrar(deB.pessoaId, {}, tenantB);
      await cancelarELiberar(await reservar((await pessoa()).pessoaId, '12:00'));

      expect(enviados).toHaveLength(0);
      expect(await avisos(tenantB)).toHaveLength(0);

      const vistasPorA = await getTenantClient(
        tenantA,
        (tx) => tx.$queryRaw`SELECT id FROM modulo_agenda.lista_de_espera`,
      );
      const vagasVistasPorB = await getTenantClient(
        tenantB,
        (tx) => tx.$queryRaw`SELECT id FROM modulo_atendimento.lista_de_espera_vagas`,
      );

      expect(vistasPorA).toHaveLength(0);
      expect(vagasVistasPorB).toHaveLength(0);
    });

    it('a entrada vencida expira e não é avisada', async () => {
      await configurar();

      const { entrada } = await entrar((await pessoa()).pessoaId, { validadeDias: 1 }, tenantA);

      await agenda.expirarListaDeEspera(tenantA, { agora: em('2030-03-06T01:00') });

      const [lida] = await prisma.$queryRaw`
        SELECT estado FROM modulo_agenda.lista_de_espera WHERE id = ${entrada.id}::uuid`;

      expect(lida.estado).toBe('expirada');
    });
  });

  describe('ferramenta do bot', () => {
    it('põe a pessoa da conversa na lista (idempotente pela chamada) e pergunta quando é ambíguo', async () => {
      const ferramenta = obterFerramenta('entrar_na_lista_de_espera');
      const { pessoaId, conversaId } = await pessoa();
      const botId = await buscarUsuarioBot(tenantA);
      const ctx = (entrada, chamada = randomUUID()) => ({
        tenantId: tenantA,
        conversaId,
        pessoaId,
        ator: { tenantId: tenantA, usuarioId: botId, papel: 'BOT', origem: 'bot' },
        entrada,
        chaveIdempotencia: chamada,
        sinal: new globalThis.AbortController().signal,
        registrarCusto: () => {},
        aprovadaPor: null,
      });

      expect(ferramenta.autonomiaPadrao).toBe('sombra');

      const chamada = randomUUID();
      const primeira = await ferramenta.executar(
        ctx({ servico: 'consulta', dia: '2030-03-05', periodo: 'tarde' }, chamada),
      );
      const repetida = await ferramenta.executar(
        ctx({ servico: 'consulta', dia: '2030-03-05', periodo: 'tarde' }, chamada),
      );

      expect(primeira).toMatchObject({ entrou: true, jaEstava: false, escolha: null });

      expect(repetida).toMatchObject({
        entrou: true,
        jaEstava: true,
        entradaId: primeira.entradaId,
      });

      expect(ferramenta.saida.safeParse(primeira).success).toBe(true);

      // Dois profissionais e o cliente pediu "Dr": a agenda pede a escolha, ninguém entra.
      const ambigua = await ferramenta.executar(
        ctx({ servico: 'Consulta', profissional: 'Dr', dia: '2030-03-05' }),
      );

      expect(ambigua.entrou).toBe(false);
      expect(ferramenta.saida.safeParse(ambigua).success).toBe(true);
    });
  });

  describe('HTTP', () => {
    it('a equipe lista e remove; só o dono configura', async () => {
      const { entrada } = await entrar((await pessoa()).pessoaId);
      const lista = await app.inject({
        method: 'GET',
        url: '/agenda/lista-de-espera',
        headers: { authorization: `Bearer ${tokenOperador}` },
      });

      expect(lista.statusCode).toBe(HTTP_STATUS.OK);

      expect(lista.json().data).toMatchObject({
        total: 1,
        itens: [{ id: entrada.id, servicoNome: 'Consulta', pessoaNome: 'Maria da Silva' }],
      });

      const remover = await app.inject({
        method: 'POST',
        url: `/agenda/lista-de-espera/${entrada.id}/remover`,
        headers: { authorization: `Bearer ${tokenOperador}` },
      });

      expect(remover.json().data).toMatchObject({ mudou: true, entrada: { estado: 'removida' } });

      const outroTenant = await app.inject({
        method: 'POST',
        url: `/agenda/lista-de-espera/${randomUUID()}/remover`,
        headers: { authorization: `Bearer ${tokenOperador}` },
      });

      expect(outroTenant.statusCode).toBe(HTTP_STATUS.NOT_FOUND);

      const url = '/atendimento/lista-de-espera/configuracao';
      const negado = await app.inject({
        method: 'GET',
        url,
        headers: { authorization: `Bearer ${tokenOperador}` },
      });

      expect(negado.statusCode).toBe(HTTP_STATUS.FORBIDDEN);

      const invalido = await app.inject({
        method: 'PUT',
        url,
        headers: { authorization: `Bearer ${tokenDono}` },
        payload: { avisosAtivos: true, lote: 9, janelaRespostaMinutos: 60, validadeDias: 30 },
      });

      expect(invalido.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);

      const salvo = await app.inject({
        method: 'PUT',
        url,
        headers: { authorization: `Bearer ${tokenDono}` },
        payload: {
          avisosAtivos: true,
          lote: 2,
          janelaRespostaMinutos: 30,
          validadeDias: 15,
          template: { nome: 'vaga_na_lista_de_espera', variaveis: ['nome', 'data'] },
        },
      });

      expect(salvo.statusCode).toBe(HTTP_STATUS.OK);

      expect(salvo.json().data).toMatchObject({
        configurada: true,
        configuracao: { lote: 2, template: { idioma: 'pt_BR' } },
        templateSugerido: { nome: 'vaga_na_lista_de_espera' },
      });
    });
  });
});
