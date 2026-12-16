import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { getAdminClient } from '#core/db/tenantClient.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';

import { listarAvaliacoes, registrarAvaliacao } from './services/avaliacoes.service.js';
import {
  definirNumeroDeTeste,
  listarRespostasDoWhatsappDeTeste,
  obterNumeroDeTeste,
  removerNumeroDeTeste,
} from './services/whatsapp-de-teste.service.js';
import { ehWhatsappDeTeste } from './whatsapp-de-teste.publico.js';

/**
 * S2-A17 (testar no próprio WhatsApp) contra o Postgres (migration 0185): o número de teste por
 * empresa, a variante sem o 9º dígito, as respostas do bot na conversa dele, o 👍/👎 com origem
 * `whatsapp` e o isolamento entre empresas. Grava tenants SMOKE e os apaga no fim: só roda com
 * `CRM_DB_TESTS=1`.
 */

vi.mock('#core/tenant/feature-flags.js', () => ({ featureAtiva: async () => true }));

const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const TAMANHO_SUFIXO = 8;
const NUMERO = '5511987654321';
const SEM_NONO = '551187654321';
const OUTRO = '5511988887777';

rodar('WhatsApp de teste (S2-A17) no banco (CRM_DB_TESTS=1)', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const donaA = randomUUID();
  const donoB = randomUUID();
  let canalA;
  let conversaTeste;
  let conversaCliente;

  const gravarSaida = async (conversaId, texto, tipoEnvio = 'ia') =>
    (
      await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.mensagens
          (tenant_id, conversa_id, canal_id, direcao, tipo, conteudo, tipo_envio)
        VALUES (${tenantA}::uuid, ${conversaId}::uuid, ${canalA}::uuid, 'saida', 'texto', ${texto}, ${tipoEnvio})
        RETURNING id::text
      `
    )[0].id;

  const criarConversa = async (identificador) => {
    const contato = (
      await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.contatos_canal (tenant_id, canal_id, identificador_externo)
        VALUES (${tenantA}::uuid, ${canalA}::uuid, ${identificador})
        RETURNING id::text
      `
    )[0].id;

    return (
      await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.conversas (tenant_id, canal_id, contato_id, janela_24h_expira_em)
        VALUES (${tenantA}::uuid, ${canalA}::uuid, ${contato}::uuid, now() + interval '24 hours')
        RETURNING id::text
      `
    )[0].id;
  };

  const limpar = async () => {
    for (const tabela of [
      'bot_avaliacoes_de_resposta',
      'bot_whatsapp_de_teste',
      'mensagens',
      'conversas',
      'contatos_canal',
    ]) {
      await prisma.$executeRawUnsafe(
        `DELETE FROM modulo_atendimento.${tabela} WHERE tenant_id IN ($1::uuid, $2::uuid)`,
        tenantA,
        tenantB,
      );
    }
  };

  beforeAll(async () => {
    for (const [tenantId, nome] of [
      [tenantA, 'SMOKE wa teste A'],
      [tenantB, 'SMOKE wa teste B'],
    ]) {
      await prisma.tenant.create({
        data: { id: tenantId, nome, subdomain: `smoke-wat-${tenantId.slice(0, TAMANHO_SUFIXO)}` },
      });
    }

    await prisma.tenantModule.createMany({
      data: [
        { tenantId: tenantA, moduleKey: 'atendimento' },
        { tenantId: tenantB, moduleKey: 'atendimento' },
      ],
    });

    await prisma.usuario.createMany({
      data: [
        [donaA, tenantA, 'Dona A'],
        [donoB, tenantB, 'Dono B'],
      ].map(([id, tenantId, nome]) => ({
        id,
        tenantId,
        nome,
        email: `${id}@smoke.test`,
        senhaHash: 't',
        role: ROLES.DONO,
      })),
    });

    canalA = (
      await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.canais (tenant_id, tipo, nome, phone_number_id, estado)
        VALUES (${tenantA}::uuid, 'whatsapp', 'Canal', ${`pn-${tenantA.slice(0, TAMANHO_SUFIXO)}`}, 'ativo')
        RETURNING id::text
      `
    )[0].id;
  });

  beforeEach(async () => {
    await limpar();
    conversaTeste = await criarConversa(SEM_NONO);
    conversaCliente = await criarConversa(OUTRO);
  });

  afterAll(async () => {
    await limpar();
    await prisma.$executeRaw`DELETE FROM modulo_atendimento.canais WHERE tenant_id = ${tenantA}::uuid`;
    await prisma.tenant.deleteMany({ where: { id: { in: [tenantA, tenantB] } } });
  });

  it('cadastra, troca e remove o número; sem cadastro tudo vem vazio', async () => {
    expect(await obterNumeroDeTeste(tenantA)).toEqual({
      numero: null,
      cadastradoEm: null,
      cadastradoPorNome: null,
    });

    const cadastrado = await definirNumeroDeTeste(tenantA, { usuarioId: donaA }, NUMERO);

    expect(cadastrado).toMatchObject({ numero: NUMERO, cadastradoPorNome: 'Dona A' });
    expect(cadastrado.cadastradoEm).toBeTruthy();

    const trocado = await definirNumeroDeTeste(tenantA, { usuarioId: donaA }, OUTRO);

    expect(trocado.numero).toBe(OUTRO);

    expect((await removerNumeroDeTeste(tenantA)).numero).toBeNull();
    expect((await obterNumeroDeTeste(tenantA)).numero).toBeNull();
  });

  it('o banco recusa número fora do formato', async () => {
    await expect(
      prisma.$executeRaw`
        INSERT INTO modulo_atendimento.bot_whatsapp_de_teste (tenant_id, numero)
        VALUES (${tenantA}::uuid, '123')
      `,
    ).rejects.toThrow();
  });

  it('a entrada reconhece o número de teste, com e sem o 9º dígito, só na empresa dona', async () => {
    await definirNumeroDeTeste(tenantA, { usuarioId: donaA }, NUMERO);

    expect(await ehWhatsappDeTeste(tenantA, NUMERO)).toBe(true);
    expect(await ehWhatsappDeTeste(tenantA, SEM_NONO)).toBe(true);
    expect(await ehWhatsappDeTeste(tenantA, OUTRO)).toBe(false);
    expect(await ehWhatsappDeTeste(tenantB, NUMERO)).toBe(false);
  });

  it('as respostas do bot são só as da conversa do número de teste (isolado por empresa)', async () => {
    await definirNumeroDeTeste(tenantA, { usuarioId: donaA }, NUMERO);

    const doBot = await gravarSaida(conversaTeste, 'Temos horário amanhã às 10h.');

    await gravarSaida(conversaTeste, 'Resposta de um atendente.', 'manual');
    await gravarSaida(conversaCliente, 'Resposta ao cliente real.');

    const { itens } = await listarRespostasDoWhatsappDeTeste(tenantA);

    expect(itens).toEqual([
      expect.objectContaining({
        id: doBot,
        trechoDaResposta: 'Temos horário amanhã às 10h.',
        avaliacao: null,
      }),
    ]);

    expect(await listarRespostasDoWhatsappDeTeste(tenantB)).toEqual({ itens: [] });
  });

  it('o 👍/👎 da origem whatsapp guarda a mensagem e aparece na lista e no resumo', async () => {
    await definirNumeroDeTeste(tenantA, { usuarioId: donaA }, NUMERO);

    const mensagemId = await gravarSaida(conversaTeste, 'O corte custa R$ 50.');
    const dados = {
      origem: 'whatsapp',
      avaliacao: 'ruim',
      comentario: null,
      trechoDaResposta: 'O corte custa R$ 50.',
      casoReferencia: null,
      execucaoId: null,
      mensagemId,
    };

    const criada = await registrarAvaliacao(tenantA, { usuarioId: donaA }, dados);

    expect(criada).toMatchObject({ origem: 'whatsapp', avaliacao: 'ruim' });

    const { itens } = await listarRespostasDoWhatsappDeTeste(tenantA);

    expect(itens[0]).toMatchObject({ id: mensagemId, avaliacao: 'ruim' });

    const { resumo, ultimas } = await listarAvaliacoes(tenantA);

    expect(resumo).toMatchObject({ total: 1, ruins: 1 });
    expect(ultimas[0]).toMatchObject({ origem: 'whatsapp' });
  });

  it('sem a mensagem ligada, a nota se acha pelo trecho da resposta', async () => {
    await definirNumeroDeTeste(tenantA, { usuarioId: donaA }, NUMERO);
    await gravarSaida(conversaTeste, 'Atendemos até as 18h.');

    await registrarAvaliacao(
      tenantA,
      { usuarioId: donaA },
      {
        origem: 'whatsapp',
        avaliacao: 'boa',
        comentario: null,
        trechoDaResposta: 'Atendemos até as 18h.',
        casoReferencia: null,
        execucaoId: null,
        mensagemId: null,
      },
    );

    expect((await listarRespostasDoWhatsappDeTeste(tenantA)).itens[0].avaliacao).toBe('boa');
  });

  it('avaliar uma mensagem que não é resposta do bot desta empresa: 404', async () => {
    const manual = await gravarSaida(conversaTeste, 'Do atendente.', 'manual');

    for (const mensagemId of [manual, randomUUID()]) {
      await expect(
        registrarAvaliacao(
          tenantA,
          { usuarioId: donaA },
          {
            origem: 'whatsapp',
            avaliacao: 'boa',
            comentario: null,
            trechoDaResposta: 'x',
            casoReferencia: null,
            execucaoId: null,
            mensagemId,
          },
        ),
      ).rejects.toMatchObject({ statusCode: HTTP_STATUS.NOT_FOUND });
    }

    await expect(
      registrarAvaliacao(
        tenantB,
        { usuarioId: donoB },
        {
          origem: 'whatsapp',
          avaliacao: 'boa',
          comentario: null,
          trechoDaResposta: 'x',
          casoReferencia: null,
          execucaoId: null,
          mensagemId: await gravarSaida(conversaTeste, 'De outra empresa.'),
        },
      ),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.NOT_FOUND });
  });
});
