import { Buffer } from 'node:buffer';
import { randomInt, randomUUID } from 'node:crypto';

import { DelayedError, UnrecoverableError } from 'bullmq';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { encerrarCache } from '#core/cache/cache.js';
import { getAdminClient, getTenantClient } from '#core/db/tenantClient.js';
import { invalidarFeatures } from '#core/tenant/feature-flags.js';
import { invalidarAcessoModulo } from '#core/tenant/module-access.js';
import { ROLES } from '#shared/constants/index.js';

import { valueDaFixture } from './__fixtures__/index.js';
import { erroDoCanal } from './canais/erro-do-canal.js';
import { ATENDIMENTO_FEATURES, MODULO_ATENDIMENTO, TIPOS_DE_ENVIO } from './constants.js';
import {
  CODIGOS_DA_FILA,
  ESTADOS_DO_ENVIO,
  FILA_DE_ENVIO,
  PRAZO_DO_INCERTO_MS,
} from './envio/constants.js';
import { registrarMensagemDeSaida } from './envio/services/envio.service.js';
import {
  criarProcessadorDoEnvio,
  ErroTransitorioDoEnvio,
} from './envio/services/fila-de-envio.service.js';
import { cifrarTokenDoCanal } from './services/canal-token.service.js';
import { processarEntrada } from './services/entrada.service.js';

/**
 * Teste obrigatório 2 da Sprint 1 (S1-A03, OPS-01) contra o Postgres: o
 * mesmo job da fila de envio, rodando duas vezes (em sequência e em
 * paralelo), chama o adaptador UMA vez; o job repetido depois do `incerto`
 * não chama o adaptador; o prazo do `incerto` marca `resultado_incerto`; e a
 * falha transitória volta a `pendente` e reenvia.
 *
 * O processador é o do worker, com um job do BullMQ falso (só `data`,
 * `attemptsMade`, `opts` e `moveToDelayed`) e o limite por número liberado:
 * o que se prova aqui é a posse no banco, não o Redis. O adaptador é falso
 * (registrado com o tipo `whatsapp`): a Meta não é chamada.
 *
 * GRAVA no banco de `DATABASE_URL` (tenants SMOKE, apagados no fim): só roda
 * com `CRM_DB_TESTS=1`. Exige as migrations 0070 a 0074.
 */

const adaptador = vi.hoisted(() => ({ enviar: null }));

vi.mock('./canais/adaptadores.js', async () => {
  const { CAPACIDADES_DO_WHATSAPP, LIMITES_DO_WHATSAPP } = await import('./canais/constants.js');
  const { validarMensagem } = await import('./canais/mensagem-de-saida.js');
  const canal = { capacidades: CAPACIDADES_DO_WHATSAPP, limites: LIMITES_DO_WHATSAPP };

  return {
    obterAdaptador: () => ({
      tipo: 'whatsapp',
      ...canal,
      validar: (mensagem) => validarMensagem(mensagem, canal),
      enviar: (pedido) => adaptador.enviar(pedido),
      marcarComoLida: async () => {},
      indicarDigitando: async () => {},
    }),
  };
});

const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const TAMANHO_SUFIXO = 8;
const LIMITE_ALEATORIO = 1_000_000_000;
const TAMANHO_DA_CHAVE = 32;
const BYTE_DA_CHAVE = 7;
const CHAVE_DE_TESTE = Buffer.alloc(TAMANHO_DA_CHAVE, BYTE_DA_CHAVE).toString('base64');
const WA_ID = '5511911114444';
const UMA = 1;
const DUAS = 2;
const EXECUCOES_PARALELAS = 5;
const MS_POR_SEGUNDO = 1_000;
const FOLGA_DO_PRAZO_S = 60;

/** Limite por número sempre liberado: aqui só a posse no banco importa. */
const LIMITE_LIBERADO = Object.freeze({ reservar: async () => 0, pausar: async () => {} });

