/**
 * @file Testes das leituras do inbox (S1-E01 e INB-03) com repositórios dublados: recorte por papel
 * e escopo (EQP-06), recorte do bot, contagens dos filtros, cursor e página, 404 da conversa
 * invisível, pessoa pelo CRM em lotes, telefone, autor, mídia e status de entrega.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AppError } from '#core/errors/app-error.js';
import { obterApiPublica } from '#core/registry/modules.js';
import { HTTP_STATUS } from '#shared/constants/index.js';

import { MOTIVOS_DO_ERRO } from '../../envio/constants.js';
import {
  buscarConversaDoInbox,
  buscarMensagensQueCasam,
  contarConversasDoInbox,
  listarConversasDoInbox,
  listarMensagensDaConversa,
} from '../adapters/inbox.repository.js';
import { buscarResponsavelDaConversa } from '../adapters/tempo-real.repository.js';
import { PAGINACAO_DO_INBOX, PESSOAS_POR_CONSULTA_AO_CRM } from '../constants.js';
import { escreverCursor } from '../cursor.js';
import {
  contarConversas,
  listarConversas,
  listarMensagens,
  obterConversa,
  recorteDoLeitor,
  telefoneDoContato,
} from './inbox.service.js';

vi.mock('../adapters/inbox.repository.js', () => ({
  buscarConversaDoInbox: vi.fn(),
  buscarMensagensQueCasam: vi.fn(),
  contarConversasDoInbox: vi.fn(),
  listarConversasDoInbox: vi.fn(),
  listarMensagensDaConversa: vi.fn(),
}));

vi.mock('#modules/nucleo/atendimento/etiquetas/adapters/etiquetas.repository.js', () => ({
  listarEtiquetasDasConversas: vi.fn(async () => new Map()),
}));

vi.mock('../adapters/tempo-real.repository.js', () => ({
  buscarResponsavelDaConversa: vi.fn(),
}));

vi.mock('#core/registry/modules.js', () => ({ obterApiPublica: vi.fn() }));

vi.mock('#modules/nucleo/atendimento/sla/services/selo.service.js', () => ({
  slaDasConversas: vi.fn(async () => new Map()),
}));

const TENANT = '00000000-0000-4000-8000-000000000001';
const EU = '00000000-0000-4000-8000-0000000000a1';
const OUTRO = '00000000-0000-4000-8000-0000000000a2';
const CONVERSA = '00000000-0000-4000-8000-0000000000c1';
const PESSOA = '00000000-0000-4000-8000-0000000000e1';
const EM = '2026-12-06T10:15:30.123456';
const DATA = new Date('2026-12-06T10:15:30.123Z');
const LIMITE = 2;
const LOTE_A_MAIS = 5;
const TRES = 3;
/** Contagens que o repository devolve (valores distintos para ver o mapa). */
const CONTAGENS_DE_TESTE_MINHAS = 2;
const CONTAGENS_DE_TESTE_SEM_DONO = 3;
const CONTAGENS_DE_TESTE_COM_BOT = 4;
const CONTAGENS_DE_TESTE_AGUARDANDO_HUMANO = 5;
const CONTAGENS_DE_TESTE_ENCERRADAS = 6;
const CONTAGENS_DE_TESTE_AGUARDANDO_APROVACAO = 7;
const CONTAGENS_DE_TESTE = Object.freeze({
  minhas: CONTAGENS_DE_TESTE_MINHAS,
  semDono: CONTAGENS_DE_TESTE_SEM_DONO,
  comBot: CONTAGENS_DE_TESTE_COM_BOT,
  aguardandoHumano: CONTAGENS_DE_TESTE_AGUARDANDO_HUMANO,
  aguardandoAprovacao: CONTAGENS_DE_TESTE_AGUARDANDO_APROVACAO,
  encerradas: CONTAGENS_DE_TESTE_ENCERRADAS,
});
const DUAS = 2;
const DOIS_LOTES = 2;
const VALOR = 1500;
const TAMANHO_DO_SUFIXO = 12;

const OPERADOR = { tenantId: TENANT, userId: EU, role: 'OPERADOR' };
const DONO = { tenantId: TENANT, userId: EU, role: 'DONO' };
const MASTER = { tenantId: TENANT, userId: EU, role: 'MASTER' };

const FILTRO = { escopo: 'todas', limite: LIMITE };

/** Uma linha do repository da lista, com o que o teste mudar. */
function linhaDaConversa(extra = {}) {
  return {
    id: CONVERSA,
    status: 'aberta',
    modoIa: 'shadow',
    canalId: 'canal-1',
    canalNome: 'WhatsApp',
    canalTipo: 'whatsapp',
    contatoId: 'contato-1',
    nomePerfil: 'Ana',
    identificadorExterno: '5511987654321',
    pessoaId: null,
    responsavelId: null,
    responsavelNome: null,
    janelaExpiraEm: DATA,
    criadaEm: DATA,
    atividadeEm: DATA,
    cursorEm: EM,
    ultimaId: 'msg-1',
    ultimaDirecao: 'saida',
    ultimaTipo: 'texto',
    ultimaResumo: 'Olá',
    ultimaStatusEntrega: 'entregue',
    ultimaEnvioEstado: 'enviado',
    ultimaEm: DATA,
    ...extra,
  };
}

