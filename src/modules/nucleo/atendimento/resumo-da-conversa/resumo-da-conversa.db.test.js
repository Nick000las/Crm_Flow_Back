/**
 * @file Testes de banco da marca do resumo da conversa (0104, S1-B10): reserva só do trecho novo,
 * uma vez com duas execuções, soltar exato (microssegundos) e a lista de fim de ciclo. Só com
 * CRM_DB_TESTS=1.
 */
import { randomInt, randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { getAdminClient } from '#core/db/tenantClient.js';

import {
  lerMensagensDoTrecho,
  listarConversasDeFimDeCiclo,
  reservarTrecho,
  soltarTrecho,
} from './adapters/resumo-da-conversa.repository.js';

/**
 * GRAVA no banco de `DATABASE_URL` (tenants SMOKE, apagados no fim). Exige 0070 a 0104
 * aplicadas. Escrito para a integração: não é rodado nesta entrega.
 */
const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const TAMANHO_SUFIXO = 8;
const LIMITE_ALEATORIO = 1_000_000_000;
const PARALELAS = 5;
const QUANTAS = 40;
const JANELA_HORAS = 48;
const LOTE = 50;

rodar('Resumo da conversa no banco (0104, CRM_DB_TESTS=1)', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const tenant = randomUUID();
  let canal = '';
  let contato = '';
  let lead = '';
  let conversa = '';
  let semPessoa = '';

  /** @param {string} conversaId @param {string} direcao @param {string} texto */
  const mensagem = (conversaId, direcao, texto) =>
    prisma.$executeRaw`
      INSERT INTO modulo_atendimento.mensagens
        (tenant_id, conversa_id, canal_id, direcao, tipo, conteudo, external_id)
      VALUES (${tenant}::uuid, ${conversaId}::uuid, ${canal}::uuid, ${direcao}, 'texto', ${texto},
              ${`wamid.SMOKE.RES.${randomUUID()}`})
    `;

  /** @param {string | null} leadId @param {string} status */
  const novaConversa = async (leadId, status) =>
    (
      await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.conversas
          (tenant_id, canal_id, contato_id, lead_id, status, janela_24h_expira_em, ultima_mensagem_em)
        VALUES (${tenant}::uuid, ${canal}::uuid, ${contato}::uuid, ${leadId}::uuid, ${status},
                (now() AT TIME ZONE 'UTC') - interval '1 hour', now() AT TIME ZONE 'UTC')
        RETURNING id::text
      `
    )[0].id;

  beforeAll(async () => {
    await prisma.tenant.create({
      data: {
        id: tenant,
        nome: 'SMOKE 0104',
        subdomain: `smoke-0104-${tenant.slice(0, TAMANHO_SUFIXO)}`,
      },
    });

    lead = (
      await prisma.$queryRaw`
        INSERT INTO modulo_crm.leads (tenant_id, nome, telefone)
        VALUES (${tenant}::uuid, 'Pessoa do resumo', '11988887777')
        RETURNING id::text
      `
    )[0].id;

    canal = (
      await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.canais (tenant_id, tipo, nome, phone_number_id, estado)
        VALUES (${tenant}::uuid, 'whatsapp', 'Canal do resumo', ${`96${randomInt(LIMITE_ALEATORIO)}1`}, 'ativo')
        RETURNING id::text
      `
    )[0].id;

    contato = (
      await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.contatos_canal (tenant_id, canal_id, identificador_externo, lead_id)
        VALUES (${tenant}::uuid, ${canal}::uuid, '5511988887777', ${lead}::uuid)
        RETURNING id::text
      `
    )[0].id;

    conversa = await novaConversa(lead, 'resolvida');
    semPessoa = await novaConversa(null, 'resolvida');
    await mensagem(conversa, 'entrada', 'Quero o plano');
    await mensagem(conversa, 'saida', 'Custa R$ 99,90');
    await mensagem(semPessoa, 'entrada', 'Oi');
  });

  afterAll(async () => {
    await prisma.tenant.deleteMany({ where: { id: { in: [tenant] } } });
  });

  it('fim de ciclo lista só a conversa com pessoa e mensagem nova', async () => {
    const lista = await listarConversasDeFimDeCiclo(tenant, {
      agora: new Date(),
      janelaHoras: JANELA_HORAS,
      limite: LOTE,
    });

    expect(lista).toEqual([{ conversaId: conversa }]);
  });

  it('duas execuções ao mesmo tempo: uma reserva o trecho', async () => {
    const reservas = await Promise.all(
      Array.from({ length: PARALELAS }, () => reservarTrecho(tenant, conversa)),
    );
    const ganhas = reservas.filter(Boolean);

    expect(ganhas).toHaveLength(1);
    expect(ganhas[0]).toMatchObject({ pessoaId: lead, de: null });
    expect(ganhas[0].ate).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}$/u);

    const mensagens = await lerMensagensDoTrecho(tenant, conversa, {
      ...ganhas[0],
      quantas: QUANTAS,
    });

    expect(mensagens.map((m) => m.conteudo)).toEqual(['Quero o plano', 'Custa R$ 99,90']);
    expect(await reservarTrecho(tenant, conversa)).toBeNull();
    expect(await reservarTrecho(tenant, semPessoa)).toBeNull();
  });

  it('soltar volta a marca exata; mensagem nova abre só o trecho novo', async () => {
    const lista = () =>
      listarConversasDeFimDeCiclo(tenant, {
        agora: new Date(),
        janelaHoras: JANELA_HORAS,
        limite: LOTE,
      });

    expect(await lista()).toEqual([]);

    await mensagem(conversa, 'entrada', 'E o prazo?');

    const trecho = await reservarTrecho(tenant, conversa);

    expect(trecho.de).not.toBeNull();

    const novas = await lerMensagensDoTrecho(tenant, conversa, { ...trecho, quantas: QUANTAS });

    expect(novas.map((m) => m.conteudo)).toEqual(['E o prazo?']);

    await soltarTrecho(tenant, conversa, trecho);
    expect(await lista()).toEqual([{ conversaId: conversa }]);

    expect(await reservarTrecho(tenant, conversa)).toMatchObject({
      de: trecho.de,
      ate: trecho.ate,
    });
  });
});
