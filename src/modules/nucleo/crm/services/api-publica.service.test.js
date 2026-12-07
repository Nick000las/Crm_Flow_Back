import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AppError } from '#core/errors/app-error.js';
import { featureAtiva, garantirFeature } from '#core/tenant/feature-flags.js';
import { moduloAtivo } from '#core/tenant/module-access.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import {
  buscarPessoasParaVinculoNoBanco,
  buscarPessoasPorChaveDeTelefone,
  buscarSituacaoDaPessoa,
  comTravaDoTelefone,
} from '../adapters/crm-api-publica.repository.js';
import { listarItens as listarItensRepository } from '../adapters/crm-catalogo.repository.js';
import { buscarOportunidade } from '../adapters/crm-oportunidades.repository.js';
import { buscarStatusDoPipeline } from '../adapters/crm-options.repository.js';
import { ACOES_CRM, ACOES_DUPLICIDADE, CRM_FEATURES } from '../constants.js';
import { exigir } from './acoes.service.js';
import {
  atualizarCamposPessoa,
  buscarPessoasParaVinculo,
  gerarLinkFormulario,
  identificarOuCriarPessoa,
  identificarPessoa,
  listarCatalogo,
  moverOportunidade,
  podeReceberMarketing,
  registrarOptOut,
} from './api-publica.service.js';
import { obterRegras } from './duplicidade.service.js';
import { criarLinkDoFormulario } from './formulario-links.service.js';
import { atualizarLeadExistente, registrarNovoLead } from './leads.service.js';
import { mudarStatusDaOportunidade } from './oportunidades.service.js';
import { obterSchemaDoPapel } from './permissoes.service.js';
import { pipelinesOcultos } from './visibilidade-pipeline.service.js';

vi.mock('#core/tenant/feature-flags.js', () => ({
  featureAtiva: vi.fn(),
  garantirFeature: vi.fn(),
}));

vi.mock('#core/tenant/module-access.js', () => ({ moduloAtivo: vi.fn() }));

vi.mock('../adapters/crm-api-publica.repository.js', () => ({
  buscarPessoasParaVinculoNoBanco: vi.fn(),
  buscarPessoasPorChaveDeTelefone: vi.fn(),
  buscarSituacaoDaPessoa: vi.fn(),
  comTravaDoTelefone: vi.fn(),
}));

vi.mock('../adapters/crm-catalogo.repository.js', () => ({
  listarItens: vi.fn(),
  buscarItem: vi.fn(),
  buscarItemPorNome: vi.fn(),
  criarItem: vi.fn(),
  atualizarItem: vi.fn(),
  removerItem: vi.fn(),
}));

vi.mock('../adapters/crm-options.repository.js', () => ({ buscarStatusDoPipeline: vi.fn() }));
vi.mock('../adapters/crm-oportunidades.repository.js', () => ({ buscarOportunidade: vi.fn() }));
vi.mock('../adapters/leads.repository.js', () => ({ buscarLeadPorId: vi.fn() }));
vi.mock('./acoes.service.js', () => ({ exigir: vi.fn() }));
vi.mock('./atividades.service.js', () => ({ registrarAtividade: vi.fn() }));
vi.mock('./duplicidade.service.js', () => ({ obterRegras: vi.fn() }));
vi.mock('./formulario-links.service.js', () => ({ criarLinkDoFormulario: vi.fn() }));

vi.mock('./leads.service.js', () => ({
  atualizarLeadExistente: vi.fn(),
  leadParaApi: vi.fn(),
  registrarNovoLead: vi.fn(),
}));

vi.mock('./listas.service.js', () => ({ buscadorDeTags: vi.fn() }));

vi.mock('./oportunidades.service.js', () => ({
  criarOportunidade: vi.fn(),
  listarOportunidadesDaPessoa: vi.fn(),
  mudarStatusDaOportunidade: vi.fn(),
}));

vi.mock('./permissoes.service.js', () => ({
  garantirEscritaPermitida: vi.fn(),
  obterSchemaDoPapel: vi.fn(),
}));

