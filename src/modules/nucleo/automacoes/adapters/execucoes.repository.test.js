import { describe, expect, it, vi } from 'vitest';

const consultas = vi.hoisted(() => []);

vi.mock('#core/db/tenantClient.js', () => ({
  getTenantClient: (_tenantId, executar) =>
    executar({
      $queryRaw: (partes, ...valores) => {
        consultas.push({ sql: partes.join('?').replace(/\s+/g, ' '), valores });

        return Promise.resolve([{ total: 0 }]);
      },
    }),
}));

const { contarReativacoes } = await import('./execucoes.repository.js');

describe('contarReativacoes (S3-D03)', () => {
  it('o teto conta pessoas, não ações', async () => {
    await contarReativacoes('t', { gatilhoId: 'g', desde: new Date() });

    expect(consultas.at(-1).sql).toContain('count(DISTINCT pessoa_id)');
  });

  it('deixa de fora as ações do mesmo disparo (evento e gatilho)', async () => {
    await contarReativacoes('t', {
      pessoaId: 'p',
      desde: new Date(),
      excetoDisparo: { eventoId: 're:m1', gatilhoId: 'g' },
    });

    const { sql, valores } = consultas.at(-1);

    expect(sql).toContain('AND NOT ( evento_id IS NOT DISTINCT FROM ?::text AND gatilho_id');
    expect(valores).toEqual(expect.arrayContaining(['re:m1', 'g']));
  });
});
