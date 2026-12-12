/* eslint-disable no-magic-numbers -- casos de banco usam minutos, datas e contagens literais para ler como uma agenda */
import { Buffer } from 'node:buffer';
import { randomBytes, randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { MODULES } from '#api/modules.js';
import { getAdminClient, getTenantClient } from '#core/db/tenantClient.js';
import { sincronizarConsumidores } from '#core/eventos/eventos.js';
import { registrarModulos } from '#core/registry/modules.js';

import { apiPublicaDaAgenda as api } from '../public-api.js';
import { definirExpediente } from '../services/expediente.service.js';
import { listarHorariosLivres } from '../services/horarios.service.js';
import { criarRecurso } from '../services/recursos.service.js';
import { criarServico, definirRecursosDoServico } from '../services/servicos.service.js';
import { buscarSincronizacao } from './adapters/google.repository.js';
import { TIPOS_DE_ERRO_DO_GOOGLE } from './constants.js';
import { ErroDoGoogle } from './erro-do-google.js';
import { definirProvedorDoGoogle } from './provedor.js';
import {
  concluirConexao,
  desconectar,
  estadoDaIntegracao,
  iniciarConexao,
  listarCalendarios,
  reprocessarSincronizacoes,
  vincularCalendario,
} from './services/conexao.service.js';
import {
  processarEventosParaOGoogle,
  registrarConsumidorDoGoogle,
} from './services/consumidor.service.js';
import {
  idDoEvento,
  marcarReservaParaSincronizar,
  processarSincronizacoes,
} from './services/sincronizacao.service.js';

/**
 * Integração da agenda com o Google Calendar (S2-B04, migrations 0150 e 0151) contra o Postgres
 * de verdade, com o provedor do Google FALSO (sem rede): teste 12 da Sprint 2 (token cifrado no
 * banco, nunca na resposta nem no log), `state` inválido/expirado, isolamento por tenant,
 * intervalo do Google bloqueia horário, falha do Google não trava a reserva (cache velho e
 * aviso), token revogado vira `reautorizar`, só confirmadas sincronizam, retry e reprocesso.
 *
 * GRAVA no banco de `DATABASE_URL` (tenants "SMOKE google", apagados no fim): só com
 * `CRM_DB_TESTS=1`, num banco descartável.
 */

const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
// Segunda, 02/03/2026, 09:00 em São Paulo.
const AGORA = new Date('2026-03-02T12:00:00Z');
const opcoes = { agora: AGORA };
const UTEIS = [1, 2, 3, 4, 5];
const ACCESS = `ya29.ACCESS-${randomUUID()}`;
const REFRESH = `1//REFRESH-${randomUUID()}`;
const CALENDARIO = 'ana@clinica.exemplo';
const VARIAVEIS = [
  'GOOGLE_CLIENT_ID',
  'GOOGLE_CLIENT_SECRET',
  'GOOGLE_REDIRECT_URI',
  'GOOGLE_TOKEN_KEY',
  'FRONTEND_URL',
];

/** O provedor falso: grava as chamadas e falha quando mandado. */
function criarProvedorFalso() {
  const estado = {
    chamadas: [],
    ocupados: [],
    eventos: new Map(),
    falharLeitura: false,
    falharEscrita: null,
    refreshInvalido: false,
  };
  const registrar = (nome, dados) => estado.chamadas.push({ nome, ...dados });
  const falhaDeEscrita = () => {
    if (estado.falharEscrita) {
      throw new ErroDoGoogle(estado.falharEscrita);
    }
  };

  return {
    estado,
    provedor: {
      async trocarCodigo({ codigo, verificador }) {
        registrar('trocarCodigo', { codigo, verificador });

        return { accessToken: ACCESS, refreshToken: REFRESH, expiraEmSegundos: 3600, escopos: 'x' };
      },
      async renovar() {
        registrar('renovar');

        if (estado.refreshInvalido) {
          throw new ErroDoGoogle(TIPOS_DE_ERRO_DO_GOOGLE.TOKEN_INVALIDO, { status: 400 });
        }

        return { accessToken: ACCESS, expiraEmSegundos: 3600 };
      },
      async revogar({ token }) {
        registrar('revogar', { token });
      },
      async listarCalendarios() {
        registrar('listarCalendarios');

        return [
          { id: CALENDARIO, nome: 'Ana', principal: true },
          { id: 'outro@group.calendar.google.com', nome: 'Sala 2', principal: false },
        ];
      },
      async listarOcupados({ calendarioId }) {
        registrar('listarOcupados', { calendarioId });

        if (estado.falharLeitura) {
          throw new ErroDoGoogle(TIPOS_DE_ERRO_DO_GOOGLE.TRANSITORIO, { status: 503 });
        }

        return estado.ocupados;
      },
      async criarEvento({ calendarioId, evento }) {
        registrar('criarEvento', { calendarioId, evento });
        falhaDeEscrita();
        estado.eventos.set(evento.id, { calendarioId, ...evento });

        return { eventoId: evento.id };
      },
      async atualizarEvento({ calendarioId, eventoId, evento }) {
        registrar('atualizarEvento', { calendarioId, eventoId, evento });
        falhaDeEscrita();
        estado.eventos.set(eventoId, { calendarioId, ...evento });

        return { eventoId };
      },
      async removerEvento({ eventoId }) {
        registrar('removerEvento', { eventoId });
        falhaDeEscrita();
        estado.eventos.delete(eventoId);
      },
    },
  };
}

rodar('agenda × Google Calendar no banco (CRM_DB_TESTS=1)', () => {
  const prisma = getAdminClient();
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const usuarioA = randomUUID();
  const usuarioB = randomUUID();
  const quemA = { tenantId: tenantA, userId: usuarioA, role: 'DONO' };
  const quemB = { tenantId: tenantB, userId: usuarioB, role: 'DONO' };
  const salvo = {};
  const falso = criarProvedorFalso();
  const logs = [];
  let prof;
  let servico;

  /** Conecta pelo fluxo inteiro: URL → state → callback. */
  async function conectar(quem) {
    const { url } = iniciarConexao(quem);
    const estado = new URL(url).searchParams.get('state');

    return concluirConexao({ codigo: `codigo-${randomUUID()}`, estado });
  }

  const pedido = (extra = {}) => ({
    recursoId: prof.id,
    servicoId: servico.id,
    origem: 'equipe',
    chaveDeIdempotencia: `google:${randomUUID()}`,
    ...extra,
  });

  /** Força a próxima consulta a ler o Google de novo (cache vencido). */
  const vencerCache = () =>
    prisma.$executeRaw`
      UPDATE modulo_agenda.google_vinculo
      SET ocupado_lido_em = now() - interval '1 hour'
      WHERE tenant_id = ${tenantA}::uuid
    `;

  beforeAll(async () => {
    for (const nome of VARIAVEIS) {
      salvo[nome] = process.env[nome];
    }

    Object.assign(process.env, {
      GOOGLE_CLIENT_ID: 'cliente.apps.googleusercontent.com',
      GOOGLE_CLIENT_SECRET: 'segredo-do-cliente',
      GOOGLE_REDIRECT_URI: 'https://api.exemplo.com/public/agenda/google/callback',
      GOOGLE_TOKEN_KEY: randomBytes(32).toString('base64'),
      FRONTEND_URL: 'https://app.exemplo.com',
    });

    definirProvedorDoGoogle(falso.provedor);
    // O consumidor do C1 lê a fonte `agenda` pelo registro dos módulos.
    registrarModulos(MODULES);

    for (const metodo of ['log', 'info', 'warn', 'error', 'debug']) {
      vi.spyOn(console, metodo).mockImplementation((...args) => logs.push(args.map(String)));
    }

    await prisma.tenant.createMany({
      data: [
        { id: tenantA, nome: 'SMOKE google', subdomain: `smoke-ggl-${tenantA.slice(0, 8)}` },
        { id: tenantB, nome: 'SMOKE google', subdomain: `smoke-ggl-${tenantB.slice(0, 8)}` },
      ],
    });

    await prisma.usuario.create({
      data: { id: usuarioA, tenantId: tenantA, nome: 'Ana', email: `${usuarioA}@teste.local` },
    });

    await prisma.usuario.create({
      data: { id: usuarioB, tenantId: tenantB, nome: 'Bia', email: `${usuarioB}@teste.local` },
    });

    const base = { descricao: null, unidadeId: null, ativo: true };

    prof = await criarRecurso(tenantA, {
      ...base,
      tipo: 'profissional',
      nome: 'Dra. Ana',
      usuarioId: usuarioA,
    });

    servico = await criarServico(tenantA, {
      nome: 'Consulta',
      descricao: null,
      duracaoMinutos: 30,
      intervaloMinutos: 10,
      ativo: true,
    });

    await definirRecursosDoServico(tenantA, servico.id, [prof.id]);

    await definirExpediente(
      tenantA,
      prof.id,
      UTEIS.map((diaSemana) => ({ diaSemana, inicio: 540, fim: 1080 })),
    );
  }, TIMEOUT_MS);

  afterAll(async () => {
    definirProvedorDoGoogle(null);
    vi.restoreAllMocks();

    for (const nome of VARIAVEIS) {
      if (salvo[nome] === undefined) {
        delete process.env[nome];
      } else {
        process.env[nome] = salvo[nome];
      }
    }

    await prisma.$executeRaw`
      DELETE FROM modulo_agenda.google_sincronizacao
      WHERE tenant_id IN (${tenantA}::uuid, ${tenantB}::uuid)
    `;

    await prisma.$executeRaw`
      DELETE FROM modulo_agenda.reserva WHERE tenant_id IN (${tenantA}::uuid, ${tenantB}::uuid)
    `;

    await prisma.tenant.deleteMany({ where: { id: { in: [tenantA, tenantB] } } });
  }, TIMEOUT_MS);

  beforeEach(() => {
    falso.estado.falharLeitura = false;
    falso.estado.falharEscrita = null;
    falso.estado.refreshInvalido = false;
  });

  it('state inválido ou expirado não grava conexão', async () => {
    expect(await concluirConexao({ codigo: 'x', estado: 'lixo.lixo' })).toEqual({
      ok: false,
      motivo: 'estado_invalido',
    });

    const { url } = iniciarConexao(quemA, { agora: new Date(Date.now() - 3_600_000) });
    const velho = new URL(url).searchParams.get('state');

    expect(await concluirConexao({ codigo: 'x', estado: velho })).toEqual({
      ok: false,
      motivo: 'estado_expirado',
    });

    const { url: negado } = iniciarConexao(quemA);

    expect(
      await concluirConexao({
        erro: 'access_denied',
        estado: new URL(negado).searchParams.get('state'),
      }),
    ).toEqual({ ok: false, motivo: 'negado' });

    expect(falso.estado.chamadas.filter((c) => c.nome === 'trocarCodigo')).toHaveLength(0);
    expect((await estadoDaIntegracao(quemA)).conexao).toBeNull();
  });

  it('teste 12: conecta, o token fica cifrado no banco e nunca sai em resposta ou log', async () => {
    expect(await conectar(quemA)).toEqual({ ok: true });

    const [cru] = await prisma.$queryRaw`
      SELECT refresh_token_cifrado, access_token_cifrado, chave_versao, estado
      FROM modulo_agenda.google_conexao WHERE tenant_id = ${tenantA}::uuid
    `;

    expect(cru.estado).toBe('conectada');
    expect(cru.chave_versao).toBe(1);
    expect(cru.refresh_token_cifrado).not.toBe(REFRESH);
    expect(cru.refresh_token_cifrado).not.toContain(REFRESH);

    expect(Buffer.from(cru.refresh_token_cifrado, 'base64').toString('latin1')).not.toContain(
      REFRESH,
    );

    expect(cru.access_token_cifrado).not.toContain(ACCESS);

    const estado = await estadoDaIntegracao(quemA);
    const json = JSON.stringify(estado);

    expect(estado.conexao).toMatchObject({ estado: 'conectada', contaGoogle: CALENDARIO });
    expect(json).not.toContain(REFRESH);
    expect(json).not.toContain(ACCESS);
    expect(json).not.toContain('cifrado');

    const [auditoria] = await prisma.$queryRaw`
      SELECT acao, detalhes::text AS detalhes FROM audit_log
      WHERE tenant_id = ${tenantA}::uuid AND acao = 'agenda.google_conectado'
    `;

    expect(auditoria.detalhes).toBe('{}');
  });

  it('isolamento: o tenant B não enxerga a conexão nem o vínculo de A', async () => {
    await vincularCalendario(quemA, { recursoId: prof.id, calendarioId: CALENDARIO });

    for (const tabela of ['google_conexao', 'google_vinculo']) {
      const [{ total }] = await getTenantClient(tenantB, (tx) =>
        tabela === 'google_conexao'
          ? tx.$queryRaw`SELECT count(*)::int AS total FROM modulo_agenda.google_conexao`
          : tx.$queryRaw`SELECT count(*)::int AS total FROM modulo_agenda.google_vinculo`,
      );

      expect(total).toBe(0);
    }

    expect((await estadoDaIntegracao(quemB)).conexao).toBeNull();

    // B não vincula o recurso de A (o recurso nem existe para B).
    await expect(
      vincularCalendario(quemB, { recursoId: prof.id, calendarioId: CALENDARIO }),
    ).rejects.toMatchObject({ statusCode: expect.any(Number) });
  });

  it('vincular: só calendário da conta; OPERADOR só no próprio recurso', async () => {
    await expect(
      vincularCalendario(quemA, { recursoId: prof.id, calendarioId: 'de-outra-conta' }),
    ).rejects.toMatchObject({ statusCode: 400 });

    const sala = await criarRecurso(tenantA, {
      tipo: 'sala',
      nome: 'Sala 1',
      descricao: null,
      usuarioId: null,
      unidadeId: null,
      ativo: true,
    });

    await expect(
      vincularCalendario(
        { ...quemA, role: 'OPERADOR' },
        { recursoId: sala.id, calendarioId: CALENDARIO },
      ),
    ).rejects.toMatchObject({ statusCode: 403 });

    const vinculo = await vincularCalendario(
      { ...quemA, role: 'OPERADOR' },
      { recursoId: prof.id, calendarioId: CALENDARIO },
    );

    expect(vinculo).toMatchObject({ recursoId: prof.id, calendarioId: CALENDARIO });
  });

  it('intervalo ocupado do Google bloqueia o horário (consulta e reserva)', async () => {
    falso.estado.ocupados = [
      {
        eventoId: 'evento-pessoal',
        inicio: '2026-03-03T14:00:00-03:00',
        fim: '2026-03-03T15:00:00-03:00',
        diaInteiro: false,
      },
      // O evento que a própria Matiz criou não bloqueia (já é reserva).
      {
        eventoId: idDoEvento(randomUUID()),
        inicio: '2026-03-03T16:00:00-03:00',
        fim: '2026-03-03T17:00:00-03:00',
        diaInteiro: false,
      },
    ];

    await vencerCache();

    const { horarios, avisos } = await api.consultarDisponibilidade(
      tenantA,
      { recursoId: prof.id, servicoId: servico.id, de: '2026-03-03', ate: '2026-03-04' },
      opcoes,
    );
    const inicios = horarios.map((h) => h.inicio);

    expect(avisos).toBeUndefined();
    expect(inicios).not.toContain('2026-03-03T17:00:00.000Z');
    expect(inicios).not.toContain('2026-03-03T17:30:00.000Z');
    // 13:30 + 30 min + 10 de intervalo encosta no evento das 14:00.
    expect(inicios).not.toContain('2026-03-03T16:30:00.000Z');
    expect(inicios).toContain('2026-03-03T18:00:00.000Z');
    expect(inicios).toContain('2026-03-03T19:00:00.000Z');

    const livres = await listarHorariosLivres(
      tenantA,
      {
        recursoId: prof.id,
        servicoId: servico.id,
        de: new Date('2026-03-03T03:00:00Z'),
        ate: new Date('2026-03-04T03:00:00Z'),
      },
      opcoes,
    );

    expect(livres.horarios.map((h) => h.inicio)).not.toContain('2026-03-03T17:00:00.000Z');

    await expect(
      api.reservarHorario(tenantA, pedido({ inicio: '2026-03-03T14:00' }), opcoes),
    ).rejects.toMatchObject({ statusCode: 409, details: { motivo: 'ocupado' } });

    // Só intervalo e id: nada de título, descrição ou convidados no cache.
    const colunas = await prisma.$queryRaw`
      SELECT column_name FROM information_schema.columns
      WHERE table_schema = 'modulo_agenda' AND table_name = 'google_ocupado'
    `;

    expect(colunas.map((c) => c.column_name).sort()).toEqual(
      ['evento_id', 'fim', 'id', 'inicio', 'tenant_id', 'vinculo_id'].sort(),
    );
  });

  it('Google fora do ar: usa o último cache, avisa e NÃO trava a reserva', async () => {
    falso.estado.falharLeitura = true;
    await vencerCache();

    const consulta = await api.consultarDisponibilidade(
      tenantA,
      { recursoId: prof.id, servicoId: servico.id, de: '2026-03-03', ate: '2026-03-04' },
      opcoes,
    );

    expect(consulta.avisos).toEqual(['google_indisponivel']);
    // O cache velho continua bloqueando.
    expect(consulta.horarios.map((h) => h.inicio)).not.toContain('2026-03-03T17:00:00.000Z');

    const { reserva, criada } = await api.reservarHorario(
      tenantA,
      pedido({ inicio: '2026-03-03T10:00' }),
      opcoes,
    );

    expect(criada).toBe(true);
    expect(reserva.estado).toBe('confirmada');

    // Escrita falhando também não toca a reserva.
    falso.estado.falharEscrita = TIPOS_DE_ERRO_DO_GOOGLE.TRANSITORIO;
    await marcarReservaParaSincronizar(tenantA, reserva.id);
    await processarSincronizacoes();

    const linha = await buscarSincronizacao(tenantA, reserva.id);

    expect(linha).toMatchObject({
      estado: 'pendente',
      tentativas: 1,
      ultimo_erro_codigo: 'transitorio',
    });

    expect(new Date(linha.proxima_tentativa_em).getTime()).toBeGreaterThan(Date.now());
    expect((await api.obterReserva(tenantA, reserva.id)).estado).toBe('confirmada');
  });

  it('só confirmadas sincronizam; confirmar cria, remarcar atualiza, cancelar remove', async () => {
    const { reserva } = await api.reservarHorario(
      tenantA,
      pedido({ inicio: '2026-03-04T10:00', estado: 'pendente_confirmacao', expiraEmMinutos: 600 }),
      opcoes,
    );
    const eventoId = idDoEvento(reserva.id);

    await marcarReservaParaSincronizar(tenantA, reserva.id);
    await processarSincronizacoes();

    expect(falso.estado.eventos.has(eventoId)).toBe(false);
    expect((await buscarSincronizacao(tenantA, reserva.id)).estado).toBe('sincronizada');

    await api.confirmarReserva(tenantA, { reservaId: reserva.id }, opcoes);
    await marcarReservaParaSincronizar(tenantA, reserva.id);
    await processarSincronizacoes();

    expect(falso.estado.eventos.get(eventoId)).toMatchObject({
      calendarioId: CALENDARIO,
      inicio: '2026-03-04T13:00:00.000Z',
      titulo: 'Reserva na Matiz: Consulta',
    });

    expect(await buscarSincronizacao(tenantA, reserva.id)).toMatchObject({
      estado: 'sincronizada',
      evento_externo_id: eventoId,
      calendario_id: CALENDARIO,
    });

    await api.remarcarReserva(
      tenantA,
      { reservaId: reserva.id, inicio: '2026-03-04T11:00' },
      opcoes,
    );

    await marcarReservaParaSincronizar(tenantA, reserva.id);
    await processarSincronizacoes();

    expect(falso.estado.eventos.get(eventoId).inicio).toBe('2026-03-04T14:00:00.000Z');

    await api.cancelarReserva(tenantA, { reservaId: reserva.id, motivo: 'cliente' }, opcoes);
    await marcarReservaParaSincronizar(tenantA, reserva.id);
    await processarSincronizacoes();

    expect(falso.estado.eventos.has(eventoId)).toBe(false);

    expect(await buscarSincronizacao(tenantA, reserva.id)).toMatchObject({
      estado: 'sincronizada',
      evento_externo_id: null,
    });
  });

  it('o consumidor do C1 marca a reserva confirmada para sincronizar', async () => {
    registrarConsumidorDoGoogle();
    await sincronizarConsumidores();

    const { reserva } = await api.reservarHorario(
      tenantA,
      pedido({ inicio: '2026-03-05T10:00' }),
      opcoes,
    );

    await processarEventosParaOGoogle();

    expect(await buscarSincronizacao(tenantA, reserva.id)).toMatchObject({ estado: 'pendente' });
  });

  it('erro definitivo vira falhou; reprocessar volta para a fila', async () => {
    falso.estado.falharEscrita = TIPOS_DE_ERRO_DO_GOOGLE.RECUSADO;

    const { reserva } = await api.reservarHorario(
      tenantA,
      pedido({ inicio: '2026-03-06T10:00' }),
      opcoes,
    );

    await marcarReservaParaSincronizar(tenantA, reserva.id);
    await processarSincronizacoes();

    expect(await buscarSincronizacao(tenantA, reserva.id)).toMatchObject({ estado: 'falhou' });

    const estado = await estadoDaIntegracao(quemA);

    expect(estado.vinculos[0].sincronizacao.falhas).toBeGreaterThanOrEqual(1);

    falso.estado.falharEscrita = null;

    const { reprocessadas } = await reprocessarSincronizacoes(quemA);

    expect(reprocessadas).toBeGreaterThanOrEqual(1);

    await processarSincronizacoes();

    expect(await buscarSincronizacao(tenantA, reserva.id)).toMatchObject({
      estado: 'sincronizada',
    });
  });

  it('token revogado no Google vira "reautorizar" (409), nunca 500', async () => {
    await prisma.$executeRaw`
      UPDATE modulo_agenda.google_conexao
      SET access_expira_em = now() - interval '1 hour'
      WHERE tenant_id = ${tenantA}::uuid
    `;

    falso.estado.refreshInvalido = true;

    await expect(listarCalendarios(quemA)).rejects.toMatchObject({
      statusCode: 409,
      details: { motivo: 'reautorizar' },
    });

    expect((await estadoDaIntegracao(quemA)).conexao.estado).toBe('reautorizar');

    // A disponibilidade segue (sem ler o Google), com o aviso.
    await vencerCache();

    const consulta = await api.consultarDisponibilidade(
      tenantA,
      { recursoId: prof.id, servicoId: servico.id, de: '2026-03-09', ate: '2026-03-10' },
      opcoes,
    );

    expect(consulta.avisos).toEqual(['google_indisponivel']);
    expect(consulta.horarios.length).toBeGreaterThan(0);

    const [auditoria] = await prisma.$queryRaw`
      SELECT count(*)::int AS total FROM audit_log
      WHERE tenant_id = ${tenantA}::uuid AND acao = 'agenda.google_reautorizar'
    `;

    expect(auditoria.total).toBe(1);

    // Reconectar volta a `conectada`.
    expect(await conectar(quemA)).toEqual({ ok: true });
    expect((await estadoDaIntegracao(quemA)).conexao.estado).toBe('conectada');
  });

  it('desconectar revoga no Google, apaga conexão e vínculos e audita', async () => {
    const resultado = await desconectar(quemA);

    expect(resultado).toEqual({ desconectado: true, revogadoNoGoogle: true });
    expect(falso.estado.chamadas.find((c) => c.nome === 'revogar')?.token).toBe(REFRESH);

    const [{ conexoes, vinculos }] = await prisma.$queryRaw`
      SELECT
        (SELECT count(*)::int FROM modulo_agenda.google_conexao WHERE tenant_id = ${tenantA}::uuid) AS conexoes,
        (SELECT count(*)::int FROM modulo_agenda.google_vinculo WHERE tenant_id = ${tenantA}::uuid) AS vinculos
    `;

    expect(conexoes).toBe(0);
    expect(vinculos).toBe(0);

    const [auditoria] = await prisma.$queryRaw`
      SELECT count(*)::int AS total FROM audit_log
      WHERE tenant_id = ${tenantA}::uuid AND acao = 'agenda.google_desconectado'
    `;

    expect(auditoria.total).toBe(1);
  });

  it('teste 12: nenhum token apareceu em log durante a suíte', () => {
    const tudo = JSON.stringify(logs);

    expect(tudo).not.toContain(ACCESS);
    expect(tudo).not.toContain(REFRESH);
  });
});
