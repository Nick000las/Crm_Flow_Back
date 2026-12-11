import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { buildApp } from '#api/app.js';
import { signAccessToken } from '#core/auth/jwt.js';
import { encerrarCache } from '#core/cache/cache.js';
import { loadEnv } from '#core/config/env.js';
import { getAdminClient } from '#core/db/tenantClient.js';
import { aceitarDocumentoLegal, listarAceitesDoTenant } from '#core/legal/aceites-legais.js';
import {
  buscarDocumentoLegal,
  listarDocumentosAgendados,
  listarDocumentosLegais,
  publicarDocumentoLegal,
} from '#core/legal/documentos-legais.js';
import { pendenciasLegais } from '#core/legal/portao-legal.js';
import { TenantManagement } from '#core/tenant/management.js';
import { DOCUMENTO_LEGAL, HTTP_STATUS, ROLES, TENANT_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

// O setup dos testes abre o portão para os outros testes; aqui ele é o real.
vi.unmock('#core/legal/portao-legal.js');

/**
 * M2 da sprint de negócio contra o Postgres (decisões do dono em 11/12):
 * versões imutáveis publicadas pelo MASTER, com vigência escolhida; o DONO
 * aceita os contratos pelo tenant e cada usuário aceita a privacidade; o
 * OPERADOR espera o DONO; aceite idempotente com IP e user-agent, que
 * sobrevive à exclusão do tenant; bloqueio total nas rotas até aceitar.
 *
 * GRAVA no banco de `DATABASE_URL`: tenants SMOKE e documentos de teste. Os
 * documentos ficam vigentes para todo tenant desse banco enquanto o teste
 * roda e são apagados no fim (com o trigger append-only desligado na
 * transação da limpeza). Só roda com `CRM_DB_TESTS=1`. Exige a migration 0107.
 */

const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const TAMANHO_SUFIXO = 8;
const UMA_HORA_MS = 3_600_000;
const UM_DIA_MS = 86_400_000;
const IP = '203.0.113.7';
const USER_AGENT = 'Mozilla/5.0 (teste M2)';
const PUBLICACOES_SIMULTANEAS = 3;

rodar('M2: documentos legais e aceites no banco', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const tenantsCriados = [];
  const documentosCriados = [];
  let master;
  let app;

  /** @param {string} rotulo */
  async function criarTenant(rotulo) {
    const id = randomUUID();

    tenantsCriados.push(id);

    await prisma.tenant.create({
      data: {
        id,
        nome: `SMOKE m2 ${rotulo}`,
        subdomain: `smoke-m2-${id.slice(0, TAMANHO_SUFIXO)}`,
        status: TENANT_STATUS.ACTIVE,
      },
    });

    return id;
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

    return { tenantId, userId: usuario.id, role, email: usuario.email };
  }

  /** Um tenant com dois DONOs e um OPERADOR. */
  async function criarEquipe(rotulo) {
    const tenantId = await criarTenant(rotulo);

    return {
      tenantId,
      dono: await criarUsuario(tenantId, ROLES.DONO),
      outroDono: await criarUsuario(tenantId, ROLES.DONO),
      operador: await criarUsuario(tenantId, ROLES.OPERADOR),
    };
  }

  /** @param {{ tipo: string, vigenteDesde?: Date }} documento */
  async function publicar({ tipo, vigenteDesde }) {
    const publicado = await publicarDocumentoLegal({
      tipo,
      conteudo: `# ${tipo} de teste ${randomUUID()}`,
      vigenteDesde,
      autorId: master.id,
    });

    documentosCriados.push(publicado.id);

    return publicado;
  }

  /** @param {{ tenantId: string, userId: string, role: string }} usuario @param {string} documentoId */
  const aceitar = (usuario, documentoId) =>
    aceitarDocumentoLegal({
      tenantId: usuario.tenantId,
      userId: usuario.userId,
      role: usuario.role,
      documentoId,
      ip: IP,
      userAgent: USER_AGENT,
    });

  /** Ids dos documentos pendentes para o usuário. */
  async function pendentesDe(usuario) {
    const { pendentes } = await pendenciasLegais(usuario);

    return pendentes.map((pendente) => pendente.documentoId);
  }

  beforeAll(async () => {
    const plataforma = await criarTenant('plataforma');

    master = await prisma.usuario.create({
      data: {
        tenantId: plataforma,
        nome: 'Master de teste',
        email: `master-${randomUUID()}@smoke.invalid`,
        role: ROLES.MASTER,
      },
    });

    app = await buildApp({
      config: loadEnv({
        ...process.env,
        NODE_ENV: 'test',
        CORS_ORIGIN: 'http://localhost:5173',
        JWT_SECRET: 'access-secret-with-at-least-32-characters',
        JWT_REFRESH_SECRET: 'refresh-secret-with-at-least-32-characters',
      }),
      logger: false,
    });
  });

  afterAll(async () => {
    await app?.close();

    // Documentos e aceites são append-only de propósito; só a limpeza do
    // teste desliga o trigger, na mesma transação.
    await prisma.$transaction([
      prisma.$executeRawUnsafe(
        'ALTER TABLE public.aceites_legais DISABLE TRIGGER trg_aceites_legais_append_only',
      ),
      prisma.$executeRaw`DELETE FROM public.aceites_legais WHERE documento_id = ANY(${documentosCriados}::uuid[])`,
      prisma.$executeRawUnsafe(
        'ALTER TABLE public.aceites_legais ENABLE TRIGGER trg_aceites_legais_append_only',
      ),
      prisma.$executeRawUnsafe(
        'ALTER TABLE public.documentos_legais DISABLE TRIGGER trg_documentos_legais_append_only',
      ),
      prisma.$executeRaw`DELETE FROM public.documentos_legais WHERE id = ANY(${documentosCriados}::uuid[])`,
      prisma.$executeRawUnsafe(
        'ALTER TABLE public.documentos_legais ENABLE TRIGGER trg_documentos_legais_append_only',
      ),
    ]);

    await prisma.tenant.deleteMany({ where: { id: { in: tenantsCriados } } });
    await encerrarCache();
  });

  describe('publicação', () => {
    it('cada tipo numera as próprias versões, com o hash do texto e o autor', async () => {
      const anterior = await publicar({ tipo: DOCUMENTO_LEGAL.TERMOS_IA });
      const atual = await publicar({ tipo: DOCUMENTO_LEGAL.TERMOS_IA });

      expect(atual.versao).toBe(anterior.versao + 1);

      expect(atual).toMatchObject({
        tipo: DOCUMENTO_LEGAL.TERMOS_IA,
        publicadoPorEmail: master.email,
      });

      expect(atual.conteudoSha256).toMatch(/^[0-9a-f]{64}$/);

      const lido = await buscarDocumentoLegal(atual.id);

      expect(lido.conteudo).toMatch(/^# termos_ia de teste /);

      const lista = await listarDocumentosLegais();
      const daLista = lista.find((documento) => documento.id === atual.id);

      expect(daLista).toMatchObject({ vigente: true });
      expect(daLista).not.toHaveProperty('conteudo');
      expect(lista.find((documento) => documento.id === anterior.id).vigente).toBe(false);
    });

    it('publicações simultâneas do mesmo tipo recebem versões seguidas, sem repetir', async () => {
      const publicados = await Promise.all(
        Array.from({ length: PUBLICACOES_SIMULTANEAS }, () =>
          publicar({ tipo: DOCUMENTO_LEGAL.TERMOS_IA }),
        ),
      );
      const versoes = publicados.map((documento) => documento.versao).sort((a, b) => a - b);

      expect(new Set(versoes).size).toBe(PUBLICACOES_SIMULTANEAS);
      expect(versoes.at(-1) - versoes[0]).toBe(PUBLICACOES_SIMULTANEAS - 1);
    });

    it('documento publicado não muda nem some (append-only)', async () => {
      const documento = await publicar({ tipo: DOCUMENTO_LEGAL.TERMOS_IA });

      await expect(
        prisma.$executeRaw`UPDATE public.documentos_legais SET conteudo = 'x' WHERE id = ${documento.id}::uuid`,
      ).rejects.toThrow(/append-only/);

      await expect(
        prisma.$executeRaw`DELETE FROM public.documentos_legais WHERE id = ${documento.id}::uuid`,
      ).rejects.toThrow(/append-only/);
    });

    it('documento inexistente → 404', async () => {
      await expect(buscarDocumentoLegal(randomUUID())).rejects.toMatchObject({
        statusCode: HTTP_STATUS.NOT_FOUND,
      });
    });
  });

  describe('quem aceita o quê', () => {
    it('privacidade: cada usuário aceita a sua', async () => {
      const equipe = await criarEquipe('privacidade');
      const privacidade = await publicar({ tipo: DOCUMENTO_LEGAL.PRIVACIDADE });

      expect(await pendentesDe(equipe.dono)).toContain(privacidade.id);
      expect(await pendentesDe(equipe.operador)).toContain(privacidade.id);

      const { criado } = await aceitar(equipe.operador, privacidade.id);

      expect(criado).toBe(true);
      expect(await pendentesDe(equipe.operador)).not.toContain(privacidade.id);
      expect(await pendentesDe(equipe.dono)).toContain(privacidade.id);
    });

    it('contrato: o OPERADOR espera, não aceita, e um DONO aceita pelo tenant', async () => {
      const equipe = await criarEquipe('contrato');
      const termos = await publicar({ tipo: DOCUMENTO_LEGAL.TERMOS_USO });

      const doOperador = await pendenciasLegais(equipe.operador);

      expect(doOperador.aguardandoDono).toBe(true);

      expect(doOperador.pendentes.find((p) => p.documentoId === termos.id)).toMatchObject({
        quemAceita: 'dono',
        podeAceitar: false,
      });

      await expect(aceitar(equipe.operador, termos.id)).rejects.toMatchObject({
        statusCode: HTTP_STATUS.FORBIDDEN,
      });

      await aceitar(equipe.dono, termos.id);

      expect(await pendentesDe(equipe.outroDono)).not.toContain(termos.id);
      expect(await pendentesDe(equipe.operador)).not.toContain(termos.id);
    });

    it('o aceite de um tenant não vale para outro', async () => {
      const primeira = await criarEquipe('isolamento-a');
      const segunda = await criarEquipe('isolamento-b');
      const dpa = await publicar({ tipo: DOCUMENTO_LEGAL.DPA });

      await aceitar(primeira.dono, dpa.id);

      expect(await pendentesDe(primeira.dono)).not.toContain(dpa.id);
      expect(await pendentesDe(segunda.dono)).toContain(dpa.id);
    });

    it('versão nova pede aceite de novo', async () => {
      const equipe = await criarEquipe('nova-versao');
      const v1 = await publicar({ tipo: DOCUMENTO_LEGAL.TERMOS_USO });

      await aceitar(equipe.dono, v1.id);

      const v2 = await publicar({ tipo: DOCUMENTO_LEGAL.TERMOS_USO });
      const pendentes = await pendentesDe(equipe.dono);

      expect(pendentes).toContain(v2.id);
      expect(pendentes).not.toContain(v1.id);

      // A versão antiga não é mais aceitável.
      await expect(aceitar(equipe.outroDono, v1.id)).rejects.toMatchObject({
        statusCode: HTTP_STATUS.CONFLICT,
        code: ERROR_CODES.RESOURCE_CONFLICT,
      });
    });

    it('MASTER não tem o que aceitar', async () => {
      const termos = await publicar({ tipo: DOCUMENTO_LEGAL.TERMOS_USO });
      const contexto = { tenantId: null, userId: master.id, role: ROLES.MASTER };

      expect(await pendenciasLegais(contexto)).toEqual({ pendentes: [], aguardandoDono: false });

      await expect(
        aceitarDocumentoLegal({ ...contexto, documentoId: termos.id }),
      ).rejects.toMatchObject({ statusCode: HTTP_STATUS.FORBIDDEN });
    });

    it('documento inexistente → 404', async () => {
      const equipe = await criarEquipe('inexistente');

      await expect(aceitar(equipe.dono, randomUUID())).rejects.toMatchObject({
        statusCode: HTTP_STATUS.NOT_FOUND,
      });
    });
  });

  describe('vigência escolhida na publicação', () => {
    it('versão futura não pede aceite antes da data, aparece como agendada e não é aceitável ainda', async () => {
      const equipe = await criarEquipe('agendada');
      const vigente = await publicar({ tipo: DOCUMENTO_LEGAL.TERMOS_USO });
      const futura = await publicar({
        tipo: DOCUMENTO_LEGAL.TERMOS_USO,
        vigenteDesde: new Date(Date.now() + UM_DIA_MS),
      });

      const pendentes = await pendentesDe(equipe.dono);

      expect(pendentes).toContain(vigente.id);
      expect(pendentes).not.toContain(futura.id);

      expect((await listarDocumentosAgendados()).map((d) => d.documentoId)).toContain(futura.id);

      await expect(aceitar(equipe.dono, futura.id)).rejects.toMatchObject({
        statusCode: HTTP_STATUS.CONFLICT,
      });
    });

    it('vigência anterior à da última versão do tipo → 409', async () => {
      // A última versão de termos_uso, do teste anterior, vale daqui a um dia.
      await expect(
        publicarDocumentoLegal({
          tipo: DOCUMENTO_LEGAL.TERMOS_USO,
          conteudo: '# Termos fora de ordem',
          vigenteDesde: new Date(Date.now() + UMA_HORA_MS),
          autorId: master.id,
        }),
      ).rejects.toMatchObject({
        statusCode: HTTP_STATUS.CONFLICT,
        code: ERROR_CODES.RESOURCE_CONFLICT,
      });
    });
  });

  describe('registro do aceite', () => {
    it('grava IP, user-agent, papel e as cópias do nome e do e-mail; repetir não duplica', async () => {
      const equipe = await criarEquipe('registro');
      const privacidade = await publicar({ tipo: DOCUMENTO_LEGAL.PRIVACIDADE });

      const resultados = await Promise.all([
        aceitar(equipe.dono, privacidade.id),
        aceitar(equipe.dono, privacidade.id),
      ]);

      expect(resultados.filter((resultado) => resultado.criado)).toHaveLength(1);

      const segunda = await aceitar(equipe.dono, privacidade.id);

      expect(segunda.criado).toBe(false);
      expect(segunda.aceite).toMatchObject({ documentoId: privacidade.id, tipo: 'privacidade' });

      const aceites = (await listarAceitesDoTenant(equipe.tenantId)).filter(
        (aceite) => aceite.documentoId === privacidade.id,
      );

      expect(aceites).toHaveLength(1);

      expect(aceites[0]).toMatchObject({
        tipo: DOCUMENTO_LEGAL.PRIVACIDADE,
        versao: privacidade.versao,
        tenantNome: 'SMOKE m2 registro',
        usuarioId: equipe.dono.userId,
        usuarioEmail: equipe.dono.email,
        papel: ROLES.DONO,
        ip: IP,
        userAgent: USER_AGENT,
      });

      expect(aceites[0].aceitoEm).toBeInstanceOf(Date);
    });

    it('aceite sem IP nem user-agent grava os dois nulos', async () => {
      const equipe = await criarEquipe('sem-ip');
      const privacidade = await publicar({ tipo: DOCUMENTO_LEGAL.PRIVACIDADE });

      const { criado } = await aceitarDocumentoLegal({
        tenantId: equipe.tenantId,
        userId: equipe.dono.userId,
        role: ROLES.DONO,
        documentoId: privacidade.id,
      });

      expect(criado).toBe(true);

      const [aceite] = await listarAceitesDoTenant(equipe.tenantId);

      expect(aceite).toMatchObject({ ip: null, userAgent: null });
    });

    it('o aceite sobrevive à exclusão do tenant e é append-only', async () => {
      const equipe = await criarEquipe('exclusao');
      const dpa = await publicar({ tipo: DOCUMENTO_LEGAL.DPA });

      await aceitar(equipe.dono, dpa.id);
      await TenantManagement.deleteTenant(equipe.tenantId);

      const aceites = await listarAceitesDoTenant(equipe.tenantId);

      expect(aceites).toHaveLength(1);
      expect(aceites[0]).toMatchObject({ tenantNome: 'SMOKE m2 exclusao', documentoId: dpa.id });

      await expect(
        prisma.$executeRaw`DELETE FROM public.aceites_legais WHERE alvo_tenant_id = ${equipe.tenantId}::uuid`,
      ).rejects.toThrow(/append-only/);
    });

    it('o papel do tenant não tem acesso às duas tabelas', async () => {
      const [{ documentos, aceites }] = await prisma.$queryRaw`
        SELECT
          has_table_privilege('app_tenant', 'public.documentos_legais', 'SELECT, INSERT, UPDATE, DELETE') AS documentos,
          has_table_privilege('app_tenant', 'public.aceites_legais', 'SELECT, INSERT, UPDATE, DELETE') AS aceites
      `;

      expect({ documentos, aceites }).toEqual({ documentos: false, aceites: false });
    });
  });

  describe('bloqueio total pela API', () => {
    it('com aceite pendente: 403 nas rotas, /auth/me e o aceite livres; depois de aceitar, libera', async () => {
      const equipe = await criarEquipe('http');
      // Publicada antes da primeira leitura das pendências: uma versão nova
      // só aparece para quem já tem as pendências em cache depois de 30 s.
      const privacidade = await publicar({ tipo: DOCUMENTO_LEGAL.PRIVACIDADE });

      // Os contratos vigentes ficam aceitos pelo tenant; sobra só a privacidade.
      const contratos = (await pendenciasLegais(equipe.dono)).pendentes.filter(
        (pendente) => pendente.quemAceita === 'dono',
      );

      for (const contrato of contratos) {
        await aceitar(equipe.dono, contrato.documentoId);
      }

      const token = signAccessToken(app, equipe.dono);
      const headers = { authorization: `Bearer ${token}`, 'user-agent': USER_AGENT };

      const bloqueada = await app.inject({ method: 'GET', url: '/conta/pagamentos', headers });

      expect(bloqueada.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
      expect(bloqueada.json().error.code).toBe(ERROR_CODES.ACEITE_LEGAL_PENDENTE);

      const me = await app.inject({ method: 'GET', url: '/auth/me', headers });

      expect(me.statusCode).toBe(HTTP_STATUS.OK);

      expect(me.json().data.user.legal.pendentes.map((p) => p.documentoId)).toEqual([
        privacidade.id,
      ]);

      const aceite = await app.inject({
        method: 'POST',
        url: '/legal/aceites',
        headers,
        remoteAddress: IP,
        payload: { documentoId: privacidade.id },
      });

      expect(aceite.statusCode).toBe(HTTP_STATUS.CREATED);

      const liberada = await app.inject({ method: 'GET', url: '/conta/pagamentos', headers });

      expect(liberada.statusCode).toBe(HTTP_STATUS.OK);
    });

    it('o MASTER segue no painel com documentos pendentes no mundo', async () => {
      await publicar({ tipo: DOCUMENTO_LEGAL.PRIVACIDADE });

      const token = signAccessToken(app, { tenantId: null, userId: master.id, role: ROLES.MASTER });
      const resposta = await app.inject({
        method: 'GET',
        url: '/admin/documentos-legais',
        headers: { authorization: `Bearer ${token}` },
      });

      expect(resposta.statusCode).toBe(HTTP_STATUS.OK);
    });
  });
});