/** Uma linha do repository das mensagens. */
function linhaDaMensagem(extra = {}) {
  return {
    id: 'msg-1',
    direcao: 'saida',
    tipo: 'texto',
    tipoExterno: null,
    tipoEnvio: 'manual',
    conteudo: 'Olá',
    transcricao: null,
    arquivoId: null,
    arquivoMime: null,
    arquivoEstado: null,
    nomeDoArquivo: null,
    nomeDoTemplate: null,
    usuarioId: EU,
    usuarioNome: 'Bia',
    nomeDoAssistente: 'Assistente',
    statusEntrega: 'lido',
    envioEstado: 'enviado',
    erroCodigo: null,
    respondendoA: null,
    criadaEm: DATA,
    cursorEm: EM,
    seq: '41',
    ...extra,
  };
}

/** Um uuid de teste a partir de um sufixo curto. @param {string} sufixo */
const uuidDe = (sufixo) => `00000000-0000-4000-8000-${sufixo.padStart(TAMANHO_DO_SUFIXO, '0')}`;

const buscarPessoasParaVinculo = vi.fn();
const resumirOportunidadesAbertas = vi.fn();
let api;

beforeEach(() => {
  vi.clearAllMocks();
  buscarPessoasParaVinculo.mockResolvedValue({ itens: [] });
  resumirOportunidadesAbertas.mockResolvedValue({});
  api = { buscarPessoasParaVinculo, resumirOportunidadesAbertas };
  obterApiPublica.mockImplementation(() => api);
  listarConversasDoInbox.mockResolvedValue([]);
  listarMensagensDaConversa.mockResolvedValue([]);
  buscarConversaDoInbox.mockResolvedValue(linhaDaConversa());
  buscarResponsavelDaConversa.mockResolvedValue({ responsavelId: null });
});

describe('listarConversas com busca (S2-G04)', () => {
  beforeEach(() => {
    buscarMensagensQueCasam.mockResolvedValue([]);
  });

  it('sem busca: nada de CRM e nenhum campo `busca` no item', async () => {
    listarConversasDoInbox.mockResolvedValue([linhaDaConversa()]);

    const { itens } = await listarConversas(DONO, FILTRO);

    expect(buscarMensagensQueCasam).not.toHaveBeenCalled();
    expect(buscarPessoasParaVinculo).not.toHaveBeenCalled();
    expect(itens[0]).not.toHaveProperty('busca');
  });

  it('manda à consulta os termos, o tsquery e as pessoas do CRM (só as com nome), junto com os demais filtros', async () => {
    buscarPessoasParaVinculo.mockResolvedValue({
      itens: [
        { pessoaId: PESSOA, nome: 'Maria', situacao: 'ativa' },
        { pessoaId: OUTRO, nome: null, situacao: 'ativa' },
      ],
    });

    await listarConversas(OPERADOR, {
      ...FILTRO,
      status: ['aberta'],
      etiquetas: ['e1'],
      etiquetasModo: 'e',
      busca: 'Maria Preço',
    });

    expect(listarConversasDoInbox).toHaveBeenCalledWith(
      TENANT,
      expect.objectContaining({
        recorte: { todos: false, usuarioId: EU, semDono: true },
        status: ['aberta'],
        etiquetas: ['e1'],
        etiquetasModo: 'e',
        busca: {
          termos: ['maria', 'preco'],
          tsquery: 'maria:* & preco:*',
          digitos: null,
          pessoaIds: [PESSOA],
          comTelefone: true,
        },
      }),
    );
  });

  it('CRM recusa o leitor (403): a busca segue sem pessoas; outro erro propaga', async () => {
    buscarPessoasParaVinculo.mockRejectedValueOnce(
      new AppError({ statusCode: HTTP_STATUS.FORBIDDEN, code: 'FORBIDDEN', message: 'x' }),
    );

    await expect(listarConversas(DONO, { ...FILTRO, busca: 'ana' })).resolves.toBeDefined();

    expect(listarConversasDoInbox.mock.calls.at(-1)[1].busca.pessoaIds).toEqual([]);

    buscarPessoasParaVinculo.mockRejectedValueOnce(new Error('caiu'));

    await expect(listarConversas(DONO, { ...FILTRO, busca: 'ana' })).rejects.toThrow('caiu');
  });

  it('só símbolos: não consulta o CRM nem as mensagens', async () => {
    await listarConversas(DONO, { ...FILTRO, busca: '@@' });

    expect(buscarPessoasParaVinculo).not.toHaveBeenCalled();
    expect(buscarMensagensQueCasam).not.toHaveBeenCalled();
    expect(listarConversasDoInbox.mock.calls.at(-1)[1].busca.tsquery).toBeNull();
  });

  it('o item traz o acerto: mensagem tem prioridade, com trecho em segmentos', async () => {
    listarConversasDoInbox.mockResolvedValue([linhaDaConversa({ nomePerfil: 'Ana Preço' })]);

    buscarMensagensQueCasam.mockResolvedValue([
      { conversaId: CONVERSA, mensagemId: 'msg-9', texto: 'Qual o preço?' },
    ]);

    const { itens } = await listarConversas(DONO, { ...FILTRO, busca: 'preco' });

    expect(buscarMensagensQueCasam).toHaveBeenCalledWith(TENANT, [CONVERSA], 'preco:*');

    expect(itens[0].busca).toEqual({
      origem: 'mensagem',
      mensagemId: 'msg-9',
      segmentos: [
        { texto: 'Qual o ', destaque: false },
        { texto: 'preço', destaque: true },
        { texto: '?', destaque: false },
      ],
    });
  });

  it('sem mensagem que case: contato, depois telefone, depois pessoa', async () => {
    listarConversasDoInbox.mockResolvedValue([linhaDaConversa({ nomePerfil: 'Ana Souza' })]);

    const porNome = await listarConversas(DONO, { ...FILTRO, busca: 'souza' });

    expect(porNome.itens[0].busca.origem).toBe('contato');
    expect(porNome.itens[0].busca.segmentos).toContainEqual({ texto: 'Souza', destaque: true });

    const porTelefone = await listarConversas(DONO, { ...FILTRO, busca: '98765' });

    expect(porTelefone.itens[0].busca.origem).toBe('telefone');
    expect(porTelefone.itens[0].busca.segmentos).toContainEqual({ texto: '98765', destaque: true });

    listarConversasDoInbox.mockResolvedValue([linhaDaConversa({ pessoaId: PESSOA })]);

    buscarPessoasParaVinculo.mockResolvedValue({
      itens: [{ pessoaId: PESSOA, nome: 'Carla Dias', situacao: 'ativa' }],
    });

    const porPessoa = await listarConversas(DONO, { ...FILTRO, busca: 'carla' });

    expect(porPessoa.itens[0].busca.origem).toBe('pessoa');
    expect(porPessoa.itens[0].busca.segmentos).toContainEqual({ texto: 'Carla', destaque: true });
  });

  it('telefone oculto ao papel: a consulta não casa por telefone', async () => {
    api.listarCamposLegiveis = vi.fn().mockResolvedValue({ campos: [{ chave: 'nome' }] });

    await listarConversas(OPERADOR, { ...FILTRO, busca: '98765' });

    expect(listarConversasDoInbox.mock.calls.at(-1)[1].busca.comTelefone).toBe(false);
  });

  it('defesa em profundidade: conversa de outro dono não sai para o OPERADOR', async () => {
    listarConversasDoInbox.mockResolvedValue([linhaDaConversa({ responsavelId: OUTRO })]);

    const { itens } = await listarConversas(OPERADOR, { ...FILTRO, busca: 'ana' });

    expect(itens).toEqual([]);
  });
});