vi.mock('./visibilidade-pipeline.service.js', () => ({
  garantirOportunidadeVisivel: vi.fn(),
  garantirPessoaVisivel: vi.fn(),
  pipelinesOcultos: vi.fn(),
}));

const TENANT = '00000000-0000-4000-8000-000000000001';
const BOT_ID = '00000000-0000-4000-8000-000000000002';
const PESSOA = '00000000-0000-4000-8000-000000000003';
const OUTRA = '00000000-0000-4000-8000-000000000004';
const DEAL = '00000000-0000-4000-8000-000000000005';
const FORM = '00000000-0000-4000-8000-000000000006';
const PIPELINE = '00000000-0000-4000-8000-000000000007';
const ator = { tenantId: TENANT, usuarioId: BOT_ID, papel: ROLES.BOT, origem: 'bot' };
const ATIVA = { arquivada: false, naLixeira: false, anonimizada: false, optOut: false };

beforeEach(() => {
  vi.clearAllMocks();
  moduloAtivo.mockResolvedValue(true);
  featureAtiva.mockResolvedValue(false);
  exigir.mockResolvedValue(undefined);
  buscarPessoasPorChaveDeTelefone.mockResolvedValue([]);
  buscarSituacaoDaPessoa.mockResolvedValue(ATIVA);

  comTravaDoTelefone.mockImplementation(async (_tenant, _chave, executar) => ({
    travado: true,
    valor: await executar(),
  }));
});

describe('entrada', () => {
  it('ator malformado: 400; tenant sem o CRM: 403 MODULE_NOT_ENABLED', async () => {
    await expect(
      identificarPessoa({ ...ator, tenantId: 'x' }, { telefone: '11987654321' }),
    ).rejects.toMatchObject({
      statusCode: HTTP_STATUS.BAD_REQUEST,
      fields: { tenantId: [expect.any(String)] },
    });

    moduloAtivo.mockResolvedValue(false);

    await expect(identificarPessoa(ator, { telefone: '11987654321' })).rejects.toMatchObject({
      statusCode: HTTP_STATUS.FORBIDDEN,
      code: ERROR_CODES.MODULE_NOT_ENABLED,
    });
  });

  it('telefone inválido é 400 no campo `telefone`', async () => {
    await expect(identificarPessoa(ator, { telefone: '123' })).rejects.toMatchObject({
      statusCode: HTTP_STATUS.BAD_REQUEST,
      fields: { telefone: [expect.any(String)] },
    });
  });

  it('identificar busca pela chave do telefone (sem 55 e sem o 9º dígito)', async () => {
    buscarPessoasPorChaveDeTelefone.mockResolvedValue([PESSOA, OUTRA]);

    expect(await identificarPessoa(ator, { telefone: '+55 11 98765-4321' })).toEqual({
      pessoaId: PESSOA,
      duplicidade: { acao: 'informar', candidatos: [PESSOA, OUTRA] },
    });

    expect(buscarPessoasPorChaveDeTelefone).toHaveBeenCalledWith(TENANT, '1187654321');
    expect(exigir).not.toHaveBeenCalled();
  });
});

