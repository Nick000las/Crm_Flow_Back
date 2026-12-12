/* eslint-disable no-magic-numbers -- casos de banco usam datas, minutos e contagens literais */
import { randomInt, randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { MODULES } from '#api/modules.js';
import { encerrarCache } from '#core/cache/cache.js';
import { getAdminClient } from '#core/db/tenantClient.js';
import { registrarModulos } from '#core/registry/modules.js';
import { TenantManagement } from '#core/tenant/management.js';
import { garantirUsuarioBot } from '#core/tenant/usuario-bot.js';
import { definirExpediente } from '#modules/nucleo/agenda/services/expediente.service.js';
import { criarRecurso } from '#modules/nucleo/agenda/services/recursos.service.js';
import { definirRegraPadrao } from '#modules/nucleo/agenda/services/regras.service.js';
import {
  criarServico,
  definirRecursosDoServico,
} from '#modules/nucleo/agenda/services/servicos.service.js';
import { ROLES } from '#shared/constants/index.js';

import { aprovarChamada } from './services/aprovacao.service.js';
import { definirAutonomiaDaFerramenta } from './services/configuracao.service.js';
import { processarPedidosDaRodada } from './services/executor.service.js';

/**
 * S2-B02 contra o Postgres: `agendar_horario` e `consultar_disponibilidade` pelo motor do C13 com
 * a agenda de verdade (C14). Cobre: desligada por padrão, "Faz sozinho"
 * reserva com o BOT como autor e os eventos do C1, idempotência da rodada, pedidos de conversas
 * diferentes no mesmo horário (1 agenda, os outros recebem a recusa com opções), "Pede minha
 * aprovação" só reserva quando uma pessoa aprova, e a decisão 7 (a conversa não muda). A agenda
 * não contratada é coberta em `ferramentas-da-agenda.test.js`.
 *
 * GRAVA no banco de `DATABASE_URL` (tenants SMOKE, apagados no fim): só roda com
 * `CRM_DB_TESTS=1`. Exige as migrations 0113 (C13), 0116 a 0118 (agenda), 0143 e 0144.
 */
const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const AGENDAR = 'agendar_horario';
const CONSULTAR = 'consultar_disponibilidade';

rodar('ferramentas de agenda (S2-B02) no banco', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const dona = randomUUID();
  const donoB = randomUUID();
  let canalA = '';
  let bot = '';
  let prof;
  // Um dia útil bem no futuro (quarta-feira), para o relógio real não atrapalhar.
  const DIA = '2030-03-06';

  const conversa = async (tenantId, modoIa = 'autopilot') => {
    const [{ id: pessoaId }] = await prisma.$queryRaw`
      INSERT INTO modulo_crm.leads (tenant_id, nome, telefone)
      VALUES (${tenantId}::uuid, 'Cliente SMOKE', ${`+55119${randomInt(10_000_000, 99_999_999)}`})
      RETURNING id::text`;
    const [{ id: contatoId }] = await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.contatos_canal (tenant_id, canal_id, identificador_externo, lead_id)
      VALUES (${tenantId}::uuid, ${canalA}::uuid, ${`55119${randomInt(1_000_000_000)}`}, ${pessoaId}::uuid)
      RETURNING id::text`;
    const [{ id: conversaId }] = await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.conversas
        (tenant_id, canal_id, contato_id, lead_id, modo_ia, janela_24h_expira_em, ultima_mensagem_em, status)
      VALUES (${tenantId}::uuid, ${canalA}::uuid, ${contatoId}::uuid, ${pessoaId}::uuid, ${modoIa},
              now() + interval '1 day', now(), 'aberta')
      RETURNING id::text`;

    return { id: conversaId, pessoaId, modoIa };
  };

  const rodada = async (c) => {
    const [{ id: mensagemId }] = await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.mensagens
        (tenant_id, conversa_id, canal_id, direcao, tipo, conteudo, external_id)
      VALUES (${tenantA}::uuid, ${c.id}::uuid, ${canalA}::uuid, 'entrada', 'texto',
              'Quero marcar', ${`wamid.SMOKE.AGENDA.${randomInt(1_000_000_000)}`})
      RETURNING id::text`;

    return (
      await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.rodadas_bot
          (tenant_id, conversa_id, mensagem_id, estado, modo_ia, decisao, motivo, entrega)
        VALUES (${tenantA}::uuid, ${c.id}::uuid, ${mensagemId}::uuid, 'concluida', ${c.modoIa},
                'responder', 'decisao_do_modelo', 'envio')
        RETURNING id::text`
    )[0].id;
  };

  const pedir = async (c, nome, entrada, { tenantId = tenantA, rodadaId = null } = {}) => {
    const daRodada = rodadaId ?? (await rodada(c));
    const [resultado] = await processarPedidosDaRodada({
      tenantId,
      conversa: { id: c.id, modoIa: c.modoIa, pessoaId: c.pessoaId },
      rodadaId: daRodada,
      texto: JSON.stringify({
        decisao: 'responder',
        resposta: 'Vou ver a agenda.',
        ferramentas: [{ nome, entrada }],
      }),
      oferecidas: [nome],
    });

    return { ...resultado, rodadaId: daRodada };
  };

  const saidaDa = async (chamadaId) =>
    (
      await prisma.$queryRaw`
        SELECT a.saida FROM modulo_atendimento.ferramentas_auditoria a
        WHERE a.chamada_id = ${chamadaId}::uuid AND a.tipo = 'executada'`
    )[0]?.saida;

  const reservasDa = (pessoaId) =>
    prisma.$queryRaw`
      SELECT id::text, estado, origem, criado_por_id::text AS "criadoPor", chave_idempotencia AS chave
      FROM modulo_agenda.reserva WHERE tenant_id = ${tenantA}::uuid AND pessoa_id = ${pessoaId}::uuid`;

  const liberar = (nome, autonomia) =>
    definirAutonomiaDaFerramenta(tenantA, nome, { autonomia, usuarioId: dona });

  beforeAll(async () => {
    registrarModulos(MODULES);

    for (const [id, dono, modulos] of [
      [tenantA, dona, ['atendimento', 'agenda', 'crm']],
      [tenantB, donoB, ['atendimento', 'crm']],
    ]) {
      await prisma.tenant.create({
        data: { id, nome: 'SMOKE agenda bot', subdomain: `smoke-agb-${id.slice(0, 8)}` },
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

      await TenantManagement.atualizarFeaturesTenant(id, ['agenda.base']);
      await garantirUsuarioBot(id);
    }

    bot = (await prisma.usuario.findFirst({ where: { tenantId: tenantA, role: ROLES.BOT } })).id;

    canalA = (
      await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.canais (tenant_id, tipo, nome, phone_number_id, estado)
        VALUES (${tenantA}::uuid, 'whatsapp', 'Canal SMOKE', ${`97${randomInt(1_000_000_000)}`}, 'ativo')
        RETURNING id::text`
    )[0].id;

    const base = { descricao: null, usuarioId: null, unidadeId: null, ativo: true };

    prof = await criarRecurso(tenantA, { ...base, tipo: 'profissional', nome: 'Dra. Ana' });

    const servico = await criarServico(tenantA, {
      nome: 'Consulta',
      descricao: null,
      duracaoMinutos: 30,
      intervaloMinutos: 0,
      ativo: true,
    });

    await definirRecursosDoServico(tenantA, servico.id, [prof.id]);

    // O dia do teste fica anos à frente: sem antecedência máxima.
    await definirRegraPadrao(tenantA, {
      antecedenciaMinimaMinutos: 0,
      antecedenciaMaximaDias: null,
      limitePorDia: null,
    });

    await definirExpediente(
      tenantA,
      prof.id,
      [1, 2, 3, 4, 5].map((diaSemana) => ({ diaSemana, inicio: 540, fim: 1080 })),
    );
  });

  beforeEach(() => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterAll(async () => {
    await prisma.$executeRaw`DELETE FROM modulo_crm.leads WHERE tenant_id IN (${tenantA}::uuid, ${tenantB}::uuid)`;
    await prisma.tenant.deleteMany({ where: { id: { in: [tenantA, tenantB] } } });
    await encerrarCache();
  });

  it('desligada por padrão: recusada e nada reservado', async () => {
    const c = await conversa(tenantA);
    const resultado = await pedir(c, AGENDAR, { servico: 'Consulta', inicio: `${DIA}T10:00` });

    expect(resultado).toMatchObject({ situacao: 'recusada', codigo: 'ferramenta_nao_liberada' });
    expect(await reservasDa(c.pessoaId)).toEqual([]);
  });

  it('"Faz sozinho" no autopilot: reserva pendente do "sim" (S2-B05), autor BOT, eventos do C1; a conversa não muda', async () => {
    await liberar(AGENDAR, 'autonomo');

    const c = await conversa(tenantA);
    const antes = await prisma.$queryRaw`
      SELECT modo_ia, aguardando_humano_desde, status FROM modulo_atendimento.conversas
      WHERE id = ${c.id}::uuid`;
    const resultado = await pedir(c, AGENDAR, {
      servico: 'consulta',
      profissional: 'dra. ana',
      inicio: `${DIA}T10:00`,
    });

    expect(resultado.situacao).toBe('executada');

    expect(await saidaDa(resultado.chamadaId)).toMatchObject({
      agendado: true,
      estado: 'pendente_confirmacao',
      profissional: 'Dra. Ana',
      inicio: '2030-03-06T13:00:00.000Z',
    });

    expect(await reservasDa(c.pessoaId)).toEqual([
      expect.objectContaining({
        estado: 'pendente_confirmacao',
        origem: 'bot',
        criadoPor: bot,
        chave: `bot:${resultado.chamadaId}`,
      }),
    ]);

    const [{ id: reservaId }] = await reservasDa(c.pessoaId);
    const eventosDaAgenda = await prisma.$queryRaw`
      SELECT tipo FROM modulo_agenda.agenda_event WHERE entidade_id = ${reservaId}::uuid`;
    const executada = await prisma.$queryRaw`
      SELECT payload FROM modulo_atendimento.atendimento_event
      WHERE tenant_id = ${tenantA}::uuid AND tipo = 'conversa.ferramenta_executada'
        AND payload->>'chamadaId' = ${resultado.chamadaId}`;

    expect(eventosDaAgenda).toEqual([{ tipo: 'agenda.reserva_criada' }]);
    expect(executada).toHaveLength(1);

    // Decisão 7: agendar não pausa o bot, não transborda e não mexe na conversa.
    expect(
      await prisma.$queryRaw`
        SELECT modo_ia, aguardando_humano_desde, status FROM modulo_atendimento.conversas
        WHERE id = ${c.id}::uuid`,
    ).toEqual(antes);

    // A mesma rodada de novo: mesma chamada, uma reserva só.
    const repetida = await pedir(
      c,
      AGENDAR,
      { servico: 'consulta', profissional: 'dra. ana', inicio: `${DIA}T10:00` },
      { rodadaId: resultado.rodadaId },
    );

    expect(repetida.chamadaId).toBe(resultado.chamadaId);
    expect(await reservasDa(c.pessoaId)).toHaveLength(1);
  });

  it('5 conversas pedem o mesmo horário ao mesmo tempo: 1 agenda, as outras recebem opções', async () => {
    await liberar(AGENDAR, 'autonomo');

    const conversas = await Promise.all(Array.from({ length: 5 }, () => conversa(tenantA)));
    const resultados = await Promise.all(
      conversas.map((c) => pedir(c, AGENDAR, { servico: 'Consulta', inicio: `${DIA}T15:00` })),
    );

    expect(resultados.every((r) => r.situacao === 'executada')).toBe(true);

    const saidas = await Promise.all(resultados.map((r) => saidaDa(r.chamadaId)));

    expect(saidas.filter((s) => s.agendado)).toHaveLength(1);

    for (const recusa of saidas.filter((s) => !s.agendado)) {
      expect(recusa).toMatchObject({ motivo: 'ocupado' });

      expect(recusa.mensagem).toMatch(
        /^Esse horário já está ocupado\. Horários livres próximos: /u,
      );

      expect(recusa.alternativas.length).toBeGreaterThan(0);
    }
  });

  it('"Pede minha aprovação": vira sugestão; reserva só quando a dona aprova', async () => {
    await liberar(AGENDAR, 'sombra');

    const c = await conversa(tenantA);
    const resultado = await pedir(c, AGENDAR, { servico: 'Consulta', inicio: `${DIA}T11:00` });

    expect(resultado.situacao).toBe('sugerida');
    expect(await reservasDa(c.pessoaId)).toEqual([]);

    const aprovada = await aprovarChamada(
      { tenantId: tenantA, userId: dona, role: ROLES.DONO },
      c.id,
      resultado.chamadaId,
    );

    expect(aprovada.situacao).toBe('executada');
    expect(await reservasDa(c.pessoaId)).toHaveLength(1);
  });

  it('consultar: liberada, mostra os horários livres sem o já reservado', async () => {
    await liberar(CONSULTAR, 'autonomo');

    const c = await conversa(tenantA);
    const resultado = await pedir(c, CONSULTAR, { servico: 'Consulta', dia: DIA, dias: 1 });
    const saida = await saidaDa(resultado.chamadaId);

    expect(resultado.situacao).toBe('executada');

    expect(saida.opcoes.map((o) => o.hora)).toEqual([
      '09:00',
      '09:30',
      '10:30',
      '11:30',
      '12:00',
      '12:30',
    ]);

    expect(saida.mensagem).toMatch(/^Horários livres: qua, 06\/03 às 09:00 com Dra\. Ana; /u);
  });
});
