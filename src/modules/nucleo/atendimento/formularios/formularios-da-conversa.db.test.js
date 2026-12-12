/**
 * @file S2-E02 (CRM-08) contra o Postgres (migration 0156): envio de formulário pela conversa.
 * Cobre a reserva sob trava, o reaproveitamento de 10 min, a reserva desfeita quando o canal
 * recusa, a janela de 24 h, a visibilidade (OPERADOR sem a conversa recebe 404), a situação
 * lida do CRM (preenchida com data), o isolamento entre tenants (RLS) e a CHECK da reserva.
 *
 * O CRM (C3) e o envio (C9) são dublados: o foco é o banco e o service do atendimento. GRAVA no
 * banco de `DATABASE_URL` (tenants SMOKE, apagados no fim): só roda com `CRM_DB_TESTS=1`.
 */
import { randomInt, randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { encerrarCache } from '#core/cache/cache.js';
import { getAdminClient, getTenantClient } from '#core/db/tenantClient.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';

import { DIA_EM_MS, DIAS_DE_VALIDADE_DO_LINK } from './constants.js';

const dublas = vi.hoisted(() => ({
  crm: null,
  envio: null,
}));

vi.mock('#core/registry/modules.js', () => ({
  obterApiPublica: () => dublas.crm,
}));

vi.mock('#modules/nucleo/atendimento/envio/services/envio.service.js', async (original) => {
  const real = await original();

  return {
    ...real,
    enviarMensagem: (pedido) => dublas.envio(pedido),
  };
});

const { enviarFormularioPelaConversa, listarFormulariosDaConversa } =
  await import('./services/formularios-da-conversa.service.js');
const { apagarReserva, reservarEnvio } = await import('./adapters/envio-formulario.repository.js');

const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const TAMANHO_SUFIXO = 8;
const LIMITE_ALEATORIO = 1_000_000_000;

rodar('Anamnese pela conversa (S2-E02) no banco (CRM_DB_TESTS=1)', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const donoA = randomUUID();
  const operador = randomUUID();
  const donoB = randomUUID();
  const pessoa = randomUUID();
  const formulario = randomUUID();
  let canalA = '';
  let canalB = '';

  const dono = { usuarioId: donoA, papel: ROLES.DONO };
  const op = { usuarioId: operador, papel: ROLES.OPERADOR };

  /** Conversa com pessoa vinculada, responsável e janela de 24 h (aberta por padrão). */
  const conversa = async ({
    tenantId = tenantA,
    canalId = canalA,
    responsavel = null,
    pessoaId = pessoa,
    janelaAberta = true,
  } = {}) => {
    const [contato] = await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.contatos_canal (tenant_id, canal_id, identificador_externo)
      VALUES (${tenantId}::uuid, ${canalId}::uuid, ${`55119${randomInt(LIMITE_ALEATORIO)}`})
      RETURNING id::text
    `;
    const janela = janelaAberta ? new Date(Date.now() + DIA_EM_MS) : null;
    const [linha] = await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.conversas
        (tenant_id, canal_id, contato_id, usuario_atribuido_id, status, lead_id,
         ultima_mensagem_em, janela_24h_expira_em)
      VALUES (${tenantId}::uuid, ${canalId}::uuid, ${contato.id}::uuid,
              ${responsavel}::uuid, 'aberta', ${pessoaId}::uuid, now(), ${janela})
      RETURNING id::text
    `;

    return linha.id;
  };

  /** Mensagem de saída real, para a FK da reserva concluída. */
  const mensagemReal = async (tenantId, conversaId, canalId) => {
    const [linha] = await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.mensagens
        (tenant_id, conversa_id, canal_id, direcao, tipo, status_entrega)
      VALUES (${tenantId}::uuid, ${conversaId}::uuid, ${canalId}::uuid, 'saida', 'texto', 'enviado')
      RETURNING id::text
    `;

    return linha.id;
  };

  const linhasDoEnvio = (tenantId, conversaId) =>
    prisma.$queryRaw`
      SELECT id::text, link_id::text, mensagem_id::text
      FROM modulo_atendimento.conversa_formularios
      WHERE tenant_id = ${tenantId}::uuid AND conversa_id = ${conversaId}::uuid
    `;

  /** Dublas do CRM: link novo a cada pedido, situação devolvida por `situacoes`. */
  const crmDublado = ({ situacoes = {} } = {}) => {
    const chamadas = { gerarLink: 0 };

    dublas.crm = {
      gerarLinkFormulario: async (ator, pessoaId, formId) => {
        chamadas.gerarLink += 1;
        expect(ator.tenantId).toBeTruthy();
        expect(pessoaId).toBe(pessoa);
        expect(formId).toBe(formulario);

        return {
          url: `https://app.test/f/${randomUUID()}`,
          expiraEm: new Date(Date.now() + DIAS_DE_VALIDADE_DO_LINK * DIA_EM_MS),
          linkId: randomUUID(),
        };
      },
      lerSituacaoDosLinksFormulario: async (_tenant, ids) =>
        ids.map((id) => ({
          id,
          formulario: { id: formulario, nome: 'Anamnese' },
          status: 'active',
          expiraEm: new Date(Date.now() + DIAS_DE_VALIDADE_DO_LINK * DIA_EM_MS),
          respondidoEm: null,
          revogadoEm: null,
          ...situacoes[id],
        })),
    };

    return chamadas;
  };

  /** Dubla do envio: grava uma mensagem real e devolve o id, como o envio normal. */
  const envioDublado = ({ estado = 'pendente', falhar = false } = {}) => {
    const chamadas = { enviar: 0 };

    dublas.envio = async ({ tenantId, conversaId }) => {
      chamadas.enviar += 1;

      if (falhar) {
        throw new Error('canal fora do ar');
      }

      const mensagemId = await mensagemReal(tenantId, conversaId, canalA);

      return { mensagemId, conversaId, envioEstado: estado, erroCodigo: null };
    };

    return chamadas;
  };

  beforeAll(async () => {
    for (const [tenantId, nome] of [
      [tenantA, 'SMOKE anamnese A'],
      [tenantB, 'SMOKE anamnese B'],
    ]) {
      await prisma.tenant.create({
        data: { id: tenantId, nome, subdomain: `smoke-anam-${tenantId.slice(0, TAMANHO_SUFIXO)}` },
      });
    }

    await prisma.usuario.createMany({
      data: [
        [donoA, tenantA, 'Dona A', ROLES.DONO],
        [operador, tenantA, 'Op', ROLES.OPERADOR],
        [donoB, tenantB, 'Dono B', ROLES.DONO],
      ].map(([id, tenantId, nome, role]) => ({
        id,
        tenantId,
        nome,
        email: `${id}@smoke.test`,
        senhaHash: 't',
        role,
      })),
    });

    await prisma.$queryRaw`
      INSERT INTO modulo_crm.leads (id, tenant_id, nome, telefone)
      VALUES (${pessoa}::uuid, ${tenantA}::uuid, 'SMOKE pessoa anamnese', '5511900000001')
    `;

    for (const tenantId of [tenantA, tenantB]) {
      const [canal] = await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.canais (tenant_id, tipo, nome, phone_number_id, estado)
        VALUES (${tenantId}::uuid, 'whatsapp', 'Canal SMOKE',
                ${`97${randomInt(LIMITE_ALEATORIO)}`}, 'ativo')
        RETURNING id::text
      `;

      if (tenantId === tenantA) {
        canalA = canal.id;
      } else {
        canalB = canal.id;
      }
    }
  });

  afterAll(async () => {
    for (const tenantId of [tenantA, tenantB]) {
      await prisma.tenant.delete({ where: { id: tenantId } }).catch(() => {});
    }

    await encerrarCache();
  });

  it('envia pela primeira vez: grava link e mensagem, sem texto de resposta', async () => {
    const conversaId = await conversa({ responsavel: donoA });
    const crm = crmDublado();
    const envio = envioDublado();

    const resultado = await enviarFormularioPelaConversa({
      tenantId: tenantA,
      conversaId,
      formularioId: formulario,
      leitor: dono,
    });

    expect(resultado.reaproveitado).toBe(false);
    expect(resultado.envio.situacao).toBe('enviada');
    expect(crm.gerarLink).toBe(1);
    expect(envio.enviar).toBe(1);

    const [linha] = await linhasDoEnvio(tenantA, conversaId);

    expect(linha.link_id).toBeTruthy();
    expect(linha.mensagem_id).toBeTruthy();
  });

  it('dentro de 10 min, o mesmo formulário na mesma conversa não sai de novo', async () => {
    const conversaId = await conversa({ responsavel: donoA });

    crmDublado();

    const envio = envioDublado();

    await enviarFormularioPelaConversa({
      tenantId: tenantA,
      conversaId,
      formularioId: formulario,
      leitor: dono,
    });

    const segundo = await enviarFormularioPelaConversa({
      tenantId: tenantA,
      conversaId,
      formularioId: formulario,
      leitor: dono,
    });

    expect(segundo.reaproveitado).toBe(true);
    expect(envio.enviar).toBe(1);
    expect(await linhasDoEnvio(tenantA, conversaId)).toHaveLength(1);
  });

  it('reserva sem mensagem dentro da janela: em andamento (409), sem mandar nada', async () => {
    const conversaId = await conversa({ responsavel: donoA });
    const crm = crmDublado();
    const envio = envioDublado();

    await reservarEnvio(tenantA, { conversaId, formularioId: formulario, usuarioId: donoA });

    await expect(
      enviarFormularioPelaConversa({
        tenantId: tenantA,
        conversaId,
        formularioId: formulario,
        leitor: dono,
      }),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.CONFLICT });

    expect(crm.gerarLink).toBe(0);
    expect(envio.enviar).toBe(0);
  });

  it('canal recusa: a reserva é desfeita e o atendente pode tentar de novo', async () => {
    const conversaId = await conversa({ responsavel: donoA });

    crmDublado();
    envioDublado({ falhar: true });

    await expect(
      enviarFormularioPelaConversa({
        tenantId: tenantA,
        conversaId,
        formularioId: formulario,
        leitor: dono,
      }),
    ).rejects.toThrow('canal fora do ar');

    expect(await linhasDoEnvio(tenantA, conversaId)).toHaveLength(0);
  });

  it('fora da janela de 24 h: 422 JANELA_FECHADA antes de gerar link', async () => {
    const conversaId = await conversa({ responsavel: donoA, janelaAberta: false });
    const crm = crmDublado();
    const envio = envioDublado();

    await expect(
      enviarFormularioPelaConversa({
        tenantId: tenantA,
        conversaId,
        formularioId: formulario,
        leitor: dono,
      }),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.UNPROCESSABLE_ENTITY });

    expect(crm.gerarLink).toBe(0);
    expect(envio.enviar).toBe(0);
  });

  it('OPERADOR sem a conversa atribuída a ele recebe 404, como se não existisse', async () => {
    const conversaId = await conversa({ responsavel: donoA });

    crmDublado();
    envioDublado();

    await expect(
      enviarFormularioPelaConversa({
        tenantId: tenantA,
        conversaId,
        formularioId: formulario,
        leitor: op,
      }),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.NOT_FOUND });
  });

  it('conversa de outro tenant não é encontrada', async () => {
    const conversaDeB = await conversa({
      tenantId: tenantB,
      canalId: canalB,
      responsavel: donoB,
      pessoaId: null,
    });

    crmDublado();
    envioDublado();

    await expect(
      enviarFormularioPelaConversa({
        tenantId: tenantA,
        conversaId: conversaDeB,
        formularioId: formulario,
        leitor: dono,
      }),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.NOT_FOUND });
  });

  it('lista a situação: preenchida com a data que vem do CRM', async () => {
    const conversaId = await conversa({ responsavel: donoA });
    const respondidoEm = new Date('2026-12-10T12:00:00Z');
    const envio = envioDublado();
    let linkDoEnvio = null;

    dublas.crm = {
      gerarLinkFormulario: async () => {
        linkDoEnvio = randomUUID();

        return {
          url: 'https://app.test/f/x',
          expiraEm: new Date(Date.now() + DIA_EM_MS),
          linkId: linkDoEnvio,
        };
      },
      lerSituacaoDosLinksFormulario: async (_tenant, ids) =>
        ids.map((id) => ({
          id,
          formulario: { id: formulario, nome: 'Anamnese' },
          status: 'submitted',
          expiraEm: new Date(Date.now() + DIA_EM_MS),
          respondidoEm,
          revogadoEm: null,
        })),
    };

    await enviarFormularioPelaConversa({
      tenantId: tenantA,
      conversaId,
      formularioId: formulario,
      leitor: dono,
    });

    expect(envio.enviar).toBe(1);

    const lista = await listarFormulariosDaConversa({
      tenantId: tenantA,
      conversaId,
      leitor: dono,
    });

    expect(lista).toHaveLength(1);

    expect(lista[0]).toMatchObject({
      situacao: 'preenchida',
      formulario: { id: formulario, nome: 'Anamnese' },
      preenchidaEm: respondidoEm,
    });
  });

  it('RLS: outro tenant não lê os envios', async () => {
    const conversaId = await conversa({ responsavel: donoA });

    crmDublado();
    envioDublado();

    await enviarFormularioPelaConversa({
      tenantId: tenantA,
      conversaId,
      formularioId: formulario,
      leitor: dono,
    });

    const visto = await getTenantClient(
      tenantB,
      (tx) =>
        tx.$queryRaw`
        SELECT id::text FROM modulo_atendimento.conversa_formularios
        WHERE conversa_id = ${conversaId}::uuid
      `,
    );

    expect(visto).toHaveLength(0);
  });

  it('CHECK: link sem mensagem (ou o contrário) não entra', async () => {
    const conversaId = await conversa({ responsavel: donoA });
    const reserva = await reservarEnvio(tenantA, {
      conversaId,
      formularioId: formulario,
      usuarioId: donoA,
    });

    await expect(
      prisma.$queryRaw`
        UPDATE modulo_atendimento.conversa_formularios
        SET link_id = ${randomUUID()}::uuid
        WHERE tenant_id = ${tenantA}::uuid AND id = ${reserva.id}::uuid
      `,
    ).rejects.toThrow();

    await apagarReserva(tenantA, reserva.id);
  });
});
