/* eslint-disable no-magic-numbers -- casos de banco usam minutos, horas e datas literais */
import { randomBytes, randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '#api/app.js';
import { encerrarCache } from '#core/cache/cache.js';
import { getAdminClient, getTenantClient } from '#core/db/tenantClient.js';
import { invalidarFeatures } from '#core/tenant/feature-flags.js';
import { HTTP_STATUS } from '#shared/constants/index.js';

import { reconciliarTenant } from '../crm/services/reconcile.service.js';
import { AGENDA_FEATURES, MODULO_AGENDA } from './constants.js';
import { definirExpediente } from './services/expediente.service.js';
import { criarRecurso } from './services/recursos.service.js';
import { criarServico, definirRecursosDoServico } from './services/servicos.service.js';

/**
 * S3-B01 no banco (CRM_DB_TESTS=1): o link público de autoagendamento. Desligado por padrão,
 * ligar, desligar e revogar; a página sem login (só horários livres, nada de outro tenant), a
 * reserva na mesma `reserva` com origem `link` e confirmada, a pessoa casada pelo telefone sem
 * mudar quem já existe, a concorrência no mesmo horário, o limite por telefone, o campo-isca, o
 * limite por IP, o escopo do profissional, corpos hostis e o isolamento entre tenants.
 *
 * GRAVA no banco de `DATABASE_URL` (tenants SMOKE, apagados no fim). Nunca rode contra o Neon.
 */
const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const UM_DIA_MS = 86_400_000;
const TAMANHO_SUFIXO = 8;
const LINKS = '/agenda/links-de-agendamento';

/** Daqui a `dias` dias, às `hora` h UTC (12 h em São Paulo com o padrão 15). */
const emDias = (dias, hora = 15) => {
  const data = new Date(Date.now() + dias * UM_DIA_MS);

  data.setUTCHours(hora, 0, 0, 0);

  return data.toISOString();
};

const tokenDa = (url) => url.split('/agendar/')[1];

let ipSeq = 1;
/** Um IP por caso: o limite de reservas por IP não vaza de um caso para outro. */
const novoIp = () => `10.20.${Math.floor(ipSeq / 250)}.${(ipSeq++ % 250) + 1}`;

let telefoneSeq = 0;
const novoTelefone = () => `(11) 9${String(80000000 + (telefoneSeq++ % 9999999)).padStart(8, '0')}`;

rodar('link público de autoagendamento (CRM_DB_TESTS=1)', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const tenants = [
    { id: randomUUID(), dono: randomUUID() },
    { id: randomUUID(), dono: randomUUID() },
  ];
  const [a, b] = tenants;
  const operadorId = randomUUID();
  const chaveAnterior = process.env.AGENDA_LINK_TOKEN_KEY;
  let app;
  let ana;
  let bia;
  let consulta;
  let inativo;
  let servicoDeB;
  let recursoDeB;

  async function chamar(method, url, payload, { papel = 'DONO', de = a, userId = de.dono } = {}) {
    const token = app.jwt.access.sign({ tenantId: de.id, userId, role: papel });
    const resposta = await app.inject({
      method,
      url,
      payload,
      headers: { authorization: `Bearer ${token}` },
    });
    const corpo = resposta.body ? JSON.parse(resposta.body) : null;

    return { status: resposta.statusCode, corpo, dados: corpo?.data };
  }

  async function publico(method, url, payload, ip = novoIp()) {
    const resposta = await app.inject({ method, url, payload, remoteAddress: ip });
    const corpo = resposta.body ? JSON.parse(resposta.body) : null;

    return { status: resposta.statusCode, corpo, dados: corpo?.data, texto: resposta.body };
  }

  const ok = async (promessa, status = HTTP_STATUS.OK) => {
    const resposta = await promessa;

    expect(resposta.status, JSON.stringify(resposta.corpo)).toBe(status);

    return resposta.dados;
  };

  const ligar = async (corpo = { escopo: 'empresa' }, de = a) => {
    const resposta = await chamar('POST', LINKS, corpo, { de });

    expect([HTTP_STATUS.OK, HTTP_STATUS.CREATED]).toContain(resposta.status);

    return resposta.dados;
  };

  const pedido = (extra = {}) => ({
    servicoId: consulta.id,
    recursoId: ana.id,
    inicio: emDias(2),
    nome: 'Cliente da Página',
    telefone: novoTelefone(),
    aceite: true,
    chave: randomUUID(),
    ...extra,
  });

  const reservasDaPagina = () =>
    prisma.$queryRaw`
      SELECT r.id::text, r.estado, r.origem, r.pessoa_id::text, r.recurso_id::text, r.inicio,
             p.aviso_versao, p.reserva_id::text AS vinculada
      FROM modulo_agenda.reserva r
      LEFT JOIN modulo_agenda.reserva_pelo_link p ON p.tenant_id = r.tenant_id AND p.reserva_id = r.id
      WHERE r.tenant_id = ${a.id}::uuid AND r.origem = 'link'
      ORDER BY r.created_at
    `;

  const pessoaDoTelefone = async (telefone) => {
    const digitos = telefone.replace(/\D/gu, '');
    const [linha] = await prisma.$queryRaw`
      SELECT id::text, nome, origem_registro FROM modulo_crm.leads
      WHERE tenant_id = ${a.id}::uuid AND telefone LIKE ${`%${digitos.slice(-8)}`}
    `;

    return linha;
  };

  beforeAll(async () => {
    process.env.AGENDA_LINK_TOKEN_KEY = randomBytes(32).toString('base64');

    for (const { id, dono } of tenants) {
      await prisma.tenant.create({
        data: {
          id,
          nome: `SMOKE link ${id.slice(0, 4)}`,
          subdomain: `smoke-lnk-${id.slice(0, TAMANHO_SUFIXO)}`,
        },
      });

      await prisma.usuario.create({
        data: {
          id: dono,
          tenantId: id,
          nome: 'Dono',
          email: `${dono}@smoke.test`,
          senhaHash: 'test',
          role: 'DONO',
        },
      });

      await prisma.tenantModule.createMany({
        data: [
          { tenantId: id, moduleKey: 'crm' },
          { tenantId: id, moduleKey: MODULO_AGENDA },
        ],
      });

      await prisma.tenantModuleFeature.create({
        data: { tenantId: id, moduleKey: MODULO_AGENDA, featureKey: AGENDA_FEATURES.BASE },
      });

      await invalidarFeatures(id);
      await reconciliarTenant(id);
    }

    await prisma.usuario.create({
      data: {
        id: operadorId,
        tenantId: a.id,
        nome: 'Operador',
        email: `${operadorId}@smoke.test`,
        senhaHash: 'test',
        role: 'OPERADOR',
      },
    });

    app = await buildApp({
      config: {
        APP_NAME: 'agenda-link',
        NODE_ENV: 'test',
        CORS_ORIGIN: '*',
        JWT_SECRET: 'local-test-secret-access-only',
        JWT_REFRESH_SECRET: 'local-test-secret-refresh-only',
      },
    });

    const recurso = (tenantId, nome) =>
      criarRecurso(tenantId, {
        tipo: 'profissional',
        nome,
        descricao: null,
        usuarioId: null,
        unidadeId: null,
        ativo: true,
      });
    const servico = (tenantId, nome, ativo = true) =>
      criarServico(tenantId, {
        nome,
        descricao: null,
        duracaoMinutos: 30,
        intervaloMinutos: 0,
        ativo,
      });
    const semana = [0, 1, 2, 3, 4, 5, 6].map((diaSemana) => ({
      diaSemana,
      inicio: 360,
      fim: 1320,
    }));

    ana = await recurso(a.id, 'Dra. Ana');
    bia = await recurso(a.id, 'Dra. Bia');
    consulta = await servico(a.id, 'Consulta');
    inativo = await servico(a.id, 'Serviço Pausado', false);
    await definirRecursosDoServico(a.id, consulta.id, [ana.id, bia.id]);
    await definirExpediente(a.id, ana.id, semana);
    await definirExpediente(a.id, bia.id, semana);

    recursoDeB = await recurso(b.id, 'Profissional Secreto de B');
    servicoDeB = await servico(b.id, 'Serviço Secreto de B');
    await definirRecursosDoServico(b.id, servicoDeB.id, [recursoDeB.id]);
    await definirExpediente(b.id, recursoDeB.id, semana);
  });

  afterAll(async () => {
    const ids = tenants.map((t) => t.id);

    await app?.close();
    await prisma.$executeRaw`DELETE FROM modulo_crm.leads WHERE tenant_id = ANY (${ids}::uuid[])`;
    await prisma.tenant.deleteMany({ where: { id: { in: ids } } });
    await encerrarCache();

    if (chaveAnterior === undefined) {
      delete process.env.AGENDA_LINK_TOKEN_KEY;
    } else {
      process.env.AGENDA_LINK_TOKEN_KEY = chaveAnterior;
    }
  });

  it('desligado por padrão: sem link, token inventado ou mal formado dão o mesmo 404', async () => {
    expect(await ok(chamar('GET', LINKS))).toEqual({ itens: [] });

    const inventado = randomBytes(32).toString('base64url');
    const respostas = await Promise.all(
      [inventado, 'abc', "'%20OR%201=1--", '..%2F..%2Fetc', 'A'.repeat(90)].map((token) =>
        publico('GET', `/public/agendar/${token}`),
      ),
    );

    for (const resposta of respostas) {
      expect(resposta.status).toBe(HTTP_STATUS.NOT_FOUND);
      expect(resposta.corpo.error.message).toBe('Este link de agendamento não está disponível');
    }

    // Token longo demais nem chega à rota (o Fastify recusa o parâmetro): nada vaza.
    expect((await publico('GET', `/public/agendar/${'A'.repeat(300)}`)).status).toBe(414);
  });

  it('só DONO e MASTER veem e ligam o link; operador recebe 403', async () => {
    const opcoes = { papel: 'OPERADOR', userId: operadorId };

    expect((await chamar('GET', LINKS, undefined, opcoes)).status).toBe(HTTP_STATUS.FORBIDDEN);

    expect((await chamar('POST', LINKS, { escopo: 'empresa' }, opcoes)).status).toBe(
      HTTP_STATUS.FORBIDDEN,
    );

    // Escopo e recurso validados: unidade sem recurso, profissional de outro tenant, chave a mais.
    expect((await chamar('POST', LINKS, { escopo: 'unidade' })).status).toBe(
      HTTP_STATUS.BAD_REQUEST,
    );

    expect(
      (await chamar('POST', LINKS, { escopo: 'profissional', recursoId: recursoDeB.id })).status,
    ).toBe(HTTP_STATUS.BAD_REQUEST);

    expect((await chamar('POST', LINKS, { escopo: 'empresa', tenantId: b.id })).status).toBe(
      HTTP_STATUS.BAD_REQUEST,
    );
  });

  it('a página mostra só o escopo: serviço ativo, nada de outro tenant, nem cliente', async () => {
    const link = await ligar();
    const deNovo = await ligar();

    expect(deNovo.url).toBe(link.url);
    expect(tokenDa(link.url)).toMatch(/^[A-Za-z0-9_-]{43}$/u);

    const pagina = await publico('GET', `/public/agendar/${tokenDa(link.url)}`);

    expect(pagina.status).toBe(HTTP_STATUS.OK);

    expect(pagina.dados.servicos).toEqual([
      { id: consulta.id, nome: 'Consulta', duracaoMinutos: 30 },
    ]);

    expect(pagina.dados.escopo).toEqual({ tipo: 'empresa', nome: null });
    expect(pagina.dados.aviso.versao).toBe(1);
    expect(pagina.texto).not.toContain(b.id);
    expect(pagina.texto).not.toContain('Secreto');
    expect(pagina.texto).not.toContain(inativo.id);
    expect(pagina.texto).not.toContain(a.id);
  });

  it('reserva confirmada com origem link, pessoa nova com origem formulario e o aceite gravado', async () => {
    const { url } = await ligar();
    const token = tokenDa(url);
    const corpo = pedido({ inicio: emDias(3), nome: "Robert'); DROP TABLE leads;--" });
    const horarios = await publico(
      'GET',
      `/public/agendar/${token}/horarios?servicoId=${consulta.id}&de=${corpo.inicio.slice(0, 10)}&dias=1`,
    );

    expect(horarios.status).toBe(HTTP_STATUS.OK);

    expect(Object.keys(horarios.dados.horarios[0]).sort()).toEqual(
      ['data', 'hora', 'inicio', 'recursoId', 'recursoNome', 'recursoTipo'].sort(),
    );

    expect(
      horarios.dados.horarios.some((h) => h.inicio === corpo.inicio && h.recursoId === ana.id),
    ).toBe(true);

    const ip = novoIp();
    const primeira = await publico('POST', `/public/agendar/${token}/reservas`, corpo, ip);
    const repetida = await publico('POST', `/public/agendar/${token}/reservas`, corpo, ip);

    expect(primeira.status).toBe(HTTP_STATUS.CREATED);
    expect(primeira.dados).toEqual({ agendado: true });
    expect(repetida.status).toBe(HTTP_STATUS.CREATED);

    const pessoa = await pessoaDoTelefone(corpo.telefone);
    const minhas = (await reservasDaPagina()).filter((r) => r.pessoa_id === pessoa.id);

    expect(pessoa).toMatchObject({
      nome: "Robert'); DROP TABLE leads;--",
      origem_registro: 'formulario',
    });

    expect(minhas).toHaveLength(1);
    expect(minhas[0]).toMatchObject({ estado: 'confirmada', origem: 'link', aviso_versao: 1 });
    expect(minhas[0].vinculada).toBe(minhas[0].id);

    const eventos = await prisma.$queryRaw`
      SELECT tipo FROM modulo_agenda.agenda_event
      WHERE tenant_id = ${a.id}::uuid AND entidade_id = ${minhas[0].id}::uuid ORDER BY txid, seq`;

    expect(eventos.map((e) => e.tipo)).toEqual([
      'agenda.reserva_criada',
      'agenda.reserva_confirmada',
    ]);

    const depois = await publico(
      'GET',
      `/public/agendar/${token}/horarios?servicoId=${consulta.id}&de=${corpo.inicio.slice(0, 10)}&dias=1`,
    );

    expect(
      depois.dados.horarios.some((h) => h.inicio === corpo.inicio && h.recursoId === ana.id),
    ).toBe(false);

    expect(depois.texto).not.toContain(pessoa.id);
  });

  it('telefone de pessoa existente: mesma resposta, mesmo cadastro e o nome não muda', async () => {
    const { url } = await ligar();
    const telefone = novoTelefone();
    const existente = await ok(
      chamar('POST', '/crm/leads', { nome: 'Maria Original', telefone }),
      HTTP_STATUS.CREATED,
    );
    const resposta = await publico(
      'POST',
      `/public/agendar/${tokenDa(url)}/reservas`,
      pedido({ telefone, nome: 'Impostor', inicio: emDias(4) }),
    );

    expect(resposta.status).toBe(HTTP_STATUS.CREATED);
    expect(resposta.dados).toEqual({ agendado: true });

    const pessoa = await pessoaDoTelefone(telefone);

    expect(pessoa).toMatchObject({ id: existente.id, nome: 'Maria Original' });
    expect((await reservasDaPagina()).some((r) => r.pessoa_id === existente.id)).toBe(true);
  });

  it('mesmo horário ao mesmo tempo: um agenda, o outro recebe 409; nunca dois', async () => {
    const { url } = await ligar();
    const inicio = emDias(5, 16);
    const respostas = await Promise.all(
      [1, 2, 3].map(() =>
        publico('POST', `/public/agendar/${tokenDa(url)}/reservas`, pedido({ inicio })),
      ),
    );
    const status = respostas.map((r) => r.status).sort();

    expect(status).toEqual([HTTP_STATUS.CREATED, HTTP_STATUS.CONFLICT, HTTP_STATUS.CONFLICT]);

    const noHorario = (await reservasDaPagina()).filter(
      (r) => r.recurso_id === ana.id && new Date(r.inicio).toISOString() === inicio,
    );

    expect(noHorario).toHaveLength(1);

    // A vaga do limite por telefone de quem perdeu foi solta.
    const [{ presas }] = await prisma.$queryRaw`
      SELECT count(*)::int AS presas FROM modulo_agenda.reserva_pelo_link
      WHERE tenant_id = ${a.id}::uuid AND reserva_id IS NULL`;

    expect(presas).toBe(0);
  });

  it('limite por telefone: a terceira reserva futura recebe a recusa genérica', async () => {
    const { url } = await ligar();
    const telefone = novoTelefone();
    const reservar = (dias) =>
      publico(
        'POST',
        `/public/agendar/${tokenDa(url)}/reservas`,
        pedido({ telefone, inicio: emDias(dias, 17) }),
      );

    expect((await reservar(6)).status).toBe(HTTP_STATUS.CREATED);
    expect((await reservar(7)).status).toBe(HTTP_STATUS.CREATED);

    const terceira = await reservar(8);

    expect(terceira.status).toBe(HTTP_STATUS.CONFLICT);
    expect(terceira.corpo.error.message).toContain('Fale com a gente');
  });

  it('campo-isca preenchido: finge sucesso e não grava pessoa nem reserva', async () => {
    const { url } = await ligar();
    const corpo = pedido({ site: 'http://spam.example', inicio: emDias(9) });
    const antes = (await reservasDaPagina()).length;
    const resposta = await publico('POST', `/public/agendar/${tokenDa(url)}/reservas`, corpo);

    expect(resposta.status).toBe(HTTP_STATUS.CREATED);
    expect(resposta.dados).toEqual({ agendado: true });
    expect(await reservasDaPagina()).toHaveLength(antes);
    expect(await pessoaDoTelefone(corpo.telefone)).toBeUndefined();
  });

  it('corpos hostis: chave a mais, sem aceite, HTML no nome, ids de outro tenant e horário fora', async () => {
    const { url } = await ligar();
    const rota = `/public/agendar/${tokenDa(url)}/reservas`;
    const validacao = [
      pedido({ pessoaId: randomUUID() }),
      pedido({ aceite: false }),
      pedido({ nome: '<script>alert(1)</script>' }),
      pedido({ telefone: '11999999999; DROP' }),
      pedido({ inicio: 'amanhã' }),
      pedido({ servicoId: 'not-a-uuid' }),
    ];

    for (const corpo of validacao) {
      expect((await publico('POST', rota, corpo)).status).toBe(HTTP_STATUS.BAD_REQUEST);
    }

    const conflito = [
      pedido({ servicoId: servicoDeB.id, recursoId: recursoDeB.id }),
      pedido({ recursoId: recursoDeB.id }),
      pedido({ servicoId: inativo.id }),
      pedido({ inicio: emDias(2, 5) }),
    ];

    for (const corpo of conflito) {
      expect((await publico('POST', rota, corpo)).status).toBe(HTTP_STATUS.CONFLICT);
    }

    const deB = await publico(
      'GET',
      `/public/agendar/${tokenDa(url)}/horarios?servicoId=${servicoDeB.id}&de=${emDias(2).slice(0, 10)}`,
    );

    expect(deB.dados.horarios).toEqual([]);

    expect(
      (
        await publico(
          'GET',
          `/public/agendar/${tokenDa(url)}/horarios?servicoId=${consulta.id}&de=2026-02-30`,
        )
      ).status,
    ).toBe(HTTP_STATUS.BAD_REQUEST);
  });

  it('limite por IP: a sexta tentativa de reservar do mesmo IP recebe 429', async () => {
    const { url } = await ligar();
    const ip = novoIp();
    const rota = `/public/agendar/${tokenDa(url)}/reservas`;

    for (let i = 0; i < 5; i += 1) {
      expect((await publico('POST', rota, { invalido: true }, ip)).status).toBe(
        HTTP_STATUS.BAD_REQUEST,
      );
    }

    const bloqueada = await publico('POST', rota, pedido(), ip);

    expect(bloqueada.status).toBe(HTTP_STATUS.TOO_MANY_REQUESTS);
    expect(bloqueada.corpo.error.code).toBe('RATE_LIMITED');
  });

  it('link do profissional: só os horários e as reservas dele', async () => {
    const link = await ligar({ escopo: 'profissional', recursoId: bia.id });
    const token = tokenDa(link.url);
    const pagina = await publico('GET', `/public/agendar/${token}`);

    expect(pagina.dados.escopo).toEqual({ tipo: 'profissional', nome: 'Dra. Bia' });

    const horarios = await publico(
      'GET',
      `/public/agendar/${token}/horarios?servicoId=${consulta.id}&de=${emDias(10).slice(0, 10)}&dias=2`,
    );

    expect(horarios.dados.horarios.length).toBeGreaterThan(0);
    expect(new Set(horarios.dados.horarios.map((h) => h.recursoId))).toEqual(new Set([bia.id]));

    expect(
      (
        await publico(
          'POST',
          `/public/agendar/${token}/reservas`,
          pedido({ recursoId: ana.id, inicio: emDias(10) }),
        )
      ).status,
    ).toBe(HTTP_STATUS.CONFLICT);
  });

  it('desligar fecha a página e mantém o endereço; revogar mata o token; o novo é outro', async () => {
    const link = await ligar();
    const token = tokenDa(link.url);

    await ok(chamar('POST', `${LINKS}/${link.id}/desligar`));
    expect((await publico('GET', `/public/agendar/${token}`)).status).toBe(HTTP_STATUS.NOT_FOUND);

    expect(
      (await publico('POST', `/public/agendar/${token}/reservas`, pedido({ inicio: emDias(11) })))
        .status,
    ).toBe(HTTP_STATUS.NOT_FOUND);

    expect((await ligar()).url).toBe(link.url);
    expect((await publico('GET', `/public/agendar/${token}`)).status).toBe(HTTP_STATUS.OK);

    // Outro tenant não desliga nem revoga o link de A.
    expect((await chamar('DELETE', `${LINKS}/${link.id}`, undefined, { de: b })).status).toBe(
      HTTP_STATUS.NOT_FOUND,
    );

    await ok(chamar('DELETE', `${LINKS}/${link.id}`));
    expect((await publico('GET', `/public/agendar/${token}`)).status).toBe(HTTP_STATUS.NOT_FOUND);

    const novo = await ligar();

    expect(novo.url).not.toBe(link.url);
    expect((await publico('GET', `/public/agendar/${token}`)).status).toBe(HTTP_STATUS.NOT_FOUND);
  });

  it('isolamento: o link de B não abre nada de A, e a RLS esconde os links de A de B', async () => {
    const deB = await ligar({ escopo: 'empresa' }, b);
    const tokenDeB = tokenDa(deB.url);

    expect(
      (
        await publico(
          'POST',
          `/public/agendar/${tokenDeB}/reservas`,
          pedido({ inicio: emDias(12) }),
        )
      ).status,
    ).toBe(HTTP_STATUS.CONFLICT);

    const vistosPorB = await getTenantClient(
      b.id,
      (tx) => tx.$queryRaw`SELECT tenant_id::text FROM modulo_agenda.link_de_agendamento`,
    );

    expect(vistosPorB.every((linha) => linha.tenant_id === b.id)).toBe(true);
    expect((await ok(chamar('GET', LINKS, undefined, { de: b }))).itens).toHaveLength(1);
  });

  it('tenant suspenso ou módulo desligado: a página some', async () => {
    const { url } = await ligar();
    const token = tokenDa(url);

    await prisma.tenantModuleFeature.deleteMany({
      where: { tenantId: a.id, moduleKey: MODULO_AGENDA, featureKey: AGENDA_FEATURES.BASE },
    });

    await invalidarFeatures(a.id);
    expect((await publico('GET', `/public/agendar/${token}`)).status).toBe(HTTP_STATUS.NOT_FOUND);

    await prisma.tenantModuleFeature.create({
      data: { tenantId: a.id, moduleKey: MODULO_AGENDA, featureKey: AGENDA_FEATURES.BASE },
    });

    await invalidarFeatures(a.id);
    await prisma.tenant.update({ where: { id: a.id }, data: { status: 'suspenso' } });
    expect((await publico('GET', `/public/agendar/${token}`)).status).toBe(HTTP_STATUS.NOT_FOUND);
    await prisma.tenant.update({ where: { id: a.id }, data: { status: 'trial' } });
  });
});
