import { randomInt, randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { MODULES } from '#api/modules.js';
import { encerrarCache } from '#core/cache/cache.js';
import { getAdminClient, getTenantClient } from '#core/db/tenantClient.js';
import { registrarModulos } from '#core/registry/modules.js';
import { TenantManagement } from '#core/tenant/management.js';
import { garantirUsuarioBot } from '#core/tenant/usuario-bot.js';
import { definirExpediente } from '#modules/nucleo/agenda/services/expediente.service.js';
import { criarRecurso } from '#modules/nucleo/agenda/services/recursos.service.js';
import { definirRegraPadrao } from '#modules/nucleo/agenda/services/regras.service.js';
import { ROLES } from '#shared/constants/index.js';

import { listarOfertas } from './adapters/ofertas-de-retencao.repository.js';
import { apiDaAgenda } from './agenda/api-da-agenda.js';
import { lerAgendaDoCliente } from './services/agenda-do-cliente.service.js';
import { aprovarChamada } from './services/aprovacao.service.js';
import { definirAutonomiaDaFerramenta } from './services/configuracao.service.js';
import { processarPedidosDaRodada } from './services/executor.service.js';

/**
 * S3-F05 (VEN-12) contra o Postgres, pelo motor do C13 com a agenda de verdade: o primeiro pedido
 * para cancelar vira oferta de remarcar (nada chega à aprovação), o segundo segue; a mesma rodada
 * repetida não muda nada; cada reserva e cada conversa tem a sua oferta; sem remarcação à mão não
 * há roteiro; simulador e modo observação não gravam; falha no roteiro não barra o cliente.
 *
 * GRAVA no banco de `DATABASE_URL` (tenants SMOKE, apagados no fim): só roda com
 * `CRM_DB_TESTS=1`. Exige a migration 0220.
 */
const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const REMARCAR = 'remarcar_agendamento';
const CANCELAR = 'cancelar_agendamento';
const OFERECIDA = { situacao: 'recusada', codigo: 'retencao_oferecida' };
const LIMITE_ALEATORIO = 1_000_000_000;
const TAMANHO_SUFIXO = 8;
const DURACAO_MIN = 30;
const ABRE_MIN = 540;
const FECHA_MIN = 1080;
const QUARTA = 3;
const DUAS = 2;
// Quarta-feira bem no futuro, para o relógio real não atrapalhar.
const DIA = '2030-03-06';
const DEZ = `${DIA}T10:00`;
const ONZE = `${DIA}T11:00`;

rodar('roteiro de retenção no cancelamento (S3-F05) no banco', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const dona = randomUUID();
  let canal = '';
  let profissionais = [];

  const conversa = async (daPessoa = null) => {
    const pessoaId =
      daPessoa ??
      (
        await prisma.$queryRaw`
          INSERT INTO modulo_crm.leads (tenant_id, nome, telefone)
          VALUES (${tenantA}::uuid, 'Cliente SMOKE', ${`+5511${randomInt(LIMITE_ALEATORIO)}`})
          RETURNING id::text`
      )[0].id;
    const [{ id: contatoId }] = await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.contatos_canal (tenant_id, canal_id, identificador_externo, lead_id)
      VALUES (${tenantA}::uuid, ${canal}::uuid, ${`55119${randomInt(LIMITE_ALEATORIO)}`}, ${pessoaId}::uuid)
      RETURNING id::text`;
    const [{ id }] = await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.conversas
        (tenant_id, canal_id, contato_id, lead_id, modo_ia, janela_24h_expira_em, ultima_mensagem_em, status)
      VALUES (${tenantA}::uuid, ${canal}::uuid, ${contatoId}::uuid, ${pessoaId}::uuid, 'autopilot',
              now() + interval '1 day', now(), 'aberta')
      RETURNING id::text`;

    return { id, pessoaId, modoIa: 'autopilot' };
  };

  const rodada = async (c) => {
    const [{ id: mensagemId }] = await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.mensagens
        (tenant_id, conversa_id, canal_id, direcao, tipo, conteudo, external_id)
      VALUES (${tenantA}::uuid, ${c.id}::uuid, ${canal}::uuid, 'entrada', 'texto',
              'Quero cancelar', ${`wamid.SMOKE.F05.${randomInt(LIMITE_ALEATORIO)}`})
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

  /** O modelo pede para cancelar, numa rodada nova (se não vier uma). */
  const cancelar = async (c, entrada, { rodadaId, ...extra } = {}) => {
    const [resultado] = await processarPedidosDaRodada({
      tenantId: tenantA,
      conversa: c,
      rodadaId: rodadaId === undefined ? await rodada(c) : rodadaId,
      texto: JSON.stringify({
        decisao: 'responder',
        resposta: 'Prefere remarcar?',
        ferramentas: [{ nome: CANCELAR, entrada }],
      }),
      oferecidas: [CANCELAR, REMARCAR],
      ...extra,
    });

    return resultado;
  };

  /** Reserva o horário para a pessoa, com um profissional do caso. */
  const reservar = async (c, inicio) => {
    const recurso = profissionais.shift();
    const { reserva } = await apiDaAgenda().reservarHorario(tenantA, {
      recursoId: recurso.id,
      pessoaId: c.pessoaId,
      inicio,
      duracaoMinutos: DURACAO_MIN,
      origem: 'bot',
      chaveDeIdempotencia: `smoke:${randomUUID()}`,
    });

    return reserva.id;
  };

  const ofertasDa = (c) =>
    prisma.$queryRaw`
      SELECT reserva_id::text AS "reservaId" FROM modulo_atendimento.ofertas_de_retencao
      WHERE conversa_id = ${c.id}::uuid ORDER BY created_at`;

  const chamadasDa = (c) =>
    prisma.$queryRaw`
      SELECT id FROM modulo_atendimento.ferramentas_chamadas WHERE conversa_id = ${c.id}::uuid`;

  const liberar = (nome, autonomia) =>
    definirAutonomiaDaFerramenta(tenantA, nome, { autonomia, usuarioId: dona });

  beforeAll(async () => {
    registrarModulos(MODULES);

    for (const id of [tenantA, tenantB]) {
      await prisma.tenant.create({
        data: {
          id,
          nome: 'SMOKE retenção',
          subdomain: `smoke-f05-${id.slice(0, TAMANHO_SUFIXO)}`,
        },
      });
    }

    await prisma.usuario.create({
      data: {
        id: dona,
        tenantId: tenantA,
        nome: 'Dona',
        email: `${dona}@smoke.test`,
        role: ROLES.DONO,
      },
    });

    await prisma.tenantModule.createMany({
      data: ['atendimento', 'agenda', 'crm'].map((moduleKey) => ({ tenantId: tenantA, moduleKey })),
    });

    await TenantManagement.atualizarFeaturesTenant(tenantA, ['agenda.base']);
    await garantirUsuarioBot(tenantA);

    canal = (
      await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.canais (tenant_id, tipo, nome, phone_number_id, estado)
        VALUES (${tenantA}::uuid, 'whatsapp', 'Canal SMOKE', ${`95${randomInt(LIMITE_ALEATORIO)}`}, 'ativo')
        RETURNING id::text`
    )[0].id;

    await definirRegraPadrao(tenantA, {
      antecedenciaMinimaMinutos: 0,
      antecedenciaMaximaDias: null,
      limitePorDia: null,
    });
  });

  beforeEach(async () => {
    vi.restoreAllMocks();
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    profissionais = [];

    // Dois profissionais novos por caso: cada reserva tem a agenda livre.
    for (const nome of ['Ana', 'Bia']) {
      const recurso = await criarRecurso(tenantA, {
        tipo: 'profissional',
        nome: `${nome} ${randomUUID().slice(0, TAMANHO_SUFIXO)}`,
        descricao: null,
        usuarioId: null,
        unidadeId: null,
        ativo: true,
      });

      await definirExpediente(tenantA, recurso.id, [
        { diaSemana: QUARTA, inicio: ABRE_MIN, fim: FECHA_MIN },
      ]);

      profissionais.push(recurso);
    }

    await liberar(CANCELAR, 'sombra');
    await liberar(REMARCAR, 'sombra');
  });

  afterAll(async () => {
    await prisma.$executeRaw`DELETE FROM modulo_crm.leads WHERE tenant_id = ${tenantA}::uuid`;
    await prisma.tenant.deleteMany({ where: { id: { in: [tenantA, tenantB] } } });
    await encerrarCache();
  });

  it('1º pedido: oferece e nada vai à aprovação; 2º: vira sugestão e, aprovada, cancela', async () => {
    const c = await conversa();
    const reservaId = await reservar(c, DEZ);

    expect(await lerAgendaDoCliente(tenantA, { conversaId: c.id, pessoaId: c.pessoaId })).toContain(
      'Roteiro de cancelamento',
    );

    expect(await cancelar(c, { inicio: DEZ })).toMatchObject(OFERECIDA);
    expect(await ofertasDa(c)).toEqual([{ reservaId }]);

    expect(await lerAgendaDoCliente(tenantA, { conversaId: c.id, pessoaId: c.pessoaId })).toContain(
      'você JÁ ofereceu remarcar',
    );

    const segundo = await cancelar(c, { inicio: DEZ });

    expect(segundo.situacao).toBe('sugerida');
    expect(await ofertasDa(c)).toHaveLength(1);

    const aprovada = await aprovarChamada(
      { tenantId: tenantA, userId: dona, role: ROLES.DONO },
      c.id,
      segundo.chamadaId,
    );

    expect(aprovada.situacao).toBe('executada');

    expect((await apiDaAgenda().obterReserva(tenantA, reservaId)).estado).toBe('cancelada');
  });

  it('a mesma rodada repetida é o mesmo 1º pedido, inclusive depois do 2º', async () => {
    const c = await conversa();

    await reservar(c, DEZ);

    const rodadaId = await rodada(c);
    const primeiro = await cancelar(c, { inicio: DEZ }, { rodadaId });
    const repetido = await cancelar(c, { inicio: DEZ }, { rodadaId });

    expect(primeiro).toMatchObject(OFERECIDA);
    expect(repetido).toMatchObject({ ...OFERECIDA, chamadaId: primeiro.chamadaId });
    expect((await cancelar(c, { inicio: DEZ })).situacao).toBe('sugerida');
    expect(await cancelar(c, { inicio: DEZ }, { rodadaId })).toMatchObject(OFERECIDA);
    expect(await ofertasDa(c)).toHaveLength(1);
  });

  it('duas rodadas ao mesmo tempo: uma oferta só', async () => {
    const c = await conversa();

    await reservar(c, DEZ);

    const situacoes = (
      await Promise.all([cancelar(c, { inicio: DEZ }), cancelar(c, { inicio: DEZ })])
    ).map((resultado) => resultado.situacao);

    expect(situacoes.sort()).toEqual(['recusada', 'sugerida']);
    expect(await ofertasDa(c)).toHaveLength(1);
  });

  it('outra reserva e outra conversa têm a própria oferta', async () => {
    const c = await conversa();

    await reservar(c, DEZ);
    await reservar(c, ONZE);

    expect(await cancelar(c, { inicio: DEZ })).toMatchObject(OFERECIDA);
    expect(await cancelar(c, { inicio: ONZE })).toMatchObject(OFERECIDA);
    expect((await cancelar(c, { inicio: ONZE })).situacao).toBe('sugerida');
    expect(await ofertasDa(c)).toHaveLength(DUAS);

    expect(await cancelar(await conversa(c.pessoaId), { inicio: DEZ })).toMatchObject(OFERECIDA);
  });

  it.each(['bloqueado', 'desligado'])('remarcar em "%s": sem roteiro', async (autonomia) => {
    await liberar(REMARCAR, autonomia);

    const c = await conversa();

    await reservar(c, DEZ);

    expect((await cancelar(c, { inicio: DEZ })).situacao).toBe('sugerida');
    expect(await ofertasDa(c)).toEqual([]);

    expect(
      await lerAgendaDoCliente(tenantA, { conversaId: c.id, pessoaId: c.pessoaId }),
    ).not.toContain('Roteiro de cancelamento');
  });

  it('remarcar fora da rodada (rotina sem ela): sem roteiro', async () => {
    const c = await conversa();

    await reservar(c, DEZ);

    expect((await cancelar(c, { inicio: DEZ }, { oferecidas: [CANCELAR] })).situacao).toBe(
      'sugerida',
    );

    expect(await ofertasDa(c)).toEqual([]);
  });

  it('o modelo já tinha oferecido por conta própria: segue na hora e não oferece depois', async () => {
    const c = await conversa();

    await reservar(c, DEZ);

    expect((await cancelar(c, { inicio: DEZ, jaOfereciRemarcar: true })).situacao).toBe('sugerida');
    expect((await cancelar(c, { inicio: DEZ })).situacao).toBe('sugerida');
  });

  it('reserva que não existe: sem oferta, segue como antes', async () => {
    const c = await conversa();

    expect((await cancelar(c, { inicio: DEZ })).situacao).toBe('sugerida');
    expect(await ofertasDa(c)).toEqual([]);
  });

  it('simulador: mostra a oferta e o cancelamento seguinte, sem gravar nada', async () => {
    const c = await conversa();
    const teste = { teste: true, rodadaId: null };

    await reservar(c, DEZ);

    expect(await cancelar(c, { inicio: DEZ }, teste)).toMatchObject(OFERECIDA);

    expect((await cancelar(c, { inicio: DEZ, jaOfereciRemarcar: true }, teste)).situacao).toBe(
      'sugerida',
    );

    expect(await ofertasDa(c)).toEqual([]);
    expect(await chamadasDa(c)).toEqual([]);
  });

  it('modo observação: registra o que faria, sem oferta', async () => {
    const c = await conversa();

    await reservar(c, DEZ);

    expect((await cancelar(c, { inicio: DEZ }, { observacao: true })).situacao).toBe('observada');
    expect(await ofertasDa(c)).toEqual([]);
  });

  it('isolamento: outro tenant não vê a oferta, e o app não altera nem apaga', async () => {
    const c = await conversa();
    const reservaId = await reservar(c, DEZ);

    await cancelar(c, { inicio: DEZ });

    const filtro = { conversaId: c.id, reservaIds: [reservaId] };

    expect(await listarOfertas(tenantA, filtro)).toHaveLength(1);
    expect(await listarOfertas(tenantB, filtro)).toEqual([]);

    await expect(
      getTenantClient(
        tenantA,
        (tx) => tx.$executeRaw`DELETE FROM modulo_atendimento.ofertas_de_retencao`,
      ),
    ).rejects.toThrow(/permission denied|permissão negada/u);
  });
});