describe('identificarOuCriarPessoa', () => {
  const entrada = { canal: 'instagram', telefone: '(11) 98765-4321' };

  it('cria com a origem do canal, telefone e nome sem permissão por campo, e o telefone como nome', async () => {
    registrarNovoLead.mockResolvedValue({ id: PESSOA });

    expect(await identificarOuCriarPessoa(ator, entrada)).toEqual({
      pessoaId: PESSOA,
      criada: true,
    });

    // D-C3-1: criar pelo canal não exige `pessoa.criar`.
    expect(exigir).not.toHaveBeenCalled();

    expect(registrarNovoLead).toHaveBeenCalledWith(
      TENANT,
      { nome: '(11) 98765-4321', telefone: '11987654321' },
      BOT_ID,
      {
        papel: ROLES.BOT,
        origem: 'instagram',
        semPermissaoPorCampo: ['nome', 'telefone'],
        semObrigatoriedade: true,
      },
    );

    expect(comTravaDoTelefone).toHaveBeenCalledWith(TENANT, '1187654321', expect.any(Function));
  });

  it('S1-B02: com e sem o 9 é a mesma pessoa; a criação grava o celular com o 9', async () => {
    registrarNovoLead.mockResolvedValue({ id: PESSOA });

    // Criação: número sem o 9 (10 dígitos) vira o celular de 11 dígitos.
    expect(
      await identificarOuCriarPessoa(ator, { canal: 'whatsapp', telefone: '+55 47 9100-0000' }),
    ).toEqual({ pessoaId: PESSOA, criada: true });

    expect(comTravaDoTelefone).toHaveBeenLastCalledWith(TENANT, '4791000000', expect.any(Function));

    expect(registrarNovoLead).toHaveBeenLastCalledWith(
      TENANT,
      { nome: '(47) 99100-0000', telefone: '47991000000' },
      BOT_ID,
      expect.objectContaining({ origem: 'whatsapp' }),
    );

    // Busca com o 9 (forma atual) acha a mesma pessoa, sem criar outra.
    buscarPessoasPorChaveDeTelefone.mockResolvedValue([PESSOA]);
    registrarNovoLead.mockClear();

    expect(
      await identificarOuCriarPessoa(ator, { canal: 'whatsapp', telefone: '+55 47 99100-0000' }),
    ).toEqual({ pessoaId: PESSOA, criada: false });

    expect(buscarPessoasPorChaveDeTelefone).toHaveBeenLastCalledWith(TENANT, '4791000000');
    expect(registrarNovoLead).not.toHaveBeenCalled();
  });

  it('S1-B02: fixo e estrangeiro não ganham o 9', async () => {
    registrarNovoLead.mockResolvedValue({ id: PESSOA });

    await identificarOuCriarPessoa(ator, { canal: 'whatsapp', telefone: '+55 47 3100-0000' });
    expect(registrarNovoLead.mock.calls[0][1]).toMatchObject({ telefone: '4731000000' });

    await identificarOuCriarPessoa(ator, { canal: 'whatsapp', telefone: '+54 9 11 5555-1234' });
    expect(registrarNovoLead.mock.calls[1][1]).toMatchObject({ telefone: '+5491155551234' });
  });

  it('trava do telefone ocupada além do limite: 409, sem buscar nem criar', async () => {
    comTravaDoTelefone.mockResolvedValue({ travado: false });

    await expect(identificarOuCriarPessoa(ator, entrada)).rejects.toMatchObject({
      statusCode: HTTP_STATUS.CONFLICT,
      fields: { telefone: [expect.any(String)] },
    });

    expect(buscarPessoasPorChaveDeTelefone).not.toHaveBeenCalled();
    expect(registrarNovoLead).not.toHaveBeenCalled();
  });

  it('o 409 de duplicidade da criação vira o formato do contrato', async () => {
    const duplicados = [{ id: OUTRA, acao: ACOES_DUPLICIDADE.AVISAR }];

    registrarNovoLead.mockRejectedValue(
      new AppError({
        statusCode: HTTP_STATUS.CONFLICT,
        code: ERROR_CODES.DUPLICATE_WARNING,
        message: 'Parecidos',
        details: { duplicados },
      }),
    );

    expect(await identificarOuCriarPessoa(ator, entrada)).toEqual({
      pessoaId: null,
      criada: false,
      duplicidade: { acao: 'avisar', candidatos: [OUTRA] },
    });

    registrarNovoLead.mockRejectedValue(
      new AppError({
        statusCode: HTTP_STATUS.CONFLICT,
        code: ERROR_CODES.DUPLICATE_BLOCKED,
        message: 'Já existe',
        details: { duplicados },
      }),
    );

    expect(await identificarOuCriarPessoa(ator, entrada)).toEqual({
      pessoaId: OUTRA,
      criada: false,
      duplicidade: { acao: 'bloquear', candidatos: [OUTRA] },
    });
  });

  it('várias pessoas sem a flag de duplicidade: a mais antiga com `informar`, sem criar', async () => {
    buscarPessoasPorChaveDeTelefone.mockResolvedValue([PESSOA, OUTRA]);

    expect(await identificarOuCriarPessoa(ator, entrada)).toEqual({
      pessoaId: PESSOA,
      criada: false,
      duplicidade: { acao: 'informar', candidatos: [PESSOA, OUTRA] },
    });

    expect(obterRegras).not.toHaveBeenCalled();
    expect(registrarNovoLead).not.toHaveBeenCalled();
  });

  it('regra de telefone desligada também só informa', async () => {
    featureAtiva.mockResolvedValue(true);

    obterRegras.mockResolvedValue({
      regras: [{ campo: 'telefone', acao: ACOES_DUPLICIDADE.BLOQUEAR, ativo: false }],
    });

    buscarPessoasPorChaveDeTelefone.mockResolvedValue([PESSOA, OUTRA]);

    expect(await identificarOuCriarPessoa(ator, entrada)).toEqual({
      pessoaId: PESSOA,
      criada: false,
      duplicidade: { acao: 'informar', candidatos: [PESSOA, OUTRA] },
    });

    expect(featureAtiva).toHaveBeenCalledWith(TENANT, CRM_FEATURES.DUPLICIDADE);
  });
});

