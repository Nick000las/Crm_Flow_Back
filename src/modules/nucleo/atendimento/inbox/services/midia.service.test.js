/**
 * @file Testes da mídia das conversas (S1-E05, EQP-06) com repositórios e C5 dublados: quem lê o
 * arquivo, quem pode reenviá-lo e a leitura da mídia de uma mensagem (404, 410 e a URL).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { urlAssinada } from '#core/armazenamento/armazenamento.js';
import { AppError } from '#core/errors/app-error.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import { buscarMidiaDaMensagem, listarConversasDoArquivo } from '../adapters/midia.repository.js';
import { buscarResponsavelDaConversa } from '../adapters/tempo-real.repository.js';
import { obterMidiaDaMensagem, podeUsarArquivoNoEnvio, podeVerArquivo } from './midia.service.js';

vi.mock('#core/armazenamento/armazenamento.js', () => ({ urlAssinada: vi.fn() }));

vi.mock('../adapters/midia.repository.js', () => ({
  buscarMidiaDaMensagem: vi.fn(),
  listarConversasDoArquivo: vi.fn(),
}));

vi.mock('../adapters/tempo-real.repository.js', () => ({
  buscarResponsavelDaConversa: vi.fn(),
}));

const TENANT = '00000000-0000-4000-8000-000000000001';
const EU = '00000000-0000-4000-8000-0000000000a1';
const OUTRO = '00000000-0000-4000-8000-0000000000a2';
const CONVERSA = '00000000-0000-4000-8000-0000000000c1';
const MENSAGEM = '00000000-0000-4000-8000-0000000000d1';
const ARQUIVO = '00000000-0000-4000-8000-0000000000f1';
const TAMANHO = 1234;
const DIA_MS = 86_400_000;
const URL = 'https://armazenamento.test/assinada';
const EXPIRA = '2026-12-07T10:05:00.000Z';

const DONO = { tenantId: TENANT, userId: EU, role: 'DONO' };
const MASTER = { tenantId: TENANT, userId: EU, role: 'MASTER' };
const OPERADOR = { tenantId: TENANT, userId: EU, role: 'OPERADOR' };
const BOT = { tenantId: TENANT, userId: EU, role: 'BOT' };

/** @param {Record<string, unknown>} [extra] */
const midia = (extra = {}) => ({
  arquivoId: ARQUIVO,
  mime: 'audio/ogg',
  tamanho: TAMANHO,
  estado: 'disponivel',
  retencaoAte: null,
  nome: null,
  ...extra,
});

beforeEach(() => {
  vi.clearAllMocks();
  buscarResponsavelDaConversa.mockResolvedValue({ responsavelId: null });
  buscarMidiaDaMensagem.mockResolvedValue(midia());
  listarConversasDoArquivo.mockResolvedValue([]);
  urlAssinada.mockResolvedValue({ url: URL, expiraEm: EXPIRA });
});

describe('obterMidiaDaMensagem por papel', () => {
  it.each([
    [DONO, OUTRO, true],
    [MASTER, OUTRO, true],
    [OPERADOR, EU, true],
    [OPERADOR, null, true],
    [OPERADOR, OUTRO, false],
    [BOT, null, false],
  ])('%o, responsável %s: lê = %s', async (leitor, responsavelId, le) => {
    buscarResponsavelDaConversa.mockResolvedValue({ responsavelId });

    const resultado = obterMidiaDaMensagem(leitor, CONVERSA, MENSAGEM);

    if (le) {
      await expect(resultado).resolves.toEqual({
        url: URL,
        expiraEm: EXPIRA,
        mime: 'audio/ogg',
        nome: null,
        tamanho: TAMANHO,
      });

      expect(urlAssinada).toHaveBeenCalledWith({
        tenantId: TENANT,
        arquivoId: ARQUIVO,
        ator: { tenantId: TENANT, usuarioId: EU, papel: leitor.role, origem: 'usuario' },
      });
    } else {
      await expect(resultado).rejects.toMatchObject({ statusCode: HTTP_STATUS.NOT_FOUND });
      expect(buscarMidiaDaMensagem).not.toHaveBeenCalled();
      expect(urlAssinada).not.toHaveBeenCalled();
    }
  });
});

