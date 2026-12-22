/* eslint-disable no-magic-numbers -- cargas, limites e tamanhos de fixture */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  rotearAposTransbordo,
  rotearConversa,
  rotearConversaNova,
  rotearSemFalhar,
} from './roteamento.service.js';

/**
 * S3-C02 com banco e CRM dublados: a regra de ouro (desligado não toca em nada), a ordem
 * carteira → fila → sem dono, o bot que atende, quem já tem dono, a corrida perdida, a carteira
 * que falha e os avisos só depois de gravar. O banco de verdade está em `roteamento.db.test.js`.
 */

const mocks = vi.hoisted(() => ({
  lerConfigDoRoteamento: vi.fn(),
  buscarConversaDoRoteamento: vi.fn(),
  comTravaDoRoteamento: vi.fn(),
  lerConversaParaRoteamento: vi.fn(),
  lerFilaOuPadrao: vi.fn(),
  definirFilaDaConversa: vi.fn(),
  lerCandidatos: vi.fn(),
  atribuirSemDono: vi.fn(),
  lerHorarioGravado: vi.fn(),
  lerFusoDoTenant: vi.fn(),
  obterApiPublica: vi.fn(),
  responsavelDaCarteira: vi.fn(),
  featureAtiva: vi.fn(),
  botEstaLigado: vi.fn(),
  modoObservacaoLigado: vi.fn(),
  avisarSemFalhar: vi.fn(),
  criarNotificacoes: vi.fn(),
}));

vi.mock('../adapters/roteamento.repository.js', () => ({
  lerConfigDoRoteamento: mocks.lerConfigDoRoteamento,
  buscarConversaDoRoteamento: mocks.buscarConversaDoRoteamento,
  comTravaDoRoteamento: mocks.comTravaDoRoteamento,
  lerConversaParaRoteamento: mocks.lerConversaParaRoteamento,
  lerFilaOuPadrao: mocks.lerFilaOuPadrao,
  definirFilaDaConversa: mocks.definirFilaDaConversa,
  lerCandidatos: mocks.lerCandidatos,
  atribuirSemDono: mocks.atribuirSemDono,
}));

vi.mock('#modules/nucleo/atendimento/conhecimento/adapters/horario.repository.js', () => ({
  lerHorarioGravado: mocks.lerHorarioGravado,
  lerFusoDoTenant: mocks.lerFusoDoTenant,
}));

vi.mock('#core/registry/modules.js', () => ({ obterApiPublica: mocks.obterApiPublica }));
vi.mock('#core/tenant/feature-flags.js', () => ({ featureAtiva: mocks.featureAtiva }));

vi.mock('#modules/nucleo/atendimento/configuracao/services/bot.service.js', () => ({
  botEstaLigado: mocks.botEstaLigado,
}));

vi.mock('#modules/nucleo/atendimento/ferramentas/services/configuracao.service.js', () => ({
  modoObservacaoLigado: mocks.modoObservacaoLigado,
}));

vi.mock('#modules/nucleo/atendimento/services/avisar-conversa.service.js', () => ({
  avisarSemFalhar: mocks.avisarSemFalhar,
}));

vi.mock('#core/notificacoes/notificacoes.js', () => ({
  criarNotificacoes: mocks.criarNotificacoes,
}));

const TENANT = '00000000-0000-4000-8000-000000000001';
const CONVERSA = '00000000-0000-4000-8000-0000000000c1';
const CANAL = '00000000-0000-4000-8000-0000000000d1';
const PESSOA = '00000000-0000-4000-8000-0000000000e1';
const FILA = '00000000-0000-4000-8000-0000000000f1';
const ANA = '00000000-0000-4000-8000-0000000000a1';
const BIA = '00000000-0000-4000-8000-0000000000a2';
const CAIO = '00000000-0000-4000-8000-0000000000a3';

const conversa = (extra = {}) => ({
  id: CONVERSA,
  status: 'aberta',
  responsavelId: null,
  filaId: null,
  filaDoCanalId: null,
  canalId: CANAL,
  pessoaId: PESSOA,
  ...extra,
});