describe('escrita', () => {
  it('tags, status e opt-out no patch são 400 com a função certa', async () => {
    await expect(
      atualizarCamposPessoa(ator, PESSOA, { optOutMarketing: true, funilEstagioId: PIPELINE }),
    ).rejects.toMatchObject({
      statusCode: HTTP_STATUS.BAD_REQUEST,
      fields: { optOutMarketing: [expect.any(String)], funilEstagioId: [expect.any(String)] },
    });

    expect(atualizarLeadExistente).not.toHaveBeenCalled();
  });

  it('na lixeira é 404; arquivada é 409', async () => {
    buscarSituacaoDaPessoa.mockResolvedValue({ ...ATIVA, naLixeira: true });

    await expect(atualizarCamposPessoa(ator, PESSOA, { nome: 'X' })).rejects.toMatchObject({
      statusCode: HTTP_STATUS.NOT_FOUND,
    });

    buscarSituacaoDaPessoa.mockResolvedValue({ ...ATIVA, arquivada: true });

    await expect(atualizarCamposPessoa(ator, PESSOA, { nome: 'X' })).rejects.toMatchObject({
      statusCode: HTTP_STATUS.CONFLICT,
    });
  });

  it('mover para Ganho exige `mover` e `ganhar`, nessa ordem', async () => {
    buscarOportunidade.mockResolvedValue({ id: DEAL, lead_id: PESSOA, pipeline_id: PIPELINE });
    buscarStatusDoPipeline.mockResolvedValue([{ key: 'fechado', category: 'ganho' }]);
    mudarStatusDaOportunidade.mockResolvedValue({ conflito: true, avisos: [] });

    expect(await moverOportunidade(ator, DEAL, { statusKey: 'fechado' })).toEqual({
      ok: true,
      conflito: true,
      avisos: [],
    });

    expect(exigir.mock.calls.map(([, acao]) => acao)).toEqual([
      ACOES_CRM.OPORTUNIDADE_MOVER,
      ACOES_CRM.OPORTUNIDADE_GANHAR,
    ]);
  });

  it('link de formulário: ação, flag e só `url` e `expiraEm`', async () => {
    const expiraEm = new Date();

    criarLinkDoFormulario.mockResolvedValue({ url: '/f/abc', link: { expiraEm }, criado: true });
    expect(await gerarLinkFormulario(ator, PESSOA, FORM)).toEqual({ url: '/f/abc', expiraEm });
    expect(exigir).toHaveBeenCalledWith(ator, ACOES_CRM.FORMULARIO_GERAR_LINK);
    expect(garantirFeature).toHaveBeenCalledWith(TENANT, CRM_FEATURES.FORMULARIOS);

    expect(criarLinkDoFormulario).toHaveBeenCalledWith(TENANT, PESSOA, FORM, {
      oportunidadeId: undefined,
      usuarioId: BOT_ID,
    });
  });
});

