import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AppError } from '#core/errors/app-error.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import { PRAZOS_DA_PESQUISA } from '../constants.js';
import { NOTA, TESTE } from '../testes/constants.js';
import {
  enviarPesquisaDaConversa,
  obterPesquisaDaConversa,
  responderPesquisa,
  tratarConversaResolvida,
} from './pesquisa.service.js';

const mocks = vi.hoisted(() => ({
  lerConfiguracao: vi.fn(),
  obterConfiguracao: vi.fn(),
  salvarConfiguracao: vi.fn(),
  obterApiPublica: vi.fn(),
  enviarMensagem: vi.fn(),
  buscarConversaParaEnvio: vi.fn(),
  lerConversaDaPesquisa: vi.fn(),
  reservarPesquisa: vi.fn(),
  marcarEnviada: vi.fn(),
  fecharSemEnvio: vi.fn(),
  responderPesquisaDoContato: vi.fn(),
  lerPesquisaDaConversa: vi.fn(),
  contarPesquisasDoPeriodo: vi.fn(),
}));

vi.mock('#core/configuracao-tenant/configuracao-tenant.service.js', () => ({
  lerConfiguracao: mocks.lerConfiguracao,
  obterConfiguracao: mocks.obterConfiguracao,
  salvarConfiguracao: mocks.salvarConfiguracao,
}));

vi.mock('#core/registry/modules.js', () => ({ obterApiPublica: mocks.obterApiPublica }));

vi.mock('#modules/nucleo/atendimento/envio/services/envio.service.js', () => ({
  enviarMensagem: mocks.enviarMensagem,
}));

vi.mock('#modules/nucleo/atendimento/envio/adapters/envio.repository.js', () => ({
  buscarConversaParaEnvio: mocks.buscarConversaParaEnvio,
}));

vi.mock('../adapters/pesquisas.repository.js', () => ({
  lerConversaDaPesquisa: mocks.lerConversaDaPesquisa,
  reservarPesquisa: mocks.reservarPesquisa,
  marcarEnviada: mocks.marcarEnviada,
  fecharSemEnvio: mocks.fecharSemEnvio,
  responderPesquisaDoContato: mocks.responderPesquisaDoContato,
  lerPesquisaDaConversa: mocks.lerPesquisaDaConversa,
  contarPesquisasDoPeriodo: mocks.contarPesquisasDoPeriodo,
}));

const TENANT = '00000000-0000-4000-8000-000000000001';
const CONVERSA = '00000000-0000-4000-8000-0000000000a3';
const CONTATO = '00000000-0000-4000-8000-0000000000a2';
const PESQUISA = '00000000-0000-4000-8000-0000000000f1';
const MENSAGEM = '00000000-0000-4000-8000-0000000000a1';
const PESSOA = '00000000-0000-4000-8000-0000000000e1';
const AGORA = new Date('2026-12-16T12:00:00Z');
const UMA_HORA = TESTE.UMA_HORA_MS;
const TEXTO = 'De 1 a 5, como foi o atendimento?';

const conversaResolvida = (extra = {}) => ({
  id: CONVERSA,
  contatoId: CONTATO,
  status: 'resolvida',
  // Recebida há 1 h: janela aberta por mais 23 h.
  janelaExpiraEm: new Date(AGORA.getTime() + TESTE.HORAS_DE_JANELA_RESTANTE * UMA_HORA),
  pessoaId: null,
  ...extra,
});

beforeEach(() => {
  vi.resetAllMocks();
  mocks.lerConfiguracao.mockResolvedValue({ ativo: true, texto: TEXTO });
  mocks.lerConversaDaPesquisa.mockResolvedValue(conversaResolvida());
  mocks.reservarPesquisa.mockResolvedValue(PESQUISA);
  mocks.enviarMensagem.mockResolvedValue({ mensagemId: MENSAGEM, envioEstado: 'pendente' });

  mocks.obterApiPublica.mockImplementation(() => {
    throw new Error('sem CRM');
  });
});