const atendente = (usuarioId, extra = {}) => ({
  usuarioId,
  nome: 'X',
  papel: 'OPERADOR',
  disponivel: true,
  presencaEm: null,
  limite: null,
  abertas: 0,
  ultimaAtribuicaoEm: null,
  membro: true,
  ...extra,
});

const pedido = (extra = {}) => ({
  tenantId: TENANT,
  conversaId: CONVERSA,
  origem: 'transbordo',
  ...extra,
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  mocks.lerConfigDoRoteamento.mockResolvedValue({ ativo: true, limitePadrao: null });
  mocks.buscarConversaDoRoteamento.mockResolvedValue(conversa());
  mocks.comTravaDoRoteamento.mockImplementation((_tenant, callback) => callback('tx'));
  mocks.lerConversaParaRoteamento.mockResolvedValue(conversa());
  mocks.lerFilaOuPadrao.mockResolvedValue({ id: FILA, nome: 'Atendimento' });
  mocks.lerCandidatos.mockResolvedValue([atendente(ANA, { abertas: 2 }), atendente(BIA)]);
  mocks.atribuirSemDono.mockResolvedValue({ gravou: true, eventoId: 'ev1' });
  mocks.lerHorarioGravado.mockResolvedValue({ intervalos: [], feriados: [] });
  mocks.lerFusoDoTenant.mockResolvedValue('America/Sao_Paulo');
  mocks.obterApiPublica.mockReturnValue({ responsavelDaCarteira: mocks.responsavelDaCarteira });
  mocks.responsavelDaCarteira.mockResolvedValue(null);
  mocks.featureAtiva.mockResolvedValue(true);
  mocks.botEstaLigado.mockResolvedValue(true);
  mocks.modoObservacaoLigado.mockResolvedValue(false);
});

describe('regra de ouro: roteamento desligado', () => {
  it('não lê a conversa, não pergunta ao bot nem ao CRM e não grava nada', async () => {
    mocks.lerConfigDoRoteamento.mockResolvedValue({ ativo: false, limitePadrao: null });

    const deveAtribuir = vi.fn();

    expect(await rotearConversa(pedido({ deveAtribuir }))).toEqual({
      conversaId: CONVERSA,
      ignorado: 'desligado',
    });

    expect(deveAtribuir).not.toHaveBeenCalled();
    expect(mocks.buscarConversaDoRoteamento).not.toHaveBeenCalled();
    expect(mocks.comTravaDoRoteamento).not.toHaveBeenCalled();
    expect(mocks.responsavelDaCarteira).not.toHaveBeenCalled();
    expect(mocks.avisarSemFalhar).not.toHaveBeenCalled();
  });
});