rodar('Fila de envio (S1-A03): teste 2 no banco (CRM_DB_TESTS=1)', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const processar = criarProcessadorDoEnvio({ limite: LIMITE_LIBERADO });
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const donoA = randomUUID();
  const numeroA = `96${randomInt(LIMITE_ALEATORIO)}1`;
  let canalA = '';
  let conversaA = '';
  let sequencia = 0;

  /** @param {string} mensagemId */
  const linha = async (mensagemId) =>
    (
      await getTenantClient(
        tenantA,
        (tx) => tx.$queryRaw`
          SELECT envio_estado, envio_iniciado_em, status_entrega, external_id, erro_codigo,
                 erro_externo
          FROM modulo_atendimento.mensagens
          WHERE id = ${mensagemId}::uuid
        `,
      )
    )[0];

  const idDaMeta = () => `wamid.SMOKE.FILA.${(sequencia += UMA)}.${randomInt(LIMITE_ALEATORIO)}`;

  /** Um job do BullMQ falso, com o que o processador usa. */
  const jobDe = (mensagemId, extra = {}) => ({
    data: { tenantId: tenantA, mensagemId },
    attemptsMade: 0,
    opts: { attempts: FILA_DE_ENVIO.TENTATIVAS },
    moveToDelayed: vi.fn(async () => {}),
    ...extra,
  });

  /** Roda o job e devolve o relatório ou o erro (o BullMQ decide pelo erro). */
  async function executar(job) {
    try {
      return { relatorio: await processar(job, 'token') };
    } catch (erro) {
      return { erro };
    }
  }

  const gravar = async () =>
    (
      await registrarMensagemDeSaida({
        tenantId: tenantA,
        conversaId: conversaA,
        mensagem: { tipo: 'texto', texto: 'Olá' },
        tipoEnvio: TIPOS_DE_ENVIO.MANUAL,
        usuarioId: donoA,
      })
    ).mensagemId;

  /** A posse aconteceu há mais que o prazo do incerto (o relógio do banco decide). */
  const envelhecerPosse = (mensagemId) =>
    prisma.$executeRaw`
      UPDATE modulo_atendimento.mensagens
      SET envio_iniciado_em = CURRENT_TIMESTAMP
        - make_interval(secs => ${PRAZO_DO_INCERTO_MS / MS_POR_SEGUNDO + FOLGA_DO_PRAZO_S})
      WHERE tenant_id = ${tenantA}::uuid AND id = ${mensagemId}::uuid
    `;

  beforeAll(async () => {
    vi.stubEnv('CANAL_TOKEN_KEY', CHAVE_DE_TESTE);

    for (const [tenantId, nome] of [
      [tenantA, 'SMOKE fila A'],
      [tenantB, 'SMOKE fila B'],
    ]) {
      await prisma.tenant.create({
        data: { id: tenantId, nome, subdomain: `smoke-fila-${tenantId.slice(0, TAMANHO_SUFIXO)}` },
      });

      await prisma.tenantModule.create({ data: { tenantId, moduleKey: MODULO_ATENDIMENTO } });

      await prisma.tenantModuleFeature.create({
        data: {
          tenantId,
          moduleKey: MODULO_ATENDIMENTO,
          featureKey: ATENDIMENTO_FEATURES.CANAL_WHATSAPP,
        },
      });

      await invalidarFeatures(tenantId);
      await invalidarAcessoModulo(tenantId);
    }

    await prisma.usuario.create({
      data: {
        id: donoA,
        tenantId: tenantA,
        nome: 'Dono',
        email: `${donoA}@smoke.test`,
        senhaHash: 'test',
        role: ROLES.DONO,
      },
    });

    canalA = (
      await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.canais
          (tenant_id, tipo, nome, phone_number_id, estado, token_cifrado)
        VALUES (${tenantA}::uuid, 'whatsapp', 'Canal da fila', ${numeroA}, 'ativo',
                ${cifrarTokenDoCanal('EAAG-token-de-teste-da-fila-0001')})
        RETURNING id::text
      `
    )[0].id;

    const contato = (
      await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.contatos_canal (tenant_id, canal_id, identificador_externo)
        VALUES (${tenantA}::uuid, ${canalA}::uuid, ${WA_ID})
        RETURNING id::text
      `
    )[0].id;

    conversaA = (
      await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.conversas
          (tenant_id, canal_id, contato_id, janela_24h_expira_em)
        VALUES (${tenantA}::uuid, ${canalA}::uuid, ${contato}::uuid, now() + interval '24 hours')
        RETURNING id::text
      `
    )[0].id;
  });

  beforeEach(async () => {
    // Ordem na conversa (S1-A04): mensagem aberta de teste anterior seguraria as seguintes.
    await prisma.$executeRaw`
      UPDATE modulo_atendimento.mensagens
      SET envio_estado = 'falhou'
      WHERE tenant_id = ${tenantA}::uuid AND envio_estado IN ('pendente', 'enviando')
    `;

    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'info').mockImplementation(() => {});
    adaptador.enviar = vi.fn(async () => ({ externalId: idDaMeta() }));
  });

  afterAll(async () => {
    await prisma.tenant.deleteMany({ where: { id: { in: [tenantA, tenantB] } } });

    const restantes = await prisma.tenant.count({ where: { id: { in: [tenantA, tenantB] } } });

    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    await encerrarCache();
    expect(restantes).toBe(0);
  });

  it('T2. o mesmo job duas vezes em sequência: uma chamada ao adaptador', async () => {
    const mensagemId = await gravar();

    expect((await executar(jobDe(mensagemId))).relatorio).toEqual({ resultado: 'enviado' });
    expect((await executar(jobDe(mensagemId))).relatorio).toEqual({ resultado: 'enviado' });

    expect(adaptador.enviar).toHaveBeenCalledTimes(UMA);
    expect(await linha(mensagemId)).toMatchObject({ envio_estado: ESTADOS_DO_ENVIO.ENVIADO });
  });

  it('T2. o mesmo job em paralelo (e de novo depois): uma chamada ao adaptador', async () => {
    const mensagemId = await gravar();

    await Promise.all(
      Array.from({ length: EXECUCOES_PARALELAS }, () => executar(jobDe(mensagemId))),
    );

    await executar(jobDe(mensagemId));

    expect(adaptador.enviar).toHaveBeenCalledTimes(UMA);
    expect((await linha(mensagemId)).external_id).not.toBeNull();
  });

  it('T2. job repetido depois do incerto não chama o adaptador; o prazo marca resultado_incerto', async () => {
    adaptador.enviar = vi.fn(async () => {
      throw erroDoCanal('indisponivel', { codigoExterno: 'timeout' });
    });

    const mensagemId = await gravar();

    expect((await executar(jobDe(mensagemId))).erro).toBeInstanceOf(DelayedError);

    // Dentro do prazo: o job volta para a fila sem chamar nada.
    const repetido = jobDe(mensagemId);

    expect((await executar(repetido)).erro).toBeInstanceOf(DelayedError);
    expect(repetido.moveToDelayed).toHaveBeenCalled();
    expect((await linha(mensagemId)).envio_estado).toBe(ESTADOS_DO_ENVIO.ENVIANDO);

    // Prazo vencido sem resposta do webhook.
    await envelhecerPosse(mensagemId);

    const { erro } = await executar(jobDe(mensagemId));

    expect(erro).toBeInstanceOf(UnrecoverableError);

    expect(await linha(mensagemId)).toMatchObject({
      envio_estado: ESTADOS_DO_ENVIO.FALHOU,
      status_entrega: 'falhou',
      erro_codigo: CODIGOS_DA_FILA.RESULTADO_INCERTO,
      external_id: null,
    });

    // Nem depois de falhar o job repetido reenvia.
    expect((await executar(jobDe(mensagemId))).relatorio).toEqual({ resultado: 'falhou' });
    expect(adaptador.enviar).toHaveBeenCalledTimes(UMA);
  });

  it('incerto resolvido pelo webhook (referencia) dentro do prazo: o job termina sem reenviar', async () => {
    adaptador.enviar = vi.fn(async () => {
      throw erroDoCanal('indisponivel', { codigoExterno: 'http_503' });
    });

    const mensagemId = await gravar();
    const externalId = idDaMeta();

    await executar(jobDe(mensagemId));

    const value = valueDaFixture('status-delivered');

    value.metadata.phone_number_id = numeroA;

    value.statuses[0] = {
      ...value.statuses[0],
      id: externalId,
      biz_opaque_callback_data: mensagemId,
    };

    await processarEntrada(value);
    await envelhecerPosse(mensagemId);

    expect((await executar(jobDe(mensagemId))).relatorio).toEqual({ resultado: 'enviado' });

    expect(await linha(mensagemId)).toMatchObject({
      envio_estado: ESTADOS_DO_ENVIO.ENVIADO,
      external_id: externalId,
    });

    expect(adaptador.enviar).toHaveBeenCalledTimes(UMA);
  });

  it('falha transitória: volta a pendente (sem posse) e a repetição envia uma vez', async () => {
    adaptador.enviar = vi
      .fn()
      .mockRejectedValueOnce(erroDoCanal('rede', { codigoExterno: 'ECONNREFUSED' }))
      .mockImplementation(async () => ({ externalId: idDaMeta() }));

    const mensagemId = await gravar();

    expect((await executar(jobDe(mensagemId))).erro).toBeInstanceOf(ErroTransitorioDoEnvio);

    expect(await linha(mensagemId)).toMatchObject({
      envio_estado: ESTADOS_DO_ENVIO.PENDENTE,
      envio_iniciado_em: null,
    });

    const repetido = await executar(jobDe(mensagemId, { attemptsMade: UMA }));

    expect(repetido.relatorio).toEqual({ resultado: 'enviado' });
    expect(adaptador.enviar).toHaveBeenCalledTimes(DUAS);
    expect((await linha(mensagemId)).envio_estado).toBe(ESTADOS_DO_ENVIO.ENVIADO);
  });

  it('última tentativa do transitório: falhou com o código e tentativas_esgotadas', async () => {
    adaptador.enviar = vi.fn(async () => {
      throw erroDoCanal('rede');
    });

    const mensagemId = await gravar();
    const { erro } = await executar(
      jobDe(mensagemId, { attemptsMade: FILA_DE_ENVIO.TENTATIVAS - UMA }),
    );

    expect(erro).toBeInstanceOf(UnrecoverableError);

    expect(await linha(mensagemId)).toMatchObject({
      envio_estado: ESTADOS_DO_ENVIO.FALHOU,
      erro_codigo: 'rede',
      erro_externo: CODIGOS_DA_FILA.TENTATIVAS_ESGOTADAS,
    });
  });

  it('job com o tenant B e a mensagem do tenant A não acha nada (RLS) e não envia', async () => {
    const mensagemId = await gravar();
    const job = jobDe(mensagemId, { data: { tenantId: tenantB, mensagemId } });

    expect((await executar(job)).relatorio).toEqual({ resultado: 'ausente' });
    expect(adaptador.enviar).not.toHaveBeenCalled();
    expect((await linha(mensagemId)).envio_estado).toBe(ESTADOS_DO_ENVIO.PENDENTE);
  });
});
