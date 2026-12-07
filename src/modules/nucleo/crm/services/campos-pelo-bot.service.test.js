import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AppError } from '#core/errors/app-error.js';
import { featureAtiva } from '#core/tenant/feature-flags.js';
import { moduloAtivo } from '#core/tenant/module-access.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import { buscarSituacaoDaPessoa } from '../adapters/crm-api-publica.repository.js';
import { ACOES_CRM, CAMADA, CRM_FEATURES } from '../constants.js';
import { exigir, podeExecutar } from './acoes.service.js';
import { gravarCamposPeloBot, listarCamposColetaveis } from './api-publica.service.js';
import { triarCamposDoBot } from './campos-pelo-bot.service.js';
import { obterSchemaCampos } from './field-schema.service.js';
import { atualizarLeadExistente } from './leads.service.js';
import { schemaDoPapel } from './permissoes.service.js';

/**
 * S1-B06 (CRM-02): o Assistente grava só os campos extraídos que o dono liberou
 * na coluna BOT; o resto vira pendência para o atendente (T3). A permissão por
 * campo é a de verdade (`permissoes.service.js`), sobre um schema montado aqui.
 */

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

vi.mock('../adapters/crm-field-permissions.repository.js', () => ({
  substituirPermissoesDoPapel: vi.fn(),
}));

vi.mock('../adapters/leads.repository.js', () => ({ buscarLeadPorId: vi.fn() }));
vi.mock('./acoes.service.js', () => ({ exigir: vi.fn(), podeExecutar: vi.fn() }));

vi.mock('./field-schema.service.js', async (original) => ({
  ...(await original()),
  invalidarSchemaCampos: vi.fn(),
  obterSchemaCampos: vi.fn(),
}));

vi.mock('./leads.service.js', () => ({
  atualizarLeadExistente: vi.fn(),
  leadParaApi: vi.fn(),
  registrarNovoLead: vi.fn(),
}));

vi.mock('./visibilidade-pipeline.service.js', () => ({
  garantirOportunidadeVisivel: vi.fn(),
  garantirPessoaVisivel: vi.fn(),
  pipelinesOcultos: vi.fn(),
}));

const TENANT = '00000000-0000-4000-8000-000000000001';
const BOT_ID = '00000000-0000-4000-8000-000000000002';
const PESSOA = '00000000-0000-4000-8000-000000000003';
const CONVERSA = '00000000-0000-4000-8000-000000000004';
const ator = { tenantId: TENANT, usuarioId: BOT_ID, papel: ROLES.BOT, origem: 'bot' };
const ORCAMENTO = 1500;
const ORCAMENTO_COM_CENTAVOS = 2.5;
const ORCAMENTO_PEQUENO = 10;
const CPF_NUMERICO = 123;
const DUAS_TENTATIVAS = 2;
const ATIVA = { arquivada: false, naLixeira: false, anonimizada: false, optOut: false };

const campo = (chave, label, camada, extras = {}) => ({
  id: `f-${chave}`,
  chave,
  label,
  camada,
  ...extras,
});

const orcamento = campo('orcamento', 'Orçamento', CAMADA.CAMADA_3, { tipo: 'numero' });
const segmento = campo('segmento', 'Segmento', CAMADA.CAMADA_3, { tipo: 'texto' });

/** O schema do tenant e o que o dono liberou ao BOT (o resto é oculto). */
const SCHEMA = {
  visibilidade: [],
  listas: {},
  regras: [],
  definicoes: [orcamento, segmento],
  campos: [
    campo('nome', 'Nome', CAMADA.CAMADA_1, { tipo: 'texto' }),
    campo('email', 'E-mail', CAMADA.CAMADA_1, { tipo: 'email' }),
    campo('telefone', 'Telefone', CAMADA.CAMADA_1, { tipo: 'telefone' }),
    campo('tags', 'Tags', CAMADA.CAMADA_1, { tipo: 'selecao_multipla' }),
    campo('empresa', 'Empresa', CAMADA.CAMADA_2, { tipo: 'texto' }),
    campo('cpf', 'CPF', CAMADA.CAMADA_2, { tipo: 'cpf', sensivel: true }),
    orcamento,
    segmento,
  ],
  permissoes: [
    ['nome', 'edit'],
    ['email', 'edit'],
    ['empresa', 'edit'],
    ['tags', 'edit'],
    ['orcamento', 'edit'],
    ['telefone', 'view'],
  ].map(([chave, access]) => ({ role: ROLES.BOT, field_id: `f-${chave}`, access })),
};

