import { beforeEach, describe, expect, it, vi } from 'vitest';

import { erroNaoEncontrado } from '#core/errors/app-error.js';
import { garantirFeature } from '#core/tenant/feature-flags.js';
import { moduloAtivo } from '#core/tenant/module-access.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import {
  buscarOportunidadeAbertaNoPipeline,
  comTravaDaSegundaVenda,
} from '../adapters/crm-destino-oportunidade.repository.js';
import {
  buscarOportunidade,
  buscarOportunidadesDaPessoa,
} from '../adapters/crm-oportunidades.repository.js';
import { buscarStatusDoPipeline } from '../adapters/crm-options.repository.js';
import { buscarPipelines } from '../adapters/crm-pipelines.repository.js';
import { buscarLeadPorId } from '../adapters/leads.repository.js';
import { listarUsuariosAtivosComPapel } from '../adapters/usuarios.repository.js';
import {
  ACOES_CRM,
  MOTIVOS_DAS_FERRAMENTAS as MOTIVOS,
  TIPO_DO_FUNIL_DE_SERVICO,
  TIPOS_LISTA,
} from '../constants.js';
import { exigir } from './acoes.service.js';
import { garantirPessoaGravavelPeloBot, moverOportunidade } from './api-publica.service.js';
import {
  abrirCardDeServico,
  atribuirResponsavel,
  criarTarefa,
  moverEtapaDaOportunidade,
  oportunidadeDoPedido,
  resolverMovimentoDeEtapa,
} from './api-publica-ferramentas.service.js';
import { etapaParaOBotNaConfiguracao } from './api-publica-gatilhos.service.js';
import { registrarTarefaUmaVez } from './atividades.service.js';
import { etapaDeEntradaDoFunil } from './entrada-funil.service.js';
import { obterSchemaCampos } from './field-schema.service.js';
import { atualizarLeadExistente } from './leads.service.js';
import { criarOportunidade, editarOportunidade } from './oportunidades.service.js';
import { garantirOportunidadeVisivel, pipelinesOcultos } from './visibilidade-pipeline.service.js';

vi.mock('#core/db/tenantClient.js', () => ({ getTenantClient: vi.fn() }));

vi.mock('#core/tenant/feature-flags.js', () => ({
  featureAtiva: vi.fn(),
  garantirFeature: vi.fn(),
}));

vi.mock('#core/tenant/module-access.js', () => ({ moduloAtivo: vi.fn() }));

vi.mock('../adapters/crm-destino-oportunidade.repository.js', () => ({
  buscarOportunidadeAbertaNoPipeline: vi.fn(),
  comTravaDaSegundaVenda: vi.fn(),
}));

vi.mock('../adapters/crm-oportunidades.repository.js', () => ({
  buscarOportunidade: vi.fn(),
  buscarOportunidadesDaPessoa: vi.fn(),
  buscarOportunidadesAbertasDasPessoas: vi.fn(),
}));

vi.mock('../adapters/crm-options.repository.js', () => ({ buscarStatusDoPipeline: vi.fn() }));
vi.mock('../adapters/crm-pipelines.repository.js', () => ({ buscarPipelines: vi.fn() }));
vi.mock('../adapters/leads.repository.js', () => ({ buscarLeadPorId: vi.fn() }));
vi.mock('../adapters/usuarios.repository.js', () => ({ listarUsuariosAtivosComPapel: vi.fn() }));
vi.mock('./acoes.service.js', () => ({ exigir: vi.fn() }));
vi.mock('./api-publica-gatilhos.service.js', () => ({ etapaParaOBotNaConfiguracao: vi.fn() }));

vi.mock('./api-publica.service.js', async (importOriginal) => ({
  ...(await importOriginal()),
  garantirPessoaGravavelPeloBot: vi.fn(),
  moverOportunidade: vi.fn(),
}));

