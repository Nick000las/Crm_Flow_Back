import { Buffer } from 'node:buffer';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { lerConfiguracao } from '#core/configuracao-tenant/configuracao-tenant.service.js';
import { AppError, erroNaoEncontrado } from '#core/errors/app-error.js';
import { featureAtiva, garantirFeature } from '#core/tenant/feature-flags.js';
import { moduloAtivo } from '#core/tenant/module-access.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import { buscarOportunidadesDaPessoa } from '../adapters/crm-oportunidades.repository.js';
import { buscarStatusDoPipeline } from '../adapters/crm-options.repository.js';
import {
  buscarItensDoCatalogoPorIds,
  listarUltimosOrcamentosDosNegocios,
} from '../adapters/crm-orcamentos.repository.js';
import { listarUsuariosAtivosComPapel } from '../adapters/usuarios.repository.js';
import {
  ACOES_CRM,
  MOTIVOS_DA_ETAPA_DO_ACEITE as ETAPA_MOTIVOS,
  MOTIVOS_ORCAMENTO_DO_BOT as MOTIVOS,
} from '../constants.js';
import { exigir } from './acoes.service.js';
import { garantirPessoaGravavelPeloBot } from './api-publica.service.js';
import {
  moverEtapaDaOportunidade,
  oportunidadeDoPedido,
} from './api-publica-ferramentas.service.js';
import {
  etapaDoAceiteDoFunil,
  lerOrcamentoVigenteDaPessoa,
  marcarOrcamentoEnviado,
  montarOrcamentoPeloBot,
  orcamentoMinimo,
  prepararEnvioDoOrcamento,
  previaDoAceiteDoOrcamento,
  previaDoOrcamentoDoBot,
  registrarAceiteDoOrcamento,
} from './api-publica-orcamentos-do-bot.service.js';
import {
  criarOrcamento,
  editarOrcamento,
  hojeDoTenant,
  lerTetoDeDesconto,
  mudarSituacaoDoOrcamento,
  obterOrcamento,
} from './orcamentos.service.js';
import { pipelinesOcultos } from './visibilidade-pipeline.service.js';

vi.mock('#core/db/tenantClient.js', () => ({ getTenantClient: vi.fn() }));

vi.mock('#core/configuracao-tenant/configuracao-tenant.service.js', () => ({
  lerConfiguracao: vi.fn(),
}));

vi.mock('#core/tenant/feature-flags.js', () => ({
  featureAtiva: vi.fn(),
  garantirFeature: vi.fn(),
}));

vi.mock('#core/tenant/module-access.js', () => ({ moduloAtivo: vi.fn() }));

vi.mock('../adapters/crm-oportunidades.repository.js', () => ({
  buscarOportunidadesDaPessoa: vi.fn(),
  buscarOportunidade: vi.fn(),
  buscarOportunidadesAbertasDasPessoas: vi.fn(),
}));

vi.mock('../adapters/crm-options.repository.js', () => ({ buscarStatusDoPipeline: vi.fn() }));

vi.mock('../adapters/crm-orcamento-pdf.repository.js', () => ({
  buscarMarcaDoTenant: vi.fn(),
  buscarPessoaDoNegocio: vi.fn(),
}));

vi.mock('../adapters/crm-orcamentos.repository.js', () => ({
  buscarItensDoCatalogoPorIds: vi.fn(),
  listarUltimosOrcamentosDosNegocios: vi.fn(),
}));

vi.mock('../adapters/usuarios.repository.js', () => ({ listarUsuariosAtivosComPapel: vi.fn() }));
vi.mock('./acoes.service.js', () => ({ exigir: vi.fn() }));

vi.mock('./api-publica.service.js', async (importOriginal) => ({
  ...(await importOriginal()),
  garantirPessoaGravavelPeloBot: vi.fn(),
}));

vi.mock('./api-publica-ferramentas.service.js', () => ({
  moverEtapaDaOportunidade: vi.fn(),
  oportunidadeDoPedido: vi.fn(),
}));

vi.mock('./forecast.service.js', () => ({ fusoDoTenant: vi.fn() }));