beforeEach(() => {
  vi.clearAllMocks();
  moduloAtivo.mockResolvedValue(true);
  featureAtiva.mockImplementation(async (_tenant, flag) => flag === CRM_FEATURES.ASSISTENTE);
  obterSchemaCampos.mockResolvedValue(SCHEMA);
  exigir.mockResolvedValue(undefined);
  buscarSituacaoDaPessoa.mockResolvedValue(ATIVA);
  atualizarLeadExistente.mockResolvedValue({ id: PESSOA });
});

describe('T3: o BOT só grava o que foi liberado (S1-B06)', () => {
  it('T3 campo liberado: grava numa edição só, com autoria do BOT e a origem no histórico', async () => {
    const resultado = await gravarCamposPeloBot(
      ator,
      PESSOA,
      { nome: '  Ana Souza ', empresa: 'ACME', orcamento: ORCAMENTO },
      { conversaId: CONVERSA },
    );

    expect(resultado).toEqual({
      gravados: ['nome', 'empresa', 'orcamento'],
      pendencias: [],
      recusados: [],
      negacao: null,
    });

    expect(exigir).toHaveBeenCalledWith(ator, ACOES_CRM.PESSOA_EDITAR);
    expect(atualizarLeadExistente).toHaveBeenCalledTimes(1);

    expect(atualizarLeadExistente).toHaveBeenCalledWith(
      TENANT,
      PESSOA,
      { nome: 'Ana Souza', empresa: 'ACME', customFields: { orcamento: ORCAMENTO } },
      BOT_ID,
      {
        papel: ROLES.BOT,
        transacao: {
          conferir: expect.any(Function),
          detalhes: { origem: 'extracao_da_conversa', conversaId: CONVERSA },
        },
      },
    );
  });

  it('T3 campo não liberado: não grava, vira pendência com o valor e o 403 lista os campos', async () => {
    const resultado = await gravarCamposPeloBot(ator, PESSOA, {
      nome: 'Ana',
      telefone: '11987654321',
      cpf: '52998224725',
      segmento: 'Varejo',
    });

    expect(resultado.gravados).toEqual(['nome']);

    expect(resultado.pendencias).toEqual([
      { chave: 'telefone', rotulo: 'Telefone', valor: '11987654321', motivo: 'campo_nao_liberado' },
      { chave: 'cpf', rotulo: 'CPF', valor: '52998224725', motivo: 'campo_nao_liberado' },
      { chave: 'segmento', rotulo: 'Segmento', valor: 'Varejo', motivo: 'campo_nao_liberado' },
    ]);

    expect(resultado.negacao).toEqual({
      statusCode: HTTP_STATUS.FORBIDDEN,
      code: ERROR_CODES.FORBIDDEN,
      message: expect.stringContaining('Telefone'),
      fields: {
        telefone: [expect.any(String)],
        cpf: [expect.any(String)],
        segmento: [expect.any(String)],
      },
    });

    // Só o liberado foi para a gravação.
    expect(atualizarLeadExistente.mock.calls[0][2]).toEqual({ nome: 'Ana' });
  });

  it('T3 só campos não liberados: nenhuma gravação, tudo para o atendente', async () => {
    const resultado = await gravarCamposPeloBot(ator, PESSOA, { telefone: '11987654321' });

    expect(resultado.gravados).toEqual([]);
    expect(resultado.negacao?.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    expect(atualizarLeadExistente).not.toHaveBeenCalled();
  });

  it('T3 tipo inválido: recusado por campo, sem derrubar os válidos', async () => {
    const resultado = await gravarCamposPeloBot(ator, PESSOA, {
      email: 'nao-e-email',
      orcamento: 'mil reais',
      empresa: null,
      nome: 'Ana',
    });

    expect(resultado.gravados).toEqual(['nome']);

    expect(resultado.recusados).toEqual([
      { chave: 'email', motivo: 'valor_invalido', mensagem: 'Informe um e-mail válido' },
      { chave: 'orcamento', motivo: 'valor_invalido', mensagem: expect.any(String) },
      { chave: 'empresa', motivo: 'valor_invalido', mensagem: expect.stringContaining('limpa') },
    ]);

    expect(resultado.pendencias).toEqual([]);
    expect(resultado.negacao).toBeNull();
  });

  it('T3 campo inexistente: recusado e nada gravado', async () => {
    const resultado = await gravarCamposPeloBot(ator, PESSOA, { corFavorita: 'azul' });

    expect(resultado).toEqual({
      gravados: [],
      pendencias: [],
      recusados: [
        { chave: 'corFavorita', motivo: 'campo_inexistente', mensagem: expect.any(String) },
      ],
      negacao: null,
    });

    expect(atualizarLeadExistente).not.toHaveBeenCalled();
  });

  it('T3 sem a flag `crm.assistente`, nenhuma linha vale: todo campo vira pendência', async () => {
    featureAtiva.mockResolvedValue(false);

    const resultado = await gravarCamposPeloBot(ator, PESSOA, { nome: 'Ana' });

    expect(resultado.gravados).toEqual([]);
    expect(resultado.pendencias).toEqual([expect.objectContaining({ chave: 'nome' })]);
    expect(atualizarLeadExistente).not.toHaveBeenCalled();
  });

  it('chave com função própria (tags) fica fora da extração, mesmo liberada', async () => {
    const resultado = await gravarCamposPeloBot(ator, PESSOA, { tags: ['vip'] });

    expect(resultado.recusados).toEqual([
      { chave: 'tags', motivo: 'campo_fora_da_extracao', mensagem: expect.any(String) },
    ]);

    expect(atualizarLeadExistente).not.toHaveBeenCalled();
  });

  it('dado de outra pessoa (duplicidade): vira pendência e o resto grava na segunda tentativa', async () => {
    atualizarLeadExistente.mockRejectedValueOnce(
      new AppError({
        statusCode: HTTP_STATUS.CONFLICT,
        code: ERROR_CODES.DUPLICATE_WARNING,
        message: 'Encontramos leads parecidos',
        details: { duplicados: [] },
      }),
    );

    const resultado = await gravarCamposPeloBot(ator, PESSOA, {
      email: 'ana@exemplo.test',
      nome: 'Ana',
    });

    expect(resultado.gravados).toEqual(['nome']);

    expect(resultado.pendencias).toEqual([
      {
        chave: 'email',
        rotulo: 'E-mail',
        valor: 'ana@exemplo.test',
        motivo: 'possivel_duplicidade',
      },
    ]);

    expect(atualizarLeadExistente).toHaveBeenCalledTimes(DUAS_TENTATIVAS);
    expect(atualizarLeadExistente.mock.calls[1][2]).toEqual({ nome: 'Ana' });
  });

  it('400 da gravação num campo que veio: recusado e o resto grava', async () => {
    atualizarLeadExistente.mockRejectedValueOnce(
      new AppError({
        statusCode: HTTP_STATUS.BAD_REQUEST,
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Revise',
        fields: { customFields: ['Valor inválido para o campo "Orçamento"'] },
      }),
    );

    const resultado = await gravarCamposPeloBot(ator, PESSOA, {
      nome: 'Ana',
      orcamento: ORCAMENTO_PEQUENO,
    });

    expect(resultado.gravados).toEqual(['nome']);

    expect(resultado.recusados).toEqual([
      {
        chave: 'orcamento',
        motivo: 'valor_invalido',
        mensagem: expect.stringContaining('Orçamento'),
      },
    ]);
  });

  it('erro que não aponta campo sobe sem segunda tentativa', async () => {
    const erro = new Error('banco fora');

    atualizarLeadExistente.mockRejectedValueOnce(erro);

    await expect(gravarCamposPeloBot(ator, PESSOA, { nome: 'Ana' })).rejects.toBe(erro);
    expect(atualizarLeadExistente).toHaveBeenCalledTimes(1);
  });
});

describe('gravarCamposPeloBot: quem e onde', () => {
  it('só o ator BOT: humano leva 403 antes de qualquer leitura', async () => {
    await expect(
      gravarCamposPeloBot({ ...ator, papel: ROLES.OPERADOR, origem: 'usuario' }, PESSOA, {
        nome: 'Ana',
      }),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.FORBIDDEN, code: ERROR_CODES.FORBIDDEN });

    expect(exigir).not.toHaveBeenCalled();
    expect(buscarSituacaoDaPessoa).not.toHaveBeenCalled();
  });

  it('sem `pessoa.editar`: o 403 de `exigir` sobe e nada grava', async () => {
    exigir.mockRejectedValue(
      new AppError({
        statusCode: HTTP_STATUS.FORBIDDEN,
        code: ERROR_CODES.FORBIDDEN,
        message: 'O Assistente não tem permissão para esta ação.',
        details: { acao: ACOES_CRM.PESSOA_EDITAR },
      }),
    );

    await expect(gravarCamposPeloBot(ator, PESSOA, { nome: 'Ana' })).rejects.toMatchObject({
      details: { acao: ACOES_CRM.PESSOA_EDITAR },
    });

    expect(atualizarLeadExistente).not.toHaveBeenCalled();
  });

  it('arquivada e anonimizada: 409 sem gravar; na lixeira: 404', async () => {
    for (const situacao of [{ arquivada: true }, { anonimizada: true }]) {
      buscarSituacaoDaPessoa.mockResolvedValueOnce({ ...ATIVA, ...situacao });

      await expect(gravarCamposPeloBot(ator, PESSOA, { nome: 'Ana' })).rejects.toMatchObject({
        statusCode: HTTP_STATUS.CONFLICT,
      });
    }

    buscarSituacaoDaPessoa.mockResolvedValueOnce({ ...ATIVA, naLixeira: true });

    await expect(gravarCamposPeloBot(ator, PESSOA, { nome: 'Ana' })).rejects.toMatchObject({
      statusCode: HTTP_STATUS.NOT_FOUND,
    });

    expect(atualizarLeadExistente).not.toHaveBeenCalled();
  });

  it('entrada: campos vazios, fora de objeto ou conversa inválida são 400', async () => {
    for (const [campos, origem] of [
      [{}, undefined],
      [['nome'], undefined],
      [{ nome: 'Ana' }, { conversaId: 'x' }],
    ]) {
      await expect(gravarCamposPeloBot(ator, PESSOA, campos, origem)).rejects.toMatchObject({
        statusCode: HTTP_STATUS.BAD_REQUEST,
        code: ERROR_CODES.VALIDATION_ERROR,
      });
    }
  });
});

