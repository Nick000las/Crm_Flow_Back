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
import { buscarSituacaoDosLinks } from '../adapters/crm-form-links.repository.js';
import {
  buscarOportunidade,
  buscarOportunidadesAbertasDasPessoas,
} from '../adapters/crm-oportunidades.repository.js';
import { buscarStatusDoPipeline } from '../adapters/crm-options.repository.js';
import { buscarLeadPorId } from '../adapters/leads.repository.js';
import { ACOES_CRM, ACOES_DUPLICIDADE, CRM_FEATURES, TIPOS_LISTA } from '../constants.js';
import { exigir } from './acoes.service.js';
import {
  adicionarTags,
  aplicarTagsPeloBot,
  atualizarCamposPessoa,
  buscarPessoasParaVinculo,
  criarOportunidade,
  garantirPessoaGravavelPeloBot,
  gerarLinkFormulario,
  identificarOuCriarPessoa,
  identificarPessoa,
  lerContextoPessoa,
  lerSituacaoDosLinksFormulario,
  listarCamposLegiveis,
  listarCatalogo,
  moverOportunidade,
  podeReceberMarketing,
  registrarAtividade,
  registrarOptOut,
  registrarResumoDaConversa,
  removerTags,
  resumirOportunidadesAbertas,
} from './api-publica.service.js';
import {
  registrarAtividade as registrarAtividadeDoLead,
  registrarResumoDaConversa as registrarResumoDoLead,
} from './atividades.service.js';
import { obterRegras } from './duplicidade.service.js';
import { criarLinkDoFormulario } from './formulario-links.service.js';
import { atualizarLeadExistente, leadParaApi, registrarNovoLead } from './leads.service.js';
import {
  criarOportunidade as criarOportunidadeDoLead,
  listarOportunidadesDaPessoa,
  mudarStatusDaOportunidade,
  oportunidadeParaOPapel,
} from './oportunidades.service.js';
import { garantirEscritaPermitida, obterSchemaDoPapel } from './permissoes.service.js';
import { garantirPessoaVisivel, pipelinesOcultos } from './visibilidade-pipeline.service.js';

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

vi.mock('../adapters/crm-oportunidades.repository.js', () => ({
  buscarOportunidade: vi.fn(),
  buscarOportunidadesAbertasDasPessoas: vi.fn(),
}));

vi.mock('../adapters/leads.repository.js', () => ({ buscarLeadPorId: vi.fn() }));
vi.mock('./acoes.service.js', () => ({ exigir: vi.fn() }));

vi.mock('./atividades.service.js', () => ({
  registrarAtividade: vi.fn(),
  registrarResumoDaConversa: vi.fn(),
}));

vi.mock('./duplicidade.service.js', () => ({ obterRegras: vi.fn() }));
vi.mock('./formulario-links.service.js', () => ({ criarLinkDoFormulario: vi.fn() }));

vi.mock('../adapters/crm-form-links.repository.js', () => ({ buscarSituacaoDosLinks: vi.fn() }));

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
  oportunidadeParaOPapel: vi.fn(),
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
const LINK = '00000000-0000-4000-8000-000000000008';
const LINKS_ACIMA_DO_LIMITE = 51;
const PIPELINE = '00000000-0000-4000-8000-000000000007';
const VALOR = 1500;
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
      situacao: 'ativa',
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
      situacao: 'ativa',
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
    ).toEqual({ pessoaId: PESSOA, criada: true, situacao: 'ativa' });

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
    ).toEqual({ pessoaId: PESSOA, criada: false, situacao: 'ativa' });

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
      situacao: 'ativa',
      duplicidade: { acao: 'bloquear', candidatos: [OUTRA] },
    });
  });

  it('várias pessoas sem a flag de duplicidade: a mais antiga com `informar`, sem criar', async () => {
    buscarPessoasPorChaveDeTelefone.mockResolvedValue([PESSOA, OUTRA]);

    expect(await identificarOuCriarPessoa(ator, entrada)).toEqual({
      pessoaId: PESSOA,
      criada: false,
      situacao: 'ativa',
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
      situacao: 'ativa',
      duplicidade: { acao: 'informar', candidatos: [PESSOA, OUTRA] },
    });

    expect(featureAtiva).toHaveBeenCalledWith(TENANT, CRM_FEATURES.DUPLICIDADE);
  });
});

