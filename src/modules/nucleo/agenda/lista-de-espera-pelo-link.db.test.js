/* eslint-disable no-magic-numbers -- casos de banco usam dias, horas e contagens literais */
import { randomBytes, randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '#api/app.js';
import { encerrarCache } from '#core/cache/cache.js';
import { getAdminClient, getTenantClient } from '#core/db/tenantClient.js';
import { invalidarFeatures } from '#core/tenant/feature-flags.js';
import { TenantManagement } from '#core/tenant/management.js';
import { invalidarAcessoModulo } from '#core/tenant/module-access.js';
import { HTTP_STATUS } from '#shared/constants/index.js';

import {
  processarVaga,
  registrarVagaLiberada,
} from '../atendimento/lista-de-espera/services/avisos.service.js';
import { definirConfiguracaoDaListaDeEspera } from '../atendimento/lista-de-espera/services/configuracao.service.js';
import { reconciliarTenant } from '../crm/services/reconcile.service.js';
import { MODULO_AGENDA } from './constants.js';
import { COMO_FUNCIONA_A_LISTA_DE_ESPERA } from './constants/link-de-agendamento.js';
import { definirExpediente } from './services/expediente.service.js';
import { criarRecurso } from './services/recursos.service.js';
import { cancelarReserva, reservarHorario } from './services/reservas.service.js';
import { criarServico, definirRecursosDoServico } from './services/servicos.service.js';

/**
 * S3-B01 com S3-B02 no banco (CRM_DB_TESTS=1): a lista de espera pela página pública do link. A
 * página só oferece a lista quando um aviso pode sair; a entrada vai para a mesma
 * `lista_de_espera` com origem `link`, o escopo do link conferido e o aceite na chave; a mesma
 * resposta para pessoa nova, existente, repetida, contato bloqueado e campo-isca; o limite por
 * telefone sob concorrência; o limite por IP; corpos hostis (Zod estrito); link desligado; outro
 * tenant; e a auditoria do aviso para quem nunca conversou no WhatsApp (não sai: `sem_conversa`).
 *
 * GRAVA no banco de `DATABASE_URL` (tenants SMOKE, apagados no fim). Nunca rode contra o Neon.
 */
const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const UM_DIA_MS = 86_400_000;
const TAMANHO_SUFIXO = 8;
const LINKS = '/agenda/links-de-agendamento';
const FUSO = 'America/Sao_Paulo';

/** O dia (AAAA-MM-DD) daqui a `dias` dias, no fuso da empresa. */
const dia = (dias) =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone: FUSO,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(Date.now() + dias * UM_DIA_MS));

const tokenDa = (url) => url.split('/agendar/')[1];

let ipSeq = 1;
/** Um IP por caso: o limite por IP não vaza de um caso para outro. */
const novoIp = () => `10.30.${Math.floor(ipSeq / 250)}.${(ipSeq++ % 250) + 1}`;

let telefoneSeq = 0;
const novoTelefone = () => `(21) 9${String(70000000 + (telefoneSeq++ % 9999999)).padStart(8, '0')}`;

