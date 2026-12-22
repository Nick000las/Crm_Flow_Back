import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AppError } from '#core/errors/app-error.js';
import { HTTP_STATUS } from '#shared/constants/index.js';

import {
  aprovarRascunho,
  assumirRascunhoDaConversa,
  editarRascunho,
  guardarRascunhoDaRodada,
  obsoletarRascunhosSuperados,
  obterRascunhoPendente,
} from './rascunhos.service.js';

const mocks = vi.hoisted(() => ({
  assumirRascunho: vi.fn(),
  concluirEnvioDoRascunho: vi.fn(),
  criarRascunho: vi.fn(),
  devolverParaPendente: vi.fn(),
  lerDonoDaConversa: vi.fn(),
  lerRascunho: vi.fn(),
  lerRascunhoPendente: vi.fn(),
  marcarObsoleto: vi.fn(),
  obsoletarSuperados: vi.fn(),
  tomarParaEnvio: vi.fn(),
  enviarMensagem: vi.fn(),
  atribuirConversa: vi.fn(),
  avisarSemFalhar: vi.fn(),
}));

vi.mock('../adapters/rascunhos.repository.js', () => ({
  assumirRascunho: mocks.assumirRascunho,
  concluirEnvioDoRascunho: mocks.concluirEnvioDoRascunho,
  criarRascunho: mocks.criarRascunho,
  devolverParaPendente: mocks.devolverParaPendente,
  lerDonoDaConversa: mocks.lerDonoDaConversa,
  lerRascunho: mocks.lerRascunho,
  lerRascunhoPendente: mocks.lerRascunhoPendente,
  marcarObsoleto: mocks.marcarObsoleto,
  obsoletarSuperados: mocks.obsoletarSuperados,
  tomarParaEnvio: mocks.tomarParaEnvio,
}));

vi.mock('#modules/nucleo/atendimento/envio/services/envio.service.js', () => ({
  enviarMensagem: mocks.enviarMensagem,
}));

vi.mock('#modules/nucleo/atendimento/inbox/services/atribuicao.service.js', () => ({
  atribuirConversa: mocks.atribuirConversa,
}));

vi.mock('#modules/nucleo/atendimento/services/avisar-conversa.service.js', () => ({
  avisarSemFalhar: mocks.avisarSemFalhar,
}));

const TENANT = '00000000-0000-4000-8000-000000000001';
const EU = '00000000-0000-4000-8000-0000000000a1';
const OUTRO = '00000000-0000-4000-8000-0000000000a2';
const CONVERSA = '00000000-0000-4000-8000-0000000000b1';
const RODADA = '00000000-0000-4000-8000-0000000000d1';
const RASCUNHO = '00000000-0000-4000-8000-0000000000e1';
const SAIDA = '00000000-0000-4000-8000-0000000000f1';
const CRIADO = new Date('2026-12-07T12:00:00Z');
const DUAS_TENTATIVAS = 2;

const OPERADOR = { tenantId: TENANT, userId: EU, role: 'OPERADOR' };
const DONO = { tenantId: TENANT, userId: EU, role: 'DONO' };
const MASTER = { tenantId: TENANT, userId: EU, role: 'MASTER' };

/** @param {object} [extra] */
const linha = (extra = {}) => ({
  id: RASCUNHO,
  conversaId: CONVERSA,
  rodadaId: RODADA,
  estado: 'pendente',
  texto: 'Das 9h às 18h.',
  textoEditado: null,
  decididoPorId: null,
  decididoPorNome: null,
  decididoEm: null,
  mensagemId: null,
  motivo: null,
  criadoEm: CRIADO,
  motivoSuperado: null,
  ...extra,
});

const ENVIO = {
  mensagemId: SAIDA,
  conversaId: CONVERSA,
  envioEstado: 'pendente',
  statusEntrega: 'enviado',
  externalId: null,
  erroCodigo: null,
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  mocks.lerDonoDaConversa.mockResolvedValue({ responsavelId: null });
  mocks.tomarParaEnvio.mockResolvedValue({ texto: 'Das 9h às 18h.' });
  mocks.enviarMensagem.mockResolvedValue(ENVIO);
  mocks.concluirEnvioDoRascunho.mockResolvedValue(true);
  mocks.atribuirConversa.mockResolvedValue({ responsavelId: EU });
  mocks.lerRascunho.mockResolvedValue(linha({ estado: 'aprovado', mensagemId: SAIDA }));
  mocks.avisarSemFalhar.mockResolvedValue(undefined);
});

