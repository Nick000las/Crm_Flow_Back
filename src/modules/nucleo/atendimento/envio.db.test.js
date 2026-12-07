import { Buffer } from 'node:buffer';
import { randomInt, randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { encerrarCache } from '#core/cache/cache.js';
import { getAdminClient, getTenantClient } from '#core/db/tenantClient.js';
import { invalidarFeatures } from '#core/tenant/feature-flags.js';
import { invalidarAcessoModulo } from '#core/tenant/module-access.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';

import { valueDaFixture } from './__fixtures__/index.js';
import { erroDoCanal } from './canais/erro-do-canal.js';
import { ATENDIMENTO_FEATURES, MODULO_ATENDIMENTO, TIPOS_DE_ENVIO } from './constants.js';
import { ESTADOS_DO_ENVIO } from './envio/constants.js';
import {
  enviarMensagem,
  processarEnvio,
  registrarMensagemDeSaida,
} from './envio/services/envio.service.js';
import { cifrarTokenDoCanal } from './services/canal-token.service.js';
import { processarEntrada } from './services/entrada.service.js';

/**
 * Aceite do S1-A02 (CAN-01) contra o Postgres: a mensagem de saída é gravada
 * `pendente` antes da rede, recebe o `external_id` e o status de entrega pelo
 * webhook (pelo id da Meta e, antes dele, pela `referencia`), a falha guarda
 * o código do C9 e o da Meta à parte, e a posse do envio é única.
 *
 * O adaptador é falso (registrado com o tipo `whatsapp`): a Meta não é
 * chamada. GRAVA no banco de `DATABASE_URL` (tenants SMOKE, apagados no fim):
 * só roda com `CRM_DB_TESTS=1`. Exige as migrations 0070 a 0074.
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

// A fila (Redis) não entra aqui: `enviarMensagem` só é usada no caso que recusa antes de gravar.
vi.mock('./adapters/filas.repository.js', async (original) => ({
  ...(await original()),
  enfileirarEnvio: vi.fn(),
}));

/**
 * Grava e processa na hora, como o job da fila faz (a fila está em
 * `envio-fila.db.test.js`).
 *
 * @param {Parameters<typeof registrarMensagemDeSaida>[0]} p
 */
async function enviarDireto(p) {
  const { mensagemId } = await registrarMensagemDeSaida(p);

  return processarEnvio({ tenantId: p.tenantId, mensagemId });
}

const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const TAMANHO_SUFIXO = 8;
const LIMITE_ALEATORIO = 1_000_000_000;
const TAMANHO_DA_CHAVE = 32;
const BYTE_DA_CHAVE = 7;
const CHAVE_DE_TESTE = Buffer.alloc(TAMANHO_DA_CHAVE, BYTE_DA_CHAVE).toString('base64');
const WA_ID = '5511911113333';
const CODIGO_DA_META = 131026;
const UMA = 1;
const EXECUCOES_PARALELAS = 5;

rodar('Envio de mensagens (S1-A02) no banco (CRM_DB_TESTS=1)', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const donoA = randomUUID();
  const numeroA = `97${randomInt(LIMITE_ALEATORIO)}1`;
  let canalA = '';
  let conversaA = '';
  let sequencia = 0;

  /** @param {string} tenantId @param {string} mensagemId */
  const linha = async (tenantId, mensagemId) =>
    (
      await getTenantClient(
        tenantId,
        (tx) => tx.$queryRaw`
          SELECT direcao, tipo, tipo_envio, conteudo, conteudo_saida, envio_estado,
                 envio_iniciado_em, status_entrega, external_id, erro_codigo, erro_externo,
                 usuario_id::text AS "usuarioId"
          FROM modulo_atendimento.mensagens
          WHERE id = ${mensagemId}::uuid
        `,
      )
    )[0];

  /** Um id da Meta que nenhum outro teste usou. */
  const idDaMeta = () => `wamid.SMOKE.ENVIO.${(sequencia += UMA)}.${randomInt(LIMITE_ALEATORIO)}`;

  /**
   * O `value` de um status da Meta para o canal do tenant A.
   *
   * @param {'status-sent' | 'status-delivered' | 'status-read'} fixture
   * @param {Record<string, unknown>} status
   */
  function valueDoStatus(fixture, status) {
    const value = valueDaFixture(fixture);

    value.metadata.phone_number_id = numeroA;
    value.statuses[0] = { ...value.statuses[0], ...status };

    return value;
  }

  const pedido = (mensagem, extra = {}) => ({
    tenantId: tenantA,
    conversaId: conversaA,
    mensagem,
    tipoEnvio: TIPOS_DE_ENVIO.MANUAL,
    usuarioId: donoA,
    leitor: { usuarioId: donoA, papel: ROLES.DONO },
    ...extra,
  });

  beforeAll(async () => {
    vi.stubEnv('CANAL_TOKEN_KEY', CHAVE_DE_TESTE);

    for (const [tenantId, nome] of [
      [tenantA, 'SMOKE envio A'],
      [tenantB, 'SMOKE envio B'],
    ]) {
      await prisma.tenant.create({
        data: { id: tenantId, nome, subdomain: `smoke-env-${tenantId.slice(0, TAMANHO_SUFIXO)}` },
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
        VALUES (${tenantA}::uuid, 'whatsapp', 'Canal de teste', ${numeroA}, 'ativo',
                ${cifrarTokenDoCanal('EAAG-token-de-teste-do-envio-0001')})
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

  beforeEach(() => {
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

  it('1. grava pendente antes da rede, sem external_id, com a mensagem do contrato', async () => {
    const { mensagemId } = await registrarMensagemDeSaida(
      pedido({ tipo: 'botoes', texto: 'Confirma?', botoes: [{ id: 's', titulo: 'Sim' }], x: 1 }),
    );

    expect(await linha(tenantA, mensagemId)).toMatchObject({
      direcao: 'saida',
      tipo: 'interativo',
      tipo_envio: 'manual',
      conteudo: 'Confirma?',
      conteudo_saida: { tipo: 'botoes', texto: 'Confirma?', botoes: [{ id: 's', titulo: 'Sim' }] },
      envio_estado: ESTADOS_DO_ENVIO.PENDENTE,
      external_id: null,
      usuarioId: donoA,
    });

    expect(adaptador.enviar).not.toHaveBeenCalled();
  });

  it('2. envia: external_id e enviado na mesma gravação; a referencia é o id da linha', async () => {
    const resultado = await enviarDireto(pedido({ tipo: 'texto', texto: 'Olá' }));
    const gravada = await linha(tenantA, resultado.mensagemId);

    expect(adaptador.enviar).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: tenantA,
        canalId: canalA,
        para: WA_ID,
        referencia: resultado.mensagemId,
      }),
    );

    expect(gravada.envio_estado).toBe(ESTADOS_DO_ENVIO.ENVIADO);
    expect(gravada.external_id).toBe(resultado.externalId);
    expect(gravada.envio_iniciado_em).not.toBeNull();
  });

  it('3. o status do webhook chega pelo external_id e não regride', async () => {
    const { mensagemId, externalId } = await enviarDireto(pedido({ tipo: 'texto', texto: 'Oi' }));

    await processarEntrada(valueDoStatus('status-read', { id: externalId }));
    await processarEntrada(valueDoStatus('status-delivered', { id: externalId }));

    expect((await linha(tenantA, mensagemId)).status_entrega).toBe('lido');
  });

  it('4. status antes da resposta do envio: o webhook acha pela referencia', async () => {
    const externalId = idDaMeta();
    const { mensagemId } = await registrarMensagemDeSaida(pedido({ tipo: 'texto', texto: 'Oi' }));

    // O envio ficou incerto: a Meta pode ter recebido.
    adaptador.enviar = vi.fn(async () => {
      throw erroDoCanal('indisponivel', { codigoExterno: 'timeout' });
    });

    await processarEnvio({ tenantId: tenantA, mensagemId });
    expect((await linha(tenantA, mensagemId)).envio_estado).toBe(ESTADOS_DO_ENVIO.ENVIANDO);

    await processarEntrada(
      valueDoStatus('status-delivered', { id: externalId, biz_opaque_callback_data: mensagemId }),
    );

    expect(await linha(tenantA, mensagemId)).toMatchObject({
      envio_estado: ESTADOS_DO_ENVIO.ENVIADO,
      external_id: externalId,
      status_entrega: 'entregue',
    });
  });

  it('5. falha pelo webhook: código do C9 em erro_codigo e o da Meta em erro_externo', async () => {
    const { mensagemId, externalId } = await enviarDireto(pedido({ tipo: 'texto', texto: 'Oi' }));

    await processarEntrada(
      valueDoStatus('status-sent', {
        id: externalId,
        status: 'failed',
        errors: [{ code: CODIGO_DA_META, title: 'texto da Meta' }],
      }),
    );

    expect(await linha(tenantA, mensagemId)).toMatchObject({
      status_entrega: 'falhou',
      erro_codigo: 'destinatario_invalido',
      erro_externo: `meta:${CODIGO_DA_META}`,
    });
  });

  it('6. falha definitiva no envio: falhou, sem external_id', async () => {
    adaptador.enviar = vi.fn(async () => {
      throw erroDoCanal('fora_da_janela', { codigoExterno: 'meta:131047' });
    });

    const { mensagemId } = await enviarDireto(pedido({ tipo: 'texto', texto: 'Oi' }));

    expect(await linha(tenantA, mensagemId)).toMatchObject({
      envio_estado: ESTADOS_DO_ENVIO.FALHOU,
      status_entrega: 'falhou',
      erro_codigo: 'fora_da_janela',
      erro_externo: 'meta:131047',
      external_id: null,
    });
  });

  it('7. posse única: execuções em paralelo chamam o adaptador uma vez', async () => {
    const { mensagemId } = await registrarMensagemDeSaida(pedido({ tipo: 'texto', texto: 'Oi' }));

    await Promise.all(
      Array.from({ length: EXECUCOES_PARALELAS }, () =>
        processarEnvio({ tenantId: tenantA, mensagemId }),
      ),
    );

    await processarEnvio({ tenantId: tenantA, mensagemId });

    expect(adaptador.enviar).toHaveBeenCalledTimes(UMA);
  });

  it('8. tenant B não envia na conversa do tenant A (404) e nada é gravado', async () => {
    const antes = await prisma.$queryRaw`
      SELECT count(*)::int AS total FROM modulo_atendimento.mensagens WHERE tenant_id = ${tenantA}::uuid
    `;

    await expect(
      enviarMensagem(
        pedido({ tipo: 'texto', texto: 'Oi' }, { tenantId: tenantB, leitor: undefined }),
      ),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.NOT_FOUND });

    const depois = await prisma.$queryRaw`
      SELECT count(*)::int AS total FROM modulo_atendimento.mensagens WHERE tenant_id = ${tenantA}::uuid
    `;

    expect(depois[0].total).toBe(antes[0].total);
    expect(adaptador.enviar).not.toHaveBeenCalled();
  });

  it('10. janela de 24 h vencida (S1-A08): 422 JANELA_FECHADA e nada gravado', async () => {
    const contar = async () =>
      (
        await prisma.$queryRaw`
          SELECT count(*)::int AS total FROM modulo_atendimento.mensagens
          WHERE tenant_id = ${tenantA}::uuid
        `
      )[0].total;

    await prisma.$executeRaw`
      UPDATE modulo_atendimento.conversas
      SET janela_24h_expira_em = now() - interval '1 minute'
      WHERE id = ${conversaA}::uuid
    `;

    const antes = await contar();

    try {
      await expect(
        registrarMensagemDeSaida(pedido({ tipo: 'texto', texto: 'Oi' })),
      ).rejects.toMatchObject({
        statusCode: HTTP_STATUS.UNPROCESSABLE_ENTITY,
        code: 'JANELA_FECHADA',
        details: { codigo: 'fora_da_janela' },
      });

      expect(await contar()).toBe(antes);
      expect(adaptador.enviar).not.toHaveBeenCalled();
    } finally {
      await prisma.$executeRaw`
        UPDATE modulo_atendimento.conversas
        SET janela_24h_expira_em = now() + interval '24 hours'
        WHERE id = ${conversaA}::uuid
      `;
    }
  });

  it('11. T4 (S1-B05): template de marketing é recusado antes de gravar; utilidade passa', async () => {
    const contar = async () =>
      (
        await prisma.$queryRaw`
          SELECT count(*)::int AS total FROM modulo_atendimento.mensagens
          WHERE tenant_id = ${tenantA}::uuid
        `
      )[0].total;

    const template = (categoria) => ({
      tipo: 'template',
      nome: 'oferta',
      idioma: 'pt_BR',
      categoria,
      componentes: {},
    });

    const antes = await contar();

    // A conversa do teste não tem pessoa ligada: marketing não sai (nem consulta o CRM).
    await expect(registrarMensagemDeSaida(pedido(template('marketing')))).rejects.toMatchObject({
      statusCode: HTTP_STATUS.UNPROCESSABLE_ENTITY,
      code: 'MARKETING_RECUSADO',
      details: { motivo: 'sem_pessoa' },
    });

    expect(await contar()).toBe(antes);
    expect(adaptador.enviar).not.toHaveBeenCalled();

    // Utilidade não passa pelo opt-out de marketing.
    const { mensagemId } = await registrarMensagemDeSaida(pedido(template('utility')));

    expect((await linha(tenantA, mensagemId)).conteudo_saida).not.toHaveProperty('categoria');
  });

  it('9. o CHECK recusa estado de envio em mensagem recebida', async () => {
    await expect(
      prisma.$executeRaw`
        INSERT INTO modulo_atendimento.mensagens
          (tenant_id, conversa_id, canal_id, direcao, tipo, envio_estado)
        VALUES (${tenantA}::uuid, ${conversaA}::uuid, ${canalA}::uuid, 'entrada', 'texto', 'pendente')
      `,
    ).rejects.toThrow();
  });
});