describe('opt-out (C7)', () => {
  it('motivo: anonimizada vence opt-out, que vence arquivada; lixeira conta como arquivada', async () => {
    const casos = [
      [{ ...ATIVA, anonimizada: true, optOut: true }, 'anonimizada'],
      [{ ...ATIVA, optOut: true, arquivada: true }, 'opt_out'],
      [{ ...ATIVA, arquivada: true }, 'arquivada'],
      [{ ...ATIVA, naLixeira: true }, 'arquivada'],
    ];

    for (const [situacao, motivo] of casos) {
      buscarSituacaoDaPessoa.mockResolvedValue(situacao);
      expect(await podeReceberMarketing(TENANT, PESSOA)).toEqual({ permitido: false, motivo });
    }

    buscarSituacaoDaPessoa.mockResolvedValue(ATIVA);
    expect(await podeReceberMarketing(TENANT, PESSOA)).toEqual({ permitido: true });
  });

  it('registrar não exige ação, vale para arquivada e grava o canal no histórico', async () => {
    buscarSituacaoDaPessoa.mockResolvedValue({ ...ATIVA, arquivada: true });
    expect(await registrarOptOut(ator, PESSOA, { origem: 'whatsapp' })).toEqual({ ok: true });
    expect(exigir).not.toHaveBeenCalled();

    expect(atualizarLeadExistente).toHaveBeenCalledWith(
      TENANT,
      PESSOA,
      { optOutMarketing: true },
      BOT_ID,
      expect.objectContaining({
        papel: ROLES.BOT,
        semRegras: true,
        transacao: expect.objectContaining({ detalhes: { origemOptOut: 'whatsapp' } }),
      }),
    );
  });

  it('anonimizada: `{ ok: true }` sem gravar nada; na lixeira, 404', async () => {
    buscarSituacaoDaPessoa.mockResolvedValue({ ...ATIVA, anonimizada: true });
    expect(await registrarOptOut(ator, PESSOA, { origem: 'whatsapp' })).toEqual({ ok: true });
    expect(atualizarLeadExistente).not.toHaveBeenCalled();

    buscarSituacaoDaPessoa.mockResolvedValue({ ...ATIVA, naLixeira: true });

    await expect(registrarOptOut(ator, PESSOA, { origem: 'whatsapp' })).rejects.toMatchObject({
      statusCode: HTTP_STATUS.NOT_FOUND,
    });
  });
});