vi.mock('./atividades.service.js', () => ({ registrarTarefaUmaVez: vi.fn() }));
vi.mock('./entrada-funil.service.js', () => ({ etapaDeEntradaDoFunil: vi.fn() }));
vi.mock('./field-schema.service.js', () => ({ obterSchemaCampos: vi.fn() }));
vi.mock('./leads.service.js', () => ({ atualizarLeadExistente: vi.fn() }));

vi.mock('./oportunidades.service.js', () => ({
  criarOportunidade: vi.fn(),
  editarOportunidade: vi.fn(),
}));

vi.mock('./visibilidade-pipeline.service.js', () => ({
  garantirOportunidadeVisivel: vi.fn(),
  garantirPessoaVisivel: vi.fn(),
  pipelinesOcultos: vi.fn(),
}));

const TENANT = '00000000-0000-4000-8000-000000000001';
const BOT = '00000000-0000-4000-8000-000000000002';
const PESSOA = '00000000-0000-4000-8000-000000000003';
const DEAL = '00000000-0000-4000-8000-000000000004';
const VENDEDOR = '00000000-0000-4000-8000-000000000005';
const PIPELINE = '00000000-0000-4000-8000-000000000006';
const ESTRANHO = '00000000-0000-4000-8000-000000000009';
const ator = { tenantId: TENANT, usuarioId: BOT, papel: ROLES.BOT, origem: 'bot' };
const deal = {
  id: DEAL,
  lead_id: PESSOA,
  pipeline_id: PIPELINE,
  status: 'novo',
  status_category: 'aberto',
  updated_at: new Date('2026-12-01T10:00:00.000Z'),
  owner_id: null,
};
const etapa = (key, label, category = 'aberto', ativo = true) => ({
  key,
  label,
  category,
  ativo,
});
const ETAPAS = [
  etapa('novo', 'Novo'),
  etapa('proposta', 'Proposta enviada'),
  etapa('ganho', 'Ganho', 'ganho'),
  etapa('perdido', 'Perdido', 'perdido'),
  etapa('velha', 'Velha', 'aberto', false),
];

beforeEach(() => {
  vi.resetAllMocks();
  moduloAtivo.mockResolvedValue(true);
  pipelinesOcultos.mockResolvedValue([]);
  buscarOportunidade.mockResolvedValue(deal);
  buscarOportunidadesDaPessoa.mockResolvedValue([deal]);
  buscarStatusDoPipeline.mockResolvedValue(ETAPAS);
  etapaParaOBotNaConfiguracao.mockResolvedValue(false);

  listarUsuariosAtivosComPapel.mockResolvedValue([
    { id: VENDEDOR, nome: 'Vendedor', role: ROLES.OPERADOR },
    { id: BOT, nome: 'Bot', role: ROLES.BOT },
  ]);

  moverOportunidade.mockResolvedValue({ conflito: false, avisos: [] });
});

describe('oportunidadeDoPedido', () => {
  it('negócio de outra pessoa: 404', async () => {
    await expect(
      oportunidadeDoPedido(ator, { oportunidadeId: DEAL, pessoaId: ESTRANHO }),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.NOT_FOUND });

    expect(garantirOportunidadeVisivel).toHaveBeenCalledWith(TENANT, DEAL, ROLES.BOT);
  });

  it('sem id e sem pessoa: 404', async () => {
    await expect(oportunidadeDoPedido(ator, {})).rejects.toMatchObject({
      statusCode: HTTP_STATUS.NOT_FOUND,
    });
  });

  it('ignora fechados, arquivados e funis ocultos', async () => {
    pipelinesOcultos.mockResolvedValue(['oculto']);

    buscarOportunidadesDaPessoa.mockResolvedValue([
      { ...deal, id: 'a', status_category: 'ganho' },
      { ...deal, id: 'b', archived_at: new Date() },
      { ...deal, id: 'c', pipeline_id: 'oculto' },
      deal,
    ]);

    await expect(oportunidadeDoPedido(ator, { pessoaId: PESSOA })).resolves.toBe(deal);
  });

  it.each([
    [[], MOTIVOS.SEM_OPORTUNIDADE_ABERTA],
    [[deal, { ...deal, id: ESTRANHO }], MOTIVOS.OPORTUNIDADE_AMBIGUA],
  ])('zero ou várias abertas: 409 com motivo', async (lista, motivo) => {
    buscarOportunidadesDaPessoa.mockResolvedValue(lista);

    await expect(oportunidadeDoPedido(ator, { pessoaId: PESSOA })).rejects.toMatchObject({
      statusCode: HTTP_STATUS.CONFLICT,
      details: { motivo },
    });
  });
});