vi.mock('./orcamento-pdf.service.js', () => ({
  gerarPdfComLimite: vi.fn(async (gerar) => gerar()),
  gerarPdfDoOrcamento: vi.fn(async () => Buffer.from('pdf')),
}));

vi.mock('./orcamento-pdf-dados.service.js', () => ({
  marcaDoTenant: vi.fn(),
  nomeDoArquivoDoOrcamento: vi.fn(() => 'orcamento.pdf'),
}));

vi.mock('./orcamentos.service.js', () => ({
  criarOrcamento: vi.fn(),
  editarOrcamento: vi.fn(),
  hojeDoTenant: vi.fn(),
  lerTetoDeDesconto: vi.fn(),
  mudarSituacaoDoOrcamento: vi.fn(),
  obterOrcamento: vi.fn(),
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
const ORC = '00000000-0000-4000-8000-000000000005';
const ITEM = '00000000-0000-4000-8000-000000000006';
const DONO = '00000000-0000-4000-8000-000000000007';
const ESTRANHO = '00000000-0000-4000-8000-000000000009';
const NUMERO = 7;
const VERSAO = 2;
const CEM = 100;
const QUANTIDADE = 2;
const TOTAL_DA_PREVIA = 2000;
const DESCONTO_ALTO = 90;
const ator = { tenantId: TENANT, usuarioId: BOT, papel: ROLES.BOT, origem: 'bot' };
const deal = {
  id: DEAL,
  lead_id: PESSOA,
  pipeline_id: 'p',
  status: 'novo',
  status_category: 'aberto',
};
const orcamento = (extra = {}) => ({
  id: ORC,
  oportunidadeId: DEAL,
  numero: NUMERO,
  situacao: 'enviado',
  situacaoGravada: 'enviado',
  validade: '2027-01-08',
  versao: VERSAO,
  descontoGeralPercentual: 0,
  observacoes: 'interna',
  itens: [{ nome: 'A', quantidade: 1, totalCentavos: CEM, descontoPercentual: 0 }],
  subtotalCentavos: CEM,
  descontoCentavos: 0,
  totalCentavos: CEM,
  ...extra,
});
const rascunho = (extra) =>
  orcamento({ situacao: 'rascunho', situacaoGravada: 'rascunho', ...extra });
const catalogo = (extra = {}) => ({
  id: ITEM,
  nome: 'A',
  ativo: true,
  preco_centavos: '1000',
  a_partir_de: false,
  ...extra,
});
const pedido = { itens: [{ catalogoItemId: ITEM, quantidade: QUANTIDADE }] };
const alvo = { pessoaId: PESSOA, orcamentoId: ORC };

beforeEach(() => {
  vi.resetAllMocks();
  moduloAtivo.mockResolvedValue(true);
  featureAtiva.mockResolvedValue(true);
  pipelinesOcultos.mockResolvedValue([]);
  buscarOportunidadesDaPessoa.mockResolvedValue([deal]);
  buscarItensDoCatalogoPorIds.mockResolvedValue([catalogo()]);
  oportunidadeDoPedido.mockResolvedValue(deal);
  hojeDoTenant.mockResolvedValue('2026-12-24');
  obterOrcamento.mockResolvedValue(orcamento());
});

describe('orcamentoMinimo', () => {
  it('não leva observação nem dado interno', () => {
    const minimo = orcamentoMinimo(orcamento());

    expect(minimo).not.toHaveProperty('observacoes');
    expect(minimo).not.toHaveProperty('versao');
    expect(minimo.itens).toEqual([{ nome: 'A', quantidade: 1, totalCentavos: CEM }]);
  });
});

describe('lerOrcamentoVigenteDaPessoa', () => {
  const ler = () => lerOrcamentoVigenteDaPessoa(ator, PESSOA);

  beforeEach(() => {
    listarUltimosOrcamentosDosNegocios.mockResolvedValue([{ id: ORC }]);
  });

  it('devolve o mais recente do único negócio aberto', async () => {
    await expect(ler()).resolves.toMatchObject({ id: ORC, numero: NUMERO });
    expect(exigir).toHaveBeenCalledWith(expect.anything(), ACOES_CRM.PESSOA_LER);
    expect(listarUltimosOrcamentosDosNegocios).toHaveBeenCalledWith(TENANT, [DEAL]);
  });

  it.each([
    ['flag desligada', () => featureAtiva.mockResolvedValue(false)],
    ['nenhum negócio', () => buscarOportunidadesDaPessoa.mockResolvedValue([])],
    ['dois negócios', () => buscarOportunidadesDaPessoa.mockResolvedValue([deal, deal])],
    ['funil oculto', () => pipelinesOcultos.mockResolvedValue(['p'])],
    ['sem orçamento', () => listarUltimosOrcamentosDosNegocios.mockResolvedValue([])],
    ['expirado', () => obterOrcamento.mockResolvedValue(orcamento({ situacao: 'expirado' }))],
  ])('%s: null', async (_nome, preparar) => {
    preparar();

    await expect(ler()).resolves.toBeNull();
  });
});

describe('previaDoOrcamentoDoBot', () => {
  it('usa o preço do catálogo do tenant', async () => {
    await expect(previaDoOrcamentoDoBot(ator, pedido)).resolves.toMatchObject({
      totalCentavos: TOTAL_DA_PREVIA,
      teto: { cabe: true },
    });

    expect(buscarItensDoCatalogoPorIds).toHaveBeenCalledWith(TENANT, [ITEM]);
    expect(exigir).toHaveBeenCalledWith(expect.anything(), ACOES_CRM.ORCAMENTO_CRIAR);
    expect(lerTetoDeDesconto).not.toHaveBeenCalled();
  });

  it('entrada com preço: 400', async () => {
    await expect(
      previaDoOrcamentoDoBot(ator, {
        itens: [{ ...pedido.itens[0], precoUnitarioCentavos: 1 }],
      }),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.BAD_REQUEST });
  });

  it.each([
    ['de outro tenant', []],
    ['inativo', [catalogo({ ativo: false })]],
    ['sem preço', [catalogo({ preco_centavos: null })]],
    ['a partir de', [catalogo({ a_partir_de: true })]],
  ])('item %s: 400 item_fora_do_catalogo', async (_nome, linhas) => {
    buscarItensDoCatalogoPorIds.mockResolvedValue(linhas);

    await expect(previaDoOrcamentoDoBot(ator, pedido)).rejects.toMatchObject({
      statusCode: HTTP_STATUS.BAD_REQUEST,
      details: { motivo: MOTIVOS.ITEM_FORA_DO_CATALOGO },
    });
  });
});

describe('montarOrcamentoPeloBot', () => {
  const montar = (extra) => montarOrcamentoPeloBot(ator, { ...pedido, pessoaId: PESSOA, ...extra });

  beforeEach(() => {
    criarOrcamento.mockResolvedValue({ id: ORC });
    editarOrcamento.mockResolvedValue({ id: ORC });
    listarUsuariosAtivosComPapel.mockResolvedValue([{ id: DONO, role: ROLES.DONO }]);
  });

  it('cria rascunho sem exceder o teto, para pessoa gravável', async () => {
    await expect(montar()).resolves.toMatchObject({ criado: true });
    expect(garantirPessoaGravavelPeloBot).toHaveBeenCalledWith(expect.anything(), PESSOA);

    expect(criarOrcamento).toHaveBeenCalledWith(
      TENANT,
      DEAL,
      expect.objectContaining({ excederTeto: false, validade: '2027-01-08' }),
      { usuarioId: BOT, papel: ROLES.BOT, donoQueAprovou: null },
    );
  });

  it('aprovador que não é DONO ativo: 403', async () => {
    await expect(montar({ donoQueAprovou: ESTRANHO })).rejects.toMatchObject({
      statusCode: HTTP_STATUS.FORBIDDEN,
      details: { motivo: MOTIVOS.APROVADOR_INVALIDO },
    });

    expect(criarOrcamento).not.toHaveBeenCalled();
  });

  it('DONO aprovou: libera o teto e fica como autor da exceção', async () => {
    await montar({ donoQueAprovou: DONO });

    expect(criarOrcamento).toHaveBeenCalledWith(
      TENANT,
      DEAL,
      expect.objectContaining({ excederTeto: true }),
      expect.objectContaining({ donoQueAprovou: DONO }),
    );
  });

  it('edita o rascunho vencido com validade nova e a mesma versão', async () => {
    obterOrcamento.mockResolvedValue(rascunho({ validade: '2026-12-01' }));

    await expect(montar({ orcamentoId: ORC })).resolves.toMatchObject({ criado: false });
    expect(obterOrcamento).toHaveBeenCalledWith(TENANT, { orcamentoId: ORC, dealId: DEAL });

    expect(editarOrcamento).toHaveBeenCalledWith(
      TENANT,
      { dealId: DEAL, orcamentoId: ORC },
      expect.objectContaining({ validade: '2027-01-08', versao: VERSAO }),
      expect.anything(),
    );
  });

  it('orçamento já enviado não é editado: cria outro', async () => {
    await montar({ orcamentoId: ORC });

    expect(editarOrcamento).not.toHaveBeenCalled();
    expect(criarOrcamento).toHaveBeenCalled();
  });
});

describe('prepararEnvioDoOrcamento', () => {
  const preparar = () => prepararEnvioDoOrcamento(ator, alvo);

  it('gera o PDF sem gravar nada', async () => {
    await expect(preparar()).resolves.toMatchObject({
      orcamento: { id: ORC, versao: VERSAO },
      pdf: { nomeDoArquivo: 'orcamento.pdf', mime: 'application/pdf' },
    });

    expect(exigir).toHaveBeenCalledWith(expect.anything(), ACOES_CRM.ORCAMENTO_ENVIAR);
    expect(mudarSituacaoDoOrcamento).not.toHaveBeenCalled();
  });

  it('orçamento de outra pessoa: 404', async () => {
    buscarOportunidadesDaPessoa.mockResolvedValue([]);

    await expect(preparar()).rejects.toMatchObject({ statusCode: HTTP_STATUS.NOT_FOUND });
  });

  it.each([
    ['expirado', orcamento({ situacao: 'expirado' })],
    ['sem itens', orcamento({ itens: [] })],
    ['acima do teto', rascunho({ descontoGeralPercentual: DESCONTO_ALTO })],
  ])('%s: 409 não enviável', async (_nome, linha) => {
    obterOrcamento.mockResolvedValue(linha);
    lerTetoDeDesconto.mockResolvedValue({ padraoPercentual: 0, porProduto: new Map() });

    await expect(preparar()).rejects.toMatchObject({
      statusCode: HTTP_STATUS.CONFLICT,
      details: { motivo: MOTIVOS.NAO_ENVIAVEL },
    });
  });
});

describe('marcarOrcamentoEnviado', () => {
  const marcar = () => marcarOrcamentoEnviado(ator, { orcamentoId: ORC, versao: VERSAO });

  it('passa o rascunho a enviado com a versão enviada', async () => {
    obterOrcamento.mockResolvedValue(rascunho());
    mudarSituacaoDoOrcamento.mockResolvedValue(orcamento());

    await expect(marcar()).resolves.toMatchObject({ marcado: true });

    expect(mudarSituacaoDoOrcamento).toHaveBeenCalledWith(
      TENANT,
      { dealId: DEAL, orcamentoId: ORC },
      { situacao: 'enviado', versao: VERSAO },
      { usuarioId: BOT, papel: ROLES.BOT },
    );
  });

  it('já enviado: nada muda', async () => {
    await expect(marcar()).resolves.toMatchObject({ marcado: false });
    expect(mudarSituacaoDoOrcamento).not.toHaveBeenCalled();
  });
});

describe('etapaDoAceiteDoFunil', () => {
  const ler = () => etapaDoAceiteDoFunil(TENANT, 'p');
  const configurada = { etapas: [{ pipelineId: 'p', etapa: 'ok' }] };

  it('não configurada ou configuração ilegível', async () => {
    lerConfiguracao.mockRejectedValue(new Error('x'));

    await expect(ler()).resolves.toEqual({ etapa: null, motivo: ETAPA_MOTIVOS.NAO_CONFIGURADA });
  });

  it.each([
    ['inativa', { ativo: false, category: 'aberto' }],
    ['de perda', { ativo: true, category: 'perdido' }],
  ])('etapa %s: inválida', async (_nome, extra) => {
    lerConfiguracao.mockResolvedValue(configurada);
    buscarStatusDoPipeline.mockResolvedValue([{ key: 'ok', ...extra }]);

    await expect(ler()).resolves.toEqual({ etapa: null, motivo: ETAPA_MOTIVOS.INVALIDA });
  });
});

describe('aceite', () => {
  const aceitar = (quem = ator) => registrarAceiteDoOrcamento(quem, alvo);

  beforeEach(() => {
    lerConfiguracao.mockResolvedValue({ etapas: [{ pipelineId: 'p', etapa: 'ok' }] });

    buscarStatusDoPipeline.mockResolvedValue([
      { key: 'ok', label: 'Aceito', category: 'aberto', ativo: true },
    ]);

    mudarSituacaoDoOrcamento.mockResolvedValue(orcamento({ situacao: 'aceito' }));
    moverEtapaDaOportunidade.mockResolvedValue({ mudou: true, para: {}, pararBot: false });
  });

  it('prévia exige orcamento.aceitar e não grava', async () => {
    await expect(previaDoAceiteDoOrcamento(ator, ORC)).resolves.toMatchObject({
      numero: NUMERO,
      etapa: { key: 'ok' },
    });

    expect(exigir).toHaveBeenCalledWith(expect.anything(), ACOES_CRM.ORCAMENTO_ACEITAR);
    expect(mudarSituacaoDoOrcamento).not.toHaveBeenCalled();
  });

  it('só o BOT registra: 403', async () => {
    await expect(aceitar({ ...ator, papel: ROLES.DONO })).rejects.toMatchObject({
      statusCode: HTTP_STATUS.FORBIDDEN,
      code: ERROR_CODES.FORBIDDEN,
    });

    expect(garantirFeature).not.toHaveBeenCalled();
  });

  it('aceita e move o negócio', async () => {
    await expect(aceitar()).resolves.toMatchObject({
      aceitoAgora: true,
      etapa: { movida: true },
    });
  });

  it('já aceito: idempotente, não move', async () => {
    obterOrcamento.mockResolvedValue(orcamento({ situacao: 'aceito', situacaoGravada: 'aceito' }));

    await expect(aceitar()).resolves.toMatchObject({
      aceitoAgora: false,
      etapa: { motivo: ETAPA_MOTIVOS.JA_ACEITO },
    });

    expect(moverEtapaDaOportunidade).not.toHaveBeenCalled();
  });

  it('rascunho ou vencido: 409', async () => {
    obterOrcamento.mockResolvedValue(rascunho());

    await expect(aceitar()).rejects.toMatchObject({
      details: { motivo: MOTIVOS.NAO_ACEITAVEL },
    });
  });

  it('conflito por aceite em paralelo: relê e não move', async () => {
    mudarSituacaoDoOrcamento.mockRejectedValue(
      new AppError({
        statusCode: HTTP_STATUS.CONFLICT,
        code: ERROR_CODES.RESOURCE_CONFLICT,
        message: 'x',
      }),
    );

    obterOrcamento
      .mockResolvedValueOnce(orcamento())
      .mockResolvedValueOnce(orcamento({ situacaoGravada: 'aceito' }));

    await expect(aceitar()).resolves.toMatchObject({ aceitoAgora: false });
    expect(moverEtapaDaOportunidade).not.toHaveBeenCalled();
  });

  it('erro que não é conflito sobe', async () => {
    mudarSituacaoDoOrcamento.mockRejectedValue(erroNaoEncontrado('x'));

    await expect(aceitar()).rejects.toMatchObject({ statusCode: HTTP_STATUS.NOT_FOUND });
  });

  it('movimento recusado mantém o aceite e diz o motivo', async () => {
    moverEtapaDaOportunidade.mockRejectedValue(
      new AppError({
        statusCode: HTTP_STATUS.FORBIDDEN,
        code: ERROR_CODES.FORBIDDEN,
        message: 'x',
      }),
    );

    await expect(aceitar()).resolves.toMatchObject({
      aceitoAgora: true,
      etapa: { movida: false, motivo: ETAPA_MOTIVOS.SEM_PERMISSAO },
    });
  });
});