describe('listarCatalogo (S1-B13)', () => {
  const ITEM_ID = '00000000-0000-4000-8000-000000000008';
  const ITEM_SOB_CONSULTA = '00000000-0000-4000-8000-000000000009';
  const DATA = new Date('2026-12-01T10:00:00.000Z');
  const PRECO_CONSULTORIA = 15_000;
  const PRECO_BAIXO = 100;
  const PRECO_MEDIO = 200;
  const PRECO_ALTO = 300;
  const LIMITE_PADRAO = 200;
  const LIMITE_PEDIDO = 5;
  const LIMITE_DE_CORTE = 2;
  const LIMITE_ACIMA_DO_MAXIMO = 201;

  /** Linha do repositório, como o `SELECT` do `crm-catalogo.repository.js` devolve. */
  const linha = (id, nome, precoCentavos, aPartirDe) => ({
    id,
    nome,
    descricao: `Descrição de ${nome}`,
    preco_centavos: precoCentavos,
    a_partir_de: aPartirDe,
    ativo: true,
    created_at: DATA,
    updated_at: DATA,
  });

  it('devolve só o que o bot usa: nome, descrição, preço e data, sem `ativo` nem `criadoEm`', async () => {
    listarItensRepository.mockResolvedValue([
      linha(ITEM_ID, 'Consultoria', PRECO_CONSULTORIA, true),
      linha(ITEM_SOB_CONSULTA, 'Projeto', null, false),
    ]);

    const resultado = await listarCatalogo(ator);

    expect(listarItensRepository).toHaveBeenCalledWith(TENANT, {
      busca: undefined,
      ativo: true,
      limite: LIMITE_PADRAO,
    });

    expect(resultado).toEqual({
      itens: [
        {
          id: ITEM_ID,
          nome: 'Consultoria',
          descricao: 'Descrição de Consultoria',
          preco: { centavos: PRECO_CONSULTORIA, aPartirDe: true },
          atualizadoEm: DATA.toISOString(),
        },
        {
          id: ITEM_SOB_CONSULTA,
          nome: 'Projeto',
          descricao: 'Descrição de Projeto',
          preco: null,
          atualizadoEm: DATA.toISOString(),
        },
      ],
      truncado: false,
    });

    expect(resultado.itens[0]).not.toHaveProperty('ativo');
    expect(resultado.itens[0]).not.toHaveProperty('criadoEm');
  });

  it('confere a flag `crm.catalogo` (sem ação) e repassa busca e limite, com a busca aparada', async () => {
    listarItensRepository.mockResolvedValue([]);

    await listarCatalogo(ator, { busca: '  consult ', limite: LIMITE_PEDIDO });

    expect(garantirFeature).toHaveBeenCalledWith(TENANT, CRM_FEATURES.CATALOGO);
    expect(exigir).not.toHaveBeenCalled();

    expect(listarItensRepository).toHaveBeenCalledWith(TENANT, {
      busca: 'consult',
      ativo: true,
      limite: LIMITE_PEDIDO,
    });
  });

  it('sinaliza `truncado` quando há mais itens que o limite', async () => {
    listarItensRepository.mockResolvedValue([
      linha(ITEM_ID, 'A', PRECO_BAIXO, false),
      linha(ITEM_SOB_CONSULTA, 'B', PRECO_MEDIO, false),
      linha('00000000-0000-4000-8000-00000000000a', 'C', PRECO_ALTO, false),
    ]);

    const resultado = await listarCatalogo(ator, { limite: LIMITE_DE_CORTE });

    expect(resultado.truncado).toBe(true);
    expect(resultado.itens.map((item) => item.nome)).toEqual(['A', 'B']);
  });

  it('flag `crm.catalogo` desligada: 403 FEATURE_NOT_ENABLED, sem consultar o repositório', async () => {
    garantirFeature.mockRejectedValueOnce(
      Object.assign(new Error('desligada'), {
        statusCode: HTTP_STATUS.FORBIDDEN,
        code: ERROR_CODES.FEATURE_NOT_ENABLED,
      }),
    );

    await expect(listarCatalogo(ator)).rejects.toMatchObject({
      statusCode: HTTP_STATUS.FORBIDDEN,
      code: ERROR_CODES.FEATURE_NOT_ENABLED,
    });

    expect(listarItensRepository).not.toHaveBeenCalled();
  });

  it('CRM desligado: 403 MODULE_NOT_ENABLED', async () => {
    moduloAtivo.mockResolvedValue(false);

    await expect(listarCatalogo(ator)).rejects.toMatchObject({
      statusCode: HTTP_STATUS.FORBIDDEN,
      code: ERROR_CODES.MODULE_NOT_ENABLED,
    });

    expect(listarItensRepository).not.toHaveBeenCalled();
  });

  it('entrada inválida: 400 no campo `limite` acima de 200', async () => {
    await expect(listarCatalogo(ator, { limite: LIMITE_ACIMA_DO_MAXIMO })).rejects.toMatchObject({
      statusCode: HTTP_STATUS.BAD_REQUEST,
      fields: { limite: [expect.any(String)] },
    });

    expect(listarItensRepository).not.toHaveBeenCalled();
  });
});