describe('triarCamposDoBot', () => {
  it('ordem: permissão antes de existência e tipo; campo oculto não vira "inexistente"', () => {
    const schema = schemaDoPapel(SCHEMA, ROLES.BOT);
    const triagem = triarCamposDoBot(schema, {
      cpf: CPF_NUMERICO,
      nome: 'Ana',
      orcamento: ORCAMENTO_COM_CENTAVOS,
    });

    expect(triagem.pendencias.map((item) => item.chave)).toEqual(['cpf']);

    expect(triagem.liberados).toEqual({
      nativos: { nome: 'Ana' },
      customFields: { orcamento: ORCAMENTO_COM_CENTAVOS },
    });

    expect(triagem.recusados).toEqual([]);
  });
});

describe('listarCamposColetaveis (CFG-05, S1-G03)', () => {
  it('só devolve o que a extração gravaria: sem só-leitura, sem oculto, sem fora da extração', async () => {
    podeExecutar.mockResolvedValue(true);

    const { campos, podeGravar } = await listarCamposColetaveis(ator);

    // `telefone` é só leitura, `cpf` e `segmento` ocultos, `tags` fora da extração.
    expect(campos.map(({ chave }) => chave).sort()).toEqual(
      ['email', 'empresa', 'nome', 'orcamento'].sort(),
    );

    expect(campos.find(({ chave }) => chave === 'orcamento')).toEqual({
      chave: 'orcamento',
      rotulo: 'Orçamento',
      tipo: 'numero',
      sensivel: false,
      opcoes: null,
    });

    expect(podeGravar).toBe(true);

    // A mesma regra de `gravarCamposPeloBot`: tudo que foi listado passa na triagem.
    const triagem = triarCamposDoBot(
      schemaDoPapel(SCHEMA, ROLES.BOT),
      Object.fromEntries(
        campos.map(({ chave }) => [chave, chave === 'orcamento' ? ORCAMENTO : 'a@b.com']),
      ),
    );

    expect(triagem.pendencias).toEqual([]);
    expect(triagem.recusados).toEqual([]);
  });

  it('sem a flag crm.assistente: lista vazia', async () => {
    featureAtiva.mockResolvedValue(false);
    podeExecutar.mockResolvedValue(false);

    expect(await listarCamposColetaveis(ator)).toEqual({ campos: [], podeGravar: false });
  });

  it('só o ator BOT', async () => {
    await expect(
      listarCamposColetaveis({ ...ator, papel: ROLES.DONO, origem: 'usuario' }),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.FORBIDDEN });
  });
});