describe('enviarPesquisaDaConversa (S2-F04)', () => {
  it('ligada e com a janela aberta: reserva, manda a pergunta configurada e abre', async () => {
    const r = await enviarPesquisaDaConversa(
      TENANT,
      { conversaId: CONVERSA, origem: 'inatividade' },
      { agora: AGORA },
    );

    expect(r.resultado).toBe('aberta');

    expect(mocks.reservarPesquisa).toHaveBeenCalledWith(TENANT, {
      conversaId: CONVERSA,
      contatoId: CONTATO,
    });

    expect(mocks.enviarMensagem).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: TENANT,
        conversaId: CONVERSA,
        mensagem: { tipo: 'texto', texto: TEXTO },
        tipoEnvio: 'automacao',
        usuarioId: null,
      }),
    );

    expect(mocks.marcarEnviada).toHaveBeenCalledWith(TENANT, {
      pesquisaId: PESQUISA,
      mensagemId: MENSAGEM,
      enviadaEm: AGORA,
    });
  });

  it('desligada (padrão): não reserva nem envia', async () => {
    mocks.lerConfiguracao.mockResolvedValue({ ativo: false, texto: TEXTO });

    const r = await enviarPesquisaDaConversa(TENANT, { conversaId: CONVERSA }, { agora: AGORA });

    expect(r.resultado).toBe('desligada');
    expect(mocks.reservarPesquisa).not.toHaveBeenCalled();
    expect(mocks.enviarMensagem).not.toHaveBeenCalled();
  });

  it('conversa anonimizada não recebe pesquisa', async () => {
    const r = await enviarPesquisaDaConversa(TENANT, {
      conversaId: CONVERSA,
      origem: 'anonimizacao',
    });

    expect(r.resultado).toBe('ignorada');
    expect(mocks.lerConfiguracao).not.toHaveBeenCalled();
  });

  it('evento repetido (pesquisa já reservada): não manda de novo', async () => {
    mocks.reservarPesquisa.mockResolvedValue(null);

    const r = await enviarPesquisaDaConversa(TENANT, { conversaId: CONVERSA }, { agora: AGORA });

    expect(r.resultado).toBe('repetida');
    expect(mocks.enviarMensagem).not.toHaveBeenCalled();
  });

  it('janela de 24 h vencida: não manda (nem template) e registra janela_fechada', async () => {
    mocks.lerConversaDaPesquisa.mockResolvedValue(
      conversaResolvida({ janelaExpiraEm: new Date(AGORA.getTime() - UMA_HORA) }),
    );

    const r = await enviarPesquisaDaConversa(TENANT, { conversaId: CONVERSA }, { agora: AGORA });

    expect(r.resultado).toBe('janela_fechada');
    expect(mocks.enviarMensagem).not.toHaveBeenCalled();

    expect(mocks.fecharSemEnvio).toHaveBeenCalledWith(TENANT, {
      pesquisaId: PESQUISA,
      situacao: 'janela_fechada',
    });
  });

  it('o envio recusa por janela fechada: janela_fechada; outro erro: falhou (sem nova tentativa)', async () => {
    mocks.enviarMensagem.mockRejectedValueOnce(
      new AppError({
        statusCode: HTTP_STATUS.UNPROCESSABLE_ENTITY,
        code: ERROR_CODES.JANELA_FECHADA,
        message: 'x',
      }),
    );

    expect(
      (await enviarPesquisaDaConversa(TENANT, { conversaId: CONVERSA }, { agora: AGORA }))
        .resultado,
    ).toBe('janela_fechada');

    mocks.enviarMensagem.mockRejectedValueOnce(new Error('rede'));

    expect(
      (await enviarPesquisaDaConversa(TENANT, { conversaId: CONVERSA }, { agora: AGORA }))
        .resultado,
    ).toBe('falhou');
  });

  it('fila fora do ar: falhou', async () => {
    mocks.enviarMensagem.mockResolvedValue({ mensagemId: MENSAGEM, foraDaFila: true });

    const r = await enviarPesquisaDaConversa(TENANT, { conversaId: CONVERSA }, { agora: AGORA });

    expect(r.resultado).toBe('falhou');
    expect(mocks.marcarEnviada).not.toHaveBeenCalled();
  });

  it('pessoa em opt-out: não manda', async () => {
    mocks.lerConversaDaPesquisa.mockResolvedValue(conversaResolvida({ pessoaId: PESSOA }));

    mocks.obterApiPublica.mockReturnValue({
      podeReceberMarketing: async () => ({ permitido: false, motivo: 'opt_out' }),
    });

    const r = await enviarPesquisaDaConversa(TENANT, { conversaId: CONVERSA }, { agora: AGORA });

    expect(r.resultado).toBe('opt_out');
    expect(mocks.enviarMensagem).not.toHaveBeenCalled();
  });

  it('conversa que não está resolvida: ignora', async () => {
    mocks.lerConversaDaPesquisa.mockResolvedValue(conversaResolvida({ status: 'aberta' }));

    const r = await enviarPesquisaDaConversa(TENANT, { conversaId: CONVERSA }, { agora: AGORA });

    expect(r.resultado).toBe('ignorada');
    expect(mocks.reservarPesquisa).not.toHaveBeenCalled();
  });

  it('o handler do C1 passa a conversa e a origem do evento', async () => {
    await tratarConversaResolvida(
      /** @type {any} */ ({ entidade: { id: CONVERSA }, chaves: { origem: 'anonimizacao' } }),
      { tenantId: TENANT },
    );

    expect(mocks.lerConfiguracao).not.toHaveBeenCalled();
  });
});