describe('recorteDoLeitor (EQP-06 com o escopo)', () => {
  it.each([
    [OPERADOR, 'todas', { todos: false, usuarioId: EU, semDono: true }],
    [OPERADOR, 'minhas', { todos: false, usuarioId: EU, semDono: false }],
    [OPERADOR, 'sem_dono', { todos: false, usuarioId: null, semDono: true }],
    [DONO, 'todas', { todos: true, usuarioId: null, semDono: false }],
    [MASTER, 'todas', { todos: true, usuarioId: null, semDono: false }],
    [DONO, 'minhas', { todos: false, usuarioId: EU, semDono: false }],
    [DONO, 'sem_dono', { todos: false, usuarioId: null, semDono: true }],
  ])('%o com %s', (leitor, escopo, esperado) => {
    expect(recorteDoLeitor(leitor, escopo)).toEqual(esperado);
  });

  it('BOT (que nem passa pela rota) não ganha "todas"', () => {
    expect(recorteDoLeitor({ ...OPERADOR, role: 'BOT' }, 'todas').todos).toBe(false);
  });
});

describe('telefoneDoContato', () => {
  it('wa_id vira E.164; anonimizado não tem telefone', () => {
    expect(telefoneDoContato('5511987654321')).toBe('+5511987654321');
    expect(telefoneDoContato('+14155550123')).toBe('+14155550123');
    expect(telefoneDoContato('anonimizado:contato-1')).toBeNull();
  });
});

