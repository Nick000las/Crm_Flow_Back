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
import { garantirUsuarioBot } from '#core/tenant/usuario-bot.js';
import { definirExpediente } from '#modules/nucleo/agenda/services/expediente.service.js';
import { criarRecurso, editarRecurso } from '#modules/nucleo/agenda/services/recursos.service.js';
import { definirRegraPadrao } from '#modules/nucleo/agenda/services/regras.service.js';
import {
  cancelarReserva,
  remarcarReserva,
  reservarHorario,
} from '#modules/nucleo/agenda/services/reservas.service.js';
import {
  criarServico,
  definirRecursosDoServico,
  editarServico,
} from '#modules/nucleo/agenda/services/servicos.service.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';

import { lerAgendaDoCliente } from '../ferramentas/services/agenda-do-cliente.service.js';
import { tratarAnamneseRespondida } from './services/anamnese-respondida.service.js';
import { definirConfiguracaoDosLembretes } from './services/configuracao.service.js';
import { criarTratadorDeEventos } from './services/consumidor.service.js';
import { estadoDosLembretesPorReserva } from './services/estado-da-reserva.service.js';
import {
  enviarConfirmacaoDaReserva,
  executarRodadaDeLembretes,
  processarLembretesDoTenant,
} from './services/lembretes.service.js';
import { tratarRespostaDoLembrete } from './services/resposta.service.js';

/**
 * S2-B06 e S2-B07 contra o Postgres (migrations 0170 e 0171): lembrete com botões, confirmação,
 * anamnese antes da consulta. O relógio (`agora`) e o provedor de envio são dublês (nada sai pela
 * rede); a agenda, o banco e a RLS são de verdade; o CRM (C3) é dublado.
 *
 * GRAVA no banco de `DATABASE_URL` (tenants SMOKE, apagados no fim): só roda com
 * `CRM_DB_TESTS=1`.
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
const TAMANHO_SUFIXO = 8;
const TELEFONE_MIN = 10_000_000;
const TELEFONE_MAX = 99_999_999;
const LIMITE_ALEATORIO = 1_000_000_000;
const HORA = 3_600_000;
const MIN = 60_000;
const FUSO = 'America/Sao_Paulo';

/** Instante do relógio de São Paulo (sem horário de verão em 2030). */
const em = (iso) => new Date(`${iso}-03:00`);