describe('rotearConversa (TRA-08)', () => {
  it('carteira disponível: atribui a ela, com o evento `roteamento`, aviso e sino', async () => {
    mocks.responsavelDaCarteira.mockResolvedValue({ usuarioId: CAIO, origem: 'negocio' });

    mocks.lerCandidatos.mockResolvedValue([
      atendente(CAIO, { membro: false, abertas: 4 }),
      atendente(BIA),
    ]);

    expect(await rotearConversa(pedido())).toEqual({
      conversaId: CONVERSA,
      filaId: FILA,
      responsavelId: CAIO,
      motivo: 'carteira',
    });

    expect(mocks.responsavelDaCarteira).toHaveBeenCalledWith(TENANT, PESSOA);

    expect(mocks.lerCandidatos).toHaveBeenCalledWith('tx', TENANT, {
      filaId: FILA,
      carteiraId: CAIO,
    });

    expect(mocks.atribuirSemDono).toHaveBeenCalledWith('tx', TENANT, {
      conversaId: CONVERSA,
      usuarioId: CAIO,
      tipo: 'roteamento',
      nota: 'Responsável pelo cliente',
    });

    expect(mocks.definirFilaDaConversa).toHaveBeenCalledWith('tx', TENANT, {
      conversaId: CONVERSA,
      filaId: FILA,
    });

    expect(mocks.avisarSemFalhar).toHaveBeenCalledWith(TENANT, CONVERSA, 'atribuicao');

    expect(mocks.criarNotificacoes).toHaveBeenCalledWith(TENANT, [
      expect.objectContaining({
        usuarioId: CAIO,
        tipo: 'conversa_roteada',
        dados: { conversaId: CONVERSA },
        chaveDedup: 'conversa_roteada:ev1',
      }),
    ]);
  });

  it('sem carteira: o membro da fila com menos conversas abertas', async () => {
    const resultado = await rotearConversa(pedido());

    expect(resultado).toMatchObject({ responsavelId: BIA, motivo: 'fila' });
    expect(mocks.atribuirSemDono.mock.calls[0][2].nota).toBe('Distribuída pela fila Atendimento');
  });

  it('a fila do canal vale antes da padrão; a fila já posta na conversa vale antes de tudo', async () => {
    mocks.lerConversaParaRoteamento.mockResolvedValue(conversa({ filaDoCanalId: 'canal-fila' }));
    await rotearConversa(pedido());
    expect(mocks.lerFilaOuPadrao).toHaveBeenLastCalledWith('tx', TENANT, 'canal-fila');

    mocks.lerConversaParaRoteamento.mockResolvedValue(
      conversa({ filaId: FILA, filaDoCanalId: 'canal-fila' }),
    );

    await rotearConversa(pedido());
    expect(mocks.lerFilaOuPadrao).toHaveBeenLastCalledWith('tx', TENANT, FILA);
    expect(mocks.definirFilaDaConversa).toHaveBeenCalledTimes(1);
  });

  it('ninguém disponível: fica na fila sem dono, sem aviso nem sino', async () => {
    mocks.lerCandidatos.mockResolvedValue([atendente(ANA, { disponivel: false })]);

    expect(await rotearConversa(pedido())).toEqual({
      conversaId: CONVERSA,
      filaId: FILA,
      responsavelId: null,
      motivo: 'sem_disponivel',
    });

    expect(mocks.atribuirSemDono).not.toHaveBeenCalled();
    expect(mocks.avisarSemFalhar).not.toHaveBeenCalled();
    expect(mocks.criarNotificacoes).not.toHaveBeenCalled();
  });

  it('fora do horário: todos ausentes, inclusive a carteira', async () => {
    // Só sábado aberto; 2030-03-04 é uma segunda.
    mocks.lerHorarioGravado.mockResolvedValue({
      intervalos: [{ dia: 6, inicio: '08:00', fim: '12:00' }],
      feriados: [],
    });

    mocks.responsavelDaCarteira.mockResolvedValue({ usuarioId: ANA, origem: 'pessoa' });

    const resultado = await rotearConversa(
      pedido({ agora: new Date('2030-03-04T10:00:00-03:00') }),
    );

    expect(resultado).toMatchObject({ responsavelId: null, motivo: 'sem_disponivel' });
  });

  it('conversa com dono: não rouba (só põe na fila)', async () => {
    mocks.buscarConversaDoRoteamento.mockResolvedValue(conversa({ responsavelId: ANA }));
    mocks.lerConversaParaRoteamento.mockResolvedValue(conversa({ responsavelId: ANA }));

    expect(await rotearConversa(pedido())).toEqual({
      conversaId: CONVERSA,
      ignorado: 'ja_tem_dono',
    });

    expect(mocks.responsavelDaCarteira).not.toHaveBeenCalled();
    expect(mocks.atribuirSemDono).not.toHaveBeenCalled();
  });

  it('alguém pegou a conversa entre a leitura e a trava: não rouba', async () => {
    mocks.lerConversaParaRoteamento.mockResolvedValue(conversa({ responsavelId: ANA }));

    expect(await rotearConversa(pedido())).toMatchObject({ ignorado: 'ja_tem_dono' });
    expect(mocks.atribuirSemDono).not.toHaveBeenCalled();
  });

  it('a troca condicional perdeu a corrida: nada de aviso', async () => {
    mocks.atribuirSemDono.mockResolvedValue({ gravou: false });

    expect(await rotearConversa(pedido())).toMatchObject({ ignorado: 'ja_tem_dono' });
    expect(mocks.avisarSemFalhar).not.toHaveBeenCalled();
  });

  it('conversa resolvida ou inexistente: nada', async () => {
    mocks.buscarConversaDoRoteamento.mockResolvedValue(conversa({ status: 'resolvida' }));
    expect(await rotearConversa(pedido())).toMatchObject({ ignorado: 'conversa_resolvida' });

    mocks.buscarConversaDoRoteamento.mockResolvedValue(null);
    expect(await rotearConversa(pedido())).toMatchObject({ ignorado: 'conversa_inexistente' });
    expect(mocks.comTravaDoRoteamento).not.toHaveBeenCalled();
  });

  it('CRM fora do ar ou sem a função: vai para a fila', async () => {
    mocks.responsavelDaCarteira.mockRejectedValue(new Error('crm'));
    expect(await rotearConversa(pedido())).toMatchObject({ responsavelId: BIA, motivo: 'fila' });

    mocks.obterApiPublica.mockImplementation(() => {
      throw new Error('sem crm');
    });

    expect(await rotearConversa(pedido())).toMatchObject({ responsavelId: BIA, motivo: 'fila' });
  });

  it('conversa sem pessoa: nem pergunta ao CRM', async () => {
    mocks.buscarConversaDoRoteamento.mockResolvedValue(conversa({ pessoaId: null }));

    await rotearConversa(pedido());

    expect(mocks.responsavelDaCarteira).not.toHaveBeenCalled();
  });

  it('`excluir` tira alguém da escolha (para o reencaminhamento do S3-C05)', async () => {
    expect(await rotearConversa(pedido({ excluir: [BIA] }))).toMatchObject({
      responsavelId: ANA,
    });
  });

  it('o sino que falha não desfaz a atribuição', async () => {
    mocks.criarNotificacoes.mockRejectedValue(new Error('sino'));

    expect(await rotearConversa(pedido())).toMatchObject({ responsavelId: BIA });
  });
});

