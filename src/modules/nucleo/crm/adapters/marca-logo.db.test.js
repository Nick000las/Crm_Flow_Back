import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { getAdminClient } from '#core/db/tenantClient.js';

import { buscarTemaDoTenant, gravarLogoNoTema, removerLogoDoTema } from './crm-marca.repository.js';

/**
 * Logo da marca (VEN-05) no SQL real: a escrita e a remoção mexem só em `tema_json.logo`, e o
 * tenant vizinho não muda. GRAVA no banco de `DATABASE_URL` (dois tenants de teste, apagados no
 * fim). Só roda com `MARCA_LOGO_DB_TESTS=1` e com `DATABASE_URL` apontando para localhost: nunca
 * num banco remoto.
 */
const URL_LOCAL = /^postgres(ql)?:\/\/[^/]*@(127\.0\.0\.1|localhost)[:/]/;
const rodar =
  process.env.MARCA_LOGO_DB_TESTS === '1' && URL_LOCAL.test(process.env.DATABASE_URL ?? '')
    ? describe
    : describe.skip;

const LOGO_ANTIGA = 'data:image/png;base64,QUFB';
const LOGO_NOVA = 'data:image/jpeg;base64,/9j/AA==';
const TAMANHO_SUFIXO = 8;
const sufixo = () => randomUUID().slice(0, TAMANHO_SUFIXO);

/** @param {string} id */
async function temaDe(id) {
  const linha = await getAdminClient().tenant.findUnique({
    where: { id },
    select: { temaJson: true },
  });

  return linha?.temaJson;
}

rodar('logo da marca no banco (MARCA_LOGO_DB_TESTS=1)', () => {
  const criados = [];
  let tenantA;
  let tenantB;

  beforeAll(async () => {
    const prisma = getAdminClient();

    tenantA = await prisma.tenant.create({
      data: {
        nome: 'Marca A',
        subdomain: `marca-a-${sufixo()}`,
        temaJson: {
          cores: { primaria: '#112233' },
          terminologia: { cliente: 'paciente' },
          logo: LOGO_ANTIGA,
        },
      },
    });

    tenantB = await prisma.tenant.create({
      data: {
        nome: 'Marca B',
        subdomain: `marca-b-${sufixo()}`,
        temaJson: { cores: { primaria: '#445566' }, logo: LOGO_ANTIGA },
      },
    });

    criados.push(tenantA.id, tenantB.id);
  });

  afterAll(async () => {
    await getAdminClient().tenant.deleteMany({ where: { id: { in: criados } } });
  });

  it('troca a logo e preserva cores e terminologia do tema', async () => {
    await gravarLogoNoTema(tenantA.id, LOGO_NOVA);

    expect(await temaDe(tenantA.id)).toEqual({
      cores: { primaria: '#112233' },
      terminologia: { cliente: 'paciente' },
      logo: LOGO_NOVA,
    });
  });

  it('não mexe no tenant vizinho', async () => {
    expect(await temaDe(tenantB.id)).toEqual({
      cores: { primaria: '#445566' },
      logo: LOGO_ANTIGA,
    });
  });

  it('remove só a logo e mantém as demais chaves', async () => {
    await removerLogoDoTema(tenantA.id);

    expect(await temaDe(tenantA.id)).toEqual({
      cores: { primaria: '#112233' },
      terminologia: { cliente: 'paciente' },
    });

    expect(await buscarTemaDoTenant(tenantA.id)).not.toHaveProperty('logo');
  });

  it('tema que não é objeto vira { logo } ao gravar, e fica como está ao remover', async () => {
    await getAdminClient()
      .$executeRaw`UPDATE tenants SET tema_json = '["x"]'::jsonb WHERE id = ${tenantA.id}::uuid`;

    await removerLogoDoTema(tenantA.id);
    expect(await temaDe(tenantA.id)).toEqual(['x']);

    await gravarLogoNoTema(tenantA.id, LOGO_NOVA);
    expect(await temaDe(tenantA.id)).toEqual({ logo: LOGO_NOVA });
  });

  it('tenant inexistente: leitura devolve null e a escrita não cria linha', async () => {
    const fantasma = randomUUID();

    expect(await buscarTemaDoTenant(fantasma)).toBeNull();
    await gravarLogoNoTema(fantasma, LOGO_NOVA);
    expect(await buscarTemaDoTenant(fantasma)).toBeNull();
  });
});