describe('listarConversas', () => {
  it('pede uma linha a mais, com o recorte do papel e o status; sem sobra, sem cursor', async () => {
    listarConversasDoInbox.mockResolvedValue([linhaDaConversa()]);

    const resultado = await listarConversas(OPERADOR, { ...FILTRO, status: ['aberta'] });

    expect(listarConversasDoInbox).toHaveBeenCalledWith(TENANT, {
      recorte: { todos: false, usuarioId: EU, semDono: true },
      recorteDoBot: null,
      status: ['aberta'],
      posicao: null,
      quantos: LIMITE + 1,
      tamanhoDoResumo: expect.any(Number),
    });

    expect(resultado.proximoCursor).toBeNull();
    expect(resultado.itens).toHaveLength(1);
  });

  it('recorte do bot (INB-03) vai à consulta junto com o escopo e o status', async () => {
    listarConversasDoInbox.mockResolvedValue([]);

    await listarConversas(DONO, { ...FILTRO, escopo: 'sem_dono', recorte: 'com_bot' });

    expect(listarConversasDoInbox).toHaveBeenCalledWith(
      TENANT,
      expect.objectContaining({
        recorte: { todos: false, usuarioId: null, semDono: true },
        recorteDoBot: 'com_bot',
      }),
    );
  });

  it('com sobra: devolve o limite e o cursor da última linha da página', async () => {
    const ultima = linhaDaConversa({ id: uuidDe('2'), cursorEm: '2026-12-06T09:00:00.000001' });

    listarConversasDoInbox.mockResolvedValue([
      linhaDaConversa({ id: uuidDe('1') }),
      ultima,
      linhaDaConversa({ id: uuidDe('3') }),
    ]);

    const resultado = await listarConversas(DONO, FILTRO);

    expect(resultado.itens.map((item) => item.id)).toEqual([uuidDe('1'), uuidDe('2')]);

    expect(resultado.proximoCursor).toBe(
      escreverCursor(PAGINACAO_DO_INBOX.ORDEM_DAS_CONVERSAS, {
        em: ultima.cursorEm,
        id: ultima.id,
      }),
    );
  });

  it('o cursor recebido vira a posição da consulta', async () => {
    const cursor = escreverCursor(PAGINACAO_DO_INBOX.ORDEM_DAS_CONVERSAS, { em: EM, id: CONVERSA });

    await listarConversas(DONO, { ...FILTRO, cursor });

    expect(listarConversasDoInbox).toHaveBeenCalledWith(
      TENANT,
      expect.objectContaining({ posicao: { em: EM, id: CONVERSA } }),
    );
  });

  it('cursor inválido ou das mensagens: 400 sem consultar', async () => {
    const cursor = escreverCursor(PAGINACAO_DO_INBOX.ORDEM_DAS_MENSAGENS, { em: EM, id: CONVERSA });

    await expect(listarConversas(DONO, { ...FILTRO, cursor })).rejects.toMatchObject({
      statusCode: HTTP_STATUS.BAD_REQUEST,
    });

    await expect(listarConversas(DONO, { ...FILTRO, cursor: 'lixo' })).rejects.toMatchObject({
      statusCode: HTTP_STATUS.BAD_REQUEST,
    });

    expect(listarConversasDoInbox).not.toHaveBeenCalled();
  });

  it('linha de outro dono que escapasse da consulta não chega ao OPERADOR', async () => {
    listarConversasDoInbox.mockResolvedValue([
      linhaDaConversa({ id: uuidDe('1'), responsavelId: OUTRO }),
      linhaDaConversa({ id: uuidDe('2'), responsavelId: EU }),
      linhaDaConversa({ id: uuidDe('3'), responsavelId: null }),
    ]);

    const { itens } = await listarConversas(OPERADOR, { ...FILTRO, limite: TRES });

    expect(itens.map((item) => item.id)).toEqual([uuidDe('2'), uuidDe('3')]);
  });

  it('monta o item: contato com telefone, responsável, última mensagem e atividade', async () => {
    listarConversasDoInbox.mockResolvedValue([
      linhaDaConversa({ responsavelId: EU, responsavelNome: 'Bia' }),
    ]);

    const [item] = (await listarConversas(OPERADOR, FILTRO)).itens;

    expect(item).toEqual({
      id: CONVERSA,
      status: 'aberta',
      modoIa: 'shadow',
      canal: { id: 'canal-1', nome: 'WhatsApp', tipo: 'whatsapp' },
      contato: { id: 'contato-1', nomePerfil: 'Ana', telefone: '+5511987654321' },
      pessoa: null,
      oportunidade: null,
      responsavel: { id: EU, nome: 'Bia' },
      ultimaMensagem: {
        id: 'msg-1',
        direcao: 'saida',
        tipo: 'texto',
        resumo: 'Olá',
        statusEntrega: 'entregue',
        envioEstado: 'enviado',
        em: DATA.toISOString(),
      },
      atividadeEm: DATA.toISOString(),
      transbordo: null,
      rascunhoPendenteId: null,
      fila: null,
      etiquetas: [],
      sla: null,
      situacao: 'nenhuma',
      adiadaAte: null,
    });
  });

  it('S1-D04 e S1-D01: transbordo pendente e rascunho pendente no item', async () => {
    listarConversasDoInbox.mockResolvedValue([
      linhaDaConversa({
        aguardandoHumanoDesde: DATA,
        transbordoGatilho: 'palavra_de_risco',
        transbordoMotivo: 'palavra_de_risco',
        transbordoTermo: 'procon',
        rascunhoPendenteId: uuidDe('9'),
      }),
    ]);

    const { itens } = await listarConversas(DONO, FILTRO);

    expect(itens[0]).toMatchObject({
      transbordo: {
        desde: DATA.toISOString(),
        gatilho: 'palavra_de_risco',
        motivo: 'palavra_de_risco',
        termo: 'procon',
      },
      rascunhoPendenteId: uuidDe('9'),
    });
  });

  it('última mensagem de entrada sai sem status de entrega; sem mensagem, null', async () => {
    listarConversasDoInbox.mockResolvedValue([
      linhaDaConversa({
        id: uuidDe('1'),
        ultimaDirecao: 'entrada',
        ultimaStatusEntrega: 'enviado',
      }),
      linhaDaConversa({ id: uuidDe('2'), ultimaId: null }),
    ]);

    const { itens } = await listarConversas(DONO, FILTRO);

    expect(itens[0].ultimaMensagem.statusEntrega).toBeNull();
    expect(itens[1].ultimaMensagem).toBeNull();
  });

  it('pessoa vinculada: nome e situação pela API do CRM, com o ator humano', async () => {
    buscarPessoasParaVinculo.mockResolvedValue({
      itens: [{ pessoaId: PESSOA, nome: 'Ana Souza', situacao: 'arquivada' }],
    });

    listarConversasDoInbox.mockResolvedValue([linhaDaConversa({ pessoaId: PESSOA })]);

    const [item] = (await listarConversas(OPERADOR, FILTRO)).itens;

    expect(item.pessoa).toEqual({ id: PESSOA, nome: 'Ana Souza', situacao: 'arquivada' });

    expect(buscarPessoasParaVinculo).toHaveBeenCalledWith(
      { tenantId: TENANT, usuarioId: EU, papel: 'OPERADOR', origem: 'usuario' },
      { ids: [PESSOA], limite: 1 },
    );
  });

  it('pessoa que o CRM não devolve ao leitor fica sem nome', async () => {
    listarConversasDoInbox.mockResolvedValue([linhaDaConversa({ pessoaId: PESSOA })]);

    const [item] = (await listarConversas(OPERADOR, FILTRO)).itens;

    expect(item.pessoa).toEqual({ id: PESSOA, nome: null, situacao: null });
  });

  it('pessoas em lotes do limite do CRM, sem repetir id; sem pessoa, sem chamada', async () => {
    const quantas = PESSOAS_POR_CONSULTA_AO_CRM + LOTE_A_MAIS;
    const linhas = Array.from({ length: quantas }, (_, i) =>
      linhaDaConversa({ id: uuidDe(`1${i}`), pessoaId: uuidDe(`2${i}`) }),
    );

    linhas.push(linhaDaConversa({ id: uuidDe('999'), pessoaId: uuidDe('20') }));
    listarConversasDoInbox.mockResolvedValue(linhas);

    await listarConversas(DONO, { ...FILTRO, limite: linhas.length });

    expect(buscarPessoasParaVinculo).toHaveBeenCalledTimes(DOIS_LOTES);
    expect(buscarPessoasParaVinculo.mock.calls[0][1].ids).toHaveLength(PESSOAS_POR_CONSULTA_AO_CRM);
    expect(buscarPessoasParaVinculo.mock.calls[1][1]).toMatchObject({ limite: LOTE_A_MAIS });

    buscarPessoasParaVinculo.mockClear();
    listarConversasDoInbox.mockResolvedValue([linhaDaConversa()]);
    await listarConversas(DONO, FILTRO);

    expect(buscarPessoasParaVinculo).not.toHaveBeenCalled();
  });

  it('CRM recusa (403): a lista sai sem nome; outro erro do CRM propaga', async () => {
    listarConversasDoInbox.mockResolvedValue([linhaDaConversa({ pessoaId: PESSOA })]);

    buscarPessoasParaVinculo.mockRejectedValue(
      new AppError({ statusCode: HTTP_STATUS.FORBIDDEN, code: 'MODULE_NOT_ENABLED', message: 'x' }),
    );

    const [item] = (await listarConversas(DONO, FILTRO)).itens;

    expect(item.pessoa.nome).toBeNull();

    buscarPessoasParaVinculo.mockRejectedValue(new Error('banco caiu'));

    await expect(listarConversas(DONO, FILTRO)).rejects.toThrow('banco caiu');
  });

  it('S1-E08: oportunidade aberta da pessoa vem do CRM, em lote; sem resumo, null', async () => {
    const resumo = {
      oportunidadeId: uuidDe('9'),
      pipelineId: uuidDe('8'),
      pipelineNome: 'Vendas',
      etapaId: 'proposta',
      etapaNome: 'Proposta',
      valor: VALOR,
      moeda: 'BRL',
    };

    resumirOportunidadesAbertas.mockResolvedValue({ [PESSOA]: resumo, [uuidDe('77')]: null });

    listarConversasDoInbox.mockResolvedValue([
      linhaDaConversa({ id: uuidDe('1'), pessoaId: PESSOA }),
      linhaDaConversa({ id: uuidDe('2'), pessoaId: uuidDe('77') }),
      linhaDaConversa({ id: uuidDe('3') }),
    ]);

    const { itens } = await listarConversas(OPERADOR, { ...FILTRO, limite: TRES });

    expect(itens.map((item) => item.oportunidade)).toEqual([resumo, null, null]);
    expect(resumirOportunidadesAbertas).toHaveBeenCalledTimes(1);

    expect(resumirOportunidadesAbertas).toHaveBeenCalledWith(
      { tenantId: TENANT, usuarioId: EU, papel: 'OPERADOR', origem: 'usuario' },
      [PESSOA, uuidDe('77')],
    );
  });

  it('S1-E08: lotes do limite do CRM; sem pessoa, sem chamada; CRM 403 vira null', async () => {
    const quantas = PESSOAS_POR_CONSULTA_AO_CRM + LOTE_A_MAIS;

    listarConversasDoInbox.mockResolvedValue(
      Array.from({ length: quantas }, (_, i) =>
        linhaDaConversa({ id: uuidDe(`1${i}`), pessoaId: uuidDe(`2${i}`) }),
      ),
    );

    await listarConversas(DONO, { ...FILTRO, limite: quantas });

    expect(resumirOportunidadesAbertas).toHaveBeenCalledTimes(DOIS_LOTES);

    resumirOportunidadesAbertas.mockClear();
    listarConversasDoInbox.mockResolvedValue([linhaDaConversa()]);
    await listarConversas(DONO, FILTRO);

    expect(resumirOportunidadesAbertas).not.toHaveBeenCalled();

    listarConversasDoInbox.mockResolvedValue([linhaDaConversa({ pessoaId: PESSOA })]);

    resumirOportunidadesAbertas.mockRejectedValue(
      new AppError({ statusCode: HTTP_STATUS.FORBIDDEN, code: 'MODULE_NOT_ENABLED', message: 'x' }),
    );

    expect((await listarConversas(DONO, FILTRO)).itens[0].oportunidade).toBeNull();

    resumirOportunidadesAbertas.mockRejectedValue(new Error('banco caiu'));

    await expect(listarConversas(DONO, FILTRO)).rejects.toThrow('banco caiu');
  });

  it('com campos legíveis do CRM (S1-F03): telefone oculto ao papel sai null', async () => {
    api.listarCamposLegiveis = vi.fn().mockResolvedValue({ campos: [{ chave: 'nome' }] });
    listarConversasDoInbox.mockResolvedValue([linhaDaConversa()]);

    const [oculto] = (await listarConversas(OPERADOR, FILTRO)).itens;

    expect(oculto.contato.telefone).toBeNull();

    api.listarCamposLegiveis.mockResolvedValue({ campos: [{ chave: 'telefone' }] });

    const [visivel] = (await listarConversas(OPERADOR, FILTRO)).itens;

    expect(visivel.contato.telefone).toBe('+5511987654321');
  });
});

