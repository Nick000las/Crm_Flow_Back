import { beforeEach, describe, expect, it, vi } from 'vitest';

import { HTTP_STATUS } from '#shared/constants/index.js';

import { consultarAuditoriaDaConversa, itemDaAuditoria } from './auditoria.service.js';

const mocks = vi.hoisted(() => ({
  listarRodadasAuditadas: vi.fn(),
  lerDonoDaConversa: vi.fn(),
}));

vi.mock('../adapters/auditoria.repository.js', () => ({
  listarRodadasAuditadas: mocks.listarRodadasAuditadas,
}));

vi.mock('#modules/nucleo/atendimento/bot/adapters/rascunhos.repository.js', () => ({
  lerDonoDaConversa: mocks.lerDonoDaConversa,
}));

const TENANT = '00000000-0000-4000-8000-000000000001';
const CONVERSA = '00000000-0000-4000-8000-0000000000b1';
const DONA = '00000000-0000-4000-8000-0000000000a1';
const LEITOR = { tenantId: TENANT, userId: DONA, role: 'DONO' };
const DOIS = 2;
const QUANDO = new Date('2026-12-08T12:00:00Z');

/** @param {object} [extra] */
const linha = (extra = {}) => ({
  rodadaId: 'r1',
  criadaEm: QUANDO,
  mensagemRecebidaId: 'm1',
  estado: 'concluida',
  modoIa: 'shadow',
  decisao: 'responder',
  motivo: 'decisao_do_modelo',
  entrega: 'rascunho',
  resposta: 'Das 9h às 18h.',
  respostaMensagemId: 's1',
  contextoVersao: 'v1',
  modelo: 'modelo',
  custoCentavos: 1,
  fontes: { faq: [{ id: 'f1', titulo: 'Horário?' }] },
  rascunhoId: 'd1',
  rascunhoEstado: 'aprovado',
  rascunhoMotivo: null,
  textoEditado: null,
  decididoPorId: DONA,
  decididoPorNome: 'Dona',
  decididoEm: QUANDO,
  prazoVencidoEm: null,
  clienteAvisadoEm: null,
  ...extra,
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.lerDonoDaConversa.mockResolvedValue({ responsavelId: null });
  mocks.listarRodadasAuditadas.mockResolvedValue([linha()]);
});

describe('itemDaAuditoria', () => {
  it('o que respondeu, com base em quê e quem aprovou', () => {
    expect(itemDaAuditoria(linha())).toMatchObject({
      resposta: { textoDoBot: 'Das 9h às 18h.', textoEnviado: 'Das 9h às 18h.', mensagemId: 's1' },
      base: { contextoVersao: 'v1', fontes: { faq: [{ id: 'f1', titulo: 'Horário?' }] } },
      aprovacao: { situacao: 'aprovada', por: { id: DONA, nome: 'Dona' } },
    });
  });

  it('editado: o texto enviado é o da pessoa', () => {
    const item = itemDaAuditoria(linha({ rascunhoEstado: 'editado', textoEditado: 'Até as 19h.' }));

    expect(item.resposta).toMatchObject({
      textoDoBot: 'Das 9h às 18h.',
      textoEnviado: 'Até as 19h.',
    });
  });

  it.each([
    ['aguardando', { rascunhoEstado: 'pendente' }],
    ['vencida', { rascunhoEstado: 'vencido' }],
    ['em_envio', { rascunhoEstado: 'enviando' }],
    ['enviada_pelo_prazo', { rascunhoMotivo: 'prazo' }],
    ['assumida', { rascunhoEstado: 'assumido' }],
    ['obsoleta', { rascunhoEstado: 'obsoleto' }],
    ['automatica', { rascunhoEstado: null, entrega: 'envio' }],
    ['sem_rascunho', { rascunhoEstado: null, entrega: 'rascunho' }],
    ['nao_se_aplica', { rascunhoEstado: null, entrega: 'nenhuma' }],
  ])('situação %s', (situacao, extra) => {
    expect(itemDaAuditoria(linha(extra)).aprovacao.situacao).toBe(situacao);
  });

  it('sem mensagem de saída não há texto enviado', () => {
    expect(itemDaAuditoria(linha({ respostaMensagemId: null })).resposta.textoEnviado).toBeNull();
  });
});

describe('consultarAuditoriaDaConversa', () => {
  it('pagina: pede um a mais e devolve o cursor', async () => {
    mocks.listarRodadasAuditadas.mockResolvedValue([linha(), linha({ rodadaId: 'r2' })]);

    const pagina = await consultarAuditoriaDaConversa(LEITOR, CONVERSA, { limite: 1 });

    expect(pagina.itens.map((item) => item.rodadaId)).toEqual(['r1']);
    expect(pagina.proximoCursor).toBe('r1');

    expect(mocks.listarRodadasAuditadas).toHaveBeenCalledWith(TENANT, {
      conversaId: CONVERSA,
      limite: DOIS,
      cursor: null,
    });
  });

  it('conversa inexistente (ou de outro tenant): 404', async () => {
    mocks.lerDonoDaConversa.mockResolvedValue(null);

    await expect(
      consultarAuditoriaDaConversa(LEITOR, CONVERSA, { limite: 1 }),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.NOT_FOUND });

    expect(mocks.listarRodadasAuditadas).not.toHaveBeenCalled();
  });
});
