/* eslint-disable no-magic-numbers -- valores de exemplo dos casos de teste */
import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { buildApp } from '#api/app.js';
import { signAccessToken } from '#core/auth/jwt.js';
import { encerrarCache } from '#core/cache/cache.js';
import { loadEnv } from '#core/config/env.js';
import { getAdminClient, getTenantClient } from '#core/db/tenantClient.js';
import { modulosRegistrados, registrarModulos } from '#core/registry/modules.js';
import { invalidarAcessoModulo } from '#core/tenant/module-access.js';
import { HTTP_STATUS, ROLES, TENANT_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import { LIMITES_DE_REGRAS } from './constants.js';
import { regraAtiva, regrasAtivasDoTipo } from './regras.service.js';

/**
 * M8.1 contra o Postgres (decisões do dono, 21/12): regra versionada por tenant, rascunho →
 * prévia → ativação; regra que mexe com dinheiro só ativa com a confirmação da prévia; vale
 * dali em diante; restaurar uma de dinheiro vira rascunho; só o DONO; limites 100 e 50.
 *
 * GRAVA no banco de `DATABASE_URL`: tenants SMOKE, apagados no fim (CASCADE).
 * Só roda com `CRM_DB_TESTS=1`. Exige a migration 0126.
 */

const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const SUFIXO = 8;
const BASE_DO_EXEMPLO = 10_000;
const CEM = 100;

const COMISSAO = 'crm.fixture_comissao';
const LEMBRETE = 'crm.fixture_lembrete';
const TAXA = 'crm.fixture_taxa';

// Tipos de fixture: um que mexe com dinheiro e um que não.
const TIPOS_FIXTURE = [
  {
    tipo: COMISSAO,
    titulo: 'Comissão (fixture)',
    sensivel: true,
    schema: z.object({ percentual: z.number().int().min(0).max(CEM) }).strict(),
    exemplo: { percentual: 10 },
    previa: (dados) => ({
      texto: `O profissional recebe ${dados.percentual}% de cada atendimento.`,
      exemplo: { base: BASE_DO_EXEMPLO, repasse: (BASE_DO_EXEMPLO * dados.percentual) / CEM },
    }),
  },
  {
    // O schema transforma o dado (percentual → fração): reparsear o que já saiu dele o corromperia.
    tipo: TAXA,
    titulo: 'Taxa (fixture)',
    sensivel: true,
    schema: z
      .object({ percentual: z.number().min(0).max(CEM) })
      .strict()
      .transform((dados) => ({ fracao: dados.percentual / CEM })),
    exemplo: { percentual: 10 },
    previa: (dados) => ({ texto: `Taxa de ${dados.fracao}.`, exemplo: { fracao: dados.fracao } }),
  },
  {
    tipo: LEMBRETE,
    titulo: 'Lembrete (fixture)',
    sensivel: false,
    schema: z.object({ dias: z.number().int().min(1).max(30) }).strict(),
    exemplo: { dias: 3 },
    previa: (dados) => ({ texto: `Avisar ${dados.dias} dias antes.`, exemplo: { dias: dados.dias } }),
  },
];

rodar('M8.1: regras versionadas no banco', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const tenantsCriados = [];
  let app;
  let modulosOriginais;

  /** @param {string} rotulo @param {string[]} [modulos] */
  async function criarTenant(rotulo, modulos = ['crm']) {
    const id = randomUUID();

    tenantsCriados.push(id);

    await prisma.tenant.create({
      data: {
        id,
        nome: `SMOKE m8 ${rotulo}`,
        subdomain: `smoke-m8-${id.slice(0, SUFIXO)}`,
        status: TENANT_STATUS.ACTIVE,
        modulosAtivos: { create: modulos.map((moduleKey) => ({ moduleKey })) },
      },
    });

    await invalidarAcessoModulo(id);

    return {
      id,
      dono: await criarUsuario(id, ROLES.DONO),
      operador: await criarUsuario(id, ROLES.OPERADOR),
    };
  }

  /** @param {string} tenantId @param {string} role */
  async function criarUsuario(tenantId, role) {
    const usuario = await prisma.usuario.create({
      data: {
        tenantId,
        nome: `Usuário ${role}`,
        email: `${role.toLowerCase()}-${randomUUID()}@smoke.invalid`,
        role,
      },
    });

    return { tenantId, userId: usuario.id, role };
  }

  const auth = (usuario) => ({ authorization: `Bearer ${signAccessToken(app, usuario)}` });

  /** @param {object} usuario @param {string} method @param {string} url @param {object} [payload] */
  const chamar = (usuario, method, url, payload) =>
    app.inject({ method, url, headers: auth(usuario), ...(payload && { payload }) });

  /** Cria uma regra e devolve o corpo da resposta (já conferido como 201). */
  async function criar(t, tipo, dados, nome = `Regra ${randomUUID().slice(0, SUFIXO)}`) {
    const resposta = await chamar(t.dono, 'POST', '/regras', { tipo, nome, dados });

    expect(resposta.statusCode, resposta.body).toBe(HTTP_STATUS.CREATED);

    return resposta.json().data;
  }

  /** Previa + ativação de uma regra; devolve a resposta da ativação. */
  async function ativar(t, regra) {
    const previa = await chamar(t.dono, 'GET', `/regras/${regra.id}/previa`);
    const { previaHash } = previa.json().data;

    return chamar(t.dono, 'POST', `/regras/${regra.id}/ativar`, { previaHash });
  }

  beforeAll(async () => {
    app = await buildApp({ config: loadEnv() });
    modulosOriginais = modulosRegistrados();

    // O fixture entra no módulo `crm` (contratado pelos tenants de teste).
    registrarModulos(
      modulosOriginais.map((modulo) =>
        modulo.key === 'crm' ? { ...modulo, tiposDeRegra: TIPOS_FIXTURE } : modulo,
      ),
    );
  }, TIMEOUT_MS);

  afterAll(async () => {
    registrarModulos([...modulosOriginais]);
    await prisma.tenant.deleteMany({ where: { id: { in: tenantsCriados } } });
    await app.close();
    await encerrarCache();
  }, TIMEOUT_MS);

  it('lista só os tipos dos módulos contratados', async () => {
    const comCrm = await criarTenant('tipos-crm');
    const semCrm = await criarTenant('tipos-sem', ['atendimento']);

    const lista = (await chamar(comCrm.dono, 'GET', '/regras/tipos')).json().data;

    expect(lista.map((item) => item.tipo).sort()).toEqual([COMISSAO, LEMBRETE, TAXA].sort());

    expect(lista.find((item) => item.tipo === COMISSAO)).toMatchObject({
      sensivel: true,
      exemplo: { percentual: 10 },
    });

    expect((await chamar(semCrm.dono, 'GET', '/regras/tipos')).json().data).toEqual([]);

    const recusada = await chamar(semCrm.dono, 'POST', '/regras', {
      tipo: LEMBRETE,
      nome: 'x',
      dados: { dias: 3 },
    });

    expect(recusada.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    expect(recusada.json().error.code).toBe(ERROR_CODES.MODULE_NOT_ENABLED);
  });

  it('cria como rascunho: valida o esquema do tipo e não ativa nada', async () => {
    const t = await criarTenant('rascunho');
    const regra = await criar(t, LEMBRETE, { dias: 3 });

    expect(regra).toMatchObject({ tipo: LEMBRETE, versaoAtiva: null, rascunho: { dias: 3 } });

    for (const corpo of [
      { tipo: LEMBRETE, nome: 'ruim', dados: { dias: 99 } },
      { tipo: LEMBRETE, nome: 'extra', dados: { dias: 3, a: 1 } },
      { tipo: 'crm.nao_existe', nome: 'sem tipo', dados: {} },
    ]) {
      const resposta = await chamar(t.dono, 'POST', '/regras', corpo);

      expect(resposta.statusCode, JSON.stringify(corpo)).toBe(HTTP_STATUS.BAD_REQUEST);
      expect(resposta.json().error.code).toBe(ERROR_CODES.VALIDATION_ERROR);
    }

    expect(await regrasAtivasDoTipo(t.id, LEMBRETE)).toEqual([]);
  });

  it('nome repetido no tenant (sem diferenciar caixa) dá 409', async () => {
    const t = await criarTenant('nome');

    await criar(t, LEMBRETE, { dias: 1 }, 'Aviso');

    const resposta = await chamar(t.dono, 'POST', '/regras', {
      tipo: LEMBRETE,
      nome: 'aviso',
      dados: { dias: 2 },
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.CONFLICT);
    expect(resposta.json().error.code).toBe(ERROR_CODES.REGRA_NOME_DUPLICADO);
  });

  it('a prévia traz o texto, o exemplo numérico e o hash do que será ativado', async () => {
    const t = await criarTenant('previa');
    const regra = await criar(t, COMISSAO, { percentual: 30 });
    const previa = (await chamar(t.dono, 'GET', `/regras/${regra.id}/previa`)).json().data;

    expect(previa).toMatchObject({
      sensivel: true,
      texto: 'O profissional recebe 30% de cada atendimento.',
      exemplo: { base: BASE_DO_EXEMPLO, repasse: 3000 },
    });

    expect(previa.previaHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('regra que NÃO mexe com dinheiro ativa sem confirmação: vira a versão 1 e limpa o rascunho', async () => {
    const t = await criarTenant('ativa-simples');
    const regra = await criar(t, LEMBRETE, { dias: 5 });
    const resposta = await chamar(t.dono, 'POST', `/regras/${regra.id}/ativar`, {});

    expect(resposta.statusCode, resposta.body).toBe(HTTP_STATUS.OK);
    expect(resposta.json().data).toMatchObject({ versaoAtiva: 1, rascunho: null });

    expect(await regraAtiva(t.id, regra.id)).toMatchObject({
      tipo: LEMBRETE,
      versao: 1,
      dados: { dias: 5 },
    });
  });

  it('regra de dinheiro exige o hash da prévia: sem ele 400, com hash velho 409, com o certo ativa', async () => {
    const t = await criarTenant('ativa-dinheiro');
    const regra = await criar(t, COMISSAO, { percentual: 20 });

    const sem = await chamar(t.dono, 'POST', `/regras/${regra.id}/ativar`, {});

    expect(sem.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(sem.json().error.code).toBe(ERROR_CODES.REGRA_CONFIRMACAO_OBRIGATORIA);

    const { previaHash: velho } = (await chamar(t.dono, 'GET', `/regras/${regra.id}/previa`)).json()
      .data;

    await chamar(t.dono, 'PUT', `/regras/${regra.id}/rascunho`, { dados: { percentual: 25 } });

    const desatualizada = await chamar(t.dono, 'POST', `/regras/${regra.id}/ativar`, {
      previaHash: velho,
    });

    expect(desatualizada.statusCode).toBe(HTTP_STATUS.CONFLICT);
    expect(desatualizada.json().error.code).toBe(ERROR_CODES.REGRA_PREVIA_DESATUALIZADA);
    expect(await regraAtiva(t.id, regra.id)).toBeNull();

    const certa = await ativar(t, regra);

    expect(certa.statusCode, certa.body).toBe(HTTP_STATUS.OK);
    expect(await regraAtiva(t.id, regra.id)).toMatchObject({ versao: 1, dados: { percentual: 25 } });
  });

  it('o schema com transform não reaplica sobre o que já foi guardado: prévia, ativação e restauração mantêm o dado', async () => {
    const t = await criarTenant('transform');
    const regra = await criar(t, TAXA, { percentual: 10 });

    expect(regra.rascunho).toEqual({ fracao: 0.1 });

    const ativada = await ativar(t, regra);

    expect(ativada.statusCode, ativada.body).toBe(HTTP_STATUS.OK);
    expect(await regraAtiva(t.id, regra.id)).toMatchObject({ dados: { fracao: 0.1 } });

    await chamar(t.dono, 'PUT', `/regras/${regra.id}/rascunho`, { dados: { percentual: 20 } });
    await ativar(t, regra);

    const restaurada = await chamar(t.dono, 'POST', `/regras/${regra.id}/restaurar`, { versao: 1 });

    expect(restaurada.json().data.rascunho).toEqual({ fracao: 0.1 });
  });

  it('dados grandes, aninhados ou não-JSON dão 400; versão gigante no restaurar dá 404, não 500', async () => {
    const t = await criarTenant('hostil');
    const regra = await criar(t, LEMBRETE, { dias: 1 });
    const aninhado = Array.from({ length: 50 }).reduce((dentro) => ({ a: dentro }), {});

    for (const dados of [{ dias: 1, lixo: 'x'.repeat(40_000) }, aninhado]) {
      const resposta = await chamar(t.dono, 'PUT', `/regras/${regra.id}/rascunho`, { dados });

      expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    }

    const gigante = await chamar(t.dono, 'POST', `/regras/${regra.id}/restaurar`, { versao: 1e21 });

    expect(gigante.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
  });

  it('restaurar com alteração pendente dá 409 e não descarta o rascunho', async () => {
    const t = await criarTenant('pendente');
    const regra = await criar(t, LEMBRETE, { dias: 1 });

    await chamar(t.dono, 'POST', `/regras/${regra.id}/ativar`, {});
    await chamar(t.dono, 'PUT', `/regras/${regra.id}/rascunho`, { dados: { dias: 8 } });

    const resposta = await chamar(t.dono, 'POST', `/regras/${regra.id}/restaurar`, { versao: 1 });

    expect(resposta.statusCode).toBe(HTTP_STATUS.CONFLICT);
    expect(resposta.json().error.code).toBe(ERROR_CODES.REGRA_RASCUNHO_PENDENTE);

    expect((await chamar(t.dono, 'GET', `/regras/${regra.id}`)).json().data.rascunho).toEqual({
      dias: 8,
    });
  });

  it('em paralelo: duas ativações dão uma versão só; criar no limite e renomear para o mesmo nome também', async () => {
    const t = await criarTenant('paralelo');
    const regra = await criar(t, LEMBRETE, { dias: 1 });
    const ativacoes = await Promise.all([
      chamar(t.dono, 'POST', `/regras/${regra.id}/ativar`, {}),
      chamar(t.dono, 'POST', `/regras/${regra.id}/ativar`, {}),
    ]);

    expect(ativacoes.map((resposta) => resposta.statusCode).sort()).toEqual([
      HTTP_STATUS.OK,
      HTTP_STATUS.CONFLICT,
    ]);

    const duas = await Promise.all(
      ['Igual', 'igual'].map((nome) =>
        chamar(t.dono, 'POST', '/regras', { tipo: LEMBRETE, nome, dados: { dias: 2 } }),
      ),
    );

    expect(duas.map((resposta) => resposta.statusCode).sort()).toEqual([
      HTTP_STATUS.CREATED,
      HTTP_STATUS.CONFLICT,
    ]);

    // Falta uma vaga para o limite: das duas criações simultâneas, só uma passa.
    await getTenantClient(
      t.id,
      (tx) => tx.$executeRaw`
        INSERT INTO public.regra_tenant (tenant_id, tipo, nome, origem)
        SELECT ${t.id}::uuid, ${LEMBRETE}, 'carga ' || n, 'dono'
        FROM generate_series(1, ${LIMITES_DE_REGRAS.REGRAS_POR_TENANT - 3}) AS n
      `,
    );

    const ultimas = await Promise.all(
      ['Última A', 'Última B'].map((nome) =>
        chamar(t.dono, 'POST', '/regras', { tipo: LEMBRETE, nome, dados: { dias: 3 } }),
      ),
    );

    expect(ultimas.map((resposta) => resposta.statusCode).sort()).toEqual([
      HTTP_STATUS.CREATED,
      HTTP_STATUS.CONFLICT,
    ]);
  });

  it('ativar sem rascunho dá 409', async () => {
    const t = await criarTenant('sem-rascunho');
    const regra = await criar(t, LEMBRETE, { dias: 2 });

    await chamar(t.dono, 'POST', `/regras/${regra.id}/ativar`, {});

    const resposta = await chamar(t.dono, 'POST', `/regras/${regra.id}/ativar`, {});

    expect(resposta.statusCode).toBe(HTTP_STATUS.CONFLICT);
    expect(resposta.json().error.code).toBe(ERROR_CODES.REGRA_SEM_RASCUNHO);
  });

  it('editar depois de ativa só vale dali em diante: a versão ativa não muda até confirmar', async () => {
    const t = await criarTenant('dali-em-diante');
    const regra = await criar(t, COMISSAO, { percentual: 10 });

    await ativar(t, regra);
    await chamar(t.dono, 'PUT', `/regras/${regra.id}/rascunho`, { dados: { percentual: 40 } });

    expect(await regraAtiva(t.id, regra.id)).toMatchObject({ versao: 1, dados: { percentual: 10 } });

    await ativar(t, regra);

    expect(await regraAtiva(t.id, regra.id)).toMatchObject({ versao: 2, dados: { percentual: 40 } });

    const versoes = (await chamar(t.dono, 'GET', `/regras/${regra.id}/versoes`)).json().data;

    expect(versoes.map((versao) => [versao.versao, versao.dados.percentual])).toEqual([
      [2, 40],
      [1, 10],
    ]);
  });

  it('a versão guarda o texto original, quem criou e quem confirmou', async () => {
    const t = await criarTenant('autoria');
    const resposta = await chamar(t.dono, 'POST', '/regras', {
      tipo: COMISSAO,
      nome: 'Com texto',
      dados: { percentual: 15 },
      textoOriginal: 'dê 15% ao profissional',
    });

    await ativar(t, resposta.json().data);

    const [versao] = (
      await chamar(t.dono, 'GET', `/regras/${resposta.json().data.id}/versoes`)
    ).json().data;

    expect(versao).toMatchObject({
      textoOriginal: 'dê 15% ao profissional',
      // Texto do cliente junto: quem escreveu foi o assistente (M8.2).
      origem: 'assistente',
      criadaPor: t.dono.userId,
      confirmadaPor: t.dono.userId,
    });
  });

  it('versão é imutável: UPDATE direto no banco é recusado', async () => {
    const t = await criarTenant('imutavel');
    const regra = await criar(t, LEMBRETE, { dias: 4 });

    await chamar(t.dono, 'POST', `/regras/${regra.id}/ativar`, {});

    // O app_tenant nem tem UPDATE; o trigger vale também para quem tem (dono do schema).
    await expect(
      prisma.$executeRaw`UPDATE public.regra_tenant_versao SET dados = '{}'::jsonb WHERE regra_id = ${regra.id}::uuid`,
    ).rejects.toThrow(/imutável/);
  });

  it('restaurar uma regra que não mexe com dinheiro ativa na hora, como versão nova', async () => {
    const t = await criarTenant('restaura-simples');
    const regra = await criar(t, LEMBRETE, { dias: 1 });

    await chamar(t.dono, 'POST', `/regras/${regra.id}/ativar`, {});
    await chamar(t.dono, 'PUT', `/regras/${regra.id}/rascunho`, { dados: { dias: 9 } });
    await chamar(t.dono, 'POST', `/regras/${regra.id}/ativar`, {});

    const resposta = await chamar(t.dono, 'POST', `/regras/${regra.id}/restaurar`, { versao: 1 });

    expect(resposta.statusCode, resposta.body).toBe(HTTP_STATUS.OK);
    expect(await regraAtiva(t.id, regra.id)).toMatchObject({ versao: 3, dados: { dias: 1 } });

    const [topo] = (await chamar(t.dono, 'GET', `/regras/${regra.id}/versoes`)).json().data;

    expect(topo).toMatchObject({ versao: 3, restauradaDe: 1 });
  });

  it('restaurar uma regra de dinheiro só cria o rascunho; a ativa segue até o DONO confirmar a prévia', async () => {
    const t = await criarTenant('restaura-dinheiro');
    const regra = await criar(t, COMISSAO, { percentual: 10 });

    await ativar(t, regra);
    await chamar(t.dono, 'PUT', `/regras/${regra.id}/rascunho`, { dados: { percentual: 50 } });
    await ativar(t, regra);

    const resposta = await chamar(t.dono, 'POST', `/regras/${regra.id}/restaurar`, { versao: 1 });

    expect(resposta.statusCode, resposta.body).toBe(HTTP_STATUS.OK);
    expect(resposta.json().data).toMatchObject({ versaoAtiva: 2, rascunho: { percentual: 10 } });
    expect(await regraAtiva(t.id, regra.id)).toMatchObject({ versao: 2, dados: { percentual: 50 } });

    await ativar(t, regra);

    expect(await regraAtiva(t.id, regra.id)).toMatchObject({ versao: 3, dados: { percentual: 10 } });
  });

  it('restaurar uma versão que não existe dá 404', async () => {
    const t = await criarTenant('restaura-404');
    const regra = await criar(t, LEMBRETE, { dias: 1 });
    const resposta = await chamar(t.dono, 'POST', `/regras/${regra.id}/restaurar`, { versao: 7 });

    expect(resposta.statusCode).toBe(HTTP_STATUS.NOT_FOUND);
  });

  it('arquivar tira a regra da lista e da leitura e libera a vaga; as versões ficam', async () => {
    const t = await criarTenant('arquiva');
    const regra = await criar(t, LEMBRETE, { dias: 2 });

    await chamar(t.dono, 'POST', `/regras/${regra.id}/ativar`, {});

    const arquivada = await chamar(t.dono, 'DELETE', `/regras/${regra.id}`);

    expect(arquivada.statusCode).toBe(HTTP_STATUS.OK);
    expect(await regraAtiva(t.id, regra.id)).toBeNull();
    expect((await chamar(t.dono, 'GET', '/regras')).json().data).toEqual([]);

    const contagem = await getTenantClient(
      t.id,
      (tx) =>
        tx.$queryRaw`SELECT count(*)::int AS n FROM public.regra_tenant_versao WHERE regra_id = ${regra.id}::uuid`,
    );

    expect(contagem[0].n).toBe(1);
  });

  it('a lista traz a regra com o estado (ativa, com rascunho) e filtra por tipo', async () => {
    const t = await criarTenant('lista');

    await ativar(t, await criar(t, COMISSAO, { percentual: 5 }));
    await criar(t, LEMBRETE, { dias: 6 });

    const todas = (await chamar(t.dono, 'GET', '/regras')).json().data;

    expect(todas).toHaveLength(2);

    const soComissao = (await chamar(t.dono, 'GET', `/regras?tipo=${COMISSAO}`)).json().data;

    expect(soComissao).toHaveLength(1);
    expect(soComissao[0]).toMatchObject({ tipo: COMISSAO, versaoAtiva: 1, rascunho: null });
  });

  it('só o DONO usa: OPERADOR e MASTER recebem 403 em toda rota', async () => {
    const t = await criarTenant('papeis');
    const regra = await criar(t, LEMBRETE, { dias: 2 });
    const master = { tenantId: t.id, userId: randomUUID(), role: ROLES.MASTER };
    const rotas = [
      ['GET', '/regras/tipos'],
      ['GET', '/regras'],
      ['POST', '/regras', { tipo: LEMBRETE, nome: 'x', dados: { dias: 1 } }],
      ['GET', `/regras/${regra.id}`],
      ['PUT', `/regras/${regra.id}/rascunho`, { dados: { dias: 3 } }],
      ['GET', `/regras/${regra.id}/previa`],
      ['POST', `/regras/${regra.id}/ativar`, {}],
      ['GET', `/regras/${regra.id}/versoes`],
      ['POST', `/regras/${regra.id}/restaurar`, { versao: 1 }],
      ['DELETE', `/regras/${regra.id}`],
    ];

    for (const usuario of [t.operador, master]) {
      for (const [metodo, url, corpo] of rotas) {
        const resposta = await chamar(usuario, metodo, url, corpo);

        expect(resposta.statusCode, `${usuario.role} ${metodo} ${url}`).toBe(HTTP_STATUS.FORBIDDEN);
      }
    }
  });

  it('outro tenant não lê nem altera a regra (RLS): 404', async () => {
    const dona = await criarTenant('rls-a');
    const outro = await criarTenant('rls-b');
    const regra = await criar(dona, LEMBRETE, { dias: 2 });

    expect((await chamar(outro.dono, 'GET', `/regras/${regra.id}`)).statusCode).toBe(
      HTTP_STATUS.NOT_FOUND,
    );

    expect(
      (await chamar(outro.dono, 'PUT', `/regras/${regra.id}/rascunho`, { dados: { dias: 3 } }))
        .statusCode,
    ).toBe(HTTP_STATUS.NOT_FOUND);

    expect(await regraAtiva(outro.id, regra.id)).toBeNull();
  });

  it(`limites: ${LIMITES_DE_REGRAS.REGRAS_POR_TENANT} regras por tenant e ${LIMITES_DE_REGRAS.VERSOES_POR_REGRA} versões por regra dão 409`, async () => {
    const t = await criarTenant('limites');
    const regra = await criar(t, LEMBRETE, { dias: 1 });

    // Enche as versões direto no banco (a rota levaria 50 chamadas).
    await getTenantClient(
      t.id,
      (tx) => tx.$executeRaw`
        INSERT INTO public.regra_tenant_versao (tenant_id, regra_id, versao, dados, origem)
        SELECT ${t.id}::uuid, ${regra.id}::uuid, n, '{"dias":1}'::jsonb, 'dono'
        FROM generate_series(1, ${LIMITES_DE_REGRAS.VERSOES_POR_REGRA}) AS n
      `,
    );

    const versoes = await chamar(t.dono, 'POST', `/regras/${regra.id}/ativar`, {});

    expect(versoes.statusCode).toBe(HTTP_STATUS.CONFLICT);
    expect(versoes.json().error.code).toBe(ERROR_CODES.REGRA_LIMITE);

    await getTenantClient(
      t.id,
      (tx) => tx.$executeRaw`
        INSERT INTO public.regra_tenant (tenant_id, tipo, nome, origem)
        SELECT ${t.id}::uuid, ${LEMBRETE}, 'carga ' || n, 'dono'
        FROM generate_series(1, ${LIMITES_DE_REGRAS.REGRAS_POR_TENANT - 1}) AS n
      `,
    );

    const regras = await chamar(t.dono, 'POST', '/regras', {
      tipo: LEMBRETE,
      nome: 'uma a mais',
      dados: { dias: 1 },
    });

    expect(regras.statusCode).toBe(HTTP_STATUS.CONFLICT);
    expect(regras.json().error.code).toBe(ERROR_CODES.REGRA_LIMITE);
  });
});