describe('contarConversas (INB-03)', () => {
  it('uma consulta, no recorte de quem pede (gestão: todas), com as cinco chaves da API', async () => {
    contarConversasDoInbox.mockResolvedValue(CONTAGENS_DE_TESTE);

    await expect(contarConversas(DONO)).resolves.toEqual(CONTAGENS_DE_TESTE);

    expect(contarConversasDoInbox).toHaveBeenCalledTimes(1);

    expect(contarConversasDoInbox).toHaveBeenCalledWith(TENANT, {
      recorte: { todos: true, usuarioId: null, semDono: false },
      usuarioId: EU,
    });
  });

  it('OPERADOR: as contagens saem no recorte dele (as suas e as sem dono)', async () => {
    contarConversasDoInbox.mockResolvedValue(CONTAGENS_DE_TESTE);

    await contarConversas(OPERADOR);

    expect(contarConversasDoInbox).toHaveBeenCalledWith(TENANT, {
      recorte: { todos: false, usuarioId: EU, semDono: true },
      usuarioId: EU,
    });
  });
});

describe('obterConversa', () => {
  it('OPERADOR em conversa de outro: 404; inexistente: 404', async () => {
    buscarConversaDoInbox.mockResolvedValue(linhaDaConversa({ responsavelId: OUTRO }));

    await expect(obterConversa(OPERADOR, CONVERSA)).rejects.toMatchObject({
      statusCode: HTTP_STATUS.NOT_FOUND,
    });

    buscarConversaDoInbox.mockResolvedValue(null);

    await expect(obterConversa(DONO, CONVERSA)).rejects.toMatchObject({
      statusCode: HTTP_STATUS.NOT_FOUND,
    });

    expect(buscarPessoasParaVinculo).not.toHaveBeenCalled();
  });

  it('gestão vê a de outro; o cabeçalho traz a criação e o campo da janela (S1-A08)', async () => {
    buscarConversaDoInbox.mockResolvedValue(linhaDaConversa({ responsavelId: OUTRO }));

    const conversa = await obterConversa(DONO, CONVERSA);

    expect(conversa).toMatchObject({
      id: CONVERSA,
      responsavel: { id: OUTRO },
      criadaEm: DATA.toISOString(),
      janelaAbertaAte: DATA.toISOString(),
    });
  });

  it('cliente que nunca escreveu: janelaAbertaAte null (S1-A08)', async () => {
    buscarConversaDoInbox.mockResolvedValue(linhaDaConversa({ janelaExpiraEm: null }));

    await expect(obterConversa(DONO, CONVERSA)).resolves.toMatchObject({ janelaAbertaAte: null });
  });

  it('OPERADOR vê a sem dono e a sua', async () => {
    await expect(obterConversa(OPERADOR, CONVERSA)).resolves.toMatchObject({ id: CONVERSA });

    buscarConversaDoInbox.mockResolvedValue(linhaDaConversa({ responsavelId: EU }));

    await expect(obterConversa(OPERADOR, CONVERSA)).resolves.toMatchObject({ id: CONVERSA });
  });
});