describe('aprovar (SOM-02)', () => {
  it('envia o texto do bot pelo envio normal (tipo `ia`), conclui, assume a sem dono e avisa', async () => {
    const resultado = await aprovarRascunho(OPERADOR, CONVERSA, RASCUNHO);

    expect(mocks.tomarParaEnvio).toHaveBeenCalledWith(TENANT, {
      conversaId: CONVERSA,
      rascunhoId: RASCUNHO,
      usuarioId: EU,
      textoEditado: null,
    });

    expect(mocks.enviarMensagem).toHaveBeenCalledWith({
      tenantId: TENANT,
      conversaId: CONVERSA,
      mensagem: { tipo: 'texto', texto: 'Das 9h às 18h.' },
      tipoEnvio: 'ia',
      usuarioId: null,
      leitor: { usuarioId: EU, papel: 'OPERADOR' },
    });

    expect(mocks.concluirEnvioDoRascunho).toHaveBeenCalledWith(TENANT, {
      rascunhoId: RASCUNHO,
      estado: 'aprovado',
      mensagemId: SAIDA,
    });

    expect(mocks.atribuirConversa).toHaveBeenCalledWith(OPERADOR, CONVERSA, {});

    expect(mocks.avisarSemFalhar).toHaveBeenCalledWith(TENANT, CONVERSA, 'rascunho', {
      rascunhoId: RASCUNHO,
    });

    expect(resultado).toMatchObject({
      rascunho: { id: RASCUNHO, estado: 'aprovado', mensagemId: SAIDA },
      envio: { mensagemId: SAIDA, envioEstado: 'pendente', erroCodigo: null, erroMotivo: null },
      responsavelId: EU,
    });
  });

  it('clique duplo: só a primeira chamada envia; a segunda recebe 409 `rascunho_ja_decidido`', async () => {
    mocks.tomarParaEnvio
      .mockResolvedValueOnce({ texto: 'Das 9h às 18h.' })
      .mockResolvedValueOnce(null);

    mocks.lerRascunho.mockResolvedValue(linha({ estado: 'enviando' }));

    const [primeira, segunda] = await Promise.allSettled([
      aprovarRascunho(OPERADOR, CONVERSA, RASCUNHO),
      aprovarRascunho(OPERADOR, CONVERSA, RASCUNHO),
    ]);

    expect(primeira.status).toBe('fulfilled');
    expect(segunda.status).toBe('rejected');
    expect(/** @type {any} */ (segunda).reason.statusCode).toBe(HTTP_STATUS.CONFLICT);
    expect(/** @type {any} */ (segunda).reason.details.codigo).toBe('rascunho_ja_decidido');
    expect(mocks.enviarMensagem).toHaveBeenCalledTimes(1);
  });

  it('cliente escreveu de novo: 409 `rascunho_obsoleto`, marca obsoleto e não envia', async () => {
    mocks.tomarParaEnvio.mockResolvedValue(null);
    mocks.lerRascunho.mockResolvedValue(linha({ motivoSuperado: 'nova_mensagem' }));
    mocks.marcarObsoleto.mockResolvedValue(true);

    await expect(aprovarRascunho(OPERADOR, CONVERSA, RASCUNHO)).rejects.toMatchObject({
      statusCode: HTTP_STATUS.CONFLICT,
      details: { codigo: 'rascunho_obsoleto', estado: 'obsoleto' },
    });

    expect(mocks.marcarObsoleto).toHaveBeenCalledWith(TENANT, {
      rascunhoId: RASCUNHO,
      motivo: 'nova_mensagem',
    });

    expect(mocks.enviarMensagem).not.toHaveBeenCalled();
  });

  it('janela fechada (422 antes de gravar): devolve a pendente e repassa o erro', async () => {
    const janela = new AppError({
      statusCode: HTTP_STATUS.UNPROCESSABLE_ENTITY,
      code: 'JANELA_FECHADA',
      message: 'Fora da janela',
    });

    mocks.enviarMensagem.mockRejectedValue(janela);

    await expect(aprovarRascunho(OPERADOR, CONVERSA, RASCUNHO)).rejects.toBe(janela);
    expect(mocks.devolverParaPendente).toHaveBeenCalledWith(TENANT, RASCUNHO);
    expect(mocks.concluirEnvioDoRascunho).not.toHaveBeenCalled();
  });

  it('falha inesperada no envio: não devolve (nunca reenvia às cegas)', async () => {
    mocks.enviarMensagem.mockRejectedValue(new Error('banco fora'));

    await expect(aprovarRascunho(OPERADOR, CONVERSA, RASCUNHO)).rejects.toThrow('banco fora');
    expect(mocks.devolverParaPendente).not.toHaveBeenCalled();
  });

  it('R-25: fila de envio fora: 503 `QUEUE_UNAVAILABLE`, rascunho volta a pendente e nada é concluído', async () => {
    mocks.enviarMensagem.mockResolvedValueOnce({
      ...ENVIO,
      envioEstado: 'falhou',
      statusEntrega: 'falhou',
      erroCodigo: 'rede',
      foraDaFila: true,
    });

    mocks.lerRascunho.mockResolvedValueOnce(linha({ estado: 'pendente' }));

    await expect(aprovarRascunho(OPERADOR, CONVERSA, RASCUNHO)).rejects.toMatchObject({
      statusCode: HTTP_STATUS.SERVICE_UNAVAILABLE,
      code: 'QUEUE_UNAVAILABLE',
      message:
        'O envio não saiu: a fila de mensagens está fora. O rascunho continua pendente, tente de novo',
      details: { codigo: 'fila_indisponivel', estado: 'pendente', mensagemId: SAIDA },
    });

    expect(mocks.devolverParaPendente).toHaveBeenCalledWith(TENANT, RASCUNHO);
    expect(mocks.concluirEnvioDoRascunho).not.toHaveBeenCalled();
    expect(mocks.atribuirConversa).not.toHaveBeenCalled();

    expect(mocks.avisarSemFalhar).toHaveBeenCalledWith(TENANT, CONVERSA, 'rascunho', {
      rascunhoId: RASCUNHO,
    });

    // A fila voltou: aprovar de novo envia e conclui uma vez.
    await expect(aprovarRascunho(OPERADOR, CONVERSA, RASCUNHO)).resolves.toMatchObject({
      rascunho: { estado: 'aprovado' },
    });

    expect(mocks.enviarMensagem).toHaveBeenCalledTimes(DUAS_TENTATIVAS);
    expect(mocks.concluirEnvioDoRascunho).toHaveBeenCalledTimes(1);
  });

  it('conversa com dono: não reatribui', async () => {
    mocks.lerDonoDaConversa.mockResolvedValue({ responsavelId: EU });

    await expect(aprovarRascunho(OPERADOR, CONVERSA, RASCUNHO)).resolves.toMatchObject({
      responsavelId: EU,
    });

    expect(mocks.atribuirConversa).not.toHaveBeenCalled();
  });

  it('MASTER só lê: 403 sem tocar no rascunho', async () => {
    await expect(aprovarRascunho(MASTER, CONVERSA, RASCUNHO)).rejects.toMatchObject({
      statusCode: HTTP_STATUS.FORBIDDEN,
    });

    expect(mocks.tomarParaEnvio).not.toHaveBeenCalled();
  });

  it('OPERADOR em conversa de outro: 404', async () => {
    mocks.lerDonoDaConversa.mockResolvedValue({ responsavelId: OUTRO });

    await expect(aprovarRascunho(OPERADOR, CONVERSA, RASCUNHO)).rejects.toMatchObject({
      statusCode: HTTP_STATUS.NOT_FOUND,
    });

    expect(mocks.tomarParaEnvio).not.toHaveBeenCalled();
  });

  it('rascunho de outra conversa: 404', async () => {
    mocks.tomarParaEnvio.mockResolvedValue(null);
    mocks.lerRascunho.mockResolvedValue(null);

    await expect(aprovarRascunho(DONO, CONVERSA, RASCUNHO)).rejects.toMatchObject({
      statusCode: HTTP_STATUS.NOT_FOUND,
    });
  });
});