describe('situacao na identificação (S1-B11, C3 v2)', () => {
  const entrada = { canal: 'whatsapp', telefone: '+55 11 98765-4321' };

  it('pessoa arquivada achada pelo telefone: `situacao: arquivada`, sem criar outra', async () => {
    buscarPessoasPorChaveDeTelefone.mockResolvedValue([PESSOA]);
    buscarSituacaoDaPessoa.mockResolvedValue({ ...ATIVA, arquivada: true });

    expect(await identificarOuCriarPessoa(ator, entrada)).toEqual({
      pessoaId: PESSOA,
      criada: false,
      situacao: 'arquivada',
    });

    expect(await identificarPessoa(ator, { telefone: entrada.telefone })).toEqual({
      pessoaId: PESSOA,
      situacao: 'arquivada',
    });

    expect(buscarSituacaoDaPessoa).toHaveBeenCalledWith(TENANT, PESSOA);
    expect(registrarNovoLead).not.toHaveBeenCalled();
  });

  it('pessoa criada agora: `ativa`, sem ler a situação de novo', async () => {
    registrarNovoLead.mockResolvedValue({ id: PESSOA });

    expect(await identificarOuCriarPessoa(ator, entrada)).toMatchObject({ situacao: 'ativa' });
    expect(buscarSituacaoDaPessoa).not.toHaveBeenCalled();
  });

  it('duplicidade sem escolha (`avisar`): sem `situacao`', async () => {
    featureAtiva.mockResolvedValue(true);

    obterRegras.mockResolvedValue({
      regras: [{ campo: 'telefone', acao: ACOES_DUPLICIDADE.AVISAR, ativo: true }],
    });

    buscarPessoasPorChaveDeTelefone.mockResolvedValue([PESSOA, OUTRA]);

    const resultado = await identificarOuCriarPessoa(ator, entrada);

    expect(resultado).toEqual({
      pessoaId: null,
      criada: false,
      duplicidade: { acao: 'avisar', candidatos: [PESSOA, OUTRA] },
    });

    expect(buscarSituacaoDaPessoa).not.toHaveBeenCalled();
  });

  it('sem pessoa com o telefone (só identificar): `{ pessoaId: null }`, sem `situacao`', async () => {
    expect(await identificarPessoa(ator, { telefone: entrada.telefone })).toEqual({
      pessoaId: null,
    });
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

  it('situação dos links: só status, datas e nome do formulário, por tenant', async () => {
    const expiraEm = new Date('2026-12-20T00:00:00Z');
    const respondidoEm = new Date('2026-12-15T10:00:00Z');

    buscarSituacaoDosLinks.mockResolvedValue([
      {
        id: LINK,
        formulario_id: FORM,
        formulario_nome: 'Anamnese',
        status: 'submitted',
        expira_em: expiraEm,
        respondido_em: respondidoEm,
        revogado_em: null,
      },
    ]);

    expect(await lerSituacaoDosLinksFormulario(TENANT, [LINK])).toEqual([
      {
        id: LINK,
        formulario: { id: FORM, nome: 'Anamnese' },
        status: 'submitted',
        expiraEm,
        respondidoEm,
        revogadoEm: null,
      },
    ]);

    expect(buscarSituacaoDosLinks).toHaveBeenCalledWith(TENANT, [LINK]);
  });

  it('situação dos links recusa id que não é uuid e lista grande demais', async () => {
    await expect(lerSituacaoDosLinksFormulario(TENANT, ['abc'])).rejects.toThrow();

    await expect(
      lerSituacaoDosLinksFormulario(
        TENANT,
        Array.from({ length: LINKS_ACIMA_DO_LIMITE }, () => LINK),
      ),
    ).rejects.toThrow();
  });

  it('link de formulário: ação, flag e só `url`, `expiraEm` e `linkId`', async () => {
    const expiraEm = new Date();

    criarLinkDoFormulario.mockResolvedValue({
      url: '/f/abc',
      link: { id: LINK, expiraEm },
      criado: true,
    });

    expect(await gerarLinkFormulario(ator, PESSOA, FORM)).toEqual({
      url: '/f/abc',
      expiraEm,
      linkId: LINK,
    });

    expect(exigir).toHaveBeenCalledWith(ator, ACOES_CRM.FORMULARIO_GERAR_LINK);
    expect(garantirFeature).toHaveBeenCalledWith(TENANT, CRM_FEATURES.FORMULARIOS);

    expect(criarLinkDoFormulario).toHaveBeenCalledWith(TENANT, PESSOA, FORM, {
      oportunidadeId: undefined,
      usuarioId: BOT_ID,
    });
  });
});

describe('pessoa arquivada: o BOT lê e não grava (S1-B11)', () => {
  const MOTIVO = { motivo: 'pessoa_arquivada', codigo: 'PESSOA_ARQUIVADA' };
  const escritas = {
    atualizarCamposPessoa: () => atualizarCamposPessoa(ator, PESSOA, { nome: 'X' }),
    adicionarTags: () => adicionarTags(ator, PESSOA, ['vip']),
    removerTags: () => removerTags(ator, PESSOA, ['vip']),
    criarOportunidade: () => criarOportunidade(ator, PESSOA, { pipelineId: PIPELINE }),
    moverOportunidade: () => moverOportunidade(ator, DEAL, { statusKey: 'novo' }),
    registrarAtividade: () =>
      registrarAtividade(ator, PESSOA, { tipoKey: 'nota', titulo: 'Resumo' }),
    gerarLinkFormulario: () => gerarLinkFormulario(ator, PESSOA, FORM),
  };

  beforeEach(() => {
    buscarSituacaoDaPessoa.mockResolvedValue({ ...ATIVA, arquivada: true });
    buscarOportunidade.mockResolvedValue({ id: DEAL, lead_id: PESSOA, pipeline_id: PIPELINE });
    buscarStatusDoPipeline.mockResolvedValue([{ key: 'novo', category: 'aberto' }]);
    obterSchemaDoPapel.mockResolvedValue({ listas: {} });
  });

  it.each(Object.entries(escritas))(
    '%s recusa com 409 `pessoa_arquivada` e não grava',
    async (_nome, escrever) => {
      await expect(escrever()).rejects.toMatchObject({
        statusCode: HTTP_STATUS.CONFLICT,
        code: ERROR_CODES.RESOURCE_CONFLICT,
        details: MOTIVO,
      });

      expect(atualizarLeadExistente).not.toHaveBeenCalled();
      expect(criarOportunidadeDoLead).not.toHaveBeenCalled();
      expect(mudarStatusDaOportunidade).not.toHaveBeenCalled();
      expect(registrarAtividadeDoLead).not.toHaveBeenCalled();
      expect(criarLinkDoFormulario).not.toHaveBeenCalled();
    },
  );

  it('a guarda exportada recusa arquivada, anonimizada e lixeira, e deixa a ativa passar', async () => {
    await expect(garantirPessoaGravavelPeloBot(ator, PESSOA)).rejects.toMatchObject({
      details: MOTIVO,
    });

    buscarSituacaoDaPessoa.mockResolvedValue({ ...ATIVA, anonimizada: true });

    await expect(garantirPessoaGravavelPeloBot(ator, PESSOA)).rejects.toMatchObject({
      statusCode: HTTP_STATUS.CONFLICT,
      details: { motivo: 'pessoa_anonimizada' },
    });

    buscarSituacaoDaPessoa.mockResolvedValue({ ...ATIVA, naLixeira: true });

    await expect(garantirPessoaGravavelPeloBot(ator, PESSOA)).rejects.toMatchObject({
      statusCode: HTTP_STATUS.NOT_FOUND,
    });

    buscarSituacaoDaPessoa.mockResolvedValue(ATIVA);
    await expect(garantirPessoaGravavelPeloBot(ator, PESSOA)).resolves.toBeUndefined();
  });

  it('a leitura segue: o contexto devolve `situacao: arquivada`', async () => {
    buscarLeadPorId.mockResolvedValue({ id: PESSOA, nome: 'Ana' });
    listarOportunidadesDaPessoa.mockResolvedValue([]);
    pipelinesOcultos.mockResolvedValue([]);
    leadParaApi.mockReturnValue({ id: PESSOA, nome: 'Ana' });
    obterSchemaDoPapel.mockResolvedValue({ campos: [], listas: {} });

    const contexto = await lerContextoPessoa(ator, PESSOA);

    expect(contexto.situacao).toBe('arquivada');
  });

  it('o opt-out continua passando (direito do titular)', async () => {
    await expect(registrarOptOut(ator, PESSOA, { origem: 'whatsapp' })).resolves.toEqual({
      ok: true,
    });

    expect(atualizarLeadExistente).toHaveBeenCalled();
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

describe('aplicarTagsPeloBot (S1-B09)', () => {
  const TAG_VIP = { key: 'vip', label: 'VIP', ativo: true };
  const TAG_ANTIGA = { key: 'antiga', label: 'Antiga', ativo: false };
  const SCHEMA_COM_TAGS = {
    campos: [],
    definicoes: [],
    regras: [],
    listas: { [TIPOS_LISTA.TAG]: [TAG_VIP, TAG_ANTIGA] },
  };
  const LEAD = { id: PESSOA, tags: [], updated_at: new Date('2026-01-02T03:04:05.000Z') };

  beforeEach(() => {
    obterSchemaDoPapel.mockResolvedValue(SCHEMA_COM_TAGS);
    buscarLeadPorId.mockResolvedValue(LEAD);
    atualizarLeadExistente.mockResolvedValue({ ...LEAD, tags: ['vip'] });
  });

  it('exige `tag.alterar` (403 do C2 sem ela) e o poder de editar Tags, antes de qualquer leitura', async () => {
    exigir.mockRejectedValueOnce(
      new AppError({
        statusCode: HTTP_STATUS.FORBIDDEN,
        code: ERROR_CODES.FORBIDDEN,
        message: 'negado',
        details: { acao: ACOES_CRM.TAG_ALTERAR },
      }),
    );

    await expect(aplicarTagsPeloBot(ator, PESSOA, { tags: ['VIP'] })).rejects.toMatchObject({
      statusCode: HTTP_STATUS.FORBIDDEN,
      details: { acao: ACOES_CRM.TAG_ALTERAR },
    });

    expect(exigir).toHaveBeenCalledWith(ator, ACOES_CRM.TAG_ALTERAR);
    expect(buscarSituacaoDaPessoa).not.toHaveBeenCalled();
    expect(atualizarLeadExistente).not.toHaveBeenCalled();
  });

  it('aplica a tag existente por id ou nome exato, sem diferenciar maiúscula, e grava com o usuário do BOT', async () => {
    const resultado = await aplicarTagsPeloBot(ator, PESSOA, { tags: ['  vip ', 'Vip'] });

    expect(resultado).toEqual({ aplicadas: ['vip'], ignoradas: [] });

    expect(garantirEscritaPermitida).toHaveBeenCalledWith(SCHEMA_COM_TAGS, {
      tags: ['vip', 'Vip'],
    });

    expect(atualizarLeadExistente).toHaveBeenCalledWith(
      TENANT,
      PESSOA,
      { tags: ['vip'], expectedUpdatedAt: '2026-01-02T03:04:05.000Z' },
      BOT_ID,
      { papel: ROLES.BOT },
    );
  });

  it('nome desconhecido e tag desativada são ignorados e voltam em `ignoradas`; nada é criado', async () => {
    const resultado = await aplicarTagsPeloBot(ator, PESSOA, {
      tags: ['nao-existe', 'Antiga', 'VIP'],
    });

    expect(resultado).toEqual({ aplicadas: ['vip'], ignoradas: ['nao-existe', 'Antiga'] });

    expect(atualizarLeadExistente).toHaveBeenCalledWith(
      TENANT,
      PESSOA,
      expect.objectContaining({ tags: ['vip'] }),
      BOT_ID,
      { papel: ROLES.BOT },
    );
  });

  it('só desconhecidas: não grava e devolve `ignoradas`', async () => {
    expect(await aplicarTagsPeloBot(ator, PESSOA, { tags: ['Inventada'] })).toEqual({
      aplicadas: [],
      ignoradas: ['Inventada'],
    });

    expect(atualizarLeadExistente).not.toHaveBeenCalled();
  });

  it('repetir a tag já aplicada não duplica nem grava de novo (idempotente)', async () => {
    buscarLeadPorId.mockResolvedValue({ ...LEAD, tags: ['vip'] });

    expect(await aplicarTagsPeloBot(ator, PESSOA, { tags: ['VIP'] })).toEqual({
      aplicadas: ['vip'],
      ignoradas: [],
    });

    expect(atualizarLeadExistente).not.toHaveBeenCalled();
  });

  it('arquivada ou anonimizada não grava e devolve `motivo`', async () => {
    buscarSituacaoDaPessoa.mockResolvedValueOnce({ ...ATIVA, arquivada: true });

    expect(await aplicarTagsPeloBot(ator, PESSOA, { tags: ['VIP'] })).toEqual({
      aplicadas: [],
      motivo: 'pessoa_arquivada',
    });

    buscarSituacaoDaPessoa.mockResolvedValueOnce({ ...ATIVA, anonimizada: true, arquivada: true });

    expect(await aplicarTagsPeloBot(ator, PESSOA, { tags: ['VIP'] })).toEqual({
      aplicadas: [],
      motivo: 'pessoa_anonimizada',
    });

    expect(atualizarLeadExistente).not.toHaveBeenCalled();
  });

  it('na lixeira ou inexistente: 404', async () => {
    buscarSituacaoDaPessoa.mockResolvedValueOnce({ ...ATIVA, naLixeira: true });

    await expect(aplicarTagsPeloBot(ator, PESSOA, { tags: ['VIP'] })).rejects.toMatchObject({
      statusCode: HTTP_STATUS.NOT_FOUND,
    });

    buscarSituacaoDaPessoa.mockResolvedValueOnce(null);

    await expect(aplicarTagsPeloBot(ator, PESSOA, { tags: ['VIP'] })).rejects.toMatchObject({
      statusCode: HTTP_STATUS.NOT_FOUND,
    });
  });

  it('pessoa oculta por pipeline (visibilidade) é 404, sem gravar', async () => {
    garantirPessoaVisivel.mockRejectedValueOnce(
      new AppError({
        statusCode: HTTP_STATUS.NOT_FOUND,
        code: ERROR_CODES.RESOURCE_NOT_FOUND,
        message: 'Lead não encontrado',
      }),
    );

    await expect(aplicarTagsPeloBot(ator, PESSOA, { tags: ['VIP'] })).rejects.toMatchObject({
      statusCode: HTTP_STATUS.NOT_FOUND,
    });

    expect(atualizarLeadExistente).not.toHaveBeenCalled();
  });

  it('entrada inválida: 400 no campo `tags`', async () => {
    await expect(aplicarTagsPeloBot(ator, PESSOA, { tags: [] })).rejects.toMatchObject({
      statusCode: HTTP_STATUS.BAD_REQUEST,
      fields: { tags: [expect.any(String)] },
    });
  });
});

describe('registrarResumoDaConversa (S1-B10)', () => {
  const CONVERSA = '00000000-0000-4000-8000-0000000000c1';
  const entrada = { conversaId: CONVERSA, resumo: '  Quer orçamento.  ' };

  it('exige atividade.criar e a flag, e grava com o ator como autor', async () => {
    registrarResumoDoLead.mockResolvedValue({ atividade: { id: 'a-1' }, criada: true });

    expect(await registrarResumoDaConversa(ator, PESSOA, entrada)).toEqual({
      registrada: true,
      criada: true,
      atividade: { id: 'a-1' },
    });

    expect(exigir).toHaveBeenCalledWith(ator, ACOES_CRM.ATIVIDADE_CRIAR);
    expect(garantirFeature).toHaveBeenCalledWith(TENANT, CRM_FEATURES.ATIVIDADES);

    expect(registrarResumoDoLead).toHaveBeenCalledWith(
      TENANT,
      PESSOA,
      { resumo: 'Quer orçamento.', referencia: `conversa:${CONVERSA}` },
      BOT_ID,
    );
  });

  it('o período entra na referência', async () => {
    registrarResumoDoLead.mockResolvedValue({ atividade: {}, criada: false });

    await registrarResumoDaConversa(ator, PESSOA, { ...entrada, periodo: '2026-12-06' });

    expect(registrarResumoDoLead).toHaveBeenCalledWith(
      TENANT,
      PESSOA,
      expect.objectContaining({ referencia: `conversa:${CONVERSA}:2026-12-06` }),
      BOT_ID,
    );
  });

  it('arquivada ou anonimizada: não grava e avisa o motivo, sem lançar', async () => {
    buscarSituacaoDaPessoa.mockResolvedValue({ ...ATIVA, arquivada: true });

    expect(await registrarResumoDaConversa(ator, PESSOA, entrada)).toEqual({
      registrada: false,
      motivo: 'arquivada',
    });

    buscarSituacaoDaPessoa.mockResolvedValue({ ...ATIVA, anonimizada: true });

    expect(await registrarResumoDaConversa(ator, PESSOA, entrada)).toEqual({
      registrada: false,
      motivo: 'anonimizada',
    });

    expect(registrarResumoDoLead).not.toHaveBeenCalled();
  });

  it('na lixeira ou inexistente: 404; entrada inválida: 400', async () => {
    buscarSituacaoDaPessoa.mockResolvedValue({ ...ATIVA, naLixeira: true });

    await expect(registrarResumoDaConversa(ator, PESSOA, entrada)).rejects.toMatchObject({
      statusCode: HTTP_STATUS.NOT_FOUND,
    });

    await expect(
      registrarResumoDaConversa(ator, PESSOA, { conversaId: 'x', resumo: '' }),
    ).rejects.toMatchObject({
      statusCode: HTTP_STATUS.BAD_REQUEST,
      fields: { conversaId: [expect.any(String)], resumo: [expect.any(String)] },
    });
  });
});

describe('resumirOportunidadesAbertas (S1-E08)', () => {
  const EQUIPE = { tenantId: TENANT, usuarioId: BOT_ID, papel: ROLES.OPERADOR, origem: 'usuario' };
  const LINHA = {
    lead_id: PESSOA,
    pipeline_nome: 'Vendas',
    etapa_nome: 'Proposta',
  };
  const NEGADO = new AppError({
    statusCode: HTTP_STATUS.FORBIDDEN,
    code: ERROR_CODES.FORBIDDEN,
    message: 'negado',
  });

  beforeEach(() => {
    obterSchemaDoPapel.mockResolvedValue({ campos: [] });
    pipelinesOcultos.mockResolvedValue([]);
    buscarOportunidadesAbertasDasPessoas.mockResolvedValue([LINHA]);

    oportunidadeParaOPapel.mockReturnValue({
      id: DEAL,
      pipelineId: PIPELINE,
      status: 'proposta',
      valor: VALOR,
    });
  });

  it('uma consulta para a lista toda; quem não tem oportunidade aberta sai null', async () => {
    expect(await resumirOportunidadesAbertas(EQUIPE, [PESSOA, OUTRA, PESSOA])).toEqual({
      [PESSOA]: {
        oportunidadeId: DEAL,
        pipelineId: PIPELINE,
        pipelineNome: 'Vendas',
        etapaId: 'proposta',
        etapaNome: 'Proposta',
        valor: VALOR,
        moeda: 'BRL',
      },
      [OUTRA]: null,
    });

    expect(buscarOportunidadesAbertasDasPessoas).toHaveBeenCalledTimes(1);
    expect(buscarOportunidadesAbertasDasPessoas).toHaveBeenCalledWith(TENANT, [PESSOA, OUTRA], []);
    expect(exigir).toHaveBeenCalledWith(EQUIPE, ACOES_CRM.PESSOA_LER);
  });

  it('pipeline oculto ao papel vai para a consulta; valor oculto sai null', async () => {
    pipelinesOcultos.mockResolvedValue([PIPELINE]);
    oportunidadeParaOPapel.mockReturnValue({ id: DEAL, status: 'proposta' });

    const resumos = await resumirOportunidadesAbertas(EQUIPE, [PESSOA]);

    expect(resumos[PESSOA].valor).toBeNull();
    expect(buscarOportunidadesAbertasDasPessoas).toHaveBeenCalledWith(TENANT, [PESSOA], [PIPELINE]);
  });

  it('papel que não vê o Status, ou sem a ação, recebe null para todas', async () => {
    oportunidadeParaOPapel.mockReturnValue({ id: DEAL });

    expect(await resumirOportunidadesAbertas(EQUIPE, [PESSOA])).toEqual({ [PESSOA]: null });

    exigir.mockRejectedValue(NEGADO);
    buscarOportunidadesAbertasDasPessoas.mockClear();

    expect(await resumirOportunidadesAbertas(EQUIPE, [PESSOA])).toEqual({ [PESSOA]: null });
    expect(buscarOportunidadesAbertasDasPessoas).not.toHaveBeenCalled();
  });

  it('outro erro propaga; lista vazia não consulta; BOT e id inválido são recusados', async () => {
    exigir.mockRejectedValue(new Error('banco caiu'));

    await expect(resumirOportunidadesAbertas(EQUIPE, [PESSOA])).rejects.toThrow('banco caiu');

    exigir.mockResolvedValue(undefined);

    expect(await resumirOportunidadesAbertas(EQUIPE, [])).toEqual({});
    expect(buscarOportunidadesAbertasDasPessoas).not.toHaveBeenCalled();

    await expect(resumirOportunidadesAbertas(ator, [PESSOA])).rejects.toMatchObject({
      statusCode: HTTP_STATUS.FORBIDDEN,
    });

    await expect(resumirOportunidadesAbertas(EQUIPE, ['x'])).rejects.toMatchObject({
      statusCode: HTTP_STATUS.BAD_REQUEST,
    });
  });
});

describe('listarCamposLegiveis (S1-F03)', () => {
  it('os campos do papel do ator, sem os que lerContextoPessoa não devolve', async () => {
    obterSchemaDoPapel.mockResolvedValue({
      campos: [
        { chave: 'nome', label: 'Nome', tipo: 'texto', coluna: 'nome' },
        { chave: 'sem_coluna', label: 'Fora', tipo: 'texto' },
        {
          chave: 'status',
          label: 'Status',
          tipo: 'selecao',
          coluna: 'status',
          opcoesLista: [{ key: 'a', label: 'Ativo', color: 'x', ativo: true }],
        },
      ],
    });

    expect(await listarCamposLegiveis(ator)).toEqual({
      campos: [
        { chave: 'nome', rotulo: 'Nome', tipo: 'texto', sensivel: false },
        {
          chave: 'status',
          rotulo: 'Status',
          tipo: 'selecao',
          sensivel: false,
          opcoes: [{ valor: 'a', rotulo: 'Ativo' }],
        },
      ],
    });

    expect(obterSchemaDoPapel).toHaveBeenCalledWith(TENANT, ROLES.BOT);
  });
});