describe('listarMensagens', () => {
  it('conversa invisível ou inexistente: 404 antes de ler mensagens', async () => {
    buscarResponsavelDaConversa.mockResolvedValue({ responsavelId: OUTRO });

    await expect(listarMensagens(OPERADOR, CONVERSA, { limite: LIMITE })).rejects.toMatchObject({
      statusCode: HTTP_STATUS.NOT_FOUND,
    });

    buscarResponsavelDaConversa.mockResolvedValue(null);

    await expect(listarMensagens(DONO, CONVERSA, { limite: LIMITE })).rejects.toMatchObject({
      statusCode: HTTP_STATUS.NOT_FOUND,
    });

    expect(listarMensagensDaConversa).not.toHaveBeenCalled();
  });

  it('página com cursor próprio das mensagens, com o `seq` da última (R-28)', async () => {
    const ultima = linhaDaMensagem({ id: uuidDe('2'), seq: '42' });

    listarMensagensDaConversa.mockResolvedValue([
      linhaDaMensagem({ id: uuidDe('1') }),
      ultima,
      linhaDaMensagem({ id: uuidDe('3') }),
    ]);

    const resultado = await listarMensagens(OPERADOR, CONVERSA, { limite: LIMITE });

    expect(listarMensagensDaConversa).toHaveBeenCalledWith(TENANT, {
      conversaId: CONVERSA,
      posicao: null,
      quantos: LIMITE + 1,
    });

    expect(resultado.itens).toHaveLength(LIMITE);

    expect(resultado.proximoCursor).toBe(
      escreverCursor(PAGINACAO_DO_INBOX.ORDEM_DAS_MENSAGENS, { em: EM, id: ultima.id, seq: '42' }),
    );
  });

  it('cursor da lista de conversas não vale nas mensagens: 400', async () => {
    const cursor = escreverCursor(PAGINACAO_DO_INBOX.ORDEM_DAS_CONVERSAS, { em: EM, id: CONVERSA });

    await expect(listarMensagens(DONO, CONVERSA, { limite: LIMITE, cursor })).rejects.toMatchObject(
      { statusCode: HTTP_STATUS.BAD_REQUEST },
    );
  });

  it('imagem lida pelo bot leva a nota; sem leitura, `null` (S2-D05)', async () => {
    listarMensagensDaConversa.mockResolvedValue([
      linhaDaMensagem({
        id: 'msg-lida',
        direcao: 'entrada',
        tipo: 'imagem',
        leituraTipo: 'comprovante_de_pagamento',
        leituraNota: 'Comprovante de pagamento detectado: R$ 150,00 em 11/12',
      }),
      linhaDaMensagem({ id: 'msg-sem', direcao: 'entrada', tipo: 'imagem' }),
    ]);

    const { itens } = await listarMensagens(DONO, CONVERSA, { limite: LIMITE });

    expect(itens[0].leituraDaImagem).toEqual({
      tipo: 'comprovante_de_pagamento',
      nota: 'Comprovante de pagamento detectado: R$ 150,00 em 11/12',
      origem: 'imagem',
    });

    expect(itens[1].leituraDaImagem).toBeNull();
  });

  it('mensagem do atendente: autor, tiques, envio, erro e o campo do motivo (S1-A05)', async () => {
    listarMensagensDaConversa.mockResolvedValue([
      linhaDaMensagem({
        statusEntrega: 'falhou',
        envioEstado: 'falhou',
        erroCodigo: 'fora_da_janela',
        respondendoA: uuidDe('7'),
      }),
    ]);

    const [mensagem] = (await listarMensagens(DONO, CONVERSA, { limite: LIMITE })).itens;

    expect(mensagem).toEqual({
      id: 'msg-1',
      direcao: 'saida',
      tipo: 'texto',
      tipoExterno: null,
      conteudo: 'Olá',
      transcricao: null,
      leituraDaImagem: null,
      template: null,
      midia: null,
      orcamentoEnviado: null,
      temFonte: false,
      ofensiva: false,
      ofensivaEm: null,
      autor: { tipo: 'atendente', usuarioId: EU, nome: 'Bia' },
      statusEntrega: 'falhou',
      envioEstado: 'falhou',
      erroCodigo: 'fora_da_janela',
      erroMotivo: MOTIVOS_DO_ERRO.fora_da_janela,
      respondendoA: uuidDe('7'),
      criadaEm: DATA.toISOString(),
      seq: '41',
    });
  });

  const NUMERO_DO_ORCAMENTO = 3;

  it('S2-D04: o PDF do orçamento enviado pelo bot traz o número para o rótulo da bolha', async () => {
    listarMensagensDaConversa.mockResolvedValue([
      linhaDaMensagem({ tipoEnvio: 'ia', usuarioId: null, orcamentoNumero: NUMERO_DO_ORCAMENTO }),
    ]);

    const [mensagem] = (await listarMensagens(DONO, CONVERSA, { limite: LIMITE })).itens;

    expect(mensagem.orcamentoEnviado).toEqual({ numero: NUMERO_DO_ORCAMENTO });
  });

  it('diz se a mensagem tem fonte registrada, para a bolha oferecer "Ver fonte"', async () => {
    listarMensagensDaConversa.mockResolvedValue([
      linhaDaMensagem({ tipoEnvio: 'ia', usuarioId: null, temFonte: true }),
      linhaDaMensagem({ tipoEnvio: 'ia', usuarioId: null, temFonte: false }),
    ]);

    const { itens } = await listarMensagens(DONO, CONVERSA, { limite: LIMITE });

    expect(itens.map((item) => item.temFonte)).toEqual([true, false]);
  });

  it('S2-G08: a marca de ofensiva volta na listagem, para não sumir ao recarregar', async () => {
    const MARCADA_EM = new Date('2026-12-16T12:00:00Z');

    listarMensagensDaConversa.mockResolvedValue([
      linhaDaMensagem({ direcao: 'entrada', usuarioId: null, ofensivaEm: MARCADA_EM }),
      linhaDaMensagem({ direcao: 'entrada', usuarioId: null }),
    ]);

    const { itens } = await listarMensagens(DONO, CONVERSA, { limite: LIMITE });

    expect(itens[0]).toMatchObject({ ofensiva: true, ofensivaEm: MARCADA_EM });
    expect(itens[1]).toMatchObject({ ofensiva: false, ofensivaEm: null });
  });

  it('autor: cliente, bot e sistema; entrada sem status de entrega', async () => {
    listarMensagensDaConversa.mockResolvedValue([
      linhaDaMensagem({ direcao: 'entrada', tipoEnvio: null, usuarioId: null }),
      linhaDaMensagem({ tipoEnvio: 'ia', usuarioId: null }),
      linhaDaMensagem({ tipoEnvio: 'automacao', usuarioId: null }),
    ]);

    const { itens } = await listarMensagens(DONO, CONVERSA, { limite: TRES });

    expect(itens.map((item) => item.autor.tipo)).toEqual(['cliente', 'bot', 'sistema']);
    expect(itens[0].statusEntrega).toBeNull();
    expect(itens[1].statusEntrega).toBe('lido');
  });

  it('autor do bot leva o nome do assistente na conversa (S1-G04); o do sistema não', async () => {
    listarMensagensDaConversa.mockResolvedValue([
      linhaDaMensagem({ tipoEnvio: 'ia', usuarioId: null, nomeDoAssistente: 'Luna' }),
      linhaDaMensagem({ tipoEnvio: 'automacao', usuarioId: null }),
    ]);

    const { itens } = await listarMensagens(DONO, CONVERSA, { limite: DUAS });

    expect(itens[0].autor).toEqual({ tipo: 'bot', usuarioId: null, nome: 'Luna' });
    expect(itens[1].autor).toEqual({ tipo: 'sistema', usuarioId: null, nome: null });
  });

  it('mídia: id do arquivo, MIME, nome e disponibilidade, nunca URL; template pelo nome', async () => {
    listarMensagensDaConversa.mockResolvedValue([
      linhaDaMensagem({
        tipo: 'documento',
        conteudo: 'Segue',
        arquivoId: uuidDe('50'),
        arquivoMime: 'application/pdf',
        arquivoEstado: 'disponivel',
        nomeDoArquivo: 'orcamento.pdf',
      }),
      linhaDaMensagem({
        tipo: 'imagem',
        arquivoId: uuidDe('51'),
        arquivoMime: 'image/jpeg',
        arquivoEstado: 'excluido',
      }),
      linhaDaMensagem({ tipo: 'template', conteudo: null, nomeDoTemplate: 'boas_vindas' }),
    ]);

    const { itens } = await listarMensagens(DONO, CONVERSA, { limite: TRES });

    expect(itens[0].midia).toEqual({
      arquivoId: uuidDe('50'),
      mime: 'application/pdf',
      nome: 'orcamento.pdf',
      disponivel: true,
    });

    expect(itens[1].midia).toMatchObject({ nome: null, disponivel: false });
    expect(itens[2].template).toEqual({ nome: 'boas_vindas' });
    expect(JSON.stringify(itens)).not.toMatch(/url/i);
  });
});