describe('editar', () => {
  it('envia o texto editado e conclui como `editado`', async () => {
    mocks.lerRascunho.mockResolvedValueOnce(linha());
    mocks.tomarParaEnvio.mockResolvedValue({ texto: 'Abrimos às 9h.' });

    await editarRascunho(DONO, CONVERSA, RASCUNHO, { texto: 'Abrimos às 9h.' });

    expect(mocks.tomarParaEnvio).toHaveBeenCalledWith(
      TENANT,
      expect.objectContaining({ textoEditado: 'Abrimos às 9h.' }),
    );

    expect(mocks.enviarMensagem).toHaveBeenCalledWith(
      expect.objectContaining({ mensagem: { tipo: 'texto', texto: 'Abrimos às 9h.' } }),
    );

    expect(mocks.concluirEnvioDoRascunho).toHaveBeenCalledWith(
      TENANT,
      expect.objectContaining({ estado: 'editado' }),
    );
  });

  it('texto igual ao do bot conta como aprovação', async () => {
    mocks.lerRascunho.mockResolvedValueOnce(linha());

    await editarRascunho(DONO, CONVERSA, RASCUNHO, { texto: 'Das 9h às 18h.' });

    expect(mocks.tomarParaEnvio).toHaveBeenCalledWith(
      TENANT,
      expect.objectContaining({ textoEditado: null }),
    );
  });
});