describe('busca para vínculo manual (S1-E06)', () => {
  const EQUIPE = { tenantId: TENANT, usuarioId: OUTRA, papel: ROLES.OPERADOR, origem: 'usuario' };
  const LIMITE_PADRAO = 10;
  const LIMITE_MAXIMO = 20;
  const LIMITE_ACIMA_DO_MAXIMO = 21;
  const LINHA = {
    id: PESSOA,
    nome: 'Ana',
    telefone: '11987654321',
    email: 'ana@exemplo.com',
    arquivada: false,
    criadaEm: new Date('2026-01-02T03:04:05.000Z'),
  };
  const SCHEMA_SEM_RESTRICAO = { campos: [], definicoes: [], regras: [] };

  beforeEach(() => {
    obterSchemaDoPapel.mockResolvedValue(SCHEMA_SEM_RESTRICAO);
    pipelinesOcultos.mockResolvedValue([]);
    buscarPessoasParaVinculoNoBanco.mockResolvedValue([LINHA]);
  });

  it('busca com texto: devolve as pessoas no contrato, com a situação e a data em ISO', async () => {
    buscarPessoasParaVinculoNoBanco.mockResolvedValue([{ ...LINHA, arquivada: true }]);

    expect(await buscarPessoasParaVinculo(EQUIPE, { busca: 'An' })).toEqual({
      itens: [
        {
          pessoaId: PESSOA,
          nome: 'Ana',
          telefone: '11987654321',
          email: 'ana@exemplo.com',
          situacao: 'arquivada',
          criadaEm: '2026-01-02T03:04:05.000Z',
        },
      ],
    });

    expect(buscarPessoasParaVinculoNoBanco).toHaveBeenCalledWith(TENANT, {
      busca: 'An',
      ids: undefined,
      limite: LIMITE_PADRAO,
      ocultos: [],
      usarEmail: true,
      usarTelefone: true,
    });

    expect(exigir).toHaveBeenCalledWith(EQUIPE, ACOES_CRM.PESSOA_LER);
  });

  it('aceita ids (candidatos da duplicidade) e limite até 20', async () => {
    await buscarPessoasParaVinculo(EQUIPE, { ids: [PESSOA, OUTRA], limite: LIMITE_MAXIMO });

    expect(buscarPessoasParaVinculoNoBanco).toHaveBeenCalledWith(
      TENANT,
      expect.objectContaining({ ids: [PESSOA, OUTRA], limite: LIMITE_MAXIMO }),
    );

    await expect(
      buscarPessoasParaVinculo(EQUIPE, { busca: 'An', ids: [PESSOA] }),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.BAD_REQUEST });

    await expect(buscarPessoasParaVinculo(EQUIPE, {})).rejects.toMatchObject({
      statusCode: HTTP_STATUS.BAD_REQUEST,
    });

    await expect(
      buscarPessoasParaVinculo(EQUIPE, { busca: 'An', limite: LIMITE_ACIMA_DO_MAXIMO }),
    ).rejects.toMatchObject({
      statusCode: HTTP_STATUS.BAD_REQUEST,
    });
  });

  it('BOT e ator sem origem humana levam 403 antes de qualquer leitura', async () => {
    await expect(buscarPessoasParaVinculo(ator, { busca: 'An' })).rejects.toMatchObject({
      statusCode: HTTP_STATUS.FORBIDDEN,
      code: ERROR_CODES.FORBIDDEN,
    });

    await expect(
      buscarPessoasParaVinculo({ ...EQUIPE, origem: 'sistema' }, { busca: 'An' }),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.FORBIDDEN });

    expect(buscarPessoasParaVinculoNoBanco).not.toHaveBeenCalled();
  });

  it('campo que o papel não lê sai null, e o e-mail/telefone ocultos saem da busca', async () => {
    obterSchemaDoPapel.mockResolvedValue({
      ...SCHEMA_SEM_RESTRICAO,
      restritos: new Map([
        ['email', { acesso: 'hidden', label: 'E-mail', camada: 0 }],
        ['telefone', { acesso: 'hidden', label: 'Telefone', camada: 0 }],
      ]),
    });

    expect(await buscarPessoasParaVinculo(EQUIPE, { busca: 'An' })).toMatchObject({
      itens: [{ pessoaId: PESSOA, nome: 'Ana', telefone: null, email: null }],
    });

    expect(buscarPessoasParaVinculoNoBanco).toHaveBeenCalledWith(
      TENANT,
      expect.objectContaining({ usarEmail: false, usarTelefone: false }),
    );
  });

  it('passa os pipelines ocultos ao papel para a leitura (D4)', async () => {
    pipelinesOcultos.mockResolvedValue([PIPELINE]);

    await buscarPessoasParaVinculo(EQUIPE, { busca: 'An' });

    expect(pipelinesOcultos).toHaveBeenCalledWith(TENANT, ROLES.OPERADOR);

    expect(buscarPessoasParaVinculoNoBanco).toHaveBeenCalledWith(
      TENANT,
      expect.objectContaining({ ocultos: [PIPELINE] }),
    );
  });
});