describe('resolverMovimentoDeEtapa', () => {
  it('acha pelo nome sem acento nem caixa e não grava', async () => {
    await expect(
      resolverMovimentoDeEtapa(ator, { pessoaId: PESSOA, etapa: 'PROPOSTA ENVIADA' }),
    ).resolves.toMatchObject({
      para: { key: 'proposta' },
      mudou: true,
      exigeConfirmacaoHumana: false,
    });

    expect(moverOportunidade).not.toHaveBeenCalled();
  });

  it.each(['inexistente', 'velha'])('etapa %s: 400 etapa_inexistente', async (pedida) => {
    await expect(
      resolverMovimentoDeEtapa(ator, { pessoaId: PESSOA, etapa: pedida }),
    ).rejects.toMatchObject({
      statusCode: HTTP_STATUS.BAD_REQUEST,
      details: { motivo: MOTIVOS.ETAPA_INEXISTENTE },
    });
  });

  it('nome repetido: etapa ambígua', async () => {
    buscarStatusDoPipeline.mockResolvedValue([etapa('a', 'Igual'), etapa('b', 'Igual')]);

    await expect(
      resolverMovimentoDeEtapa(ator, { pessoaId: PESSOA, etapa: 'igual' }),
    ).rejects.toMatchObject({ details: { motivo: MOTIVOS.ETAPA_AMBIGUA } });
  });

  it('CRM desligado: 403', async () => {
    moduloAtivo.mockResolvedValue(false);

    await expect(
      resolverMovimentoDeEtapa(ator, { pessoaId: PESSOA, etapa: 'novo' }),
    ).rejects.toMatchObject({ code: ERROR_CODES.MODULE_NOT_ENABLED });
  });
});