describe('assumir', () => {
  it('repassa o aviso de limite quando assumir a conversa passa dele (EQP-04)', async () => {
    const aviso = { codigo: 'acima_do_limite' };

    mocks.assumirRascunho.mockResolvedValue(true);
    mocks.atribuirConversa.mockResolvedValue({ responsavelId: EU, aviso });

    await expect(assumirRascunhoDaConversa(OPERADOR, CONVERSA, RASCUNHO)).resolves.toMatchObject({
      responsavelId: EU,
      aviso,
    });
  });

  it('descarta sem enviar, assume a sem dono e avisa', async () => {
    mocks.assumirRascunho.mockResolvedValue(true);
    mocks.lerRascunho.mockResolvedValue(linha({ estado: 'assumido', decididoPorId: EU }));

    await expect(assumirRascunhoDaConversa(OPERADOR, CONVERSA, RASCUNHO)).resolves.toMatchObject({
      rascunho: { estado: 'assumido', decididoPor: { id: EU } },
      responsavelId: EU,
    });

    expect(mocks.enviarMensagem).not.toHaveBeenCalled();

    expect(mocks.avisarSemFalhar).toHaveBeenCalledWith(TENANT, CONVERSA, 'rascunho', {
      rascunhoId: RASCUNHO,
    });
  });

  it('já decidido: 409', async () => {
    mocks.assumirRascunho.mockResolvedValue(false);
    mocks.lerRascunho.mockResolvedValue(linha({ estado: 'aprovado' }));

    await expect(assumirRascunhoDaConversa(DONO, CONVERSA, RASCUNHO)).rejects.toMatchObject({
      details: { codigo: 'rascunho_ja_decidido', estado: 'aprovado' },
    });
  });
});

