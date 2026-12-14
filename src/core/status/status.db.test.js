/* eslint-disable no-magic-numbers -- minutos e taxas de fixture */
import { randomBytes, randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '#api/app.js';
import { signAccessToken } from '#core/auth/jwt.js';
import { encerrarCache } from '#core/cache/cache.js';
import { loadEnv } from '#core/config/env.js';
import { getAdminClient, getTenantClient } from '#core/db/tenantClient.js';
import { assinarLink } from '#core/email/links.js';
import { HTTP_STATUS, ROLES, TENANT_STATUS } from '#shared/constants/index.js';

import {
  COMPONENTES,
  ESTADO_COMPONENTE as E,
  ESTADO_INCIDENTE,
  ESTADO_MANUTENCAO,
  TIPO_INCIDENTE,
} from './constants.js';
import { registrarDestino } from './destinos.js';
import {
  atualizarIncidente,
  cancelarInscricao,
  criarIncidente,
  executarChecagens,
  historicoPublico,
  inscrever,
  statusPublico,
} from './status.js';

/**
 * M4 da sprint de negócio contra o Postgres (decisões do dono em 11/12): a
 * checagem grava uma linha por componente e minuto (idempotente), 3 falhas
 * seguidas viram "fora", incidente do MASTER sobrepõe o automático,
 * manutenção entra no horário, o histórico de 90 dias bate com os minutos,
 * a inscrição não revela quem já existia e o destino plugável recebe tudo.
 *
 * GRAVA no banco de `DATABASE_URL`: checagens em minutos do ano 2001 (fora do
 * histórico de 90 dias), um dia de checagens a 89 dias atrás e incidentes,
 * tudo apagado no fim. Só roda com `CRM_DB_TESTS=1`. Exige a migration 0112.
 */

const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const TAMANHO_SUFIXO = 8;
const MS_POR_MINUTO = 60_000;
const MS_POR_HORA = 3_600_000;
const MS_POR_DIA = 86_400_000;
const DIAS_ATRAS = 89;
const MINUTOS_OPERACIONAIS = 57;
const MINUTOS_FORA = 3;
const MINUTOS_MANUTENCAO = 10;
const RAPIDO_MS = 15;
const LENTO_MS = 3000;
const BASE_2001 = new Date('2001-01-01T00:00:00Z');
const FUSO = 'America/Sao_Paulo';

/** Checagens falsas: tudo operacional, salvo o que o teste trocar. */
const checagensFalsas = (sobrescrever = {}) => ({
  api: async () => ({ ok: true, latenciaMs: RAPIDO_MS }),
  banco: async () => ({ ok: true, latenciaMs: RAPIDO_MS }),
  fila: async () => ({ ok: true, latenciaMs: RAPIDO_MS }),
  whatsapp: async () => ({ sucessos: 100, erros: 0 }),
  ia: async () => ({ sucessos: 100, erros: 0 }),
  ...sobrescrever,
});

const minuto2001 = (n) => new Date(BASE_2001.getTime() + n * MS_POR_MINUTO);

rodar('M4: página de status no banco', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const incidentesCriados = [];
  const tenantsCriados = [];
  let app;
  let master;
  let dono;

  /** @param {Parameters<typeof criarIncidente>[0]} dados */
  async function novoIncidente(dados) {
    const incidente = await criarIncidente({ autorId: master.userId, ...dados });

    incidentesCriados.push(incidente.id);

    return incidente;
  }

  const autorizacao = ({ tenantId, userId, role }) => ({
    authorization: `Bearer ${signAccessToken(app, { tenantId, userId, role })}`,
  });

  /** @param {string} chave */
  async function estadoPublicoDe(chave) {
    const resposta = await app.inject({ method: 'GET', url: '/public/status' });

    return resposta.json().data.componentes.find((item) => item.chave === chave).estado;
  }

  beforeAll(async () => {
    // M6: a inscrição manda a confirmação com link assinado.
    process.env.EMAIL_TOKEN_KEY ??= randomBytes(32).toString('base64');
    app = await buildApp({ config: loadEnv() });

    const tenantId = randomUUID();

    tenantsCriados.push(tenantId);

    await prisma.tenant.create({
      data: {
        id: tenantId,
        nome: 'SMOKE m4 status',
        subdomain: `smoke-m4s-${tenantId.slice(0, TAMANHO_SUFIXO)}`,
        status: TENANT_STATUS.ACTIVE,
      },
    });

    const criar = (role) =>
      prisma.usuario.create({
        data: { tenantId, nome: role, email: `${role}-${randomUUID()}@smoke.invalid`, role },
      });

    const [m, d] = await Promise.all([criar(ROLES.MASTER), criar(ROLES.DONO)]);

    master = { tenantId, userId: m.id, role: ROLES.MASTER };
    dono = { tenantId, userId: d.id, role: ROLES.DONO };
  });

  afterAll(async () => {
    await prisma.$executeRaw`DELETE FROM public.status_checagens WHERE minuto < '2002-01-01'`;

    await prisma.$executeRaw`
      DELETE FROM public.status_checagens
      WHERE minuto >= ${new Date(Date.now() - (DIAS_ATRAS + 1) * MS_POR_DIA)}
        AND minuto < ${new Date(Date.now() - (DIAS_ATRAS - 1) * MS_POR_DIA)}
    `;

    await prisma.statusIncidente.deleteMany({ where: { id: { in: incidentesCriados } } });
    await prisma.$executeRaw`DELETE FROM public.emails_plataforma WHERE para LIKE '%@smoke-m4.invalid'`;
    await prisma.$executeRaw`DELETE FROM public.status_inscricoes WHERE email LIKE '%@smoke-m4.invalid'`;
    await prisma.tenant.deleteMany({ where: { id: { in: tenantsCriados } } });
    await app?.close();
    await encerrarCache();
  });

  describe('checagem', () => {
    it('grava uma linha por componente e minuto; a segunda rodada no mesmo minuto não duplica', async () => {
      const agora = minuto2001(0);
      const primeira = await executarChecagens({ agora, checagens: checagensFalsas() });
      const segunda = await executarChecagens({ agora, checagens: checagensFalsas() });
      const [{ n }] = await prisma.$queryRaw`
        SELECT count(*)::int AS n FROM public.status_checagens WHERE minuto = ${agora}
      `;

      expect(primeira.gravadas).toBe(COMPONENTES.length);
      expect(segunda.gravadas).toBe(0);
      expect(n).toBe(COMPONENTES.length);
    });

    it('lento = degradado; 1 e 2 falhas = degradado; a 3ª seguida = fora', async () => {
      const lento = await executarChecagens({
        agora: minuto2001(10),
        checagens: checagensFalsas({ api: async () => ({ ok: true, latenciaMs: LENTO_MS }) }),
      });

      expect(lento.estados.api).toBe(E.DEGRADADO);

      const caiu = checagensFalsas({
        banco: async () => ({ ok: false, latenciaMs: null, detalhe: 'timeout' }),
      });
      const estados = [];

      for (const n of [11, 12, 13]) {
        estados.push((await executarChecagens({ agora: minuto2001(n), checagens: caiu })).estados.banco);
      }

      expect(estados).toEqual([E.DEGRADADO, E.DEGRADADO, E.FORA]);
    });

    it('checagem que lança conta como falha, sem derrubar as outras', async () => {
      const { estados } = await executarChecagens({
        agora: minuto2001(20),
        checagens: checagensFalsas({
          fila: async () => {
            throw new Error('conexão recusada');
          },
        }),
      });

      expect(estados.fila).toBe(E.DEGRADADO);
      expect(estados.api).toBe(E.OPERACIONAL);
    });

    it('checagem pendurada estoura o tempo e conta como falha', async () => {
      const { estados } = await executarChecagens({
        agora: minuto2001(22),
        timeoutMs: 50,
        checagens: checagensFalsas({ banco: () => new Promise(() => {}) }),
      });

      expect(estados.banco).toBe(E.DEGRADADO);

      const [linha] = await prisma.$queryRaw`
        SELECT detalhe FROM public.status_checagens
        WHERE componente = 'banco' AND minuto = ${minuto2001(22)}
      `;

      expect(linha.detalhe).toBe('falha:timeout');
    });

    it('checagem inconclusiva (Redis fora para o batimento) não grava linha nem acusa', async () => {
      const { gravadas, estados } = await executarChecagens({
        agora: minuto2001(24),
        checagens: checagensFalsas({ api: async () => ({ inconclusivo: true }) }),
      });

      expect(gravadas).toBe(COMPONENTES.length - 1);
      expect(estados.api).toBeUndefined();

      const linhas = await prisma.$queryRaw`
        SELECT 1 FROM public.status_checagens WHERE componente = 'api' AND minuto = ${minuto2001(24)}
      `;

      expect(linhas).toHaveLength(0);
    });

    it('WhatsApp e IA pela taxa de erro', async () => {
      const { estados } = await executarChecagens({
        agora: minuto2001(30),
        checagens: checagensFalsas({
          whatsapp: async () => ({ sucessos: 70, erros: 30 }),
          ia: async () => ({ sucessos: 5, erros: 95 }),
        }),
      });

      expect(estados).toMatchObject({ whatsapp: E.PARCIAL, ia: E.FORA });
    });
  });

  describe('página pública', () => {
    it('responde sem login: estado geral, os componentes, incidentes e manutenções', async () => {
      const resposta = await app.inject({ method: 'GET', url: '/public/status' });

      expect(resposta.statusCode).toBe(HTTP_STATUS.OK);
      expect(resposta.headers['cache-control']).toBe('public, max-age=30');

      expect(resposta.json().data).toMatchObject({
        geral: expect.any(String),
        componentes: COMPONENTES.map(({ chave, nome }) => ({
          chave,
          nome,
          estado: expect.any(String),
          medicaoAtrasada: expect.any(Boolean),
        })),
        incidentes: expect.any(Array),
        manutencoes: expect.any(Array),
      });
    });

    it('incidente do MASTER sobrepõe o automático, com linha do tempo até a resolução', async () => {
      const incidente = await novoIncidente({
        tipo: TIPO_INCIDENTE.INCIDENTE,
        titulo: 'Lentidão no envio',
        impacto: E.FORA,
        componentes: ['whatsapp'],
        mensagem: 'Estamos investigando',
      });

      expect(await estadoPublicoDe('whatsapp')).toBe(E.FORA);

      const publico = await statusPublico();

      expect(publico.geral).toBe(E.FORA);
      expect(publico.incidentes.map((item) => item.id)).toContain(incidente.id);

      await atualizarIncidente(incidente.id, {
        estado: ESTADO_INCIDENTE.IDENTIFICADO,
        mensagem: 'Causa encontrada',
        autorId: master.userId,
      });

      const resolvido = await atualizarIncidente(incidente.id, {
        estado: ESTADO_INCIDENTE.RESOLVIDO,
        mensagem: 'Normalizado',
        autorId: master.userId,
      });

      expect(resolvido.resolvidoEm).toEqual(expect.any(String));

      expect(resolvido.atualizacoes.map((item) => item.estado)).toEqual([
        ESTADO_INCIDENTE.INVESTIGANDO,
        ESTADO_INCIDENTE.IDENTIFICADO,
        ESTADO_INCIDENTE.RESOLVIDO,
      ]);

      expect((await statusPublico()).incidentes.map((item) => item.id)).not.toContain(incidente.id);

      const detalhe = await app.inject({
        method: 'GET',
        url: `/public/status/incidentes/${incidente.id}`,
      });

      expect(detalhe.json().data.atualizacoes).toHaveLength(3);

      await expect(
        prisma.$executeRaw`
          UPDATE public.status_atualizacoes SET mensagem = 'x' WHERE incidente_id = ${incidente.id}::uuid
        `,
      ).rejects.toThrow(/append-only/);
    });

    it('manutenção programada aparece antes e entra em andamento no horário', async () => {
      const futura = await novoIncidente({
        tipo: TIPO_INCIDENTE.MANUTENCAO,
        titulo: 'Troca de servidor',
        impacto: E.MANUTENCAO,
        componentes: ['ia'],
        mensagem: 'Janela programada',
        inicioPrevisto: new Date(Date.now() + MS_POR_HORA),
        fimPrevisto: new Date(Date.now() + 2 * MS_POR_HORA),
      });

      const antes = await statusPublico();

      expect(antes.manutencoes.find((item) => item.id === futura.id)).toMatchObject({
        estado: ESTADO_MANUTENCAO.AGENDADA,
      });

      expect(antes.componentes.find((item) => item.chave === 'ia').estado).not.toBe(E.MANUTENCAO);

      const agora = await novoIncidente({
        tipo: TIPO_INCIDENTE.MANUTENCAO,
        titulo: 'Atualização do banco',
        impacto: E.MANUTENCAO,
        componentes: ['ia'],
        mensagem: 'Em andamento',
        inicioPrevisto: new Date(Date.now() - MS_POR_HORA),
        fimPrevisto: new Date(Date.now() + MS_POR_HORA),
      });

      const durante = await statusPublico();

      expect(durante.manutencoes.find((item) => item.id === agora.id).estado).toBe(
        ESTADO_MANUTENCAO.EM_ANDAMENTO,
      );

      expect(durante.componentes.find((item) => item.chave === 'ia').estado).toBe(E.MANUTENCAO);

      for (const id of [futura.id, agora.id]) {
        await atualizarIncidente(id, {
          estado: ESTADO_MANUTENCAO.CONCLUIDA,
          mensagem: 'Concluída',
          autorId: master.userId,
        });
      }
    });

    it('o histórico de 90 dias bate com os minutos gravados (manutenção fora da conta)', async () => {
      // Meio-dia no fuso da plataforma, 89 dias atrás: o dia não muda com o fuso.
      const dia = new Date(Date.now() - DIAS_ATRAS * MS_POR_DIA);
      const diaCivil = dia.toLocaleDateString('en-CA', { timeZone: FUSO });
      const inicio = new Date(`${diaCivil}T12:00:00-03:00`);
      const linhas = [
        ...Array.from({ length: MINUTOS_OPERACIONAIS }, () => E.OPERACIONAL),
        ...Array.from({ length: MINUTOS_FORA }, () => E.FORA),
        ...Array.from({ length: MINUTOS_MANUTENCAO }, () => E.MANUTENCAO),
      ];

      for (const [indice, estado] of linhas.entries()) {
        await prisma.$executeRaw`
          INSERT INTO public.status_checagens (componente, minuto, estado)
          VALUES ('banco', ${new Date(inicio.getTime() + indice * MS_POR_MINUTO)}, ${estado})
        `;
      }

      const historico = await historicoPublico();
      const banco = historico.componentes.find((item) => item.chave === 'banco');
      const doDia = banco.dias.find((item) => item.dia === diaCivil);

      expect(banco.dias.length).toBeGreaterThanOrEqual(DIAS_ATRAS);

      expect(doDia).toEqual({
        dia: diaCivil,
        disponibilidade: 95,
        piorEstado: E.FORA,
      });

      const rota = await app.inject({ method: 'GET', url: '/public/status/historico' });

      expect(rota.statusCode).toBe(HTTP_STATUS.OK);
    });

    it('o feed Atom lista os incidentes', async () => {
      const incidente = await novoIncidente({
        tipo: TIPO_INCIDENTE.INCIDENTE,
        titulo: 'Falha <no> envio & recebimento\u0001',
        impacto: E.DEGRADADO,
        componentes: ['api'],
        mensagem: 'Investigando',
      });
      const feed = await app.inject({ method: 'GET', url: '/public/status/feed.atom' });

      expect(feed.statusCode).toBe(HTTP_STATUS.OK);
      expect(feed.headers['content-type']).toContain('application/atom+xml');
      expect(feed.body).toContain(`urn:uuid:${incidente.id}`);
      // Escapado: o título não quebra o XML.
      expect(feed.body).toContain('Falha &lt;no&gt; envio &amp; recebimento');
      // Caractere de controle sai: XML 1.0 não o aceita.
      expect(feed.body).not.toContain('\u0001');

      await atualizarIncidente(incidente.id, {
        estado: ESTADO_INCIDENTE.RESOLVIDO,
        mensagem: 'ok',
        autorId: master.userId,
      });
    });
  });

  describe('inscrição', () => {
    it('não revela se o e-mail já existia; cancelar é pelo token', async () => {
      const email = `inscrito-${randomUUID()}@smoke-m4.invalid`;
      const pedir = () =>
        app.inject({ method: 'POST', url: '/public/status/inscricoes', payload: { email } });

      const primeira = await pedir();
      const segunda = await pedir();

      expect(primeira.statusCode).toBe(HTTP_STATUS.ACCEPTED);
      // Resposta de escrita (e de erro) não vai para cache compartilhado.
      expect(primeira.headers['cache-control']).toBe('no-store');
      expect(segunda.statusCode).toBe(HTTP_STATUS.ACCEPTED);
      expect(segunda.json().data).toEqual(primeira.json().data);

      const [{ n }] = await prisma.$queryRaw`
        SELECT count(*)::int AS n FROM public.status_inscricoes WHERE email = ${email} AND cancelado_em IS NULL
      `;

      expect(n).toBe(1);

      // M6: o descadastro é um link assinado sobre o id da inscrição.
      const outro = `token-${randomUUID()}@smoke-m4.invalid`;

      await inscrever(outro);

      const [{ id }] = await prisma.$queryRaw`
        SELECT id::text FROM public.status_inscricoes WHERE email = ${outro}
      `;
      const token = assinarLink('status-descadastro', id);

      expect(await cancelarInscricao('token-que-nao-existe')).toBe(false);
      expect(await cancelarInscricao(token)).toBe(true);

      const rota = await app.inject({
        method: 'POST',
        url: '/public/status/inscricoes/cancelar',
        payload: { token: 'qualquer' },
      });

      expect(rota.statusCode).toBe(HTTP_STATUS.OK);
    });
  });

  describe('destino plugável', () => {
    it('um destino registrado recebe as checagens e os incidentes', async () => {
      const eventos = [];
      const remover = registrarDestino({
        nome: 'teste',
        publicar: async (evento) => {
          eventos.push(evento);
        },
      });

      try {
        await executarChecagens({ agora: minuto2001(40), checagens: checagensFalsas() });

        await novoIncidente({
          tipo: TIPO_INCIDENTE.INCIDENTE,
          titulo: 'Teste de destino',
          impacto: E.DEGRADADO,
          componentes: ['api'],
          mensagem: 'x',
        }).then((incidente) =>
          atualizarIncidente(incidente.id, {
            estado: ESTADO_INCIDENTE.RESOLVIDO,
            mensagem: 'ok',
            autorId: master.userId,
          }),
        );
      } finally {
        remover();
      }

      expect(eventos.filter((evento) => evento.tipo === 'checagem')).toHaveLength(
        COMPONENTES.length,
      );

      expect(eventos.filter((evento) => evento.tipo === 'incidente').length).toBeGreaterThanOrEqual(2);
    });
  });

  describe('acesso', () => {
    it('só o MASTER publica; o app_tenant não tem privilégio nas tabelas', async () => {
      const corpo = {
        tipo: TIPO_INCIDENTE.INCIDENTE,
        titulo: 'Pelo DONO',
        impacto: E.FORA,
        componentes: ['api'],
        mensagem: 'x',
      };
      const peloDono = await app.inject({
        method: 'POST',
        url: '/admin/status/incidentes',
        headers: autorizacao(dono),
        payload: corpo,
      });
      const peloMaster = await app.inject({
        method: 'POST',
        url: '/admin/status/incidentes',
        headers: autorizacao(master),
        payload: { ...corpo, titulo: 'Pelo MASTER', componentes: ['inexistente'] },
      });

      expect(peloDono.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
      // Componente fora do registro: 400.
      expect(peloMaster.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);

      for (const tabela of ['status_checagens', 'status_incidentes', 'status_inscricoes']) {
        await expect(
          getTenantClient(dono.tenantId, (tx) =>
            tx.$queryRawUnsafe(`SELECT 1 FROM public.${tabela} LIMIT 1`),
          ),
        ).rejects.toThrow(/permission denied/);
      }
    });
  });
});