describe('cabeçalho e mensagens por papel (EQP-06, S1-E05)', () => {
  const BOT = { tenantId: TENANT, userId: EU, role: 'BOT' };

  it.each([
    [DONO, OUTRO, true],
    [MASTER, OUTRO, true],
    [OPERADOR, EU, true],
    [OPERADOR, null, true],
    [OPERADOR, OUTRO, false],
    [BOT, null, false],
  ])('%o, responsável %s: vê = %s', async (leitor, responsavelId, ve) => {
    buscarConversaDoInbox.mockResolvedValue(linhaDaConversa({ responsavelId }));
    buscarResponsavelDaConversa.mockResolvedValue({ responsavelId });

    const cabecalho = obterConversa(leitor, CONVERSA);
    const mensagens = listarMensagens(leitor, CONVERSA, { limite: LIMITE });

    if (ve) {
      await expect(cabecalho).resolves.toMatchObject({ id: CONVERSA });
      await expect(mensagens).resolves.toMatchObject({ itens: [] });
    } else {
      await expect(cabecalho).rejects.toMatchObject({ statusCode: HTTP_STATUS.NOT_FOUND });
      await expect(mensagens).rejects.toMatchObject({ statusCode: HTTP_STATUS.NOT_FOUND });
      expect(listarMensagensDaConversa).not.toHaveBeenCalled();
    }
  });
});