describe('responderPesquisa (entrada)', () => {
  const mensagem = (conteudo, tipo = 'texto') => ({
    canalId: 'canal',
    waId: '5511999990000',
    externalId: 'wamid.1',
    tipo,
    conteudo,
    recebidaEm: AGORA,
  });

  it('nota: confere no banco com a nota, o prazo de 24 h e a janela do "em dobro"', async () => {
    mocks.responderPesquisaDoContato.mockResolvedValue('nota');

    expect(await responderPesquisa(TENANT, mensagem('nota 4'))).toBe('nota');

    expect(mocks.responderPesquisaDoContato).toHaveBeenCalledWith(TENANT, {
      canalId: 'canal',
      waId: '5511999990000',
      externalId: 'wamid.1',
      nota: NOTA.QUATRO,
      recebidaEm: AGORA,
      prazoMs: PRAZOS_DA_PESQUISA.RESPOSTA_MS,
      dobroMs: PRAZOS_DA_PESQUISA.NOTA_EM_DOBRO_MS,
    });
  });

  it('outra mensagem vai sem nota (fecha a pesquisa) e segue', async () => {
    mocks.responderPesquisaDoContato.mockResolvedValue(null);

    expect(await responderPesquisa(TENANT, mensagem('4 estrelas, mas demorou'))).toBeNull();
    expect(mocks.responderPesquisaDoContato.mock.calls[0][1].nota).toBeNull();

    await responderPesquisa(TENANT, mensagem('4', 'imagem'));
    expect(mocks.responderPesquisaDoContato.mock.calls[1][1].nota).toBeNull();
  });

  it('desligada: nem consulta o banco', async () => {
    mocks.lerConfiguracao.mockResolvedValue({ ativo: false, texto: TEXTO });

    expect(await responderPesquisa(TENANT, mensagem('5'))).toBeNull();
    expect(mocks.responderPesquisaDoContato).not.toHaveBeenCalled();
  });

  it('erro (configuração ou banco): nunca engole a mensagem', async () => {
    mocks.responderPesquisaDoContato.mockRejectedValue(new Error('banco'));

    expect(await responderPesquisa(TENANT, mensagem('5'))).toBeNull();

    mocks.lerConfiguracao.mockRejectedValue(new Error('sem chave'));

    expect(await responderPesquisa(TENANT, mensagem('5'))).toBeNull();
  });
});

describe('obterPesquisaDaConversa (painel)', () => {
  it('OPERADOR que não vê a conversa recebe 404', async () => {
    mocks.buscarConversaParaEnvio.mockResolvedValue({ id: CONVERSA, responsavelId: 'outro' });

    await expect(
      obterPesquisaDaConversa({
        tenantId: TENANT,
        conversaId: CONVERSA,
        leitor: { usuarioId: 'eu', papel: ROLES.OPERADOR },
      }),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.NOT_FOUND });
  });

  it('mostra a nota; a aberta vencida aparece expirada; sem pesquisa, null', async () => {
    mocks.buscarConversaParaEnvio.mockResolvedValue({ id: CONVERSA, responsavelId: null });

    mocks.lerPesquisaDaConversa.mockResolvedValueOnce({
      situacao: 'respondida',
      nota: NOTA.CINCO,
      enviadaEm: AGORA,
      respondidaEm: AGORA,
    });

    const leitor = { usuarioId: 'eu', papel: ROLES.DONO };

    expect(
      await obterPesquisaDaConversa({ tenantId: TENANT, conversaId: CONVERSA, leitor }),
    ).toMatchObject({ situacao: 'respondida', nota: NOTA.CINCO });

    mocks.lerPesquisaDaConversa.mockResolvedValueOnce({
      situacao: 'aberta',
      nota: null,
      enviadaEm: new Date(AGORA.getTime() - TESTE.HORAS_DEPOIS_DO_PRAZO * UMA_HORA),
      respondidaEm: null,
    });

    expect(
      await obterPesquisaDaConversa(
        { tenantId: TENANT, conversaId: CONVERSA, leitor },
        { agora: AGORA },
      ),
    ).toMatchObject({ situacao: 'expirada' });

    mocks.lerPesquisaDaConversa.mockResolvedValueOnce(null);

    expect(
      await obterPesquisaDaConversa({ tenantId: TENANT, conversaId: CONVERSA, leitor }),
    ).toBeNull();
  });
});
