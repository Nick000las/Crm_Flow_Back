/**
 * @file Setup de todos os testes do Vitest.
 *
 * O portão dos aceites legais (M2) roda em toda rota autenticada e lê o
 * banco. Os testes de rota trocam o banco por mocks parciais e os de banco
 * criam usuários sem aceite: com o portão real, todos dariam 403 ou 500 por
 * um motivo que não é o deles. Aqui ele fica aberto (`vi.fn`, sem bloquear
 * e sem pendências); quem testa o portão chama `vi.unmock` e usa o real
 * (`src/core/legal/portao-legal.test.js` e `legal.db.test.js`).
 */
import { vi } from 'vitest';

vi.mock('#core/legal/portao-legal.js', async (importOriginal) => ({
  ...(await importOriginal()),
  exigirAceitesLegais: vi.fn().mockResolvedValue(undefined),
  pendenciasLegais: vi.fn().mockResolvedValue({ pendentes: [], aguardandoDono: false }),
}));