rodar(
  'Lembretes da agenda (S2-B06 e S2-B07) no banco (CRM_DB_TESTS=1)',
  { timeout: TIMEOUT_MS },
  () => {
    const prisma = getAdminClient();
    const tenantA = randomUUID();
    const tenantB = randomUUID();
    const dona = randomUUID();
    const operador = randomUUID();
    const donoB = randomUUID();
    let canalA = '';
    let canalB = '';
    let recursoA = '';
    let recursoB = '';
    let servicoA = '';
    let servicoOutro = '';
    let app;
    let tokenDono;
    let tokenOperador;
    let slot = 0;

    /** Dublês do CRM: opt-out por pessoa, links gerados e situação de cada link. */
    const estadoDoCrm = {
      permissao: new Map(),
      links: [],
      respondidos: new Set(),
      formularios: [],
    };
    const enviados = [];
    const provedor = {
      falhas: 0,
      enviar: async (pedido) => {
        if (provedor.falhas > 0) {
          provedor.falhas -= 1;

          throw new Error('rede');
        }

        enviados.push(pedido);

        const [{ id }] = await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.mensagens
          (tenant_id, conversa_id, canal_id, direcao, tipo, tipo_envio, conteudo)
        SELECT ${pedido.tenantId}::uuid, c.id, c.canal_id, 'saida', 'texto', 'automacao', 'x'
        FROM modulo_atendimento.conversas c
        WHERE c.id = ${pedido.conversaId}::uuid
        RETURNING id::text`;

        return { mensagemId: id, envioEstado: 'pendente' };
      },
    };

    const consultar = (tenantId, consulta) => getTenantClient(tenantId, consulta);

    const linhas = (reservaId, tipo = null) =>
      prisma.$queryRaw`
      SELECT id::text, tipo, estado, motivo, forma, tentativas, link_id::text, conversa_id::text,
             resposta, proxima_tentativa_em, inicio_da_reserva
      FROM modulo_atendimento.lembretes_enviados
      WHERE reserva_id = ${reservaId}::uuid AND (${tipo}::text IS NULL OR tipo = ${tipo})
      ORDER BY created_at, id`;

    /** Pessoa com conversa de WhatsApp (janela aberta por `janelaAte`). */
    const pessoaComConversa = async ({
      tenantId = tenantA,
      canalId = canalA,
      janelaAte = null,
      nome = 'Maria da Silva',
    } = {}) => {
      const [{ id: pessoaId }] = await prisma.$queryRaw`
      INSERT INTO modulo_crm.leads (tenant_id, nome, telefone)
      VALUES (${tenantId}::uuid, ${nome}, ${`+55119${randomInt(TELEFONE_MIN, TELEFONE_MAX)}`})
      RETURNING id::text`;
      const [{ id: contatoId }] = await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.contatos_canal (tenant_id, canal_id, identificador_externo, lead_id)
      VALUES (${tenantId}::uuid, ${canalId}::uuid, ${`55119${randomInt(LIMITE_ALEATORIO)}`}, ${pessoaId}::uuid)
      RETURNING id::text`;
      const [{ id: conversaId }] = await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.conversas
        (tenant_id, canal_id, contato_id, lead_id, modo_ia, janela_24h_expira_em, ultima_mensagem_em, status)
      VALUES (${tenantId}::uuid, ${canalId}::uuid, ${contatoId}::uuid, ${pessoaId}::uuid, 'shadow',
              ${janelaAte}::timestamptz, now(), 'aberta')
      RETURNING id::text`;

      return { pessoaId, conversaId };
    };

    /** Reserva confirmada. Cada chamada pega um horário próprio (o recurso é um só). */
    const reservar = async (
      pessoaId,
      { dia, hora, servicoId = servicoA, tenantId = tenantA, recursoId = recursoA } = {},
    ) => {
      slot += 1;

      const { reserva } = await reservarHorario(
        tenantId,
        {
          recursoId,
          servicoId,
          inicio: `${dia}T${hora}`,
          pessoaId,
          origem: 'equipe',
          chaveDeIdempotencia: `lembretes:${slot}:${randomUUID()}`,
        },
        { agora: em('2030-02-01T08:00') },
      );

      return reserva;
    };

    const configurar = (corpo = {}, tenantId = tenantA, usuarioId = dona) =>
      definirConfiguracaoDosLembretes(
        tenantId,
        {
          lembrete: '24h',
          confirmacaoAtiva: true,
          templates: { confirmacao: null, lembrete: null, anamnese: null },
          anamnese: { padrao: null, servicos: [] },
          ...corpo,
        },
        usuarioId,
      );

    const rodada = (agora, tenantId = tenantA) =>
      processarLembretesDoTenant(tenantId, { agora, provedor });

    const templateDoLembrete = {
      nome: 'lembrete_de_agendamento',
      idioma: 'pt_BR',
      variaveis: ['nome', 'servico', 'data', 'hora'],
      comBotoes: true,
    };

    beforeAll(async () => {
      registrarModulos(MODULES);

      for (const [id, dono, modulos] of [
        [tenantA, dona, ['atendimento', 'agenda', 'crm']],
        [tenantB, donoB, ['atendimento', 'agenda', 'crm']],
      ]) {
        await prisma.tenant.create({
          data: {
            id,
            nome: 'SMOKE lembretes B06',
            subdomain: `smoke-b06-${id.slice(0, TAMANHO_SUFIXO)}`,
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
          data: modulos.map((moduleKey) => ({ tenantId: id, moduleKey })),
        });

        await TenantManagement.atualizarFeaturesTenant(id, [
          'agenda.base',
          'atendimento.canal_whatsapp',
          'atendimento.inbox',
        ]);

        await garantirUsuarioBot(id);
        await invalidarFeatures(id);
        await invalidarAcessoModulo(id);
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

      for (const [tenantId, chave] of [
        [tenantA, 'A'],
        [tenantB, 'B'],
      ]) {
        const [{ id }] = await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.canais (tenant_id, tipo, nome, phone_number_id, estado)
        VALUES (${tenantId}::uuid, 'whatsapp', 'Canal SMOKE', ${`96${randomInt(LIMITE_ALEATORIO)}`}, 'ativo')
        RETURNING id::text`;

        if (chave === 'A') {
          canalA = id;
        } else {
          canalB = id;
        }
      }

      const base = { descricao: null, usuarioId: null, unidadeId: null, ativo: true };

      for (const tenantId of [tenantA, tenantB]) {
        const recurso = await criarRecurso(tenantId, {
          ...base,
          tipo: 'profissional',
          nome: 'Dra. Ana',
        });
        const servico = await criarServico(tenantId, {
          nome: 'Consulta',
          descricao: null,
          duracaoMinutos: 30,
          intervaloMinutos: 0,
          ativo: true,
        });

        await definirRecursosDoServico(tenantId, servico.id, [recurso.id]);

        await definirRegraPadrao(tenantId, {
          antecedenciaMinimaMinutos: 0,
          antecedenciaMaximaDias: null,
          limitePorDia: null,
        });

        // Segunda a sexta, das 08:00 às 18:00.
        await definirExpediente(
          tenantId,
          recurso.id,
          [1, 2, 3, 4, 5].map((diaSemana) => ({ diaSemana, inicio: 480, fim: 1080 })),
        );

        if (tenantId === tenantA) {
          recursoA = recurso.id;
          servicoA = servico.id;
        } else {
          recursoB = recurso.id;
        }
      }

      servicoOutro = (
        await criarServico(tenantA, {
          nome: 'Retorno',
          descricao: null,
          duracaoMinutos: 30,
          intervaloMinutos: 0,
          ativo: true,
        })
      ).id;

      await definirRecursosDoServico(tenantA, servicoOutro, [recursoA]);

      // Horário de atendimento (e de envio) do tenant A: segunda a sexta, 09:00 às 18:00.
      for (const dia of [1, 2, 3, 4, 5]) {
        await prisma.$executeRaw`
        INSERT INTO modulo_atendimento.horario_atendimento (tenant_id, dia, inicio, fim)
        VALUES (${tenantA}::uuid, ${dia}::smallint, '09:00'::time, '18:00'::time)`;
      }

      canalB ||= '';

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
      vi.spyOn(console, 'info').mockImplementation(() => {});
      vi.spyOn(console, 'warn').mockImplementation(() => {});

      enviados.length = 0;
      provedor.falhas = 0;
      estadoDoCrm.permissao.clear();
      estadoDoCrm.links.length = 0;
      estadoDoCrm.respondidos.clear();

      dublas.crm = {
        podeReceberMarketing: async (_tenant, pessoaId) =>
          estadoDoCrm.permissao.get(pessoaId) ?? { permitido: true },
        lerContextoPessoa: async () => ({ campos: { nome: 'Maria da Silva' } }),
        gerarLinkFormulario: async (ator, pessoaId, formularioId) => {
          const link = {
            linkId: randomUUID(),
            url: `https://app.test/f/${randomUUID()}`,
            ator,
            pessoaId,
            formularioId,
          };

          estadoDoCrm.links.push(link);

          return { url: link.url, expiraEm: em('2030-03-20T12:00'), linkId: link.linkId };
        },
        lerSituacaoDosLinksFormulario: async (_tenant, ids) =>
          ids.map((id) => ({
            id,
            formulario: { id: randomUUID(), nome: 'Anamnese' },
            status: 'active',
            expiraEm: em('2030-03-20T12:00'),
            respondidoEm: estadoDoCrm.respondidos.has(id) ? em('2030-03-05T10:00') : null,
            revogadoEm: null,
          })),
      };

      await configurar();
    });

    afterAll(async () => {
      await prisma.$executeRaw`DELETE FROM modulo_crm.leads WHERE tenant_id IN (${tenantA}::uuid, ${tenantB}::uuid)`;
      await prisma.tenant.deleteMany({ where: { id: { in: [tenantA, tenantB] } } });
      await app?.close();
      await encerrarCache();
    });

    // -------------------------------------------------------------------------
    // S2-B06: o lembrete
    // -------------------------------------------------------------------------

    describe('lembrete 24 h antes', () => {
      it('sai no horário certo, com os dois botões, uma vez só (inclusive em paralelo)', async () => {
        const { pessoaId, conversaId } = await pessoaComConversa({
          janelaAte: em('2030-03-06T00:00'),
        });
        const reserva = await reservar(pessoaId, { dia: '2030-03-06', hora: '14:00' });

        // Terça 14:00 é o momento (24 h antes de quarta 14:00).
        expect((await rodada(em('2030-03-05T13:59'))).enviados).toBe(0);
        expect(enviados).toHaveLength(0);

        const resultados = await Promise.all([
          rodada(em('2030-03-05T14:00')),
          rodada(em('2030-03-05T14:00')),
        ]);

        expect(resultados.reduce((total, r) => total + r.enviados, 0)).toBe(1);
        expect(enviados).toHaveLength(1);

        const [pedido] = enviados;
        const [linha] = await linhas(reserva.id, 'lembrete');

        expect(pedido).toMatchObject({
          tenantId: tenantA,
          conversaId,
          tipoEnvio: 'automacao',
          usuarioId: null,
        });

        expect(pedido.mensagem.tipo).toBe('botoes');

        expect(pedido.mensagem.texto).toContain(
          'Lembrete do seu agendamento: Consulta com Dra. Ana, qua, 06/03/2030 às 14:00',
        );

        expect(pedido.mensagem.botoes.map((botao) => botao.titulo)).toEqual([
          'Confirmo',
          'Quero remarcar',
        ]);

        expect(pedido.mensagem.botoes[0].id).toBe(`lemb:${linha.id}:confirmar`);

        expect(linha).toMatchObject({
          estado: 'enviado',
          forma: 'botoes',
          conversa_id: conversaId,
        });

        // Rodadas seguintes não repetem.
        await rodada(em('2030-03-05T14:01'));
        await rodada(em('2030-03-06T10:00'));

        expect(enviados).toHaveLength(1);
      });

      it('2 h antes: sai duas horas antes e não 24 h antes', async () => {
        await configurar({ lembrete: '2h' });

        const { pessoaId } = await pessoaComConversa({ janelaAte: em('2030-03-08T00:00') });
        const reserva = await reservar(pessoaId, { dia: '2030-03-07', hora: '14:00' });

        await rodada(em('2030-03-06T14:00'));
        await rodada(em('2030-03-07T11:59'));

        expect(enviados).toHaveLength(0);

        await rodada(em('2030-03-07T12:00'));

        expect(enviados).toHaveLength(1);
        expect(await linhas(reserva.id, 'lembrete')).toHaveLength(1);
      });

      it('desligado: nada sai', async () => {
        await configurar({ lembrete: 'desligado' });

        const { pessoaId } = await pessoaComConversa({ janelaAte: em('2030-03-12T00:00') });
        const reserva = await reservar(pessoaId, { dia: '2030-03-12', hora: '14:00' });

        await rodada(em('2030-03-11T14:30'));

        expect(enviados).toHaveLength(0);
        expect(await linhas(reserva.id)).toHaveLength(0);
      });

      it('nunca de madrugada nem fora do horário de atendimento: reserva de segunda cedo sai no fim do expediente de sexta', async () => {
        const { pessoaId } = await pessoaComConversa({ janelaAte: em('2030-03-05T00:00') });
        const reserva = await reservar(pessoaId, { dia: '2030-03-04', hora: '08:30' });

        // 24 h antes cairia no domingo 08:30 (fechado): sai na sexta, 17:55.
        await rodada(em('2030-03-02T08:30'));
        await rodada(em('2030-03-01T17:50'));

        expect(enviados).toHaveLength(0);

        await rodada(em('2030-03-01T17:55'));

        expect(enviados).toHaveLength(1);
        expect(await linhas(reserva.id, 'lembrete')).toHaveLength(1);
      });

      it('reserva que já começou não recebe lembrete', async () => {
        const { pessoaId } = await pessoaComConversa({ janelaAte: em('2030-03-14T00:00') });
        const reserva = await reservar(pessoaId, { dia: '2030-03-13', hora: '10:00' });

        await rodada(em('2030-03-13T10:00'));
        await rodada(em('2030-03-13T11:00'));

        expect(enviados).toHaveLength(0);
        expect(await linhas(reserva.id)).toHaveLength(0);
      });
    });

    describe('cancelada, remarcada e a janela de 24 h', () => {
      it('cancelada antes do envio: o lembrete não sai, nem pelo evento nem pela rodada', async () => {
        const { pessoaId } = await pessoaComConversa({ janelaAte: em('2030-03-06T00:00') });
        const reserva = await reservar(pessoaId, { dia: '2030-03-19', hora: '15:00' });
        const tratar = criarTratadorDeEventos({ agora: em('2030-03-18T12:00'), provedor });

        // Janela fechada: a linha fica pendente de janela.
        await rodada(em('2030-03-18T15:00'));

        const [antes] = await linhas(reserva.id, 'lembrete');

        expect(antes).toMatchObject({ estado: 'nao_enviado', motivo: 'janela_fechada' });

        await cancelarReserva(
          tenantA,
          { reservaId: reserva.id, motivo: 'cliente' },
          { agora: em('2030-03-18T16:00') },
        );

        await tratar(
          {
            tipo: 'agenda.reserva_cancelada',
            entidade: { tipo: 'reserva', id: reserva.id },
            chaves: {},
          },
          { tenantId: tenantA },
        );

        expect((await linhas(reserva.id, 'lembrete'))[0]).toMatchObject({
          estado: 'cancelado',
          motivo: 'reserva_cancelada',
        });

        // A janela abre depois: nada sai (a reserva está cancelada).
        await prisma.$executeRaw`UPDATE modulo_atendimento.conversas SET janela_24h_expira_em = ${em('2030-03-19T10:00')}::timestamptz WHERE tenant_id = ${tenantA}::uuid AND lead_id = ${pessoaId}::uuid`;
        await rodada(em('2030-03-18T16:30'));
        await rodada(em('2030-03-18T20:00'));

        expect(enviados).toHaveLength(0);
      });

      it('remarcada: o horário antigo é cancelado e o novo horário tem o seu lembrete (o enviado fica no histórico)', async () => {
        const { pessoaId } = await pessoaComConversa({ janelaAte: em('2030-03-27T00:00') });
        const reserva = await reservar(pessoaId, { dia: '2030-03-20', hora: '14:00' });
        const tratar = criarTratadorDeEventos({ agora: em('2030-03-19T14:00'), provedor });

        await rodada(em('2030-03-19T14:00'));

        expect(enviados).toHaveLength(1);

        const { reserva: nova } = await remarcarReserva(
          tenantA,
          { reservaId: reserva.id, inicio: '2030-03-22T14:00' },
          { agora: em('2030-03-19T15:00') },
        );

        await tratar(
          {
            tipo: 'agenda.reserva_remarcada',
            entidade: { tipo: 'reserva', id: reserva.id },
            chaves: { inicioAnterior: reserva.inicio },
          },
          { tenantId: tenantA },
        );

        // O antigo já estava enviado: fica. O novo horário ainda não é a hora.
        await rodada(em('2030-03-19T16:00'));

        expect(enviados).toHaveLength(1);

        await rodada(em('2030-03-21T14:00'));

        expect(enviados).toHaveLength(2);

        const todas = await linhas(reserva.id, 'lembrete');

        expect(todas.map((linha) => linha.estado)).toEqual(['enviado', 'enviado']);
        expect(new Date(todas[1].inicio_da_reserva).toISOString()).toBe(nova.inicio);
      });

      it('janela fechada e sem template: fica "nao_enviado: janela_fechada" e sai quando a janela abre', async () => {
        const { pessoaId } = await pessoaComConversa({ janelaAte: em('2030-03-01T00:00') });
        const reserva = await reservar(pessoaId, { dia: '2030-03-26', hora: '10:00' });

        await rodada(em('2030-03-25T10:00'));

        expect(enviados).toHaveLength(0);

        expect((await linhas(reserva.id, 'lembrete'))[0]).toMatchObject({
          estado: 'nao_enviado',
          motivo: 'janela_fechada',
        });

        // Dentro de 15 min a rodada nem tenta de novo.
        await rodada(em('2030-03-25T10:10'));

        expect((await linhas(reserva.id, 'lembrete'))[0].tentativas).toBe(0);

        // O cliente escreve (a janela abre) e, passada a espera, o lembrete sai.
        await prisma.$executeRaw`UPDATE modulo_atendimento.conversas SET janela_24h_expira_em = ${em('2030-03-26T09:00')}::timestamptz WHERE tenant_id = ${tenantA}::uuid AND lead_id = ${pessoaId}::uuid`;
        await rodada(em('2030-03-25T10:20'));

        expect(enviados).toHaveLength(1);

        expect((await linhas(reserva.id, 'lembrete'))[0]).toMatchObject({
          estado: 'enviado',
          forma: 'botoes',
        });
      });

      it('fora da janela com template configurado: sai o template, com variáveis tipadas e os botões de resposta rápida', async () => {
        await configurar({
          templates: { confirmacao: null, lembrete: templateDoLembrete, anamnese: null },
        });

        const { pessoaId } = await pessoaComConversa({ janelaAte: em('2030-03-01T00:00') });
        const reserva = await reservar(pessoaId, { dia: '2030-03-27', hora: '11:00' });

        await rodada(em('2030-03-26T11:00'));

        const [linha] = await linhas(reserva.id, 'lembrete');

        expect(enviados).toHaveLength(1);

        expect(enviados[0].mensagem).toEqual({
          tipo: 'template',
          nome: 'lembrete_de_agendamento',
          idioma: 'pt_BR',
          componentes: {
            corpo: ['Maria', 'Consulta', 'qua, 27/03/2030', '11:00'],
            botoes: [
              { indice: 0, valor: `lemb:${linha.id}:confirmar`, subType: 'quick_reply' },
              { indice: 1, valor: `lemb:${linha.id}:remarcar`, subType: 'quick_reply' },
            ],
          },
        });

        expect(enviados[0].textoRenderizado).toContain('Lembrete do seu agendamento');
        expect(linha).toMatchObject({ estado: 'enviado', forma: 'template' });
      });
    });

    describe('quem não recebe', () => {
      it('opt-out e pessoa anonimizada não recebem (nem confirmação, nem lembrete)', async () => {
        for (const [motivo, dia] of [
          ['opt_out', '2030-04-02'],
          ['anonimizada', '2030-04-03'],
        ]) {
          const { pessoaId } = await pessoaComConversa({ janelaAte: em('2030-04-10T00:00') });
          const reserva = await reservar(pessoaId, { dia, hora: '14:00' });

          estadoDoCrm.permissao.set(pessoaId, { permitido: false, motivo });

          await rodada(em(`${dia.replace(/-0(\d)$/u, (_, d) => `-0${Number(d) - 1}`)}T14:00`));

          await enviarConfirmacaoDaReserva(tenantA, reserva.id, {
            agora: em('2030-04-01T09:00'),
            provedor,
          });

          expect(enviados).toHaveLength(0);

          expect((await linhas(reserva.id, 'lembrete'))[0]).toMatchObject({
            estado: 'nao_enviado',
            motivo,
          });

          expect((await linhas(reserva.id, 'confirmacao'))[0]).toMatchObject({
            estado: 'nao_enviado',
            motivo,
          });
        }
      });

      it('reserva sem pessoa ou pessoa sem conversa: registra o motivo e não envia', async () => {
        const semConversa = (
          await prisma.$queryRaw`
          INSERT INTO modulo_crm.leads (tenant_id, nome, telefone)
          VALUES (${tenantA}::uuid, 'Sem conversa', ${`+55119${randomInt(TELEFONE_MIN, TELEFONE_MAX)}`})
          RETURNING id::text`
        )[0].id;
        const reserva = await reservar(semConversa, { dia: '2030-04-09', hora: '10:00' });
        const outra = await reservar(null, { dia: '2030-04-09', hora: '11:00' });

        await rodada(em('2030-04-08T11:00'));

        expect(enviados).toHaveLength(0);

        expect((await linhas(reserva.id, 'lembrete'))[0]).toMatchObject({
          estado: 'nao_enviado',
          motivo: 'sem_conversa',
        });

        expect((await linhas(outra.id, 'lembrete'))[0]).toMatchObject({
          estado: 'nao_enviado',
          motivo: 'sem_pessoa',
        });
      });

      it('falha de envio repete com espera crescente e desiste depois de 5 tentativas', async () => {
        const { pessoaId } = await pessoaComConversa({ janelaAte: em('2030-04-16T00:00') });
        const reserva = await reservar(pessoaId, { dia: '2030-04-16', hora: '10:00' });

        provedor.falhas = 99;

        const inicio = em('2030-04-15T10:00');

        await rodada(inicio);

        let [linha] = await linhas(reserva.id, 'lembrete');

        expect(linha).toMatchObject({ estado: 'tentando', tentativas: 1 });
        expect(new Date(linha.proxima_tentativa_em).getTime()).toBe(inicio.getTime() + 2 * MIN);

        // Antes da espera, nada.
        await rodada(new Date(inicio.getTime() + MIN));

        expect((await linhas(reserva.id, 'lembrete'))[0].tentativas).toBe(1);

        let relogio = inicio.getTime();

        for (let tentativa = 2; tentativa <= 5; tentativa += 1) {
          relogio += 40 * MIN;

          await rodada(new Date(relogio));
        }

        [linha] = await linhas(reserva.id, 'lembrete');

        expect(linha).toMatchObject({ estado: 'falhou', motivo: 'envio_falhou', tentativas: 5 });

        // Falhou de vez: não tenta mais, e a falha nunca mexeu na reserva.
        provedor.falhas = 0;
        await rodada(new Date(relogio + HORA));

        expect(enviados).toHaveLength(0);
      });
    });

    describe('confirmação da reserva', () => {
      it('manda data, hora, serviço e profissional uma vez só; desligada, não manda', async () => {
        const { pessoaId } = await pessoaComConversa({ janelaAte: em('2030-04-20T00:00') });
        const reserva = await reservar(pessoaId, { dia: '2030-04-17', hora: '16:00' });
        const agora = em('2030-04-10T09:00');

        await enviarConfirmacaoDaReserva(tenantA, reserva.id, { agora, provedor });
        await enviarConfirmacaoDaReserva(tenantA, reserva.id, { agora, provedor });

        expect(enviados).toHaveLength(1);
        expect(enviados[0].mensagem.tipo).toBe('texto');

        expect(enviados[0].mensagem.texto).toContain(
          'Consulta com Dra. Ana, qua, 17/04/2030 às 16:00',
        );

        expect((await linhas(reserva.id, 'confirmacao'))[0]).toMatchObject({
          estado: 'enviado',
          forma: 'texto',
        });

        await configurar({ confirmacaoAtiva: false });

        const outra = await reservar(pessoaId, { dia: '2030-04-17', hora: '17:00' });

        await enviarConfirmacaoDaReserva(tenantA, outra.id, { agora, provedor });

        expect(enviados).toHaveLength(1);
        expect(await linhas(outra.id, 'confirmacao')).toHaveLength(0);
      });

      it('pelo evento da reserva confirmada (C1)', async () => {
        const { pessoaId } = await pessoaComConversa({ janelaAte: em('2030-04-30T00:00') });
        const reserva = await reservar(pessoaId, { dia: '2030-04-24', hora: '10:00' });
        const tratar = criarTratadorDeEventos({ agora: em('2030-04-20T09:00'), provedor });

        await tratar(
          {
            tipo: 'agenda.reserva_confirmada',
            entidade: { tipo: 'reserva', id: reserva.id },
            chaves: {},
          },
          { tenantId: tenantA },
        );

        expect(enviados).toHaveLength(1);
      });

      it('fora da janela e sem template de confirmação: registra a janela fechada', async () => {
        const { pessoaId } = await pessoaComConversa({ janelaAte: em('2030-04-01T00:00') });
        const reserva = await reservar(pessoaId, { dia: '2030-04-25', hora: '10:00' });

        await enviarConfirmacaoDaReserva(tenantA, reserva.id, {
          agora: em('2030-04-20T09:00'),
          provedor,
        });

        expect(enviados).toHaveLength(0);

        expect((await linhas(reserva.id, 'confirmacao'))[0]).toMatchObject({
          estado: 'nao_enviado',
          motivo: 'janela_fechada',
        });
      });
    });

    describe('endereço, mapa e preparo (S3-A03)', () => {
      const ENDERECO = 'Rua das Flores, 100, *sala 2*';
      const LINK = 'https://maps.app.goo.gl/abc_123';
      let unidadeId = '';

      beforeAll(async () => {
        const unidade = await criarRecurso(tenantA, {
          tipo: 'unidade',
          nome: 'Unidade Centro',
          descricao: null,
          usuarioId: null,
          unidadeId: null,
          endereco: ENDERECO,
          linkDoMapa: LINK,
          ativo: true,
        });

        unidadeId = unidade.id;
        await editarRecurso(tenantA, recursoA, { unidadeId });
        await editarServico(tenantA, servicoA, { instrucoesDePreparo: 'Venha de cabelo seco.' });
      });

      afterAll(async () => {
        await editarRecurso(tenantA, recursoA, { unidadeId: null });
        await editarServico(tenantA, servicoA, { instrucoesDePreparo: null });
      });

      it('a confirmação e o lembrete em texto livre levam os três; o template não muda', async () => {
        const { pessoaId } = await pessoaComConversa({ janelaAte: em('2030-07-30T00:00') });
        const reserva = await reservar(pessoaId, { dia: '2030-07-17', hora: '16:00' });

        await enviarConfirmacaoDaReserva(tenantA, reserva.id, {
          agora: em('2030-07-10T09:00'),
          provedor,
        });

        await rodada(em('2030-07-16T16:00'));

        expect(enviados).toHaveLength(2);

        for (const { mensagem } of enviados) {
          expect(mensagem.texto).toContain('Endereço: Rua das Flores, 100, sala 2');
          expect(mensagem.texto).toContain(`Mapa: ${LINK}`);
          expect(mensagem.texto).toContain('Preparo: Venha de cabelo seco.');
        }

        enviados.length = 0;

        await configurar({
          templates: { confirmacao: null, lembrete: templateDoLembrete, anamnese: null },
        });

        const outra = await pessoaComConversa({ janelaAte: em('2030-03-01T00:00') });

        await reservar(outra.pessoaId, { dia: '2030-07-24', hora: '11:00' });
        await rodada(em('2030-07-23T11:00'));

        expect(enviados).toHaveLength(1);
        expect(enviados[0].mensagem.componentes.corpo).toHaveLength(4);
        expect(JSON.stringify(enviados[0])).not.toContain('Rua das Flores');
      });

      it('endereço e link só na unidade', async () => {
        await expect(editarRecurso(tenantA, recursoA, { endereco: 'Rua A' })).rejects.toMatchObject(
          {
            statusCode: HTTP_STATUS.BAD_REQUEST,
          },
        );
      });

      it('sem configuração salva: o tenant novo confirma; o que já existia continua desligado', async () => {
        await prisma.$executeRaw`DELETE FROM modulo_atendimento.lembretes_config WHERE tenant_id = ${tenantA}::uuid`;

        const { pessoaId } = await pessoaComConversa({ janelaAte: em('2030-08-30T00:00') });
        const agora = em('2030-08-10T09:00');
        const antiga = await reservar(pessoaId, { dia: '2030-08-14', hora: '10:00' });

        // Como a migration deixa quem já existia.
        await prisma.tenant.update({
          where: { id: tenantA },
          data: { confirmacaoAgendaPadrao: false },
        });

        await enviarConfirmacaoDaReserva(tenantA, antiga.id, { agora, provedor });

        expect(enviados).toHaveLength(0);

        await prisma.tenant.update({
          where: { id: tenantA },
          data: { confirmacaoAgendaPadrao: true },
        });

        const nova = await reservar(pessoaId, { dia: '2030-08-14', hora: '11:00' });

        await enviarConfirmacaoDaReserva(tenantA, nova.id, { agora, provedor });

        expect(enviados).toHaveLength(1);
      });
    });

    // -------------------------------------------------------------------------
    // A resposta do botão
    // -------------------------------------------------------------------------

    describe('resposta aos botões', () => {
      const lembreteEnviado = async (dia, hora) => {
        const { pessoaId, conversaId } = await pessoaComConversa({
          janelaAte: em('2030-05-30T00:00'),
        });
        const reserva = await reservar(pessoaId, { dia, hora });
        const vespera = new Date(new Date(reserva.inicio).getTime() - 24 * HORA);

        await rodada(vespera);

        const [linha] = await linhas(reserva.id, 'lembrete');

        expect(linha.estado).toBe('enviado');
        enviados.length = 0;

        return { pessoaId, conversaId, reserva, linha };
      };

      it('"Confirmo": carimba a presença sem mudar a reserva, a etapa nem o bot, agradece e o bot não responde de novo', async () => {
        const { conversaId, reserva, linha } = await lembreteEnviado('2030-05-08', '14:00');
        const [conversaAntes] =
          await prisma.$queryRaw`SELECT modo_ia, status, aguardando_humano_desde FROM modulo_atendimento.conversas WHERE id = ${conversaId}::uuid`;
        const agora = em('2030-05-07T15:00');

        const resultado = await tratarRespostaDoLembrete(tenantA, {
          conversaId,
          respostaId: `lemb:${linha.id}:confirmar`,
          agora,
          provedor,
        });

        expect(resultado).toEqual({ tratada: true, acao: 'confirmar', pedirRespostaDoBot: false });

        const [depois] =
          await prisma.$queryRaw`SELECT estado, confirmada_pelo_cliente_em FROM modulo_agenda.reserva WHERE id = ${reserva.id}::uuid`;

        expect(depois.estado).toBe('confirmada');
        expect(new Date(depois.confirmada_pelo_cliente_em).toISOString()).toBe(agora.toISOString());
        expect((await linhas(reserva.id, 'lembrete'))[0]).toMatchObject({ resposta: 'confirmou' });
        expect(enviados).toHaveLength(1);
        expect(enviados[0].mensagem).toMatchObject({ tipo: 'texto' });

        // Decisão 7: a conversa não mudou (etapa e bot independentes).
        const [conversaDepois] =
          await prisma.$queryRaw`SELECT modo_ia, status, aguardando_humano_desde FROM modulo_atendimento.conversas WHERE id = ${conversaId}::uuid`;

        expect(conversaDepois).toEqual(conversaAntes);

        // Evento novo, uma vez só; clicar de novo não muda nem repete.
        await tratarRespostaDoLembrete(tenantA, {
          conversaId,
          respostaId: `lemb:${linha.id}:confirmar`,
          agora: em('2030-05-07T16:00'),
          provedor,
        });

        const eventos =
          await prisma.$queryRaw`SELECT tipo FROM modulo_agenda.agenda_event WHERE entidade_id = ${reserva.id}::uuid AND tipo = 'agenda.reserva_confirmada_pelo_cliente'`;

        expect(eventos).toHaveLength(1);
      });

      it('"Quero remarcar": volta ao bot com o contexto da reserva e a equipe vê o pedido', async () => {
        const { pessoaId, conversaId, reserva, linha } = await lembreteEnviado(
          '2030-05-09',
          '15:00',
        );

        const resultado = await tratarRespostaDoLembrete(tenantA, {
          conversaId,
          respostaId: `lemb:${linha.id}:remarcar`,
          agora: new Date(),
          provedor,
        });

        expect(resultado).toEqual({ tratada: true, acao: 'remarcar', pedirRespostaDoBot: true });

        expect((await linhas(reserva.id, 'lembrete'))[0]).toMatchObject({
          resposta: 'quer_remarcar',
        });

        expect(enviados).toHaveLength(0);

        // O bot recebe a reserva marcada como "pediu para remarcar" no bloco da agenda do cliente.
        const bloco = await lerAgendaDoCliente(tenantA, { conversaId, pessoaId });

        expect(bloco).toContain('o cliente pediu para REMARCAR este horário');
        expect(bloco).toContain('ofereça novos horários');

        const [estado] = await estadoDosLembretesPorReserva(tenantA, [reserva.id]);

        expect(estado.lembrete).toMatchObject({ estado: 'enviado', resposta: 'quer_remarcar' });
      });

      it('id de lembrete de outra conversa, de reserva remarcada depois ou inventado não confirma nada', async () => {
        const { conversaId, reserva, linha } = await lembreteEnviado('2030-05-10', '10:00');
        const outra = await pessoaComConversa({ janelaAte: em('2030-05-30T00:00') });

        // Outra conversa tenta usar o id.
        expect(
          await tratarRespostaDoLembrete(tenantA, {
            conversaId: outra.conversaId,
            respostaId: `lemb:${linha.id}:confirmar`,
            provedor,
          }),
        ).toEqual({ tratada: false, pedirRespostaDoBot: true });

        // Inventado.
        expect(
          (
            await tratarRespostaDoLembrete(tenantA, {
              conversaId,
              respostaId: `lemb:${randomUUID()}:confirmar`,
              provedor,
            })
          ).tratada,
        ).toBe(false);

        // Reserva remarcada depois do lembrete: o clique antigo não confirma o horário novo.
        await remarcarReserva(
          tenantA,
          { reservaId: reserva.id, inicio: '2030-05-14T10:00' },
          { agora: em('2030-05-07T09:00') },
        );

        const velho = await tratarRespostaDoLembrete(tenantA, {
          conversaId,
          respostaId: `lemb:${linha.id}:confirmar`,
          provedor,
        });

        expect(velho).toEqual({ tratada: true, acao: 'confirmar', pedirRespostaDoBot: true });

        const [depois] =
          await prisma.$queryRaw`SELECT confirmada_pelo_cliente_em FROM modulo_agenda.reserva WHERE id = ${reserva.id}::uuid`;

        expect(depois.confirmada_pelo_cliente_em).toBeNull();
        expect(enviados).toHaveLength(0);
      });
    });

    // -------------------------------------------------------------------------
    // S2-B07: anamnese antes da consulta
    // -------------------------------------------------------------------------

    describe('anamnese antes da consulta', () => {
      const FORMULARIO = randomUUID();
      const templateDaAnamnese = {
        nome: 'anamnese_antes_da_consulta',
        idioma: 'pt_BR',
        variaveis: ['nome', 'servico', 'data', 'hora', 'link'],
        comBotoes: false,
      };
      const anamnese = (
        padrao = { formularioId: FORMULARIO, antecedenciaHoras: 48 },
        servicos = [],
      ) => ({
        anamnese: { padrao, servicos },
      });

      it('envia o link pessoal no momento configurado, uma vez só, e registra o envio', async () => {
        await configurar({ lembrete: 'desligado', ...anamnese() });

        const { pessoaId, conversaId } = await pessoaComConversa({
          janelaAte: em('2030-06-30T00:00'),
        });
        const reserva = await reservar(pessoaId, { dia: '2030-06-12', hora: '10:00' });

        // 48 h antes de quarta 10:00 = segunda 10:00.
        await rodada(em('2030-06-10T09:59'));

        expect(enviados).toHaveLength(0);
        expect(estadoDoCrm.links).toHaveLength(0);

        await rodada(em('2030-06-10T10:00'));
        await rodada(em('2030-06-10T11:00'));

        expect(estadoDoCrm.links).toHaveLength(1);
        expect(estadoDoCrm.links[0]).toMatchObject({ pessoaId, formularioId: FORMULARIO });

        // Quem gera o link é quem configurou (DONO), nunca o texto do cliente.
        expect(estadoDoCrm.links[0].ator).toMatchObject({
          tenantId: tenantA,
          usuarioId: dona,
          papel: 'DONO',
        });

        expect(enviados).toHaveLength(1);
        expect(enviados[0].mensagem.tipo).toBe('texto');
        expect(enviados[0].mensagem.texto).toContain(estadoDoCrm.links[0].url);
        // Só o link: nenhuma resposta nem dado de saúde na mensagem.
        expect(enviados[0].mensagem.texto).not.toMatch(/alergia|medic|doen/iu);

        const [linha] = await linhas(reserva.id, 'anamnese');

        expect(linha).toMatchObject({
          estado: 'enviado',
          forma: 'texto',
          link_id: estadoDoCrm.links[0].linkId,
          conversa_id: conversaId,
        });

        const [registro] =
          await prisma.$queryRaw`SELECT link_id::text FROM modulo_atendimento.conversa_formularios WHERE conversa_id = ${conversaId}::uuid`;

        expect(registro.link_id).toBe(estadoDoCrm.links[0].linkId);

        // A ficha mostra a situação: enviada, depois preenchida.
        expect(
          (await estadoDosLembretesPorReserva(tenantA, [reserva.id]))[0].anamnese.situacao,
        ).toBe('enviada');

        estadoDoCrm.respondidos.add(estadoDoCrm.links[0].linkId);

        expect(
          (await estadoDosLembretesPorReserva(tenantA, [reserva.id]))[0].anamnese.situacao,
        ).toBe('preenchida');
      });

      it('não reenvia se já foi preenchida (situação do link pelo C3)', async () => {
        await configurar({ lembrete: 'desligado', ...anamnese() });

        const { pessoaId, conversaId } = await pessoaComConversa({
          janelaAte: em('2030-06-30T00:00'),
        });
        const reserva = await reservar(pessoaId, { dia: '2030-06-13', hora: '10:00' });
        // O cliente já recebeu e preencheu antes do momento (envio manual da equipe, E02).
        const linkId = randomUUID();
        const [{ id: mensagemId }] = await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.mensagens (tenant_id, conversa_id, canal_id, direcao, tipo, tipo_envio)
        VALUES (${tenantA}::uuid, ${conversaId}::uuid, ${canalA}::uuid, 'saida', 'texto', 'manual')
        RETURNING id::text`;

        await prisma.$executeRaw`
        INSERT INTO modulo_atendimento.conversa_formularios (tenant_id, conversa_id, formulario_id, link_id, mensagem_id)
        VALUES (${tenantA}::uuid, ${conversaId}::uuid, ${FORMULARIO}::uuid, ${linkId}::uuid, ${mensagemId}::uuid)`;

        estadoDoCrm.respondidos.add(linkId);

        await rodada(em('2030-06-11T10:00'));

        expect(enviados).toHaveLength(0);
        expect(estadoDoCrm.links).toHaveLength(0);

        expect((await linhas(reserva.id, 'anamnese'))[0]).toMatchObject({
          estado: 'nao_enviado',
          motivo: 'ja_preenchida',
        });
      });

      it('por serviço: o do serviço vence o padrão; serviço desligado não envia; "pendente" antes do momento', async () => {
        await configurar({
          lembrete: 'desligado',
          ...anamnese({ formularioId: FORMULARIO, antecedenciaHoras: 48 }, [
            { servicoId: servicoA, formularioId: FORMULARIO, antecedenciaHoras: 24, ativo: true },
            {
              servicoId: servicoOutro,
              formularioId: FORMULARIO,
              antecedenciaHoras: 24,
              ativo: false,
            },
          ]),
        });

        const { pessoaId } = await pessoaComConversa({ janelaAte: em('2030-06-30T00:00') });
        const comAnamnese = await reservar(pessoaId, {
          dia: '2030-06-18',
          hora: '10:00',
          servicoId: servicoA,
        });
        const semAnamnese = await reservar(pessoaId, {
          dia: '2030-06-18',
          hora: '11:00',
          servicoId: servicoOutro,
        });

        // 48 h antes não é a hora do serviço A (24 h).
        await rodada(em('2030-06-16T10:00'));

        expect(enviados).toHaveLength(0);

        expect(
          (await estadoDosLembretesPorReserva(tenantA, [comAnamnese.id, semAnamnese.id])).map(
            (e) => e.anamnese.situacao,
          ),
        ).toEqual(['pendente', null]);

        await rodada(em('2030-06-17T10:00'));

        expect(enviados).toHaveLength(1);

        await rodada(em('2030-06-17T11:00'));

        expect(enviados).toHaveLength(1);
        expect(await linhas(semAnamnese.id, 'anamnese')).toHaveLength(0);
      });

      it('fora da janela: sem template, nem gera link (janela fechada); com template, sai o template com o link', async () => {
        await configurar({ lembrete: 'desligado', ...anamnese() });

        const { pessoaId } = await pessoaComConversa({ janelaAte: em('2030-06-01T00:00') });
        const reserva = await reservar(pessoaId, { dia: '2030-06-20', hora: '10:00' });

        await rodada(em('2030-06-18T10:00'));

        expect(estadoDoCrm.links).toHaveLength(0);

        expect((await linhas(reserva.id, 'anamnese'))[0]).toMatchObject({
          estado: 'nao_enviado',
          motivo: 'janela_fechada',
        });

        await configurar({
          lembrete: 'desligado',
          templates: { confirmacao: null, lembrete: null, anamnese: templateDaAnamnese },
          ...anamnese(),
        });

        await rodada(em('2030-06-18T10:30'));

        expect(enviados).toHaveLength(1);

        expect(enviados[0].mensagem).toMatchObject({
          tipo: 'template',
          nome: 'anamnese_antes_da_consulta',
        });

        expect(enviados[0].mensagem.componentes.corpo).toEqual([
          'Maria',
          'Consulta',
          'qui, 20/06/2030',
          '10:00',
          estadoDoCrm.links[0].url,
        ]);

        expect((await linhas(reserva.id, 'anamnese'))[0]).toMatchObject({
          estado: 'enviado',
          forma: 'template',
        });
      });
    });

    // -------------------------------------------------------------------------
    // Tenant, rodada completa e rotas
    // -------------------------------------------------------------------------

    // -------------------------------------------------------------------------
    // S3-A04 e S3-A06
    // -------------------------------------------------------------------------

    describe('as duas antecedências (S3-A04)', () => {
      const marcar = async (dia, janelaAte = em('2030-09-30T00:00')) => {
        const { pessoaId, conversaId } = await pessoaComConversa({ janelaAte });
        const reserva = await reservar(pessoaId, { dia, hora: '14:00' });

        return { pessoaId, conversaId, reserva };
      };

      it('sai o de 24 h e o de 2 h, cada um uma vez só; quem não confirmou é perguntado de novo', async () => {
        await configurar({ lembrete: '24h_2h' });

        const { conversaId, reserva } = await marcar('2030-07-03');

        await rodada(em('2030-07-02T14:00'));
        await rodada(em('2030-07-03T11:59'));

        expect(enviados).toHaveLength(1);

        await Promise.all([rodada(em('2030-07-03T12:00')), rodada(em('2030-07-03T12:00'))]);
        await rodada(em('2030-07-03T12:30'));

        expect(enviados.map((e) => e.mensagem.tipo)).toEqual(['botoes', 'botoes']);
        expect(await linhas(reserva.id, 'lembrete')).toMatchObject([{ estado: 'enviado' }]);

        const [segundo] = await linhas(reserva.id, 'lembrete_2h');

        expect(segundo).toMatchObject({ estado: 'enviado', forma: 'botoes' });

        // O botão do segundo vale como o do primeiro, e a ficha mostra os dois.
        const resposta = await tratarRespostaDoLembrete(tenantA, {
          conversaId,
          respostaId: `lemb:${segundo.id}:confirmar`,
          agora: em('2030-07-03T12:31'),
          provedor,
        });

        expect(resposta).toMatchObject({ tratada: true, acao: 'confirmar' });

        expect((await estadoDosLembretesPorReserva(tenantA, [reserva.id]))[0]).toMatchObject({
          lembrete: { estado: 'enviado' },
          lembreteDuasHoras: { estado: 'enviado', resposta: 'confirmou' },
        });
      });

      it('quem confirmou no de 24 h recebe o de 2 h como aviso, sem botões', async () => {
        await configurar({ lembrete: '24h_2h' });

        const { conversaId, reserva } = await marcar('2030-07-10');

        await rodada(em('2030-07-09T14:00'));

        const [primeiro] = await linhas(reserva.id, 'lembrete');

        await tratarRespostaDoLembrete(tenantA, {
          conversaId,
          respostaId: `lemb:${primeiro.id}:confirmar`,
          agora: em('2030-07-09T15:00'),
          provedor,
        });

        enviados.length = 0;
        await rodada(em('2030-07-10T12:00'));

        expect(enviados).toHaveLength(1);
        expect(enviados[0].mensagem.tipo).toBe('texto');
        expect(enviados[0].mensagem.texto).not.toContain('Você confirma');
      });

      it('marcada em cima da hora sai um lembrete só; fora da janela, o de 2 h usa o template', async () => {
        await configurar({ lembrete: '24h_2h' });

        const perto = await marcar('2030-07-17');

        await rodada(em('2030-07-17T11:30'));
        await rodada(em('2030-07-17T12:00'));

        expect(enviados).toHaveLength(1);

        expect((await linhas(perto.reserva.id, 'lembrete_2h'))[0]).toMatchObject({
          estado: 'nao_enviado',
          motivo: 'ja_enviada',
        });

        enviados.length = 0;

        await configurar({
          lembrete: '24h_2h',
          templates: { confirmacao: null, lembrete: templateDoLembrete, anamnese: null },
        });

        await marcar('2030-07-24', em('2030-07-01T00:00'));
        await rodada(em('2030-07-23T14:00'));
        await rodada(em('2030-07-24T12:00'));

        expect(enviados.map((e) => e.mensagem.tipo)).toEqual(['template', 'template']);
        expect(enviados[1].mensagem.componentes.botoes).toHaveLength(2);
      });

      it('contato bloqueado pela equipe não recebe', async () => {
        const { conversaId, reserva } = await marcar('2030-07-31');

        await prisma.$executeRaw`
        UPDATE modulo_atendimento.contatos_canal SET bloqueado_em = now()
        WHERE id = (SELECT contato_id FROM modulo_atendimento.conversas WHERE id = ${conversaId}::uuid)`;

        await rodada(em('2030-07-30T14:00'));

        expect(enviados).toHaveLength(0);

        expect((await linhas(reserva.id, 'lembrete'))[0]).toMatchObject({
          estado: 'nao_enviado',
          motivo: 'contato_bloqueado',
        });
      });
    });

    describe('anamnese na confirmação e aviso ao profissional (S3-A06)', () => {
      const FORMULARIO = randomUUID();
      const ligar = () =>
        configurar({
          lembrete: 'desligado',
          confirmacaoAtiva: false,
          anamnese: {
            padrao: { formularioId: FORMULARIO, antecedenciaHoras: 48 },
            servicos: [],
          },
        });
      const confirmada = (reservaId, agora) =>
        criarTratadorDeEventos({ agora, provedor })(
          { tipo: 'agenda.reserva_confirmada', entidade: { id: reservaId } },
          { tenantId: tenantA },
        );
      const avisos = (respostaId) =>
        prisma.$queryRaw`
        SELECT usuario_id::text, corpo, dados FROM notificacoes
        WHERE tenant_id = ${tenantA}::uuid AND chave_dedup = ${`anamnese_preenchida:${respostaId}`}`;
      const respondida = (respostaId, pessoaId) =>
        tratarAnamneseRespondida(
          {
            entidade: { id: respostaId },
            chaves: { formularioId: FORMULARIO, leadId: pessoaId },
          },
          { tenantId: tenantA, agora: em('2030-08-01T12:00') },
        );

      it('envia o link ao confirmar, dias antes, uma vez só; a segunda reserva não repete', async () => {
        await ligar();

        const { pessoaId } = await pessoaComConversa({ janelaAte: em('2030-09-30T00:00') });
        const reserva = await reservar(pessoaId, { dia: '2030-08-21', hora: '10:00' });

        await confirmada(reserva.id, em('2030-08-01T10:00'));
        await confirmada(reserva.id, em('2030-08-01T10:01'));
        await rodada(em('2030-08-19T10:00'));

        expect(estadoDoCrm.links).toHaveLength(1);
        expect(enviados).toHaveLength(1);
        expect((await linhas(reserva.id, 'anamnese'))[0]).toMatchObject({ estado: 'enviado' });
      });

      it('sem conversa ainda, nada é gravado: a rodada tenta na antecedência', async () => {
        await ligar();

        const [{ id: pessoaId }] = await prisma.$queryRaw`
        INSERT INTO modulo_crm.leads (tenant_id, nome, telefone)
        VALUES (${tenantA}::uuid, 'Sem conversa', ${`+55119${randomInt(TELEFONE_MIN, TELEFONE_MAX)}`})
        RETURNING id::text`;
        const reserva = await reservar(pessoaId, { dia: '2030-08-28', hora: '10:00' });

        await confirmada(reserva.id, em('2030-08-01T10:00'));

        expect(await linhas(reserva.id)).toHaveLength(0);
      });

      it('preenchida: avisa o usuário do profissional (ou o dono), uma vez por resposta', async () => {
        await ligar();

        const { pessoaId } = await pessoaComConversa({ janelaAte: em('2030-09-30T00:00') });

        await reservar(pessoaId, { dia: '2030-09-04', hora: '10:00' });

        const semVinculo = randomUUID();

        await respondida(semVinculo, pessoaId);

        expect((await avisos(semVinculo)).map((a) => a.usuario_id)).toEqual([dona]);

        await prisma.$executeRaw`
        UPDATE modulo_agenda.recurso SET usuario_id = ${operador}::uuid WHERE id = ${recursoA}::uuid`;

        const comVinculo = randomUUID();

        await respondida(comVinculo, pessoaId);
        await respondida(comVinculo, pessoaId);

        const lista = await avisos(comVinculo);

        expect(lista.map((a) => a.usuario_id)).toEqual([operador]);
        expect(lista[0].corpo).not.toContain('Maria');
        expect(lista[0].dados.rota).toBe('/agenda?data=2030-09-04');

        // Outro formulário (não é a anamnese): nada.
        const outro = randomUUID();

        await tratarAnamneseRespondida(
          { entidade: { id: outro }, chaves: { formularioId: randomUUID(), leadId: pessoaId } },
          { tenantId: tenantA },
        );

        expect(await avisos(outro)).toHaveLength(0);
      });
    });

    describe('isolamento e rodada', () => {
      it('um tenant nunca vê nem envia o lembrete do outro (RLS) e a rodada completa trata os dois', async () => {
        const a = await pessoaComConversa({ janelaAte: em('2030-07-10T00:00') });
        const b = await pessoaComConversa({
          tenantId: tenantB,
          canalId: canalB,
          janelaAte: em('2030-07-10T00:00'),
        });
        const reservaA = await reservar(a.pessoaId, { dia: '2030-07-04', hora: '14:00' });
        const reservaB = await reservar(b.pessoaId, {
          dia: '2030-07-04',
          hora: '14:00',
          tenantId: tenantB,
          recursoId: recursoB,
          servicoId: (
            await prisma.$queryRaw`SELECT id::text FROM modulo_agenda.servico WHERE tenant_id = ${tenantB}::uuid LIMIT 1`
          )[0].id,
        });

        await configurar({}, tenantB, donoB);

        // Rodada completa (todos os tenants) numa hora em que só a reserva do dia 4 está na hora.
        const total = await executarRodadaDeLembretes({ agora: em('2030-07-03T14:00'), provedor });

        expect(total.falhas).toBe(0);
        expect(enviados.map((pedido) => pedido.tenantId).sort()).toEqual([tenantA, tenantB].sort());

        const doB = await consultar(
          tenantB,
          (tx) => tx.$queryRaw`SELECT reserva_id::text FROM modulo_atendimento.lembretes_enviados`,
        );
        const doA = await consultar(
          tenantA,
          (tx) => tx.$queryRaw`SELECT reserva_id::text FROM modulo_atendimento.lembretes_enviados`,
        );

        expect(doB.map((l) => l.reserva_id)).toContain(reservaB.id);
        expect(doB.map((l) => l.reserva_id)).not.toContain(reservaA.id);
        expect(doA.map((l) => l.reserva_id)).not.toContain(reservaB.id);

        // A API da agenda também não entrega reserva de outro tenant.
        const { itens } = await (
          await import('#modules/nucleo/agenda/services/lembretes-da-agenda.service.js')
        ).reservasPorId(tenantA, { ids: [reservaB.id] });

        expect(itens).toHaveLength(0);
      });

      it('tenant sem o módulo da agenda não recebe lembrete', async () => {
        const a = await pessoaComConversa({ janelaAte: em('2030-07-20T00:00') });

        await reservar(a.pessoaId, { dia: '2030-07-16', hora: '14:00' });
        await prisma.tenantModule.deleteMany({ where: { tenantId: tenantA, moduleKey: 'agenda' } });
        await invalidarAcessoModulo(tenantA);

        try {
          await rodada(em('2030-07-15T14:00'));
        } finally {
          await prisma.tenantModule.create({ data: { tenantId: tenantA, moduleKey: 'agenda' } });
          await invalidarAcessoModulo(tenantA);
        }

        expect(enviados).toHaveLength(0);
      });

      it('a tabela é só de inserção e atualização para o app (sem DELETE)', async () => {
        await expect(
          consultar(
            tenantA,
            (tx) => tx.$executeRaw`DELETE FROM modulo_atendimento.lembretes_enviados`,
          ),
        ).rejects.toThrow();
      });
    });

    describe('rotas da configuração', () => {
      const configuracaoValida = {
        lembrete: '2h',
        confirmacaoAtiva: true,
        templates: { confirmacao: null, lembrete: templateDoLembrete, anamnese: null },
        anamnese: { padrao: null, servicos: [] },
      };
      const chamar = (method, url, token, payload) =>
        app.inject({ method, url, headers: { authorization: `Bearer ${token}` }, payload });

      it('o dono grava e lê a configuração; o operador não configura, mas lê o estado', async () => {
        const gravou = await chamar(
          'PUT',
          '/atendimento/lembretes/configuracao',
          tokenDono,
          configuracaoValida,
        );

        expect(gravou.statusCode).toBe(HTTP_STATUS.OK);

        expect(gravou.json().data.configuracao).toMatchObject({
          lembrete: '2h',
          templates: { lembrete: { nome: 'lembrete_de_agendamento' } },
        });

        const leu = await chamar('GET', '/atendimento/lembretes/configuracao', tokenDono);

        expect(leu.json().data.templatesSugeridos.lembrete.botoes).toEqual([
          'Confirmo',
          'Quero remarcar',
        ]);

        expect(
          (
            await chamar(
              'PUT',
              '/atendimento/lembretes/configuracao',
              tokenOperador,
              configuracaoValida,
            )
          ).statusCode,
        ).toBe(HTTP_STATUS.FORBIDDEN);

        expect(
          (
            await chamar(
              'GET',
              `/atendimento/lembretes/reservas?ids=${randomUUID()}`,
              tokenOperador,
            )
          ).statusCode,
        ).toBe(HTTP_STATUS.OK);
      });

      it('recusa janela fora das três opções, nome de template inválido e anamnese sem a variável do link', async () => {
        const invalida = (alteracao) =>
          chamar('PUT', '/atendimento/lembretes/configuracao', tokenDono, {
            ...configuracaoValida,
            ...alteracao,
          });

        expect((await invalida({ lembrete: '48h' })).statusCode).toBe(HTTP_STATUS.BAD_REQUEST);

        expect(
          (
            await invalida({
              templates: { lembrete: { ...templateDoLembrete, nome: 'Lembrete Agendamento' } },
            })
          ).statusCode,
        ).toBe(HTTP_STATUS.BAD_REQUEST);

        expect(
          (
            await invalida({
              templates: { lembrete: { ...templateDoLembrete, variaveis: ['cpf'] } },
            })
          ).statusCode,
        ).toBe(HTTP_STATUS.BAD_REQUEST);

        expect(
          (
            await invalida({
              templates: {
                anamnese: {
                  nome: 'anamnese',
                  idioma: 'pt_BR',
                  variaveis: ['nome'],
                  comBotoes: false,
                },
              },
            })
          ).statusCode,
        ).toBe(HTTP_STATUS.BAD_REQUEST);

        expect(
          (
            await invalida({
              anamnese: {
                padrao: { formularioId: randomUUID(), antecedenciaHoras: 0 },
                servicos: [],
              },
            })
          ).statusCode,
        ).toBe(HTTP_STATUS.BAD_REQUEST);

        expect(
          (
            await invalida({
              anamnese: {
                padrao: null,
                servicos: [
                  { servicoId: servicoA, formularioId: randomUUID(), antecedenciaHoras: 24 },
                  { servicoId: servicoA, formularioId: randomUUID(), antecedenciaHoras: 24 },
                ],
              },
            })
          ).statusCode,
        ).toBe(HTTP_STATUS.BAD_REQUEST);
      });
    });
  },
);
