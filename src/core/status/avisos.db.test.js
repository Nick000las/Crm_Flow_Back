/* eslint-disable no-magic-numbers -- minutos de fixture */
import { randomBytes, randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '#api/app.js';
import { encerrarCache } from '#core/cache/cache.js';
import { loadEnv } from '#core/config/env.js';
import { getAdminClient } from '#core/db/tenantClient.js';
import { assinarLink, lerLink } from '#core/email/links.js';
import { HTTP_STATUS, ROLES, TENANT_STATUS } from '#shared/constants/index.js';

import { avisarManutencoesIniciadas } from './avisos.js';
import {
  ESTADO_COMPONENTE as E,
  ESTADO_INCIDENTE,
  ESTADO_MANUTENCAO,
  LIMITES_INSCRICAO,
  TIPO_INCIDENTE,
} from './constants.js';
import { atualizarIncidente, criarIncidente, executarChecagens } from './status.js';

/**
 * M6.1 da sprint de negócio contra o Postgres (decisões do dono em 12/12):
 * a inscrição na página de status pede confirmação por e-mail (dupla); só
 * quem confirmou recebe aviso, com o link de descadastro; avisam o incidente
 * aberto, cada atualização e o resolvido, e a manutenção agendada e
 * iniciada; a mudança automática de componente não avisa.
 *
 * GRAVA no banco de `DATABASE_URL`: inscrições `@smoke-m6.invalid`,
 * incidentes e e-mails enfileirados para elas, apagados no fim. Só roda com
 * `CRM_DB_TESTS=1`. Exige a migration 0114.
 */

const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const MS_POR_MINUTO = 60_000;
const DOMINIO = '@smoke-m6.invalid';

rodar('M6.1: avisos da página de status por e-mail', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const incidentesCriados = [];
  let app;
  let masterId;
  let tenantId;
  let chaveAnterior;
  let frontAnterior;

  let ipDoTeste = 0;
  // Cada inscrição vem de um IP: o limite por IP tem teste próprio.
  const inscrever = (email, remoteAddress = `198.51.100.${(ipDoTeste += 1)}`) =>
    app.inject({ method: 'POST', url: '/public/status/inscricoes', payload: { email }, remoteAddress });
  const emailsPara = (para) =>
    prisma.$queryRaw`
      SELECT chave, assunto, texto, botao_url, descadastro_url
      FROM public.emails_plataforma WHERE para = ${para} ORDER BY criado_em, chave
    `;
  const tokenDoLink = (url) => new URL(url).searchParams.get('token');

  /** Inscrito e confirmado pelo link do e-mail. */
  async function inscritoConfirmado() {
    const email = `ok-${randomUUID()}${DOMINIO}`;

    expect((await inscrever(email)).statusCode).toBe(HTTP_STATUS.ACCEPTED);

    const [confirmacao] = await emailsPara(email);
    const resposta = await app.inject({
      method: 'POST',
      url: '/public/status/inscricoes/confirmar',
      payload: { token: tokenDoLink(confirmacao.botao_url) },
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);
    expect(resposta.json().data).toEqual({ confirmado: true });

    return email;
  }

  async function novoIncidente(dados) {
    const incidente = await criarIncidente({ autorId: masterId, ...dados });

    incidentesCriados.push(incidente.id);

    return incidente;
  }

  beforeAll(async () => {
    chaveAnterior = process.env.EMAIL_TOKEN_KEY;
    process.env.EMAIL_TOKEN_KEY = randomBytes(32).toString('base64');
    frontAnterior = process.env.FRONTEND_URL;
    process.env.FRONTEND_URL = 'https://app.smoke-m6.invalid';
    app = await buildApp({ config: loadEnv() });

    tenantId = randomUUID();

    await prisma.tenant.create({
      data: {
        id: tenantId,
        nome: 'SMOKE m6 status',
        subdomain: `smoke-m6s-${tenantId.slice(0, 8)}`,
        status: TENANT_STATUS.ACTIVE,
      },
    });

    masterId = (
      await prisma.usuario.create({
        data: { tenantId, nome: 'M', email: `m-${randomUUID()}@smoke.invalid`, role: ROLES.MASTER },
      })
    ).id;
  });

  afterAll(async () => {
    await prisma.$executeRaw`DELETE FROM public.emails_plataforma WHERE para LIKE ${`%${DOMINIO}`}`;
    await prisma.$executeRaw`DELETE FROM public.status_inscricoes WHERE email LIKE ${`%${DOMINIO}`}`;
    await prisma.statusIncidente.deleteMany({ where: { id: { in: incidentesCriados } } });
    await prisma.tenant.deleteMany({ where: { id: tenantId } });
    await app?.close();
    await encerrarCache();

    for (const [nome, valor] of [
      ['EMAIL_TOKEN_KEY', chaveAnterior],
      ['FRONTEND_URL', frontAnterior],
    ]) {
      if (valor === undefined) {
        delete process.env[nome];
      } else {
        process.env[nome] = valor;
      }
    }
  });

  it('inscrever manda a confirmação; repetir no mesmo dia não manda de novo', async () => {
    const email = `novo-${randomUUID()}${DOMINIO}`;

    await inscrever(email);
    await inscrever(email);

    const enviados = await emailsPara(email);

    expect(enviados).toHaveLength(1);
    expect(enviados[0].botao_url).toContain('/status/confirmar?token=');

    const [{ id }] = await prisma.$queryRaw`
      SELECT id::text FROM public.status_inscricoes WHERE email = ${email}
    `;

    expect(lerLink('status-confirmar', tokenDoLink(enviados[0].botao_url))).toBe(id);
  });

  it('o mesmo IP passa de 5 inscrições por hora: 429', async () => {
    const ip = '203.0.113.77';
    const respostas = [];

    for (let vez = 0; vez <= LIMITES_INSCRICAO.POR_IP_POR_HORA; vez += 1) {
      respostas.push((await inscrever(`ip-${randomUUID()}${DOMINIO}`, ip)).statusCode);
    }

    expect(respostas.slice(0, -1).every((codigo) => codigo === HTTP_STATUS.ACCEPTED)).toBe(true);
    expect(respostas.at(-1)).toBe(HTTP_STATUS.TOO_MANY_REQUESTS);
  });

  it('confirmar com token inválido ou vencido é 200 com confirmado falso e não confirma', async () => {
    const email = `vencido-${randomUUID()}${DOMINIO}`;

    await inscrever(email);

    const [{ id }] = await prisma.$queryRaw`
      SELECT id::text FROM public.status_inscricoes WHERE email = ${email}
    `;
    const vencido = assinarLink('status-confirmar', id, {
      validadeMs: MS_POR_MINUTO,
      agora: new Date(Date.now() - 2 * MS_POR_MINUTO),
    });

    for (const token of ['nao.vale', vencido]) {
      const resposta = await app.inject({
        method: 'POST',
        url: '/public/status/inscricoes/confirmar',
        payload: { token },
      });

      expect(resposta.statusCode).toBe(HTTP_STATUS.OK);
      expect(resposta.json().data).toEqual({ confirmado: false });
    }

    const [{ confirmado_em: confirmadoEm }] = await prisma.$queryRaw`
      SELECT confirmado_em FROM public.status_inscricoes WHERE id = ${id}::uuid
    `;

    expect(confirmadoEm).toBeNull();
  });

  it('o MASTER pôr a manutenção em andamento avisa o início uma vez; o job não repete', async () => {
    const confirmado = await inscritoConfirmado();
    const agora = new Date();
    const manutencao = await novoIncidente({
      tipo: TIPO_INCIDENTE.MANUTENCAO,
      titulo: 'Troca da fila',
      impacto: E.MANUTENCAO,
      componentes: ['fila'],
      mensagem: 'Janela programada',
      inicioPrevisto: new Date(agora.getTime() + 10 * MS_POR_MINUTO),
      fimPrevisto: new Date(agora.getTime() + 60 * MS_POR_MINUTO),
    });

    await atualizarIncidente(manutencao.id, {
      estado: ESTADO_MANUTENCAO.EM_ANDAMENTO,
      mensagem: 'Começamos antes',
      autorId: masterId,
    });

    await avisarManutencoesIniciadas(new Date(agora.getTime() + 11 * MS_POR_MINUTO), { incidenteIds: incidentesCriados });

    const avisos = (await emailsPara(confirmado)).filter((item) =>
      item.chave.startsWith(`status:${manutencao.id}`),
    );

    expect(avisos).toHaveLength(2);
    expect(avisos[1].chave).toContain(':iniciada:');
    expect(avisos[1].assunto).toContain('iniciada');
  });

  it('o incidente avisa só os confirmados: aberto, cada atualização e o resolvido', async () => {
    const confirmado = await inscritoConfirmado();
    const pendente = `pendente-${randomUUID()}${DOMINIO}`;

    await inscrever(pendente);

    const incidente = await novoIncidente({
      tipo: TIPO_INCIDENTE.INCIDENTE,
      titulo: 'Lentidão no envio',
      impacto: E.DEGRADADO,
      componentes: ['api'],
      mensagem: 'Investigando a lentidão',
    });

    await atualizarIncidente(incidente.id, {
      estado: ESTADO_INCIDENTE.IDENTIFICADO,
      mensagem: 'Causa encontrada',
      autorId: masterId,
    });

    await atualizarIncidente(incidente.id, {
      estado: ESTADO_INCIDENTE.RESOLVIDO,
      mensagem: 'Resolvido',
      autorId: masterId,
    });

    const avisos = (await emailsPara(confirmado)).filter((item) =>
      item.chave.startsWith(`status:${incidente.id}`),
    );

    expect(avisos).toHaveLength(3);
    expect(avisos.map((item) => item.texto).join('\n')).toContain('Causa encontrada');
    expect(avisos[0].assunto).toContain('Lentidão no envio');

    for (const aviso of avisos) {
      expect(aviso.descadastro_url).toContain('/status/descadastro?token=');
    }

    expect(
      (await emailsPara(pendente)).filter((item) => item.chave.startsWith('status:')),
    ).toHaveLength(0);

    // Descadastrado pelo link do aviso, não recebe o próximo.
    await app.inject({
      method: 'POST',
      url: '/public/status/inscricoes/cancelar',
      payload: { token: tokenDoLink(avisos[0].descadastro_url) },
    });

    const outro = await novoIncidente({
      tipo: TIPO_INCIDENTE.INCIDENTE,
      titulo: 'Outro',
      impacto: E.DEGRADADO,
      componentes: ['api'],
      mensagem: 'Investigando',
    });

    expect(
      (await emailsPara(confirmado)).filter((item) => item.chave.startsWith(`status:${outro.id}`)),
    ).toHaveLength(0);
  });

  it('manutenção avisa ao agendar e ao iniciar (uma vez, mesmo com o job repetido)', async () => {
    const confirmado = await inscritoConfirmado();
    const agora = new Date();
    const manutencao = await novoIncidente({
      tipo: TIPO_INCIDENTE.MANUTENCAO,
      titulo: 'Troca do banco',
      impacto: E.MANUTENCAO,
      componentes: ['banco'],
      mensagem: 'Janela programada',
      inicioPrevisto: new Date(agora.getTime() + 10 * MS_POR_MINUTO),
      fimPrevisto: new Date(agora.getTime() + 60 * MS_POR_MINUTO),
    });
    const daManutencao = async () =>
      (await emailsPara(confirmado)).filter((item) =>
        item.chave.startsWith(`status:${manutencao.id}`),
      );

    expect(await daManutencao()).toHaveLength(1);

    // Antes do início, nada; depois, um aviso só.
    await avisarManutencoesIniciadas(agora, { incidenteIds: incidentesCriados });

    expect(await daManutencao()).toHaveLength(1);

    const depois = new Date(agora.getTime() + 11 * MS_POR_MINUTO);

    await avisarManutencoesIniciadas(depois, { incidenteIds: incidentesCriados });
    await avisarManutencoesIniciadas(depois, { incidenteIds: incidentesCriados });

    const avisos = await daManutencao();

    expect(avisos).toHaveLength(2);
    expect(avisos[1].assunto).toContain('iniciada');
  });

  it('o job avisou o início; o MASTER publicar em andamento depois vira atualização', async () => {
    const confirmado = await inscritoConfirmado();
    const agora = new Date();
    const manutencao = await novoIncidente({
      tipo: TIPO_INCIDENTE.MANUTENCAO,
      titulo: 'Troca do cache',
      impacto: E.MANUTENCAO,
      componentes: ['fila'],
      mensagem: 'Janela programada',
      inicioPrevisto: new Date(agora.getTime() + MS_POR_MINUTO),
      fimPrevisto: new Date(agora.getTime() + 60 * MS_POR_MINUTO),
    });

    await avisarManutencoesIniciadas(new Date(agora.getTime() + 2 * MS_POR_MINUTO), {
      incidenteIds: [manutencao.id],
    });

    await atualizarIncidente(manutencao.id, {
      estado: ESTADO_MANUTENCAO.EM_ANDAMENTO,
      mensagem: 'Seguimos',
      autorId: masterId,
    });

    const avisos = (await emailsPara(confirmado)).filter((item) =>
      item.chave.startsWith(`status:${manutencao.id}`),
    );

    expect(avisos.map((item) => item.chave.split(':')[2])).toEqual(['1', 'iniciada', '2']);
    expect(avisos[2].assunto).toContain('Atualização');
  });

  it('a mudança automática de componente não manda e-mail', async () => {
    const confirmado = await inscritoConfirmado();
    const antes = (await emailsPara(confirmado)).length;

    await executarChecagens({
      agora: new Date('2001-03-01T00:00:00Z'),
      checagens: {
        api: async () => ({ ok: false, latenciaMs: null }),
        banco: async () => ({ ok: false, latenciaMs: null }),
        fila: async () => ({ ok: true, latenciaMs: 5 }),
        whatsapp: async () => ({ sucessos: 100, erros: 0 }),
        ia: async () => ({ sucessos: 100, erros: 0 }),
      },
    });

    expect(await emailsPara(confirmado)).toHaveLength(antes);
    await prisma.$executeRaw`DELETE FROM public.status_checagens WHERE minuto < '2002-01-01'`;
  });
});
