import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ROLES } from '#shared/constants/index.js';

import { buscarPipelinesOcultos } from '../adapters/crm-pipelines.repository.js';
import { papelComPipelinesOcultos, pipelinesOcultos } from './visibilidade-pipeline.service.js';

vi.mock('../adapters/crm-oportunidades.repository.js', () => ({ buscarOportunidade: vi.fn() }));
vi.mock('../adapters/crm-pipelines.repository.js', () => ({ buscarPipelinesOcultos: vi.fn() }));
vi.mock('../adapters/leads.repository.js', () => ({ buscarPessoasVisiveis: vi.fn() }));

const TENANT = 'tenant-1';
const OCULTOS = ['pipe-oculto'];

describe('visibilidade por pipeline', () => {
  beforeEach(() => {
    vi.mocked(buscarPipelinesOcultos).mockReset();
    vi.mocked(buscarPipelinesOcultos).mockResolvedValue(OCULTOS);
  });

  it.each([ROLES.OPERADOR, ROLES.BOT])('%s não vê os pipelines ocultos', async (papel) => {
    expect(papelComPipelinesOcultos(papel)).toBe(true);
    expect(await pipelinesOcultos(TENANT, papel)).toEqual(OCULTOS);
  });

  it.each([ROLES.DONO, ROLES.MASTER, undefined])(
    '%s vê tudo (nada oculto, sem consultar o banco)',
    async (papel) => {
      expect(papelComPipelinesOcultos(papel)).toBe(false);
      expect(await pipelinesOcultos(TENANT, papel)).toEqual([]);
      expect(buscarPipelinesOcultos).not.toHaveBeenCalled();
    },
  );
});