describe('moverEtapaDaOportunidade', () => {
  const mover = (nome, aprovacao) =>
    moverEtapaDaOportunidade(ator, { pessoaId: PESSOA, etapa: nome }, aprovacao);

  it('move com a versão lida', async () => {
    await expect(mover('proposta')).resolves.toMatchObject({ mudou: true, pararBot: false });

    expect(exigir).toHaveBeenCalledWith(expect.anything(), ACOES_CRM.OPORTUNIDADE_MOVER);

    expect(moverOportunidade).toHaveBeenCalledWith(expect.anything(), DEAL, {
      statusKey: 'proposta',
      expectedUpdatedAt: deal.updated_at.toISOString(),
    });
  });

  it('mesma etapa não grava', async () => {
    await expect(mover('novo')).resolves.toMatchObject({ mudou: false });
    expect(moverOportunidade).not.toHaveBeenCalled();
  });

  it('sem a permissão nada é movido', async () => {
    exigir.mockRejectedValue(erroNaoEncontrado('negado'));

    await expect(mover('proposta')).rejects.toThrow();
    expect(moverOportunidade).not.toHaveBeenCalled();
  });

  it.each([{}, { aprovadoPorId: BOT }, { aprovadoPorId: ESTRANHO }])(
    'ganho sem pessoa aprovando (%j): 409',
    async (aprovacao) => {
      await expect(mover('ganho', aprovacao)).rejects.toMatchObject({
        statusCode: HTTP_STATUS.CONFLICT,
        details: { motivo: MOTIVOS.CONFIRMACAO_HUMANA },
      });

      expect(moverOportunidade).not.toHaveBeenCalled();
    },
  );

  it('ganho aprovado por pessoa da equipe move', async () => {
    await expect(mover('ganho', { aprovadoPorId: VENDEDOR })).resolves.toMatchObject({
      mudou: true,
    });
  });

  it('etapa que para o bot exige aprovação e sinaliza pararBot', async () => {
    etapaParaOBotNaConfiguracao.mockResolvedValue(true);

    await expect(mover('proposta')).rejects.toMatchObject({
      statusCode: HTTP_STATUS.CONFLICT,
    });

    await expect(mover('proposta', { aprovadoPorId: VENDEDOR })).resolves.toMatchObject({
      pararBot: true,
    });
  });

  it('perdido exige motivo válido da lista do tenant', async () => {
    obterSchemaCampos.mockResolvedValue({
      listas: { [TIPOS_LISTA.MOTIVO_PERDA]: [{ key: 'preco', label: 'Preço', ativo: true }] },
    });

    const pedir = (motivoPerda) =>
      moverEtapaDaOportunidade(
        ator,
        { pessoaId: PESSOA, etapa: 'perdido', motivoPerda },
        { aprovadoPorId: VENDEDOR },
      );

    await expect(pedir(null)).rejects.toMatchObject({ statusCode: HTTP_STATUS.BAD_REQUEST });
    await expect(pedir('outro')).rejects.toMatchObject({ statusCode: HTTP_STATUS.BAD_REQUEST });
    await pedir('preco');

    expect(moverOportunidade).toHaveBeenCalledWith(
      expect.anything(),
      DEAL,
      expect.objectContaining({ campos: { motivoPerda: 'preco' } }),
    );
  });
});

describe('criarTarefa', () => {
  const entrada = { titulo: 'Ligar', prazo: '2026-12-30', chave: 'k1' };

  beforeEach(() => {
    registrarTarefaUmaVez.mockResolvedValue({
      atividade: { id: 'a', titulo: 'Ligar', agendadaPara: null },
      criada: true,
    });
  });

  it('registra no tenant com a referência da chave e o responsável nas notas', async () => {
    const resposta = await criarTarefa(ator, PESSOA, { ...entrada, responsavelId: VENDEDOR });

    expect(resposta.tarefa.responsavel).toEqual({ id: VENDEDOR, nome: 'Vendedor' });
    expect(garantirFeature).toHaveBeenCalled();
    expect(exigir).toHaveBeenCalledWith(expect.anything(), ACOES_CRM.RESPONSAVEL_ATRIBUIR);
    expect(garantirPessoaGravavelPeloBot).toHaveBeenCalledWith(expect.anything(), PESSOA);

    expect(registrarTarefaUmaVez).toHaveBeenCalledWith(
      TENANT,
      PESSOA,
      expect.objectContaining({ notas: 'Responsável: Vendedor\nRef.: tarefa:k1' }),
      BOT,
    );
  });

  it('o BOT não pode ser o responsável', async () => {
    await expect(
      criarTarefa(ator, PESSOA, { ...entrada, responsavelId: BOT }),
    ).rejects.toMatchObject({
      statusCode: HTTP_STATUS.BAD_REQUEST,
      details: { motivo: MOTIVOS.RESPONSAVEL_INVALIDO },
    });

    expect(registrarTarefaUmaVez).not.toHaveBeenCalled();
  });
});