describe('leitura e ganchos', () => {
  it('MASTER lê o pendente', async () => {
    mocks.lerRascunhoPendente.mockResolvedValue(linha());

    await expect(obterRascunhoPendente(MASTER, CONVERSA)).resolves.toEqual({
      rascunho: {
        id: RASCUNHO,
        conversaId: CONVERSA,
        rodadaId: RODADA,
        estado: 'pendente',
        texto: 'Das 9h às 18h.',
        textoEditado: null,
        motivo: null,
        criadoEm: CRIADO.toISOString(),
        decididoEm: null,
        decididoPor: null,
        mensagemId: null,
      },
    });
  });

  it('pendente superado vira obsoleto na leitura e não aparece', async () => {
    mocks.lerRascunhoPendente.mockResolvedValue(linha({ motivoSuperado: 'resposta_manual' }));
    mocks.marcarObsoleto.mockResolvedValue(true);

    await expect(obterRascunhoPendente(DONO, CONVERSA)).resolves.toEqual({ rascunho: null });
    expect(mocks.avisarSemFalhar).toHaveBeenCalledTimes(1);
  });

  it('guardar: cria e avisa com o id; erro não lança', async () => {
    mocks.criarRascunho.mockResolvedValueOnce({ id: RASCUNHO, estado: 'pendente' });

    await expect(
      guardarRascunhoDaRodada({ tenantId: TENANT, conversaId: CONVERSA, rodadaId: RODADA }),
    ).resolves.toBe(RASCUNHO);

    expect(mocks.avisarSemFalhar).toHaveBeenCalledWith(TENANT, CONVERSA, 'rascunho', {
      rascunhoId: RASCUNHO,
    });

    mocks.criarRascunho.mockRejectedValueOnce(new Error('banco fora'));

    await expect(
      guardarRascunhoDaRodada({ tenantId: TENANT, conversaId: CONVERSA, rodadaId: RODADA }),
    ).resolves.toBeNull();
  });

  it('mensagem nova: os superados ficam obsoletos e o inbox é avisado', async () => {
    mocks.obsoletarSuperados.mockResolvedValue([RASCUNHO]);

    await obsoletarRascunhosSuperados(TENANT, CONVERSA);

    expect(mocks.avisarSemFalhar).toHaveBeenCalledWith(TENANT, CONVERSA, 'rascunho', {
      rascunhoId: RASCUNHO,
    });
  });
});

describe('rascunho com botões ou lista (S2-A12)', () => {
  const INTERATIVA = {
    id: 'I1',
    tipo: 'botoes',
    corpo: 'Qual plano?',
    rotuloDoBotao: null,
    opcoes: [
      { titulo: 'Básico', descricao: null },
      { titulo: 'Completo', descricao: null },
    ],
  };

  it('aprovar envia a mensagem de botões do dono pelo envio normal', async () => {
    mocks.tomarParaEnvio.mockResolvedValue({ texto: 'Qual plano?', interativa: INTERATIVA });

    await aprovarRascunho(OPERADOR, CONVERSA, RASCUNHO);

    expect(mocks.enviarMensagem.mock.calls[0][0]).toMatchObject({
      tipoEnvio: 'ia',
      mensagem: {
        tipo: 'botoes',
        texto: 'Qual plano?',
        botoes: [
          { id: 'I1.1', titulo: 'Básico' },
          { id: 'I1.2', titulo: 'Completo' },
        ],
      },
    });
  });

  it('editar troca só o corpo: as opções continuam as do dono', async () => {
    mocks.tomarParaEnvio.mockResolvedValue({
      texto: 'Qual plano você prefere?',
      interativa: INTERATIVA,
    });

    mocks.lerRascunho.mockResolvedValueOnce(linha());

    await editarRascunho(OPERADOR, CONVERSA, RASCUNHO, { texto: 'Qual plano você prefere?' });

    expect(mocks.enviarMensagem.mock.calls[0][0].mensagem).toMatchObject({
      tipo: 'botoes',
      texto: 'Qual plano você prefere?',
    });
  });

  it('valor gravado estranho: sai texto simples, nunca quebra', async () => {
    mocks.tomarParaEnvio.mockResolvedValue({ texto: 'Oi', interativa: { tipo: 'lixo' } });

    await aprovarRascunho(OPERADOR, CONVERSA, RASCUNHO);

    expect(mocks.enviarMensagem.mock.calls[0][0].mensagem).toEqual({ tipo: 'texto', texto: 'Oi' });
  });

  it('a leitura mostra as opções para o humano ver o que vai sair', async () => {
    mocks.lerRascunhoPendente.mockResolvedValue(linha({ interativa: INTERATIVA }));

    const { rascunho } = await obterRascunhoPendente(OPERADOR, CONVERSA);

    expect(rascunho.interativa).toEqual({
      tipo: 'botoes',
      rotuloDoBotao: null,
      opcoes: [
        { titulo: 'Básico', descricao: null },
        { titulo: 'Completo', descricao: null },
      ],
    });
  });
});