describe('rotearConversaNova e rotearAposTransbordo', () => {
  it('bot atende a conversa nova: só entra na fila', async () => {
    const resultado = await rotearConversaNova({
      tenantId: TENANT,
      conversaId: CONVERSA,
      canalId: CANAL,
    });

    expect(resultado).toEqual({ conversaId: CONVERSA, ignorado: 'bot_atende', filaId: FILA });
    expect(mocks.botEstaLigado).toHaveBeenCalledWith(TENANT, CANAL);
    expect(mocks.definirFilaDaConversa).toHaveBeenCalled();
    expect(mocks.atribuirSemDono).not.toHaveBeenCalled();
  });

  it.each([
    ['IA desligada', () => mocks.featureAtiva.mockResolvedValue(false)],
    ['bot desligado no canal', () => mocks.botEstaLigado.mockResolvedValue(false)],
    ['modo observação', () => mocks.modoObservacaoLigado.mockResolvedValue(true)],
    ['erro ao ler o bot', () => mocks.botEstaLigado.mockRejectedValue(new Error('x'))],
  ])('%s: a conversa nova já vai para uma pessoa', async (_caso, preparar) => {
    preparar();

    expect(
      await rotearConversaNova({ tenantId: TENANT, conversaId: CONVERSA, canalId: CANAL }),
    ).toMatchObject({ responsavelId: BIA, motivo: 'fila' });
  });

  it('transbordo: atribui sem perguntar do bot', async () => {
    expect(await rotearAposTransbordo({ tenantId: TENANT, conversaId: CONVERSA })).toMatchObject({
      responsavelId: BIA,
    });

    expect(mocks.featureAtiva).not.toHaveBeenCalled();
  });

  it('rotearSemFalhar: erro de banco vira log com ids e `null`', async () => {
    mocks.comTravaDoRoteamento.mockRejectedValue(new Error('banco caiu: segredo'));

    expect(await rotearSemFalhar(pedido())).toBeNull();
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining(CONVERSA));
    expect(console.error).not.toHaveBeenCalledWith(expect.stringContaining('segredo'));
  });
});
