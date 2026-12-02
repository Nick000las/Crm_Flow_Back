import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AppError } from '#core/errors/app-error.js';
import { featureAtiva, garantirFeature } from '#core/tenant/feature-flags.js';
import { moduloAtivo } from '#core/tenant/module-access.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import {
  buscarPessoasPorChaveDeTelefone,
  buscarSituacaoDaPessoa,
  comTravaDoTelefone,
} from '../adapters/crm-api-publica.repository.js';
import { buscarOportunidade } from '../adapters/crm-oportunidades.repository.js';
import { buscarStatusDoPipeline } from '../adapters/crm-options.repository.js';
import { ACOES_CRM, ACOES_DUPLICIDADE, CRM_FEATURES } from '../constants.js';
import { exigir } from './acoes.service.js';
import {
  atualizarCamposPessoa,
  gerarLinkFormulario,
  identificarOuCriarPessoa,
  identificarPessoa,
  moverOportunidade,
  podeReceberMarketing,
  registrarOptOut,
} from './api-publica.service.js';
import { obterRegras } from './duplicidade.service.js';
import { criarLinkDoFormulario } from './formulario-links.service.js';
import { atualizarLeadExistente, registrarNovoLead } from './leads.service.js';
import { mudarStatusDaOportunidade } from './oportunidades.service.js';

vi.mock('#core/tenant/feature-flags.js', () => ({
  featureAtiva: vi.fn(),
  garantirFeature: vi.fn(),
}));

vi.mock('#core/tenant/module-access.js', () => ({ moduloAtivo: vi.fn() }));

vi.mock('../adapters/crm-api-publica.repository.js', () => ({
  buscarPessoasPorChaveDeTelefone: vi.fn(),
  buscarSituacaoDaPessoa: vi.fn(),
  comTravaDoTelefone: vi.fn(),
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

    expect(exigir).toHaveBeenCalledWith(ator, ACOES_CRM.PESSOA_CRIAR);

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