describe('atribuirResponsavel', () => {
  it('troca o dono do negócio aberto', async () => {
    await expect(
      atribuirResponsavel(ator, PESSOA, { responsavelId: VENDEDOR }),
    ).resolves.toMatchObject({ alvo: 'oportunidade', mudou: true, oportunidadeId: DEAL });

    expect(editarOportunidade).toHaveBeenCalledWith(
      TENANT,
      DEAL,
      { responsavelId: VENDEDOR },
      BOT,
      { papel: ROLES.BOT },
    );
  });

  it('já é o responsável do negócio: nada gravado', async () => {
    buscarOportunidadesDaPessoa.mockResolvedValue([{ ...deal, owner_id: VENDEDOR }]);

    await expect(
      atribuirResponsavel(ator, PESSOA, { responsavelId: VENDEDOR }),
    ).resolves.toMatchObject({ mudou: false });

    expect(editarOportunidade).not.toHaveBeenCalled();
  });

  it('alvo pessoa: grava só se mudar', async () => {
    buscarLeadPorId.mockResolvedValueOnce({ usuario_responsavel_id: null });
    buscarLeadPorId.mockResolvedValueOnce({ usuario_responsavel_id: VENDEDOR });

    const pedido = { responsavelId: VENDEDOR, alvo: 'pessoa' };

    await expect(atribuirResponsavel(ator, PESSOA, pedido)).resolves.toMatchObject({
      mudou: true,
    });

    await expect(atribuirResponsavel(ator, PESSOA, pedido)).resolves.toMatchObject({
      mudou: false,
    });

    expect(atualizarLeadExistente).toHaveBeenCalledTimes(1);
  });

  it('usuário de outro tenant: 400', async () => {
    await expect(
      atribuirResponsavel(ator, PESSOA, { responsavelId: ESTRANHO }),
    ).rejects.toMatchObject({ details: { motivo: MOTIVOS.RESPONSAVEL_INVALIDO } });

    expect(listarUsuariosAtivosComPapel).toHaveBeenCalledWith(TENANT);
  });
});

describe('abrirCardDeServico', () => {
  const funil = { id: PIPELINE, nome: 'Suporte', tipo: TIPO_DO_FUNIL_DE_SERVICO, ativo: true };
  const abrir = () => abrirCardDeServico(ator, PESSOA, { funil: 'suporte' });

  beforeEach(() => {
    buscarPipelines.mockResolvedValue([funil]);

    comTravaDaSegundaVenda.mockImplementation(async (_t, _c, executar) => ({
      travado: true,
      valor: await executar(),
    }));
  });

  it('reaproveita o card aberto', async () => {
    buscarOportunidadeAbertaNoPipeline.mockResolvedValue({ id: DEAL, status: 'novo' });

    await expect(abrir()).resolves.toMatchObject({ criada: false, funil: { id: PIPELINE } });
    expect(criarOportunidade).not.toHaveBeenCalled();
  });

  it('cria na etapa de entrada', async () => {
    etapaDeEntradaDoFunil.mockResolvedValue('entrada');
    criarOportunidade.mockResolvedValue({ id: DEAL, status: 'entrada' });

    await expect(abrir()).resolves.toMatchObject({
      criada: true,
      oportunidade: { etapa: 'entrada' },
    });

    expect(exigir).toHaveBeenCalledWith(expect.anything(), ACOES_CRM.OPORTUNIDADE_CRIAR);

    expect(criarOportunidade).toHaveBeenCalledWith(
      TENANT,
      PESSOA,
      expect.objectContaining({ pipelineId: PIPELINE, status: 'entrada' }),
      BOT,
      { papel: ROLES.BOT },
    );
  });

  it.each([
    ['oculto', {}, [PIPELINE]],
    ['inativo', { ativo: false }, []],
    ['de vendas', { tipo: 'sales' }, []],
  ])('funil %s: 404 funil indisponível', async (_nome, extra, ocultos) => {
    buscarPipelines.mockResolvedValue([{ ...funil, ...extra }]);
    pipelinesOcultos.mockResolvedValue(ocultos);

    await expect(abrir()).rejects.toMatchObject({
      statusCode: HTTP_STATUS.NOT_FOUND,
      details: { motivo: MOTIVOS.FUNIL_INDISPONIVEL },
    });
  });

  it('trava ocupada: 409', async () => {
    comTravaDaSegundaVenda.mockResolvedValue({ travado: false });

    await expect(abrir()).rejects.toMatchObject({ statusCode: HTTP_STATUS.CONFLICT });
  });
});
