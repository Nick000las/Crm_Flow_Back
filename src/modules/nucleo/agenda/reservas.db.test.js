/* eslint-disable no-magic-numbers -- casos de banco usam minutos, horas, datas e contagens literais para ler como uma agenda */
import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { getAdminClient, getTenantClient } from '#core/db/tenantClient.js';

import { apiPublicaDaAgenda as api } from './public-api.js';
import { criarBloqueio } from './services/bloqueios.service.js';
import { fonteDeEventosDaAgenda } from './services/eventos-fonte.service.js';
import { definirExpediente } from './services/expediente.service.js';
import { listarHorariosLivres } from './services/horarios.service.js';
import { criarRecurso, excluirRecurso } from './services/recursos.service.js';
import { definirRegraDoRecurso, removerRegraDoRecursoPorId } from './services/regras.service.js';
import { criarServico, definirRecursosDoServico } from './services/servicos.service.js';

/**
 * Reserva da agenda (S2-B02, C14, migrations 0143 e 0144) contra o Postgres de verdade: teste 8
 * da Sprint 2 (sem agendamento duplo, com concorrência real), a trava no banco, idempotência,
 * RLS, expediente, bloqueio, regra AG-06, passado, fuso, pendente que expira, cancelar,
 * remarcar e os eventos do C1.
 *
 * GRAVA no banco de `DATABASE_URL` (tenants "SMOKE reserva", apagados no fim) — só roda com
 * `CRM_DB_TESTS=1`, num banco descartável.
 */

const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const CONFLITO = 409;
const NAO_ENCONTRADO = 404;
const INVALIDO = 400;
const TENTATIVAS = 20;
// Segunda, 02/03/2026, 09:00 em São Paulo (UTC-3, sem horário de verão).
const AGORA = new Date('2026-03-02T12:00:00Z');
const opcoes = { agora: AGORA };
const UTEIS = [1, 2, 3, 4, 5];

