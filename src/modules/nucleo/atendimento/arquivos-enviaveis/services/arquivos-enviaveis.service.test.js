/* eslint-disable no-magic-numbers -- tamanhos e contagens dos casos */
/**
 * @file Testes unitários da biblioteca de arquivos enviáveis: limites, duplicado, desfazer o
 * guardado, remoção, URL e envio manual. Repository, armazenamento e envio simulados.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { excluirArquivo, guardarArquivo, urlAssinada } from '#core/armazenamento/armazenamento.js';
import { buscarConversaParaEnvio } from '#modules/nucleo/atendimento/envio/adapters/envio.repository.js';
import { enviarMensagem } from '#modules/nucleo/atendimento/envio/services/envio.service.js';
import { podeVerConversa } from '#modules/nucleo/atendimento/inbox/visibilidade.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import * as repo from '../adapters/arquivos-enviaveis.repository.js';
import { LIMITES_DOS_ARQUIVOS_ENVIAVEIS as LIMITES } from '../constants.js';
import { pdf, windowsExe } from '../testing/amostras.js';
import {
  auditoriaDaBiblioteca,
  editarArquivoEnviavel,
  enviarDaBiblioteca,
  enviarParaABiblioteca,
  listarBiblioteca,
  obterArquivoEnviavel,
  removerDaBiblioteca,
  urlDoArquivoEnviavel,
} from './arquivos-enviaveis.service.js';

vi.mock('#core/armazenamento/armazenamento.js', () => ({
  excluirArquivo: vi.fn(),
  guardarArquivo: vi.fn(),
  urlAssinada: vi.fn(),
}));

vi.mock('#modules/nucleo/atendimento/envio/adapters/envio.repository.js', () => ({
  buscarConversaParaEnvio: vi.fn(),
}));

vi.mock('#modules/nucleo/atendimento/envio/services/envio.service.js', () => ({
  enviarMensagem: vi.fn(),
}));

vi.mock('#modules/nucleo/atendimento/inbox/visibilidade.js', () => ({ podeVerConversa: vi.fn() }));
vi.mock('../adapters/arquivos-enviaveis.repository.js');

const TENANT = '00000000-0000-4000-8000-000000000001';
const USUARIO = '00000000-0000-4000-8000-0000000000a1';
const ID = '00000000-0000-4000-8000-0000000000d1';
const CONVERSA = '00000000-0000-4000-8000-0000000000c1';
const ARQUIVO_ID = '00000000-0000-4000-8000-0000000000f1';

const ITEM = {
  id: ID,
  arquivoId: ARQUIVO_ID,
  nome: 'Tabela',
  quandoEnviar: 'ao pedir preço',
  tipo: 'documento',
  mime: 'application/pdf',
  tamanhoBytes: 80,
  tags: [],
  estado: 'ativo',
};

const ENVIO = {
  tenantId: TENANT,
  usuarioId: USUARIO,
  arquivo: { buffer: pdf(), nome: 'tabela.pdf' },
  quandoEnviar: 'ao pedir preço',
};

const conflito = (motivo) => ({
  statusCode: HTTP_STATUS.CONFLICT,
  code: ERROR_CODES.RESOURCE_CONFLICT,
  details: { motivo },
});

const enviarManual = () =>
  enviarDaBiblioteca({
    tenantId: TENANT,
    usuarioId: USUARIO,
    papel: 'OPERADOR',
    conversaId: CONVERSA,
    arquivoEnviavelId: ID,
  });

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, 'info').mockImplementation(() => {});
  repo.buscarIdPorHash.mockResolvedValue(null);
  repo.medirBiblioteca.mockResolvedValue({ total: 0, ativos: 0, bytes: 0 });
  repo.inserirArquivoEnviavel.mockResolvedValue({ item: ITEM });
  repo.buscarArquivoEnviavel.mockResolvedValue(ITEM);
  guardarArquivo.mockResolvedValue({ arquivoId: ARQUIVO_ID, estado: 'disponivel' });
  buscarConversaParaEnvio.mockResolvedValue({ id: CONVERSA });
  podeVerConversa.mockReturnValue(true);
  enviarMensagem.mockResolvedValue({ mensagemId: 'm1', erroCodigo: null });
});

describe('enviarParaABiblioteca', () => {
  it('guarda, grava o item e não devolve o arquivoId do armazenamento', async () => {
    const item = await enviarParaABiblioteca(ENVIO);

    expect(item).toMatchObject({ id: ID, nome: 'Tabela' });
    expect(item).not.toHaveProperty('arquivoId');

    expect(repo.inserirArquivoEnviavel).toHaveBeenCalledWith(
      TENANT,
      expect.objectContaining({ arquivoId: ARQUIVO_ID, nome: 'tabela', criadoPor: USUARIO }),
      { arquivos: LIMITES.ARQUIVOS_POR_TENANT, espacoBytes: LIMITES.ESPACO_POR_TENANT_BYTES },
    );

    expect(excluirArquivo).not.toHaveBeenCalled();
  });

  it('executável é recusado antes de ler o banco ou guardar', async () => {
    await expect(
      enviarParaABiblioteca({ ...ENVIO, arquivo: { buffer: windowsExe(), nome: 'a.pdf' } }),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.BAD_REQUEST });

    expect(repo.buscarIdPorHash).not.toHaveBeenCalled();
    expect(guardarArquivo).not.toHaveBeenCalled();
  });

  it('duplicado → 409 com o id do existente, sem guardar', async () => {
    repo.buscarIdPorHash.mockResolvedValue(ID);

    await expect(enviarParaABiblioteca(ENVIO)).rejects.toMatchObject({
      statusCode: HTTP_STATUS.CONFLICT,
      details: { motivo: 'duplicado', arquivoId: ID },
    });

    expect(guardarArquivo).not.toHaveBeenCalled();
  });

  it.each([
    ['limite_de_arquivos', { total: LIMITES.ARQUIVOS_POR_TENANT, bytes: 0 }],
    ['limite_de_espaco', { total: 1, bytes: LIMITES.ESPACO_POR_TENANT_BYTES }],
  ])('%s → 409 sem guardar', async (motivo, uso) => {
    repo.medirBiblioteca.mockResolvedValue(uso);

    await expect(enviarParaABiblioteca(ENVIO)).rejects.toMatchObject(conflito(motivo));
    expect(guardarArquivo).not.toHaveBeenCalled();
  });

  it('armazenamento não deixou disponível → 503 e apaga o guardado', async () => {
    guardarArquivo.mockResolvedValue({ arquivoId: ARQUIVO_ID, estado: 'pendente' });

    await expect(enviarParaABiblioteca(ENVIO)).rejects.toMatchObject({
      statusCode: HTTP_STATUS.SERVICE_UNAVAILABLE,
    });

    expect(excluirArquivo).toHaveBeenCalledWith({ tenantId: TENANT, arquivoId: ARQUIVO_ID });
    expect(repo.inserirArquivoEnviavel).not.toHaveBeenCalled();
  });

  it('falha ao gravar apaga o original e repassa o erro', async () => {
    repo.inserirArquivoEnviavel.mockRejectedValue(new Error('falhou'));

    await expect(enviarParaABiblioteca(ENVIO)).rejects.toThrow('falhou');
    expect(excluirArquivo).toHaveBeenCalledWith({ tenantId: TENANT, arquivoId: ARQUIVO_ID });
  });

  it('perdeu a corrida (limite no INSERT) → 409 e apaga o original', async () => {
    repo.inserirArquivoEnviavel.mockResolvedValue({ motivo: 'limite_de_arquivos' });

    await expect(enviarParaABiblioteca(ENVIO)).rejects.toMatchObject(
      conflito('limite_de_arquivos'),
    );

    expect(excluirArquivo).toHaveBeenCalledOnce();
  });
});

describe('leitura, edição e remoção', () => {
  it('a lista devolve itens sem arquivoId, o uso e os limites', async () => {
    repo.listarArquivosEnviaveis.mockResolvedValue([ITEM]);
    repo.medirBiblioteca.mockResolvedValue({ total: 2, ativos: 1, bytes: 10 });

    const lista = await listarBiblioteca(TENANT, { estado: 'ativo' });

    expect(repo.listarArquivosEnviaveis).toHaveBeenCalledWith(TENANT, { estado: 'ativo' });
    expect(lista.uso).toEqual({ arquivos: 2, ativos: 1, espacoBytes: 10 });
    expect(lista.itens[0]).not.toHaveProperty('arquivoId');
    expect(lista.limites.arquivos).toBe(LIMITES.ARQUIVOS_POR_TENANT);
  });

  it('id que não é UUID → 404 sem consultar', async () => {
    await expect(obterArquivoEnviavel(TENANT, 'x')).rejects.toMatchObject({
      statusCode: HTTP_STATUS.NOT_FOUND,
    });

    await expect(auditoriaDaBiblioteca(TENANT, { arquivoEnviavelId: 'x' })).rejects.toMatchObject({
      statusCode: HTTP_STATUS.NOT_FOUND,
    });

    expect(repo.buscarArquivoEnviavel).not.toHaveBeenCalled();
  });

  it.each([
    ['obter', () => obterArquivoEnviavel(TENANT, ID)],
    ['editar', () => editarArquivoEnviavel(TENANT, USUARIO, ID, { nome: 'n' })],
    ['remover', () => removerDaBiblioteca(TENANT, USUARIO, ID)],
    ['url', () => urlDoArquivoEnviavel(TENANT, ID)],
  ])('%s: item de fora do tenant → 404', async (_nome, chamar) => {
    repo.buscarArquivoEnviavel.mockResolvedValue(null);
    repo.atualizarArquivoEnviavel.mockResolvedValue(null);
    repo.removerArquivoEnviavel.mockResolvedValue(null);

    await expect(chamar()).rejects.toMatchObject({ statusCode: HTTP_STATUS.NOT_FOUND });
    expect(excluirArquivo).not.toHaveBeenCalled();
    expect(urlAssinada).not.toHaveBeenCalled();
  });

  it('editar saneia só o que veio', async () => {
    repo.atualizarArquivoEnviavel.mockResolvedValue(ITEM);

    await editarArquivoEnviavel(TENANT, USUARIO, ID, { nome: '  <Preço>  ', tags: ['A', 'a'] });

    expect(repo.atualizarArquivoEnviavel).toHaveBeenCalledWith(
      TENANT,
      ID,
      { nome: 'Preço', tags: ['a'] },
      USUARIO,
    );
  });

  it.each([
    [0, true],
    [2, false],
  ])('remover com %i mensagens: apaga os bytes = %s', async (mensagens, apaga) => {
    repo.removerArquivoEnviavel.mockResolvedValue({ item: ITEM, mensagens });

    expect(await removerDaBiblioteca(TENANT, USUARIO, ID)).toEqual({
      id: ID,
      bytesApagados: apaga,
    });

    expect(excluirArquivo).toHaveBeenCalledTimes(apaga ? 1 : 0);
  });

  it('URL assinada com o ator de sistema do tenant', async () => {
    urlAssinada.mockResolvedValue({ url: 'https://u.test', expiraEm: 'agora' });

    expect(await urlDoArquivoEnviavel(TENANT, ID)).toEqual({
      url: 'https://u.test',
      expiraEm: 'agora',
      nome: 'Tabela',
      mime: 'application/pdf',
    });

    expect(urlAssinada).toHaveBeenCalledWith(
      expect.objectContaining({
        arquivoId: ARQUIVO_ID,
        ator: expect.objectContaining({ tenantId: TENANT, origem: 'sistema' }),
      }),
    );
  });
});

describe('enviarDaBiblioteca', () => {
  it('envia como mídia manual, com o nome só no documento', async () => {
    const resultado = await enviarManual();

    expect(enviarMensagem).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: TENANT,
        conversaId: CONVERSA,
        mensagem: expect.objectContaining({
          arquivoId: ARQUIVO_ID,
          nomeDoArquivo: 'Tabela.pdf',
        }),
      }),
    );

    expect(resultado).toEqual({ mensagemId: 'm1', erroCodigo: null, erroMotivo: null });
  });

  it('conversa que a pessoa não vê → 404 sem enviar', async () => {
    podeVerConversa.mockReturnValue(false);

    await expect(enviarManual()).rejects.toMatchObject({ statusCode: HTTP_STATUS.NOT_FOUND });
    expect(enviarMensagem).not.toHaveBeenCalled();
  });

  it('arquivado → 409 sem enviar', async () => {
    repo.buscarArquivoEnviavel.mockResolvedValue({ ...ITEM, estado: 'arquivado' });

    await expect(enviarManual()).rejects.toMatchObject(conflito('arquivado'));
    expect(enviarMensagem).not.toHaveBeenCalled();
  });
});
