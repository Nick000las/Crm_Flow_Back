/* eslint-disable no-magic-numbers -- posições, limites e contagens de fixture */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('#core/registry/modules.js', () => ({ obterApiPublica: vi.fn() }));
vi.mock('#core/tenant/feature-flags.js', () => ({ featureAtiva: vi.fn() }));
vi.mock('#core/tenant/module-access.js', () => ({ moduloAtivo: vi.fn() }));

vi.mock('#modules/nucleo/atendimento/conhecimento/campos-do-crm.js', () => ({
  lerCamposLiberadosAoBot: vi.fn(),
}));

vi.mock('#modules/nucleo/atendimento/etiquetas/adapters/etiquetas.repository.js', () => ({
  listarEtiquetas: vi.fn(),
}));

vi.mock('#modules/nucleo/atendimento/ferramentas/adapters/ferramentas.repository.js', () => ({
  lerAutonomiasDoTenant: vi.fn(),
}));

vi.mock('#modules/nucleo/atendimento/roteamento/roteamento.publico.js', () => ({
  listarFilasParaFiltro: vi.fn(),
}));

vi.mock('#modules/nucleo/atendimento/ferramentas/catalogo.js', () => ({
  listarFerramentas: () => [
    {
      nome: 'etiquetar',
      descricao: 'd',
      entrada: { shape: { etiqueta: {}, remover: {} } },
      modulo: 'atendimento',
      feature: null,
      autonomiaMaxima: 'autonomo',
    },
    {
      nome: 'atribuir_responsavel',
      descricao: 'd',
      entrada: { shape: { alvo: {} } },
      modulo: 'crm',
      feature: null,
      autonomiaMaxima: 'sombra',
    },
    {
      nome: 'agendar_horario',
      descricao: 'd',
      entrada: { shape: { servico: {}, inicio: {} } },
      modulo: 'agenda',
      feature: 'agenda.base',
      autonomiaMaxima: 'autonomo',
    },
  ],
}));

const { obterApiPublica } = await import('#core/registry/modules.js');
const { featureAtiva } = await import('#core/tenant/feature-flags.js');
const { moduloAtivo } = await import('#core/tenant/module-access.js');
const { lerCamposLiberadosAoBot } =
  await import('#modules/nucleo/atendimento/conhecimento/campos-do-crm.js');
const { listarEtiquetas } =
  await import('#modules/nucleo/atendimento/etiquetas/adapters/etiquetas.repository.js');
const { lerAutonomiasDoTenant } =
  await import('#modules/nucleo/atendimento/ferramentas/adapters/ferramentas.repository.js');
const { listarFilasParaFiltro } =
  await import('#modules/nucleo/atendimento/roteamento/roteamento.publico.js');
const { obterCatalogoDoFluxo } = await import('./catalogo-do-fluxo.service.js');

const listarEtapasDosFunis = vi.fn();
const listarServicosParaRotina = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  obterApiPublica.mockReturnValue({ listarEtapasDosFunis, listarServicosParaRotina });
  featureAtiva.mockResolvedValue(true);
  moduloAtivo.mockResolvedValue(true);

  lerCamposLiberadosAoBot.mockResolvedValue({
    motivo: null,
    podeGravar: true,
    campos: [{ chave: 'cidade', rotulo: 'Cidade', tipo: 'text', sensivel: false, opcoes: null }],
  });

  listarEtiquetas.mockResolvedValue([{ id: 'e1', nome: 'Urgente', cor: 'azul', ativa: true }]);
  listarFilasParaFiltro.mockResolvedValue([{ id: 'f1', nome: 'Geral', padrao: true }]);
  lerAutonomiasDoTenant.mockResolvedValue(new Map([['atribuir_responsavel', 'autonomo']]));

  listarEtapasDosFunis.mockResolvedValue({
    funis: [
      {
        id: 'p1',
        nome: 'Vendas',
        tipo: 'vendas',
        etapas: [{ chave: 'novo', nome: 'Novo', categoria: 'open' }],
      },
    ],
  });

  listarServicosParaRotina.mockResolvedValue([{ id: 's1', nome: 'Consulta' }]);
});

describe('obterCatalogoDoFluxo', () => {
  it('devolve só o contrato, com a autonomia do tenant até o teto', async () => {
    const { limites, ...catalogo } = await obterCatalogoDoFluxo('t-1');

    expect(catalogo).toEqual({
      ferramentas: [
        {
          nome: 'etiquetar',
          titulo: 'Pôr etiqueta na conversa',
          tipoDeNo: 'crm_action',
          autonomiaMaxima: 'autonomo',
          autonomiaDoTenant: 'desligado',
          parametros: ['etiquetaId'],
        },
        {
          nome: 'atribuir_responsavel',
          titulo: 'Escolher o responsável',
          tipoDeNo: 'crm_action',
          autonomiaMaxima: 'sombra',
          autonomiaDoTenant: 'sombra',
          parametros: [],
        },
        {
          nome: 'agendar_horario',
          titulo: 'Reservar horário',
          tipoDeNo: 'schedule_action',
          autonomiaMaxima: 'autonomo',
          autonomiaDoTenant: 'desligado',
          parametros: ['servicoId'],
        },
      ],
      funis: [{ id: 'p1', nome: 'Vendas', etapas: [{ chave: 'novo', nome: 'Novo' }] }],
      campos: [{ chave: 'cidade', rotulo: 'Cidade', tipo: 'text' }],
      etiquetas: [{ id: 'e1', nome: 'Urgente' }],
      filas: [{ id: 'f1', nome: 'Geral' }],
      servicos: [{ id: 's1', nome: 'Consulta' }],
    });

    expect(limites).toMatchObject({ nos: 40, arestas: 80, ramos: 5, passos: 4_000 });
    expect(listarEtiquetas).toHaveBeenCalledWith('t-1', { incluirDesativadas: false });
  });

  it('módulo desligado: listas vazias, sem chamar a API dele', async () => {
    moduloAtivo.mockImplementation(async (_, modulo) => modulo === 'atendimento');

    const { ferramentas, funis, servicos } = await obterCatalogoDoFluxo('t-1');

    expect(ferramentas.map((item) => item.nome)).toEqual(['etiquetar']);
    expect([funis, servicos]).toEqual([[], []]);
    expect(obterApiPublica).not.toHaveBeenCalled();
  });

  it('só a flag desligada: a ferramenta fica na lista, como desligada', async () => {
    lerAutonomiasDoTenant.mockResolvedValue(new Map([['agendar_horario', 'autonomo']]));
    featureAtiva.mockResolvedValue(false);

    const { ferramentas } = await obterCatalogoDoFluxo('t-1');

    expect(ferramentas.find((item) => item.nome === 'agendar_horario')).toMatchObject({
      autonomiaDoTenant: 'desligado',
    });
  });

  it('falha de infraestrutura sobe', async () => {
    listarEtiquetas.mockRejectedValue(new Error('banco'));

    await expect(obterCatalogoDoFluxo('t-1')).rejects.toThrow('banco');
  });
});