rodar('reserva da agenda no banco (CRM_DB_TESTS=1)', () => {
  const prisma = getAdminClient();
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const usuarioA = randomUUID();
  const pessoa = randomUUID();
  let prof;
  let prof2;
  let servico;
  let profB;

  /** Uma chave nova a cada pedido. */
  const chave = () => `teste:${randomUUID()}`;

  /** Pedido padrão: serviço de 30 min (+10 de intervalo) com a profissional, pelo bot. */
  const pedido = (extra = {}) => ({
    recursoId: prof.id,
    servicoId: servico.id,
    pessoaId: pessoa,
    origem: 'bot',
    chaveDeIdempotencia: chave(),
    criadoPorId: usuarioA,
    ...extra,
  });

  const ativasNoBanco = (tenantId, recursoId) =>
    prisma.$queryRaw`
      SELECT id, inicio, estado FROM modulo_agenda.reserva
      WHERE tenant_id = ${tenantId}::uuid AND recurso_id = ${recursoId}::uuid
        AND estado IN ('pendente_confirmacao', 'confirmada')
      ORDER BY inicio
    `;

  const eventos = (tenantId, entidadeId) =>
    prisma.$queryRaw`
      SELECT tipo, payload FROM modulo_agenda.agenda_event
      WHERE tenant_id = ${tenantId}::uuid AND entidade_id = ${entidadeId}::uuid
      ORDER BY txid, seq
    `;

  beforeAll(async () => {
    await prisma.tenant.createMany({
      data: [
        { id: tenantA, nome: 'SMOKE reserva', subdomain: `smoke-res-${tenantA.slice(0, 8)}` },
        {
          id: tenantB,
          nome: 'SMOKE reserva',
          subdomain: `smoke-res-${tenantB.slice(0, 8)}`,
          fusoHorario: 'Asia/Tokyo',
        },
      ],
    });

    await prisma.usuario.create({
      data: { id: usuarioA, tenantId: tenantA, nome: 'Bot', email: `${usuarioA}@teste.local` },
    });

    const base = { descricao: null, usuarioId: null, unidadeId: null, ativo: true };

    prof = await criarRecurso(tenantA, { ...base, tipo: 'profissional', nome: 'Dra. Ana' });
    prof2 = await criarRecurso(tenantA, { ...base, tipo: 'profissional', nome: 'Dr. Bruno' });
    profB = await criarRecurso(tenantB, { ...base, tipo: 'profissional', nome: 'Dr. Kenji' });

    servico = await criarServico(tenantA, {
      nome: 'Consulta',
      descricao: null,
      duracaoMinutos: 30,
      intervaloMinutos: 10,
      ativo: true,
    });

    await definirRecursosDoServico(tenantA, servico.id, [prof.id, prof2.id]);

    // Segunda a sexta, 09:00 às 18:00 (hora local de cada tenant).
    const semana = UTEIS.map((diaSemana) => ({ diaSemana, inicio: 540, fim: 1080 }));

    await definirExpediente(tenantA, prof.id, semana);
    await definirExpediente(tenantA, prof2.id, semana);
    await definirExpediente(tenantB, profB.id, semana);
  }, TIMEOUT_MS);

  afterAll(async () => {
    await prisma.tenant.deleteMany({ where: { id: { in: [tenantA, tenantB] } } });
  }, TIMEOUT_MS);

  it(
    'teste 8: 20 reservas simultâneas no mesmo horário e recurso, exatamente 1 vence',
    async () => {
      const inicio = '2026-03-03T14:00';
      const resultados = await Promise.allSettled(
        Array.from({ length: TENTATIVAS }, () =>
          api.reservarHorario(tenantA, pedido({ inicio }), opcoes),
        ),
      );
      const venceram = resultados.filter((r) => r.status === 'fulfilled');
      const perderam = resultados.filter((r) => r.status === 'rejected');

      expect(venceram).toHaveLength(1);
      expect(perderam).toHaveLength(TENTATIVAS - 1);

      for (const perdeu of perderam) {
        expect(perdeu.reason).toMatchObject({
          statusCode: CONFLITO,
          details: { motivo: 'ocupado' },
        });
      }

      const vencedora = venceram[0].value.reserva;

      expect(vencedora).toMatchObject({
        recursoId: prof.id,
        estado: 'confirmada',
        inicio: '2026-03-03T17:00:00.000Z',
        fim: '2026-03-03T17:30:00.000Z',
        ocupadoAte: '2026-03-03T17:40:00.000Z',
        origem: 'bot',
        pessoaId: pessoa,
      });

      const noBanco = await ativasNoBanco(tenantA, prof.id);

      expect(
        noBanco.filter((linha) => linha.inicio.toISOString() === vencedora.inicio),
      ).toHaveLength(1);

      // Um evento só, do vencedor, sem dado pessoal além de ids.
      const [criado, ...resto] = await eventos(tenantA, vencedora.id);

      expect(resto).toHaveLength(0);
      expect(criado.tipo).toBe('agenda.reserva_criada');

      expect(Object.keys(criado.payload).sort()).toEqual(
        [
          'criadoPorId',
          'estado',
          'fim',
          'inicio',
          'origem',
          'pessoaId',
          'recursoId',
          'reservaId',
          'servicoId',
          'versao',
        ].sort(),
      );
    },
    TIMEOUT_MS,
  );

  it(
    'a trava é do banco: INSERT direto e simultâneo que se sobrepõe, sem o service, também só entra 1',
    async () => {
      const inserir = (minuto) =>
        getTenantClient(
          tenantA,
          (tx) => tx.$executeRaw`
            INSERT INTO modulo_agenda.reserva
              (tenant_id, recurso_id, inicio, fim, ocupado_ate, estado, origem, chave_idempotencia)
            VALUES
              (${tenantA}::uuid, ${prof2.id}::uuid,
               ${`2026-03-04T15:${minuto}:00Z`}::timestamptz,
               ${`2026-03-04T15:${minuto}:00Z`}::timestamptz + interval '30 minutes',
               ${`2026-03-04T15:${minuto}:00Z`}::timestamptz + interval '30 minutes',
               'confirmada', 'equipe', ${chave()})
          `,
        );
      // Começos diferentes (15:00, 15:05, ... 15:25), todos sobrepostos ao de 15:00.
      const minutos = ['00', '05', '10', '15', '20', '25'];
      const resultados = await Promise.allSettled([...minutos, ...minutos].map(inserir));
      const entraram = resultados.filter((r) => r.status === 'fulfilled');
      // 23P01: a restrição de exclusão; 40P01: o Postgres desfez uma espera circular entre elas;
      // 'Transaction already closed': a espera passou do tempo da transação e ela foi desfeita.
      const codigos = resultados
        .filter((r) => r.status === 'rejected')
        .map((r) => String(r.reason?.meta?.code ?? r.reason?.message).slice(0, 200));

      // A garantia é "nunca mais de uma": num INSERT cru e simultâneo o Postgres pode desfazer
      // várias transações por espera circular (40P01) e, sob carga, nenhuma entrar. Quem serializa
      // para entrar sempre uma é o service (lock do recurso), coberto nos testes acima.
      expect(entraram.length, JSON.stringify(codigos)).toBeLessThanOrEqual(1);

      // O banco confirma: só há linha ativa para quem o INSERT reportou como bem-sucedido.
      const [{ ativas }] = await getTenantClient(
        tenantA,
        (tx) => tx.$queryRaw`
          SELECT count(*)::int AS ativas
          FROM modulo_agenda.reserva
          WHERE tenant_id = ${tenantA}::uuid AND recurso_id = ${prof2.id}::uuid
            AND estado <> 'cancelada'
            AND inicio >= '2026-03-04T15:00:00Z'::timestamptz
            AND inicio < '2026-03-04T16:00:00Z'::timestamptz
        `,
      );

      expect(ativas).toBe(entraram.length);

      for (const codigo of codigos) {
        expect(codigo).toMatch(/23P01|40P01|Transaction already closed/);
      }

      // Cancelada não trava: a restrição só vale entre ativas.
      await getTenantClient(
        tenantA,
        (tx) => tx.$executeRaw`
          UPDATE modulo_agenda.reserva
          SET estado = 'cancelada', cancelada_em = now(), motivo_cancelamento = 'equipe'
          WHERE tenant_id = ${tenantA}::uuid AND recurso_id = ${prof2.id}::uuid
        `,
      );

      await expect(inserir('10')).resolves.toBe(1);
    },
    TIMEOUT_MS,
  );

  it(
    'o intervalo depois do atendimento ocupa; encostar na borda não',
    async () => {
      const { reserva } = await api.reservarHorario(
        tenantA,
        pedido({ inicio: '2026-03-05T10:00' }),
        opcoes,
      );

      // 10:00-10:30 + 10 min: 10:35 cai no intervalo, 10:40 encosta.
      await expect(
        api.reservarHorario(tenantA, pedido({ inicio: '2026-03-05T10:35' }), opcoes),
      ).rejects.toMatchObject({ statusCode: CONFLITO, details: { motivo: 'ocupado' } });

      await expect(
        api.reservarHorario(tenantA, pedido({ inicio: '2026-03-05T10:40' }), opcoes),
      ).resolves.toMatchObject({ criada: true });

      // 09:30-10:00 + 10 min de intervalo invadiria as 10:00; 09:20 termina o intervalo às 10:00.
      await expect(
        api.reservarHorario(tenantA, pedido({ inicio: '2026-03-05T09:30' }), opcoes),
      ).rejects.toMatchObject({ details: { motivo: 'ocupado' } });

      await expect(
        api.reservarHorario(tenantA, pedido({ inicio: '2026-03-05T09:20' }), opcoes),
      ).resolves.toMatchObject({ criada: true });

      // A disponibilidade já desconta as reservas.
      const { horarios } = await api.consultarDisponibilidade(
        tenantA,
        { recursoId: prof.id, servicoId: servico.id, de: '2026-03-05', ate: '2026-03-06' },
        opcoes,
      );

      expect(horarios.map((h) => h.hora)).not.toContain('10:00');

      expect(horarios.every((h) => h.recursoId === prof.id && h.recursoNome === 'Dra. Ana')).toBe(
        true,
      );

      expect(reserva.estado).toBe('confirmada');

      // E a rota de horários livres do S2-B01 também.
      const livres = await listarHorariosLivres(
        tenantA,
        {
          recursoId: prof.id,
          servicoId: servico.id,
          de: new Date('2026-03-05T12:00:00Z'),
          ate: new Date('2026-03-05T14:00:00Z'),
        },
        opcoes,
      );

      expect(livres.horarios.map((h) => h.inicio)).not.toContain('2026-03-05T13:00:00.000Z');
    },
    TIMEOUT_MS,
  );

  it(
    'idempotência: a mesma chave devolve a mesma reserva, também em paralelo; outra hora com ela é 409',
    async () => {
      const mesma = pedido({ inicio: '2026-03-06T11:00' });
      const primeira = await api.reservarHorario(tenantA, mesma, opcoes);
      const segunda = await api.reservarHorario(tenantA, mesma, opcoes);

      expect(primeira.criada).toBe(true);
      expect(segunda).toEqual({ reserva: primeira.reserva, criada: false });

      const paralela = pedido({ inicio: '2026-03-06T15:00' });
      const todas = await Promise.all(
        Array.from({ length: 10 }, () => api.reservarHorario(tenantA, paralela, opcoes)),
      );

      expect(new Set(todas.map((r) => r.reserva.id)).size).toBe(1);
      expect(todas.filter((r) => r.criada)).toHaveLength(1);
      expect(await eventos(tenantA, todas[0].reserva.id)).toHaveLength(1);

      await expect(
        api.reservarHorario(tenantA, { ...mesma, inicio: '2026-03-06T16:00' }, opcoes),
      ).rejects.toMatchObject({ statusCode: CONFLITO, details: { motivo: 'chave_reutilizada' } });
    },
    TIMEOUT_MS,
  );

  it(
    'isolamento de tenant (RLS): o outro tenant não lê, não cancela, não usa o recurso',
    async () => {
      const { reserva } = await api.reservarHorario(
        tenantA,
        pedido({ inicio: '2026-03-09T09:00' }),
        opcoes,
      );

      await expect(api.obterReserva(tenantB, reserva.id)).rejects.toMatchObject({
        statusCode: NAO_ENCONTRADO,
      });

      await expect(
        api.cancelarReserva(tenantB, { reservaId: reserva.id, motivo: 'equipe' }),
      ).rejects.toMatchObject({ statusCode: NAO_ENCONTRADO });

      await expect(
        api.reservarHorario(
          tenantB,
          { ...pedido({ inicio: '2026-03-09T10:00' }), servicoId: undefined, duracaoMinutos: 30 },
          opcoes,
        ),
      ).rejects.toMatchObject({ statusCode: NAO_ENCONTRADO });

      const visto = await getTenantClient(
        tenantB,
        (tx) => tx.$queryRaw`
          SELECT count(*)::int AS n FROM modulo_agenda.reserva WHERE id = ${reserva.id}::uuid
        `,
      );
      const eventosVistos = await getTenantClient(
        tenantB,
        (tx) => tx.$queryRaw`
          SELECT count(*)::int AS n FROM modulo_agenda.agenda_event
          WHERE entidade_id = ${reserva.id}::uuid
        `,
      );

      expect(visto[0].n).toBe(0);
      expect(eventosVistos[0].n).toBe(0);

      // Gravar com o tenant errado: o WITH CHECK do RLS recusa.
      await expect(
        getTenantClient(
          tenantB,
          (tx) => tx.$executeRaw`
            INSERT INTO modulo_agenda.reserva
              (tenant_id, recurso_id, inicio, fim, ocupado_ate, estado, origem, chave_idempotencia)
            VALUES
              (${tenantA}::uuid, ${prof.id}::uuid, '2026-03-20T12:00Z', '2026-03-20T12:30Z',
               '2026-03-20T12:30Z', 'confirmada', 'equipe', ${chave()})
          `,
        ),
      ).rejects.toThrow();

      // A fonte do C1 lê só o tenant pedido.
      const lidos = await fonteDeEventosDaAgenda.ler({
        tenantId: tenantB,
        depois: { txid: '0', seq: '0' },
        ateTxid: '999999999999',
        limite: 100,
      });

      expect(lidos.every((evento) => evento.tenantId === tenantB)).toBe(true);
    },
    TIMEOUT_MS,
  );

  it(
    'horário bloqueado (do recurso e da empresa) e fora do expediente',
    async () => {
      await criarBloqueio(tenantA, {
        recursoId: prof.id,
        tipo: 'pontual',
        motivo: null,
        inicio: new Date('2026-03-10T15:00:00Z'),
        fim: new Date('2026-03-10T17:00:00Z'),
      });

      await criarBloqueio(tenantA, {
        recursoId: null,
        tipo: 'feriado',
        motivo: 'Feriado',
        inicio: new Date('2026-03-11T03:00:00Z'),
        fim: new Date('2026-03-12T03:00:00Z'),
      });

      for (const [inicio, motivo] of [
        ['2026-03-10T12:30', 'bloqueado'], // 15:30Z, dentro do bloqueio do recurso
        ['2026-03-10T11:45', 'bloqueado'], // 11:45-12:15 local cruza o começo (12:00 = 15:00Z)
        ['2026-03-11T10:00', 'bloqueado'], // feriado da empresa
        ['2026-03-07T10:00', 'fora_do_expediente'], // sábado
        ['2026-03-10T08:30', 'fora_do_expediente'], // antes de abrir
        ['2026-03-10T17:45', 'fora_do_expediente'], // termina depois de fechar
      ]) {
        await expect(
          api.reservarHorario(tenantA, pedido({ inicio }), opcoes),
        ).rejects.toMatchObject({ statusCode: CONFLITO, details: { motivo } });
      }

      await expect(
        api.reservarHorario(tenantA, pedido({ inicio: '2026-03-10T11:30' }), opcoes),
      ).resolves.toMatchObject({ criada: true });
    },
    TIMEOUT_MS,
  );

  it(
    'passado, antecedência mínima e máxima, e limite por dia (também em paralelo)',
    async () => {
      await expect(
        api.reservarHorario(tenantA, pedido({ inicio: '2026-03-02T08:00' }), opcoes),
      ).rejects.toMatchObject({ details: { motivo: 'passado' } });

      const regra = await definirRegraDoRecurso(tenantA, prof2.id, {
        antecedenciaMinimaMinutos: 120,
        antecedenciaMaximaDias: 30,
        limitePorDia: 1,
      });

      expect(regra).toBeTruthy();

      const doProf2 = (inicio) => pedido({ recursoId: prof2.id, inicio });

      // Agora é 09:00 local: 10:00 está a 60 min (mínima é 120).
      await expect(
        api.reservarHorario(tenantA, doProf2('2026-03-02T10:00'), opcoes),
      ).rejects.toMatchObject({ details: { motivo: 'antecedencia_minima' } });

      await expect(
        api.reservarHorario(tenantA, doProf2('2026-04-15T10:00'), opcoes),
      ).rejects.toMatchObject({ details: { motivo: 'antecedencia_maxima' } });

      // Limite de 1 por dia local, com 5 pedidos em horários diferentes ao mesmo tempo.
      const resultados = await Promise.allSettled(
        ['09:00', '10:00', '11:00', '13:00', '15:00'].map((hora) =>
          api.reservarHorario(tenantA, doProf2(`2026-03-12T${hora}`), opcoes),
        ),
      );

      expect(resultados.filter((r) => r.status === 'fulfilled')).toHaveLength(1);

      for (const recusa of resultados.filter((r) => r.status === 'rejected')) {
        expect(recusa.reason).toMatchObject({ details: { motivo: 'limite_do_dia' } });
      }

      await removerRegraDoRecursoPorId(tenantA, prof2.id);
    },
    TIMEOUT_MS,
  );

  it(
    'fuso do tenant: a mesma hora local vira instantes diferentes; ISO com fuso também vale',
    async () => {
      const emTokyo = await api.reservarHorario(
        tenantB,
        {
          recursoId: profB.id,
          duracaoMinutos: 60,
          inicio: '2026-03-03T09:00',
          origem: 'equipe',
          chaveDeIdempotencia: chave(),
        },
        opcoes,
      );

      expect(emTokyo.reserva).toMatchObject({
        inicio: '2026-03-03T00:00:00.000Z',
        fim: '2026-03-03T01:00:00.000Z',
        servicoId: null,
        pessoaId: null,
      });

      // 09:00 em São Paulo = 12:00Z, pedido com fuso explícito.
      const emSaoPaulo = await api.reservarHorario(
        tenantA,
        pedido({ inicio: '2026-03-13T09:00:00-03:00' }),
        opcoes,
      );

      expect(emSaoPaulo.reserva.inicio).toBe('2026-03-13T12:00:00.000Z');

      // 08:00 em Tóquio é antes de abrir; 18:00 de Tóquio (09:00Z) também está fora.
      await expect(
        api.reservarHorario(
          tenantB,
          {
            recursoId: profB.id,
            duracaoMinutos: 30,
            inicio: '2026-03-03T08:00',
            origem: 'equipe',
            chaveDeIdempotencia: chave(),
          },
          opcoes,
        ),
      ).rejects.toMatchObject({ details: { motivo: 'fora_do_expediente' } });

      await expect(
        api.reservarHorario(
          tenantB,
          {
            recursoId: profB.id,
            duracaoMinutos: 30,
            inicio: '2026-03-03T09:00:00Z',
            origem: 'equipe',
            chaveDeIdempotencia: chave(),
          },
          opcoes,
        ),
      ).rejects.toMatchObject({ details: { motivo: 'fora_do_expediente' } });

      // Formatos ruins: 400.
      for (const inicio of [
        'amanhã',
        '2026-02-30T10:00',
        '2026-03-03T25:00',
        '2026-03-03T10:00:30',
      ]) {
        await expect(
          api.reservarHorario(tenantA, pedido({ inicio }), opcoes),
        ).rejects.toMatchObject({ statusCode: INVALIDO });
      }

      await expect(
        api.reservarHorario(
          tenantA,
          pedido({ inicio: '2026-03-13T10:00', fim: '2026-03-13T11:00' }),
          opcoes,
        ),
      ).rejects.toMatchObject({ statusCode: INVALIDO, fields: { fim: expect.any(Array) } });
    },
    TIMEOUT_MS,
  );

  it(
    'pendente segura o horário até expirar; confirmar, expirar e cancelar publicam o evento',
    async () => {
      const inicio = '2026-03-16T14:00';
      const { reserva: pendente } = await api.reservarHorario(
        tenantA,
        pedido({ inicio, estado: 'pendente_confirmacao', expiraEmMinutos: 15 }),
        opcoes,
      );

      expect(pendente).toMatchObject({
        estado: 'pendente_confirmacao',
        expiraEm: '2026-03-02T12:15:00.000Z',
      });

      await expect(api.reservarHorario(tenantA, pedido({ inicio }), opcoes)).rejects.toMatchObject({
        details: { motivo: 'ocupado' },
      });

      // Vencida, não confirma; outra reserva leva o horário e a pendente vira cancelada (expirada).
      const depois = { agora: new Date('2026-03-02T12:20:00Z') };

      await expect(
        api.confirmarReserva(tenantA, { reservaId: pendente.id }, depois),
      ).rejects.toMatchObject({ statusCode: CONFLITO, details: { motivo: 'expirada' } });

      const { reserva: nova } = await api.reservarHorario(tenantA, pedido({ inicio }), depois);

      expect(nova.estado).toBe('confirmada');

      expect(await api.obterReserva(tenantA, pendente.id)).toMatchObject({
        estado: 'cancelada',
        motivoCancelamento: 'expirada',
      });

      expect((await eventos(tenantA, pendente.id)).map((e) => e.tipo)).toEqual([
        'agenda.reserva_criada',
        'agenda.reserva_cancelada',
      ]);

      // Pendente dentro do prazo confirma (uma vez só).
      const { reserva: outra } = await api.reservarHorario(
        tenantA,
        pedido({ inicio: '2026-03-16T15:00', estado: 'pendente_confirmacao' }),
        opcoes,
      );
      const confirmada = await api.confirmarReserva(tenantA, { reservaId: outra.id }, opcoes);

      expect(confirmada).toMatchObject({ mudou: true, reserva: { estado: 'confirmada' } });

      expect(await api.confirmarReserva(tenantA, { reservaId: outra.id }, opcoes)).toMatchObject({
        mudou: false,
      });

      // A varredura expira as vencidas do tenant.
      await api.reservarHorario(
        tenantA,
        pedido({ inicio: '2026-03-16T16:00', estado: 'pendente_confirmacao', expiraEmMinutos: 1 }),
        opcoes,
      );

      expect(await api.expirarReservasPendentes(tenantA, depois)).toEqual({ expiradas: 1 });
      expect(await api.expirarReservasPendentes(tenantA, depois)).toEqual({ expiradas: 0 });
    },
    TIMEOUT_MS,
  );

  it(
    'cancelar libera o horário (idempotente); remarcar confere tudo de novo',
    async () => {
      const { reserva } = await api.reservarHorario(
        tenantA,
        pedido({ inicio: '2026-03-17T10:00' }),
        opcoes,
      );
      const cancelada = await api.cancelarReserva(
        tenantA,
        { reservaId: reserva.id, motivo: 'cliente', canceladaPorId: usuarioA },
        opcoes,
      );

      expect(cancelada).toMatchObject({
        mudou: true,
        reserva: { estado: 'cancelada', motivoCancelamento: 'cliente', canceladaPorId: usuarioA },
      });

      expect(
        await api.cancelarReserva(tenantA, { reservaId: reserva.id, motivo: 'cliente' }, opcoes),
      ).toMatchObject({ mudou: false });

      await expect(
        api.cancelarReserva(tenantA, { reservaId: reserva.id, motivo: 'expirada' }, opcoes),
      ).rejects.toMatchObject({ statusCode: INVALIDO });

      const { reserva: ocupando } = await api.reservarHorario(
        tenantA,
        pedido({ inicio: '2026-03-17T10:00' }),
        opcoes,
      );
      const { reserva: outra } = await api.reservarHorario(
        tenantA,
        pedido({ inicio: '2026-03-17T11:00' }),
        opcoes,
      );

      // Remarcar para cima de outra: 409; para a mesma hora: nada muda; para livre: muda.
      await expect(
        api.remarcarReserva(tenantA, { reservaId: outra.id, inicio: '2026-03-17T10:15' }, opcoes),
      ).rejects.toMatchObject({ details: { motivo: 'ocupado' } });

      expect(
        await api.remarcarReserva(
          tenantA,
          { reservaId: outra.id, inicio: '2026-03-17T11:00' },
          opcoes,
        ),
      ).toMatchObject({ mudou: false });

      // Pode remarcar por cima do próprio horário antigo (ele não conta como ocupação).
      const remarcada = await api.remarcarReserva(
        tenantA,
        { reservaId: outra.id, inicio: '2026-03-17T11:20' },
        opcoes,
      );

      expect(remarcada).toMatchObject({
        mudou: true,
        reserva: { inicio: '2026-03-17T14:20:00.000Z', fim: '2026-03-17T14:50:00.000Z' },
      });

      await expect(
        api.remarcarReserva(tenantA, { reservaId: reserva.id, inicio: '2026-03-17T15:00' }, opcoes),
      ).rejects.toMatchObject({ details: { motivo: 'cancelada' } });

      expect((await eventos(tenantA, outra.id)).map((e) => e.tipo)).toEqual([
        'agenda.reserva_criada',
        'agenda.reserva_remarcada',
      ]);

      expect((await eventos(tenantA, reserva.id)).map((e) => e.tipo)).toEqual([
        'agenda.reserva_criada',
        'agenda.reserva_cancelada',
      ]);

      expect(ocupando.estado).toBe('confirmada');
    },
    TIMEOUT_MS,
  );

  it(
    'consulta por serviço junta os profissionais; encontrar por nome; recurso com reserva não se exclui',
    async () => {
      const { horarios } = await api.consultarDisponibilidade(
        tenantA,
        { servicoId: servico.id, de: '2026-03-18T09:00', ate: '2026-03-18T10:00' },
        opcoes,
      );

      expect(horarios.map((h) => `${h.hora} ${h.recursoNome}`)).toEqual([
        '09:00 Dr. Bruno',
        '09:00 Dra. Ana',
        '09:30 Dr. Bruno',
        '09:30 Dra. Ana',
      ]);

      expect(
        await api.encontrarRecursoEServico(tenantA, { recurso: 'dra. ana', servico: 'CONSULTA' }),
      ).toEqual({
        recurso: { id: prof.id, nome: 'Dra. Ana', tipo: 'profissional' },
        servico: { id: servico.id, nome: 'Consulta', duracaoMinutos: 30 },
      });

      await expect(
        api.encontrarRecursoEServico(tenantB, { servico: 'Consulta' }),
      ).rejects.toMatchObject({ statusCode: INVALIDO, fields: { servico: expect.any(Array) } });

      await expect(excluirRecurso(tenantA, prof.id)).rejects.toMatchObject({
        statusCode: CONFLITO,
      });
    },
    TIMEOUT_MS,
  );

  it(
    'o app_tenant não apaga reserva nem edita evento (append-only)',
    async () => {
      const { reserva } = await api.reservarHorario(
        tenantA,
        pedido({ inicio: '2026-03-19T10:00' }),
        opcoes,
      );

      await expect(
        getTenantClient(
          tenantA,
          (tx) => tx.$executeRaw`DELETE FROM modulo_agenda.reserva WHERE id = ${reserva.id}::uuid`,
        ),
      ).rejects.toThrow();

      await expect(
        getTenantClient(
          tenantA,
          (tx) => tx.$executeRaw`
            UPDATE modulo_agenda.agenda_event SET tipo = 'x' WHERE entidade_id = ${reserva.id}::uuid
          `,
        ),
      ).rejects.toThrow();
    },
    TIMEOUT_MS,
  );
});