rodar('lista de espera pelo link público (CRM_DB_TESTS=1)', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  // A: atendimento, agenda, CRM e WhatsApp (o aviso pode sair). B: sem atendimento.
  const tenants = [
    { id: randomUUID(), dono: randomUUID() },
    { id: randomUUID(), dono: randomUUID() },
  ];
  const [a, b] = tenants;
  const chaveAnterior = process.env.AGENDA_LINK_TOKEN_KEY;
  let app;
  let ana;
  let bia;
  let unidade;
  let carla;
  let consulta;
  let pausado;
  let servicoDeB;

  async function chamar(method, url, payload, { de = a } = {}) {
    const token = app.jwt.access.sign({ tenantId: de.id, userId: de.dono, role: 'DONO' });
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

  /** Um link novo do escopo (revoga o vigente: cada caso tem o próprio limite por link). */
  async function linkNovo(corpo = { escopo: 'empresa' }, de = a) {
    const vigente = await chamar('POST', LINKS, corpo, { de });

    await chamar('DELETE', `${LINKS}/${vigente.dados.id}`, undefined, { de });

    const novo = await chamar('POST', LINKS, corpo, { de });

    expect([HTTP_STATUS.OK, HTTP_STATUS.CREATED]).toContain(novo.status);

    return { id: novo.dados.id, token: tokenDa(novo.dados.url) };
  }

  const pedido = (extra = {}) => ({
    servicoId: consulta.id,
    dataDe: dia(2),
    dataAte: dia(4),
    periodo: 'qualquer',
    nome: 'Cliente da Espera',
    telefone: novoTelefone(),
    aceite: true,
    chave: randomUUID(),
    ...extra,
  });

  const entrar = (token, corpo, ip) =>
    publico('POST', `/public/agendar/${token}/lista-de-espera`, corpo, ip);

  const entradas = (tenantId = a.id) =>
    prisma.$queryRaw`
      SELECT id::text, pessoa_id::text, servico_id::text, recurso_id::text, unidade_id::text,
             data_de::text, data_ate::text, periodo, estado, origem, chave_idempotencia,
             conversa_id::text, expira_em
      FROM modulo_agenda.lista_de_espera
      WHERE tenant_id = ${tenantId}::uuid
      ORDER BY created_at, id`;

  const pessoaDoTelefone = async (telefone, tenantId = a.id) => {
    const digitos = telefone.replace(/\D/gu, '');

    return prisma.$queryRaw`
      SELECT id::text, nome, origem_registro FROM modulo_crm.leads
      WHERE tenant_id = ${tenantId}::uuid AND telefone LIKE ${`%${digitos.slice(-8)}`}`;
  };

  const configurar = (corpo = {}) =>
    definirConfiguracaoDaListaDeEspera(
      a.id,
      {
        avisosAtivos: true,
        lote: 1,
        janelaRespostaMinutos: 60,
        validadeDias: 30,
        template: null,
        ...corpo,
      },
      a.dono,
    );

  beforeAll(async () => {
    process.env.AGENDA_LINK_TOKEN_KEY = randomBytes(32).toString('base64');

    for (const { id, dono } of tenants) {
      await prisma.tenant.create({
        data: {
          id,
          nome: `SMOKE espera ${id.slice(0, 4)}`,
          subdomain: `smoke-esp-${id.slice(0, TAMANHO_SUFIXO)}`,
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
    }

    // O app registra os módulos (o catálogo de features precisa deles).
    app = await buildApp({
      config: {
        APP_NAME: 'agenda-espera-link',
        NODE_ENV: 'test',
        CORS_ORIGIN: '*',
        JWT_SECRET: 'local-test-secret-access-only',
        JWT_REFRESH_SECRET: 'local-test-secret-refresh-only',
      },
    });

    await prisma.tenantModule.createMany({
      data: ['crm', MODULO_AGENDA, 'atendimento'].map((moduleKey) => ({
        tenantId: a.id,
        moduleKey,
      })),
    });

    await prisma.tenantModule.createMany({
      data: ['crm', MODULO_AGENDA].map((moduleKey) => ({ tenantId: b.id, moduleKey })),
    });

    await TenantManagement.atualizarFeaturesTenant(a.id, [
      'agenda.base',
      'atendimento.canal_whatsapp',
      'atendimento.inbox',
    ]);

    await TenantManagement.atualizarFeaturesTenant(b.id, ['agenda.base']);

    for (const { id } of tenants) {
      await invalidarFeatures(id);
      await invalidarAcessoModulo(id);
      await reconciliarTenant(id);
    }

    await prisma.$executeRaw`
      INSERT INTO modulo_atendimento.canais (tenant_id, tipo, nome, phone_number_id, estado)
      VALUES (${a.id}::uuid, 'whatsapp', 'Canal SMOKE', ${`96${Date.now()}`}, 'ativo')`;

    const base = { descricao: null, usuarioId: null, ativo: true };
    const semana = [0, 1, 2, 3, 4, 5, 6].map((diaSemana) => ({
      diaSemana,
      inicio: 360,
      fim: 1320,
    }));
    const servico = (tenantId, nome, ativo = true) =>
      criarServico(tenantId, {
        nome,
        descricao: null,
        duracaoMinutos: 30,
        intervaloMinutos: 0,
        ativo,
      });

    unidade = await criarRecurso(a.id, {
      ...base,
      tipo: 'unidade',
      nome: 'Unidade Centro',
      unidadeId: null,
    });

    ana = await criarRecurso(a.id, {
      ...base,
      tipo: 'profissional',
      nome: 'Dra. Ana',
      unidadeId: null,
    });

    bia = await criarRecurso(a.id, {
      ...base,
      tipo: 'profissional',
      nome: 'Dra. Bia',
      unidadeId: null,
    });

    carla = await criarRecurso(a.id, {
      ...base,
      tipo: 'profissional',
      nome: 'Dra. Carla',
      unidadeId: unidade.id,
    });

    consulta = await servico(a.id, 'Consulta');
    pausado = await servico(a.id, 'Serviço Pausado', false);
    await definirRecursosDoServico(a.id, consulta.id, [ana.id, bia.id, carla.id]);

    for (const recurso of [ana, bia, carla]) {
      await definirExpediente(a.id, recurso.id, semana);
    }

    const deB = await criarRecurso(b.id, {
      ...base,
      tipo: 'profissional',
      nome: 'Profissional Secreto de B',
      unidadeId: null,
    });

    servicoDeB = await servico(b.id, 'Serviço Secreto de B');
    await definirRecursosDoServico(b.id, servicoDeB.id, [deB.id]);
    await definirExpediente(b.id, deB.id, semana);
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

  it('a página oferece a lista só quando o aviso pode sair, com o texto honesto do tenant', async () => {
    const { token } = await linkNovo();
    const pagina = await publico('GET', `/public/agendar/${token}`);

    expect(pagina.status).toBe(HTTP_STATUS.OK);

    expect(pagina.dados.listaDeEspera).toMatchObject({
      periodos: ['manha', 'tarde', 'noite', 'qualquer'],
      diasMaximo: 62,
      comoFunciona: COMO_FUNCIONA_A_LISTA_DE_ESPERA.SEM_TEMPLATE,
      aviso: { versao: 1 },
    });

    // Só profissionais do escopo (a unidade não é profissional), só id, nome e serviços.
    expect(pagina.dados.listaDeEspera.profissionais.map((p) => p.nome).sort()).toEqual([
      'Dra. Ana',
      'Dra. Bia',
      'Dra. Carla',
    ]);

    expect(Object.keys(pagina.dados.listaDeEspera.profissionais[0]).sort()).toEqual([
      'id',
      'nome',
      'servicoIds',
    ]);

    expect(pagina.texto).not.toContain(b.id);
    expect(pagina.texto).not.toContain('Secreto');
    expect(pagina.texto).not.toContain(pausado.id);

    // Com o template do dono, o texto muda (o aviso sai também fora das 24 h).
    await configurar({
      template: { nome: 'vaga_na_lista_de_espera', idioma: 'pt_BR', variaveis: ['nome'] },
    });

    expect(
      (await publico('GET', `/public/agendar/${token}`)).dados.listaDeEspera.comoFunciona,
    ).toBe(COMO_FUNCIONA_A_LISTA_DE_ESPERA.COM_TEMPLATE);

    // Avisos desligados: a página não oferece, e o pedido direto recebe a recusa genérica.
    await configurar({ avisosAtivos: false });
    expect((await publico('GET', `/public/agendar/${token}`)).dados.listaDeEspera).toBeNull();

    const desligada = await entrar(token, pedido());

    expect(desligada.status).toBe(HTTP_STATUS.CONFLICT);
    expect(desligada.corpo.error.message).toMatch(/não está disponível por aqui/u);
    await configurar();

    // Sem canal de WhatsApp ativo, nenhum aviso sai: a página não oferece.
    await prisma.$executeRaw`UPDATE modulo_atendimento.canais SET estado = 'inativo' WHERE tenant_id = ${a.id}::uuid`;

    const semCanal = await publico('GET', `/public/agendar/${token}`);

    await prisma.$executeRaw`UPDATE modulo_atendimento.canais SET estado = 'ativo' WHERE tenant_id = ${a.id}::uuid`;
    expect(semCanal.dados.listaDeEspera).toBeNull();
    expect(await entradas()).toHaveLength(0);
  });

  it('tenant sem atendimento: a página de B não oferece a lista e o pedido é recusado', async () => {
    const { token } = await linkNovo({ escopo: 'empresa' }, b);

    expect((await publico('GET', `/public/agendar/${token}`)).dados.listaDeEspera).toBeNull();

    const resposta = await entrar(token, pedido({ servicoId: servicoDeB.id }));

    expect(resposta.status).toBe(HTTP_STATUS.CONFLICT);
    expect(await entradas(b.id)).toHaveLength(0);
  });

  it('entra com origem link, aceite na chave, pessoa nova pelo telefone; repetir não duplica', async () => {
    const { id: linkId, token } = await linkNovo();
    const corpo = pedido({ nome: "Robert'); DROP TABLE leads;--", periodo: 'tarde' });
    const primeira = await entrar(token, corpo);

    expect(primeira.status).toBe(HTTP_STATUS.CREATED);
    expect(primeira.dados).toEqual({ naLista: true });

    // O duplo clique (mesma chave) e o mesmo pedido com outra chave: a mesma resposta, uma linha.
    expect((await entrar(token, corpo)).dados).toEqual({ naLista: true });

    expect((await entrar(token, { ...corpo, chave: randomUUID() })).dados).toEqual({
      naLista: true,
    });

    const linhas = await entradas();
    const [pessoa] = await pessoaDoTelefone(corpo.telefone);

    expect(linhas).toHaveLength(1);

    expect(linhas[0]).toMatchObject({
      pessoa_id: pessoa.id,
      servico_id: consulta.id,
      recurso_id: null,
      unidade_id: null,
      data_de: corpo.dataDe,
      data_ate: corpo.dataAte,
      periodo: 'tarde',
      estado: 'aguardando',
      origem: 'link',
      conversa_id: null,
      chave_idempotencia: `link:${linkId}:a1:${corpo.chave}`,
    });

    expect(pessoa.origem_registro).toBe('formulario');
    expect(pessoa.nome).toBe("Robert'); DROP TABLE leads;--");
  });

  it('pessoa existente: o nome não muda e a resposta é igual à da pessoa nova', async () => {
    const { token } = await linkNovo();
    const telefone = novoTelefone();
    const nova = await entrar(token, pedido({ telefone, nome: 'Maria Original' }));
    const existente = await entrar(
      token,
      pedido({ telefone, nome: 'Outro Nome', periodo: 'manha', dataDe: dia(5), dataAte: dia(5) }),
    );

    expect(existente.status).toBe(nova.status);
    expect(existente.texto).toBe(nova.texto);

    const pessoas = await pessoaDoTelefone(telefone);

    expect(pessoas).toHaveLength(1);
    expect(pessoas[0].nome).toBe('Maria Original');
  });

  it('limite por telefone: a terceira entrada ativa pela página é recusada, também em paralelo', async () => {
    const { token } = await linkNovo();
    const telefone = novoTelefone();
    const variacoes = [
      { periodo: 'manha' },
      { periodo: 'tarde' },
      { periodo: 'noite' },
      { periodo: 'qualquer' },
    ];
    const respostas = await Promise.all(
      variacoes.map((extra) => entrar(token, pedido({ telefone, ...extra }))),
    );
    const criadas = respostas.filter((r) => r.status === HTTP_STATUS.CREATED);
    const recusadas = respostas.filter((r) => r.status === HTTP_STATUS.CONFLICT);
    const [pessoa] = await pessoaDoTelefone(telefone);
    const daPessoa = (await entradas()).filter((linha) => linha.pessoa_id === pessoa.id);

    expect(criadas).toHaveLength(2);
    expect(recusadas).toHaveLength(2);
    expect(daPessoa).toHaveLength(2);

    // A recusa é genérica: não diz que o telefone já existe nem quantas entradas tem.
    for (const recusada of recusadas) {
      expect(recusada.corpo.error.message).toBe(
        'Não conseguimos pôr você na lista de espera pela página. Fale com a gente pelo WhatsApp.',
      );
    }
  });

  it('campo-isca preenchido: finge sucesso e não grava pessoa nem entrada', async () => {
    const { token } = await linkNovo();
    const antes = (await entradas()).length;
    const corpo = pedido({ site: 'https://spam.example' });
    const resposta = await entrar(token, corpo);

    expect(resposta.status).toBe(HTTP_STATUS.CREATED);
    expect(resposta.dados).toEqual({ naLista: true });
    expect(await entradas()).toHaveLength(antes);
    expect(await pessoaDoTelefone(corpo.telefone)).toHaveLength(0);
  });

  it('corpos hostis: chave a mais, aceite falso, período inválido e datas ruins são 400', async () => {
    const { token } = await linkNovo();
    const antes = (await entradas()).length;
    const casos = [
      pedido({ tenantId: b.id }),
      pedido({ origem: 'equipe' }),
      pedido({ pessoaId: randomUUID() }),
      pedido({ unidadeId: unidade.id }),
      pedido({ aceite: false }),
      pedido({ aceite: 'true' }),
      pedido({ periodo: 'madrugada' }),
      pedido({ dataDe: '2026-02-30' }),
      pedido({ dataDe: "2026-01-01' OR 1=1" }),
      pedido({ servicoId: 'nao-e-uuid' }),
      pedido({ nome: '<script>alert(1)</script>' }),
      pedido({ telefone: 'abc' }),
      pedido({ chave: 'repetida' }),
      pedido({ site: 'x'.repeat(600) }),
    ];

    for (const corpo of casos) {
      const resposta = await entrar(token, corpo);

      expect(resposta.status, JSON.stringify(corpo)).toBe(HTTP_STATUS.BAD_REQUEST);
    }

    // Datas que só o serviço confere: voltam no campo, sem gravar.
    const invertidas = await entrar(token, pedido({ dataDe: dia(5), dataAte: dia(3) }));

    expect(invertidas.status).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(invertidas.corpo.error.fields.dataAte).toBeTruthy();

    const passado = await entrar(token, pedido({ dataDe: dia(-5), dataAte: dia(-3) }));

    expect(passado.status).toBe(HTTP_STATUS.BAD_REQUEST);

    expect(passado.corpo.error.fields.dataAte).toEqual([
      'Esse período já passou. Escolha outros dias.',
    ]);

    const longo = await entrar(token, pedido({ dataDe: dia(1), dataAte: dia(80) }));

    expect(longo.status).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(await entradas()).toHaveLength(antes);
  });

  it('escopo do link: profissional fixo, unidade do link e nada fora do escopo', async () => {
    const doProfissional = await linkNovo({ escopo: 'profissional', recursoId: ana.id });
    const telefone = novoTelefone();

    // Outro profissional, serviço inativo ou de outro tenant: 409 para escolher de novo.
    for (const extra of [
      { recursoId: bia.id },
      { servicoId: pausado.id },
      { servicoId: servicoDeB.id },
      { recursoId: randomUUID() },
    ]) {
      const resposta = await entrar(doProfissional.token, pedido({ telefone, ...extra }));

      expect(resposta.status, JSON.stringify(extra)).toBe(HTTP_STATUS.CONFLICT);
    }

    expect((await entrar(doProfissional.token, pedido({ telefone }))).status).toBe(
      HTTP_STATUS.CREATED,
    );

    const daUnidade = await linkNovo({ escopo: 'unidade', recursoId: unidade.id });

    // Na unidade, Ana (fora dela) não entra; Carla (dela) entra, com a unidade gravada.
    expect((await entrar(daUnidade.token, pedido({ recursoId: ana.id }))).status).toBe(
      HTTP_STATUS.CONFLICT,
    );

    const outro = novoTelefone();

    expect(
      (await entrar(daUnidade.token, pedido({ telefone: outro, recursoId: carla.id }))).status,
    ).toBe(HTTP_STATUS.CREATED);

    const linhas = await entradas();
    const [pessoaDoProfissional] = await pessoaDoTelefone(telefone);
    const [pessoaDaUnidade] = await pessoaDoTelefone(outro);

    expect(linhas.find((l) => l.pessoa_id === pessoaDoProfissional.id)).toMatchObject({
      recurso_id: ana.id,
      unidade_id: null,
    });

    expect(linhas.find((l) => l.pessoa_id === pessoaDaUnidade.id)).toMatchObject({
      recurso_id: carla.id,
      unidade_id: unidade.id,
    });
  });

  it('link desligado ou revogado: a lista some junto, com o mesmo 404', async () => {
    const { id, token } = await linkNovo();

    await chamar('POST', `${LINKS}/${id}/desligar`);

    const desligado = await entrar(token, pedido());

    expect(desligado.status).toBe(HTTP_STATUS.NOT_FOUND);
    expect(desligado.corpo.error.message).toBe('Este link de agendamento não está disponível');

    await chamar('POST', LINKS, { escopo: 'empresa' });
    await chamar('DELETE', `${LINKS}/${id}`);
    expect((await entrar(token, pedido())).status).toBe(HTTP_STATUS.NOT_FOUND);

    for (const inventado of [randomBytes(32).toString('base64url'), 'abc']) {
      expect((await entrar(inventado, pedido())).status).toBe(HTTP_STATUS.NOT_FOUND);
    }
  });

  it('limite por IP: a sexta tentativa do mesmo IP recebe 429 com Retry-After', async () => {
    const { token } = await linkNovo();
    const ip = novoIp();

    for (let vez = 0; vez < 5; vez += 1) {
      expect((await entrar(token, pedido(), ip)).status).toBe(HTTP_STATUS.CREATED);
    }

    const resposta = await app.inject({
      method: 'POST',
      url: `/public/agendar/${token}/lista-de-espera`,
      payload: pedido(),
      remoteAddress: ip,
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.TOO_MANY_REQUESTS);
    expect(Number(resposta.headers['retry-after'])).toBeGreaterThan(0);
  });

  it('contato bloqueado: mesma resposta e a entrada fica (quem não avisa é o atendimento)', async () => {
    const { token } = await linkNovo();
    const telefone = novoTelefone();
    const primeira = await entrar(token, pedido({ telefone, dataDe: dia(3), dataAte: dia(3) }));
    const [pessoa] = await pessoaDoTelefone(telefone);
    const [canal] = await prisma.$queryRaw`
      SELECT id::text FROM modulo_atendimento.canais WHERE tenant_id = ${a.id}::uuid`;

    await prisma.$executeRaw`
      INSERT INTO modulo_atendimento.contatos_canal
        (tenant_id, canal_id, identificador_externo, lead_id, bloqueado_em)
      VALUES (${a.id}::uuid, ${canal.id}::uuid, ${`55${telefone.replace(/\D/gu, '')}`},
              ${pessoa.id}::uuid, now())`;

    const bloqueado = await entrar(
      token,
      pedido({ telefone, periodo: 'manha', dataDe: dia(3), dataAte: dia(3) }),
    );

    expect(bloqueado.status).toBe(primeira.status);
    expect(bloqueado.texto).toBe(primeira.texto);
    expect((await entradas()).filter((l) => l.pessoa_id === pessoa.id)).toHaveLength(2);
  });

  it('auditoria: quem nunca conversou no WhatsApp entra na lista, mas o aviso não sai', async () => {
    const { token } = await linkNovo({ escopo: 'profissional', recursoId: bia.id });
    const telefone = novoTelefone();

    expect(
      (await entrar(token, pedido({ telefone, dataDe: dia(6), dataAte: dia(6) }))).status,
    ).toBe(HTTP_STATUS.CREATED);

    const [pessoa] = await pessoaDoTelefone(telefone);
    const [inicio] = await getTenantClient(
      a.id,
      (tx) => tx.$queryRaw`
        SELECT ((${dia(6)}::date + time '14:00') AT TIME ZONE ${FUSO}) AS inicio`,
    );
    const { reserva } = await reservarHorario(a.id, {
      recursoId: bia.id,
      servicoId: consulta.id,
      inicio: inicio.inicio,
      pessoaId: randomUUID(),
      origem: 'equipe',
      chaveDeIdempotencia: `teste:${randomUUID()}`,
    });

    await cancelarReserva(a.id, { reservaId: reserva.id, motivo: 'cliente' });

    const { vagaId } = await registrarVagaLiberada(a.id, {
      reservaId: reserva.id,
      recursoId: bia.id,
      servicoId: consulta.id,
      pessoaId: reserva.pessoaId,
      inicio: reserva.inicio,
      fim: reserva.fim,
    });
    const enviados = [];

    await processarVaga(a.id, vagaId, {
      horario: async () => true,
      provedor: {
        enviar: async (envio) => {
          enviados.push(envio);

          return { mensagemId: null, envioEstado: 'pendente' };
        },
      },
    });

    const avisos = await prisma.$queryRaw`
      SELECT estado, motivo FROM modulo_atendimento.lista_de_espera_avisos
      WHERE tenant_id = ${a.id}::uuid AND pessoa_id = ${pessoa.id}::uuid`;

    expect(enviados).toHaveLength(0);
    expect(avisos).toEqual([{ estado: 'nao_enviado', motivo: 'sem_conversa' }]);
  });
});
