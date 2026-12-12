/* eslint-disable no-magic-numbers -- casos de banco usam minutos, horas e datas literais para ler como um expediente */
import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { getAdminClient, getTenantClient } from '#core/db/tenantClient.js';

import { criarBloqueio, editarBloqueio, listarBloqueios } from './services/bloqueios.service.js';
import { definirExpediente, obterExpediente } from './services/expediente.service.js';
import { listarHorariosLivres } from './services/horarios.service.js';
import {
  criarRecurso,
  editarRecurso,
  excluirRecurso,
  listarRecursos,
  obterRecurso,
} from './services/recursos.service.js';
import {
  definirRegraDoRecurso,
  definirRegraPadrao,
  listarRegras,
  obterRegraEfetiva,
  removerRegraDoRecursoPorId,
} from './services/regras.service.js';
import {
  criarServico,
  definirRecursosDoServico,
  excluirServico,
  listarServicos,
  obterServico,
} from './services/servicos.service.js';

/**
 * Agenda (S2-B01, migrations 0116 a 0118) contra o Postgres de verdade: RLS entre tenants, FKs
 * compostas, nomes únicos, validações e os horários livres ponta a ponta.
 *
 * GRAVA no banco de `DATABASE_URL` (dois tenants "SMOKE agenda", apagados no fim) — só roda
 * com `CRM_DB_TESTS=1`, num banco descartável.
 */

const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 60_000;
const NAO_ENCONTRADO = 404;
const CONFLITO = 409;
const INVALIDO = 400;
const SEGUNDA = 1;
const AGORA = new Date('2026-03-01T00:00:00Z');

const BASE = { descricao: null, usuarioId: null, unidadeId: null, ativo: true };