describe('obterMidiaDaMensagem: a mensagem e o arquivo', () => {
  it('conversa inexistente (ou de outro tenant): 404', async () => {
    buscarResponsavelDaConversa.mockResolvedValue(null);

    await expect(obterMidiaDaMensagem(DONO, CONVERSA, MENSAGEM)).rejects.toMatchObject({
      statusCode: HTTP_STATUS.NOT_FOUND,
    });
  });

  it.each([
    ['mensagem fora da conversa', null],
    ['mensagem sem mídia', midia({ arquivoId: null, estado: null })],
    ['mídia que nunca chegou (indisponível)', midia({ estado: 'indisponivel' })],
  ])('%s: 404, sem URL', async (_caso, linha) => {
    buscarMidiaDaMensagem.mockResolvedValue(linha);

    await expect(obterMidiaDaMensagem(DONO, CONVERSA, MENSAGEM)).rejects.toMatchObject({
      statusCode: HTTP_STATUS.NOT_FOUND,
    });

    expect(buscarMidiaDaMensagem).toHaveBeenCalledWith(TENANT, {
      conversaId: CONVERSA,
      mensagemId: MENSAGEM,
    });

    expect(urlAssinada).not.toHaveBeenCalled();
  });

  it.each([
    ['excluído', midia({ estado: 'excluido' })],
    ['com a retenção vencida', midia({ retencaoAte: new Date(Date.now() - DIA_MS) })],
  ])('arquivo %s: 410 MIDIA_EXPIRADA, sem URL', async (_caso, linha) => {
    buscarMidiaDaMensagem.mockResolvedValue(linha);

    await expect(obterMidiaDaMensagem(DONO, CONVERSA, MENSAGEM)).rejects.toMatchObject({
      statusCode: HTTP_STATUS.GONE,
      code: ERROR_CODES.MIDIA_EXPIRADA,
    });

    expect(urlAssinada).not.toHaveBeenCalled();
  });

  it('retenção ainda no prazo e nome do documento: devolve tudo', async () => {
    buscarMidiaDaMensagem.mockResolvedValue(
      midia({ retencaoAte: new Date(Date.now() + DIA_MS), nome: 'o.pdf', mime: 'application/pdf' }),
    );

    await expect(obterMidiaDaMensagem(OPERADOR, CONVERSA, MENSAGEM)).resolves.toMatchObject({
      nome: 'o.pdf',
      mime: 'application/pdf',
    });
  });

  it('o C5 negar (403) vira 404; outros erros sobem', async () => {
    urlAssinada.mockRejectedValueOnce(
      new AppError({ statusCode: HTTP_STATUS.FORBIDDEN, code: 'FORBIDDEN', message: 'x' }),
    );

    await expect(obterMidiaDaMensagem(DONO, CONVERSA, MENSAGEM)).rejects.toMatchObject({
      statusCode: HTTP_STATUS.NOT_FOUND,
    });

    urlAssinada.mockRejectedValueOnce(
      new AppError({
        statusCode: HTTP_STATUS.SERVICE_UNAVAILABLE,
        code: 'EXTERNAL_SERVICE_UNAVAILABLE',
        message: 'x',
      }),
    );

    await expect(obterMidiaDaMensagem(DONO, CONVERSA, MENSAGEM)).rejects.toMatchObject({
      statusCode: HTTP_STATUS.SERVICE_UNAVAILABLE,
    });
  });
});

describe('podeVerArquivo e podeUsarArquivoNoEnvio', () => {
  const alvo = { tenantId: TENANT, arquivoId: ARQUIVO };
  const operador = { usuarioId: EU, papel: 'OPERADOR' };
  const dono = { usuarioId: EU, papel: 'DONO' };

  it('arquivo fora de mensagem: só a gestão lê; qualquer um pode enviar', async () => {
    expect(await podeVerArquivo(operador, alvo)).toBe(false);
    expect(await podeVerArquivo(dono, alvo)).toBe(true);
    expect(await podeVerArquivo({ usuarioId: EU, papel: 'MASTER' }, alvo)).toBe(true);
    expect(await podeUsarArquivoNoEnvio(operador, alvo)).toBe(true);
    expect(listarConversasDoArquivo).toHaveBeenCalledWith(TENANT, ARQUIVO);
  });

  it('arquivo em conversa de outro: o OPERADOR não lê nem reenvia; o DONO sim', async () => {
    listarConversasDoArquivo.mockResolvedValue([{ conversaId: CONVERSA, responsavelId: OUTRO }]);

    expect(await podeVerArquivo(operador, alvo)).toBe(false);
    expect(await podeUsarArquivoNoEnvio(operador, alvo)).toBe(false);
    expect(await podeVerArquivo(dono, alvo)).toBe(true);
    expect(await podeUsarArquivoNoEnvio(dono, alvo)).toBe(true);
  });

  it('arquivo em conversa sem dono ou do próprio OPERADOR: lê e reenvia', async () => {
    listarConversasDoArquivo.mockResolvedValue([
      { conversaId: CONVERSA, responsavelId: null },
      { conversaId: MENSAGEM, responsavelId: EU },
    ]);

    expect(await podeVerArquivo(operador, alvo)).toBe(true);
    expect(await podeUsarArquivoNoEnvio(operador, alvo)).toBe(true);
  });
});
