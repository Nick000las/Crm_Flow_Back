import { randomInt, randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { getAdminClient } from '#core/db/tenantClient.js';

import {
  aplicarStatusDaMeta,
  localizarTemplate,
  tenantsDaWaba,
} from './adapters/status.repository.js';

/**
 * Status de template (S1-F02) contra o Postgres: tenant pela WABA, RLS e o UPDATE que não regride.
 * GRAVA no banco de `DATABASE_URL` (tenants SMOKE, apagados no fim): só roda com `CRM_DB_TESTS=1`.
 * Exige a 0070 e a 0096.
 */
const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const LIMITE_ALEATORIO = 1_000_000_000;
const TAMANHO_SUFIXO = 8;
const FOLGA_MS = 60_000;
const MS_POR_SEGUNDO = 1_000;
/** Segundos em relação ao envio do template. */
const ANTES_DO_ENVIO = -3_600;
const APROVACAO = 10;
const ENTRE_OS_DOIS = 15;
const PAUSA = 20;
const DEPOIS = 100;

const numeroNovo = () => `97${Date.now()}${randomInt(LIMITE_ALEATORIO)}`;

rodar('Status de template (S1-F02) no banco (CRM_DB_TESTS=1)', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const canalA = randomUUID();
  const templateA = randomUUID();
  const waba = numeroNovo();
  const metaId = numeroNovo();
  const base = Date.now();
  const em = (/** @type {number} */ segundos) => new Date(base + segundos * MS_POR_SEGUNDO);

  /** @param {string} estado @param {Date} eventoEm */
  const aplicar = (estado, eventoEm) =>
    aplicarStatusDaMeta(tenantA, templateA, {
      estado,
      motivo: null,
      erroExterno: null,
      eventoEm,
      folgaMs: FOLGA_MS,
    });

  beforeAll(async () => {
    for (const id of [tenantA, tenantB]) {
      await prisma.tenant.create({
        data: { id, nome: 'SMOKE status', subdomain: `smoke-sts-${id.slice(0, TAMANHO_SUFIXO)}` },
      });
    }

    await prisma.$executeRaw`
      INSERT INTO modulo_atendimento.canais (id, tenant_id, tipo, nome, phone_number_id, waba_id, estado)
      VALUES (${canalA}::uuid, ${tenantA}::uuid, 'whatsapp', 'Canal', ${numeroNovo()}, ${waba}, 'inativo')
    `;

    await prisma.$executeRaw`
      INSERT INTO modulo_atendimento.templates_canal
        (id, tenant_id, canal_id, nome, categoria, corpo, estado, meta_template_id, enviado_em)
      VALUES
        (${templateA}::uuid, ${tenantA}::uuid, ${canalA}::uuid, 'status_smoke', 'utility', 'Texto',
         'em_aprovacao', ${metaId}, ${em(0)}::timestamptz)
    `;
  });

  afterAll(async () => {
    await prisma.tenant.deleteMany({ where: { id: { in: [tenantA, tenantB] } } });
  });

  it('acha o tenant pela WABA e o template pelo id da Meta; outro tenant não enxerga', async () => {
    const chave = { wabaId: waba, metaTemplateId: metaId, nome: 'status_smoke', idioma: 'pt_BR' };

    expect(await tenantsDaWaba(waba)).toEqual([tenantA]);
    expect((await localizarTemplate(tenantA, chave)).templateId).toBe(templateA);
    expect((await localizarTemplate(tenantB, chave)).templateId).toBeNull();
  });

  it('avança com evento novo, ignora repetido, velho e anterior ao envio', async () => {
    expect(await aplicar('aprovado', em(ANTES_DO_ENVIO))).toBeNull();
    expect((await aplicar('aprovado', em(APROVACAO)))?.estado).toBe('aprovado');
    expect(await aplicar('aprovado', em(APROVACAO))).toBeNull();
    expect((await aplicar('pausado', em(PAUSA)))?.estado).toBe('pausado');
    expect(await aplicar('rejeitado', em(ENTRE_OS_DOIS))).toBeNull();
  });

  it('rascunho não muda', async () => {
    await prisma.$executeRaw`
      UPDATE modulo_atendimento.templates_canal SET estado = 'rascunho' WHERE id = ${templateA}::uuid
    `;

    expect(await aplicar('aprovado', em(DEPOIS))).toBeNull();
  });
});