rodar('agenda no banco (CRM_DB_TESTS=1)', () => {
  const prisma = getAdminClient();
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const usuarioA = randomUUID();

  beforeAll(async () => {
    await prisma.tenant.createMany({
      data: [tenantA, tenantB].map((id) => ({
        id,
        nome: 'SMOKE agenda',
        subdomain: `smoke-ag-${id.slice(0, 8)}`,
      })),
    });

    await prisma.usuario.create({
      data: {
        id: usuarioA,
        tenantId: tenantA,
        nome: 'Dra. Teste',
        email: `${usuarioA}@teste.local`,
      },
    });
  }, TIMEOUT_MS);

  afterAll(async () => {
    await prisma.tenant.deleteMany({ where: { id: { in: [tenantA, tenantB] } } });
  }, TIMEOUT_MS);

  it(
    'recursos: cria, lê, edita, lista paginado e exclui; nome único por tipo',
    async () => {
      const unidade = await criarRecurso(tenantA, { ...BASE, tipo: 'unidade', nome: 'Matriz' });
      const prof = await criarRecurso(tenantA, {
        ...BASE,
        tipo: 'profissional',
        nome: 'Dra. Ana',
        usuarioId: usuarioA,
        unidadeId: unidade.id,
      });

      expect(prof).toMatchObject({ usuarioId: usuarioA, unidadeId: unidade.id });
      expect((await obterRecurso(tenantA, prof.id)).nome).toBe('Dra. Ana');

      await criarRecurso(tenantA, { ...BASE, tipo: 'sala', nome: 'Sala 1' });
      // O mesmo nome em outro tipo é permitido.
      await criarRecurso(tenantA, { ...BASE, tipo: 'sala', nome: 'Matriz' });

      await expect(
        criarRecurso(tenantA, { ...BASE, tipo: 'profissional', nome: 'DRA. ANA' }),
      ).rejects.toMatchObject({ statusCode: CONFLITO });

      const pagina = await listarRecursos(tenantA, { pagina: 1, porPagina: 2 });

      expect(pagina).toMatchObject({ total: 4, pagina: 1, porPagina: 2 });
      expect(pagina.itens).toHaveLength(2);

      expect(
        (await listarRecursos(tenantA, { tipo: 'sala', pagina: 1, porPagina: 20 })).total,
      ).toBe(2);

      const editado = await editarRecurso(tenantA, prof.id, { ativo: false, unidadeId: null });

      expect(editado).toMatchObject({ ativo: false, unidadeId: null });
      expect(await excluirRecurso(tenantA, prof.id)).toEqual({ removido: true });

      await expect(obterRecurso(tenantA, prof.id)).rejects.toMatchObject({
        statusCode: NAO_ENCONTRADO,
      });
    },
    TIMEOUT_MS,
  );

  it(
    'recursos: valida unidade, usuário e tipo',
    async () => {
      const sala = await criarRecurso(tenantA, { ...BASE, tipo: 'sala', nome: 'Sala V' });
      const unidade = await criarRecurso(tenantA, { ...BASE, tipo: 'unidade', nome: 'Filial V' });

      // Unidade que é sala, unidade dentro de unidade, usuário em sala e usuário inexistente.
      await expect(
        criarRecurso(tenantA, { ...BASE, tipo: 'sala', nome: 'X1', unidadeId: sala.id }),
      ).rejects.toMatchObject({ statusCode: INVALIDO });

      await expect(
        criarRecurso(tenantA, { ...BASE, tipo: 'unidade', nome: 'X2', unidadeId: unidade.id }),
      ).rejects.toMatchObject({ statusCode: INVALIDO });

      await expect(
        criarRecurso(tenantA, { ...BASE, tipo: 'sala', nome: 'X3', usuarioId: usuarioA }),
      ).rejects.toMatchObject({ statusCode: INVALIDO });

      await expect(
        criarRecurso(tenantA, {
          ...BASE,
          tipo: 'profissional',
          nome: 'X4',
          usuarioId: randomUUID(),
        }),
      ).rejects.toMatchObject({ statusCode: INVALIDO });
    },
    TIMEOUT_MS,
  );

  it(
    'isolamento: um tenant não vê, edita nem usa recurso, serviço ou bloqueio do outro',
    async () => {
      const doA = await criarRecurso(tenantA, { ...BASE, tipo: 'sala', nome: 'Sala Iso' });
      const servicoB = await criarServico(tenantB, {
        nome: 'Corte',
        descricao: null,
        duracaoMinutos: 30,
        intervaloMinutos: 0,
        ativo: true,
      });
      const doB = await criarRecurso(tenantB, { ...BASE, tipo: 'sala', nome: 'Sala Iso' });

      expect((await listarRecursos(tenantB, { pagina: 1, porPagina: 50 })).itens).toHaveLength(1);

      await expect(obterRecurso(tenantB, doA.id)).rejects.toMatchObject({
        statusCode: NAO_ENCONTRADO,
      });

      await expect(editarRecurso(tenantB, doA.id, { nome: 'Invadido' })).rejects.toMatchObject({
        statusCode: NAO_ENCONTRADO,
      });

      await expect(excluirRecurso(tenantB, doA.id)).rejects.toMatchObject({
        statusCode: NAO_ENCONTRADO,
      });

      await expect(obterServico(tenantA, servicoB.id)).rejects.toMatchObject({
        statusCode: NAO_ENCONTRADO,
      });

      await expect(definirRecursosDoServico(tenantB, servicoB.id, [doA.id])).rejects.toMatchObject({
        statusCode: INVALIDO,
      });

      await expect(
        criarBloqueio(tenantB, {
          recursoId: doA.id,
          tipo: 'pontual',
          motivo: null,
          inicio: new Date('2026-04-01T00:00:00Z'),
          fim: new Date('2026-04-02T00:00:00Z'),
        }),
      ).rejects.toMatchObject({ statusCode: INVALIDO });

      await expect(definirExpediente(tenantB, doA.id, [])).rejects.toMatchObject({
        statusCode: NAO_ENCONTRADO,
      });

      await expect(
        definirRegraDoRecurso(tenantB, doA.id, {
          antecedenciaMinimaMinutos: 0,
          antecedenciaMaximaDias: null,
          limitePorDia: null,
        }),
      ).rejects.toMatchObject({ statusCode: NAO_ENCONTRADO });

      // RLS pura: sem filtro de tenant, o tenant B só enxerga as próprias linhas.
      const linhas = await getTenantClient(
        tenantB,
        (tx) => tx.$queryRaw`SELECT id FROM modulo_agenda.recurso`,
      );

      expect(linhas.map((linha) => linha.id)).toEqual([doB.id]);
    },
    TIMEOUT_MS,
  );

  it(
    'o banco recusa linha de outro tenant, FK cruzada, duração inválida e expediente sobreposto',
    async () => {
      const sala = await criarRecurso(tenantA, { ...BASE, tipo: 'sala', nome: 'Sala DB' });
      const deB = await criarRecurso(tenantB, { ...BASE, tipo: 'sala', nome: 'Sala DB B' });

      await expect(
        getTenantClient(
          tenantA,
          (tx) => tx.$executeRaw`
            INSERT INTO modulo_agenda.recurso (tenant_id, tipo, nome)
            VALUES (${tenantB}::uuid, 'sala', 'Vazamento')
          `,
        ),
      ).rejects.toThrow();

      // FK composta: bloqueio do tenant A apontando para recurso do tenant B.
      await expect(
        getTenantClient(
          tenantA,
          (tx) => tx.$executeRaw`
            INSERT INTO modulo_agenda.bloqueio (tenant_id, recurso_id, tipo, inicio, fim)
            VALUES (${tenantA}::uuid, ${deB.id}::uuid, 'pontual', now(), now() + interval '1 hour')
          `,
        ),
      ).rejects.toThrow();

      await expect(
        getTenantClient(
          tenantA,
          (tx) => tx.$executeRaw`
            INSERT INTO modulo_agenda.servico (tenant_id, nome, duracao_minutos)
            VALUES (${tenantA}::uuid, 'Curto', 1)
          `,
        ),
      ).rejects.toThrow();

      await expect(
        getTenantClient(
          tenantA,
          (tx) => tx.$executeRaw`
            INSERT INTO modulo_agenda.expediente
              (tenant_id, recurso_id, dia_semana, inicio_minutos, fim_minutos)
            VALUES
              (${tenantA}::uuid, ${sala.id}::uuid, 1, 540, 720),
              (${tenantA}::uuid, ${sala.id}::uuid, 1, 600, 780)
          `,
        ),
      ).rejects.toThrow();
    },
    TIMEOUT_MS,
  );

  it(
    'serviços: nome único, vínculo com recursos e exclusão em cascata',
    async () => {
      const sala = await criarRecurso(tenantA, { ...BASE, tipo: 'sala', nome: 'Sala S' });
      const servico = await criarServico(tenantA, {
        nome: 'Consulta',
        descricao: null,
        duracaoMinutos: 45,
        intervaloMinutos: 15,
        ativo: true,
      });

      await expect(
        criarServico(tenantA, {
          nome: 'consulta',
          descricao: null,
          duracaoMinutos: 30,
          intervaloMinutos: 0,
          ativo: true,
        }),
      ).rejects.toMatchObject({ statusCode: CONFLITO });

      const vinculado = await definirRecursosDoServico(tenantA, servico.id, [sala.id, sala.id]);

      expect(vinculado.recursoIds).toEqual([sala.id]);

      expect(
        (await listarServicos(tenantA, { recursoId: sala.id, pagina: 1, porPagina: 10 })).total,
      ).toBe(1);

      await excluirRecurso(tenantA, sala.id);

      expect((await obterServico(tenantA, servico.id)).recursoIds).toEqual([]);
      expect(await excluirServico(tenantA, servico.id)).toEqual({ removido: true });
    },
    TIMEOUT_MS,
  );

  it(
    'expediente: troca inteira, devolve HH:MM e recusa sobreposição',
    async () => {
      const sala = await criarRecurso(tenantA, { ...BASE, tipo: 'sala', nome: 'Sala E' });

      const salvo = await definirExpediente(tenantA, sala.id, [
        { diaSemana: SEGUNDA, inicio: 840, fim: 1080 },
        { diaSemana: SEGUNDA, inicio: 540, fim: 720 },
        { diaSemana: 2, inicio: 0, fim: 1440 },
      ]);

      expect(salvo.intervalos).toEqual([
        { diaSemana: 1, inicio: '09:00', fim: '12:00' },
        { diaSemana: 1, inicio: '14:00', fim: '18:00' },
        { diaSemana: 2, inicio: '00:00', fim: '24:00' },
      ]);

      await expect(
        definirExpediente(tenantA, sala.id, [
          { diaSemana: SEGUNDA, inicio: 540, fim: 720 },
          { diaSemana: SEGUNDA, inicio: 700, fim: 800 },
        ]),
      ).rejects.toMatchObject({ statusCode: INVALIDO });

      // A recusa não apagou o expediente anterior.
      expect((await obterExpediente(tenantA, sala.id)).intervalos).toHaveLength(3);
      expect((await definirExpediente(tenantA, sala.id, [])).intervalos).toEqual([]);
    },
    TIMEOUT_MS,
  );

  it(
    'bloqueios: cria, edita, filtra por período e valida o intervalo',
    async () => {
      const sala = await criarRecurso(tenantA, { ...BASE, tipo: 'sala', nome: 'Sala B' });
      const ferias = await criarBloqueio(tenantA, {
        recursoId: sala.id,
        tipo: 'ferias',
        motivo: 'Férias de julho',
        inicio: new Date('2026-07-01T03:00:00Z'),
        fim: new Date('2026-07-16T03:00:00Z'),
      });
      const feriado = await criarBloqueio(tenantA, {
        recursoId: null,
        tipo: 'feriado',
        motivo: null,
        inicio: new Date('2026-09-07T03:00:00Z'),
        fim: new Date('2026-09-08T03:00:00Z'),
      });

      expect(feriado.recursoId).toBeNull();

      const julho = await listarBloqueios(tenantA, {
        de: new Date('2026-07-10T00:00:00Z'),
        ate: new Date('2026-07-11T00:00:00Z'),
        pagina: 1,
        porPagina: 10,
      });

      expect(julho.itens.map((item) => item.id)).toEqual([ferias.id]);

      await expect(
        editarBloqueio(tenantA, ferias.id, { fim: new Date('2026-06-01T00:00:00Z') }),
      ).rejects.toMatchObject({ statusCode: INVALIDO });

      expect((await editarBloqueio(tenantA, ferias.id, { tipo: 'pontual' })).tipo).toBe('pontual');
    },
    TIMEOUT_MS,
  );

  it(
    'regras AG-06: padrão do sistema, da empresa e do recurso',
    async () => {
      const sala = await criarRecurso(tenantA, { ...BASE, tipo: 'sala', nome: 'Sala R' });

      expect((await obterRegraEfetiva(tenantA, sala.id)).origem).toBe('padrao');
      expect((await listarRegras(tenantA)).padraoDoSistema).toBe(true);

      await definirRegraPadrao(tenantA, {
        antecedenciaMinimaMinutos: 60,
        antecedenciaMaximaDias: 30,
        limitePorDia: 5,
      });

      await definirRegraPadrao(tenantA, {
        antecedenciaMinimaMinutos: 120,
        antecedenciaMaximaDias: null,
        limitePorDia: 5,
      });

      expect(await obterRegraEfetiva(tenantA, sala.id)).toMatchObject({
        origem: 'empresa',
        antecedenciaMinimaMinutos: 120,
        antecedenciaMaximaDias: null,
      });

      await definirRegraDoRecurso(tenantA, sala.id, {
        antecedenciaMinimaMinutos: 0,
        antecedenciaMaximaDias: 7,
        limitePorDia: null,
      });

      expect(await obterRegraEfetiva(tenantA, sala.id)).toMatchObject({
        origem: 'recurso',
        limitePorDia: null,
      });

      expect((await listarRegras(tenantA)).porRecurso).toHaveLength(1);
      expect(await removerRegraDoRecursoPorId(tenantA, sala.id)).toEqual({ removido: true });

      await expect(removerRegraDoRecursoPorId(tenantA, sala.id)).rejects.toMatchObject({
        statusCode: NAO_ENCONTRADO,
      });

      // A regra da empresa do tenant A não vaza para o B.
      const salaB = await criarRecurso(tenantB, { ...BASE, tipo: 'sala', nome: 'Sala R' });

      expect((await obterRegraEfetiva(tenantB, salaB.id)).origem).toBe('padrao');
    },
    TIMEOUT_MS,
  );

  it(
    'horários livres: expediente, bloqueio da unidade, regra e erros tipados',
    async () => {
      const unidade = await criarRecurso(tenantB, { ...BASE, tipo: 'unidade', nome: 'Un H' });
      const prof = await criarRecurso(tenantB, {
        ...BASE,
        tipo: 'profissional',
        nome: 'Prof H',
        unidadeId: unidade.id,
      });
      const servico = await criarServico(tenantB, {
        nome: 'Atendimento H',
        descricao: null,
        duracaoMinutos: 60,
        intervaloMinutos: 0,
        ativo: true,
      });
      const pedido = {
        recursoId: prof.id,
        servicoId: servico.id,
        de: new Date('2026-03-09T00:00:00Z'),
        ate: new Date('2026-03-17T00:00:00Z'),
      };

      // Sem vínculo, o serviço não é oferecido por este recurso.
      await expect(listarHorariosLivres(tenantB, pedido, { agora: AGORA })).rejects.toMatchObject({
        statusCode: INVALIDO,
      });

      await definirRecursosDoServico(tenantB, servico.id, [prof.id]);
      await definirExpediente(tenantB, prof.id, [{ diaSemana: SEGUNDA, inicio: 540, fim: 660 }]);

      await definirRegraDoRecurso(tenantB, prof.id, {
        antecedenciaMinimaMinutos: 0,
        antecedenciaMaximaDias: 90,
        limitePorDia: null,
      });

      const livre = await listarHorariosLivres(tenantB, pedido, { agora: AGORA });

      // Fuso padrão do tenant: America/Sao_Paulo (UTC-3).
      expect(livre.fuso).toBe('America/Sao_Paulo');

      expect(livre.horarios.map((horario) => horario.inicio)).toEqual([
        '2026-03-09T12:00:00.000Z',
        '2026-03-09T13:00:00.000Z',
        '2026-03-16T12:00:00.000Z',
        '2026-03-16T13:00:00.000Z',
      ]);

      // Bloqueio da UNIDADE (não do profissional) tira a segunda-feira 9/3 inteira.
      await criarBloqueio(tenantB, {
        recursoId: unidade.id,
        tipo: 'pontual',
        motivo: null,
        inicio: new Date('2026-03-09T00:00:00Z'),
        fim: new Date('2026-03-10T00:00:00Z'),
      });

      const comBloqueio = await listarHorariosLivres(tenantB, pedido, { agora: AGORA });

      expect(comBloqueio.horarios.map((horario) => horario.data)).toEqual([
        '2026-03-16',
        '2026-03-16',
      ]);

      // Um agendamento (S2-B02, ainda por vir) entra pelo encaixe e conta no limite por dia.
      await definirRegraDoRecurso(tenantB, prof.id, {
        antecedenciaMinimaMinutos: 0,
        antecedenciaMaximaDias: 90,
        limitePorDia: 1,
      });

      const comLimite = await listarHorariosLivres(tenantB, pedido, {
        agora: AGORA,
        agendamentos: [
          { inicio: new Date('2026-03-16T15:00:00Z'), fim: new Date('2026-03-16T16:00:00Z') },
        ],
      });

      expect(comLimite.horarios).toEqual([]);

      await expect(
        listarHorariosLivres(tenantB, { ...pedido, ate: new Date('2026-12-31T00:00:00Z') }),
      ).rejects.toMatchObject({ statusCode: INVALIDO });

      await expect(
        listarHorariosLivres(tenantB, { ...pedido, recursoId: randomUUID() }),
      ).rejects.toMatchObject({ statusCode: NAO_ENCONTRADO });
    },
    TIMEOUT_MS,
  );
});
