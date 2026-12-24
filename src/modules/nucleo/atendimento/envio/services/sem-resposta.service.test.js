/* eslint-disable no-magic-numbers -- valores literais nos casos */
/**
 * @file Testes do silêncio do cliente para as automações (S2-F03): o gate do atendimento e a
 * situação da conversa, com o repository simulado.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { featureAtiva } from '#core/tenant/feature-flags.js';
import { moduloAtivo } from '#core/tenant/module-access.js';

import * as repositorio from '../adapters/sem-resposta.repository.js';
import {
  listarConversasSemResposta,
  listarPessoasSemInteracao,
  situacaoDaConversaSemResposta,
  SITUACOES_DA_CONVERSA as SITUACOES,
  ultimasMensagensDoCliente,
} from './sem-resposta.service.js';

vi.mock('#core/tenant/feature-flags.js', () => ({ featureAtiva: vi.fn() }));
vi.mock('#core/tenant/module-access.js', () => ({ moduloAtivo: vi.fn() }));

vi.mock('../adapters/sem-resposta.repository.js', () => ({
  buscarUltimaMensagem: vi.fn(),
  buscarUltimasEntradas: vi.fn(),
  listarConversasSemResposta: vi.fn(),
  listarPessoasEmSilencio: vi.fn(),
}));

const JANELA = { desde: new Date(0), ate: new Date(1), limite: 10 };

beforeEach(() => {
  vi.resetAllMocks();
  moduloAtivo.mockResolvedValue(true);
  featureAtiva.mockResolvedValue(true);
  repositorio.listarConversasSemResposta.mockResolvedValue(['conversa']);
  repositorio.listarPessoasEmSilencio.mockResolvedValue(['pessoa']);
});

describe.each([
  ['listarConversasSemResposta', listarConversasSemResposta, 'listarConversasSemResposta'],
  ['listarPessoasSemInteracao', listarPessoasSemInteracao, 'listarPessoasEmSilencio'],
])('%s', (_, service, leitura) => {
  it('lê com o tenant e a consulta', async () => {
    await expect(service('t-1', JANELA)).resolves.toHaveLength(1);
    expect(repositorio[leitura]).toHaveBeenCalledWith('t-1', JANELA);
  });

  it.each([
    ['sem o módulo', () => moduloAtivo.mockResolvedValue(false)],
    ['sem o WhatsApp', () => featureAtiva.mockResolvedValue(false)],
  ])('%s: vazio, sem ler', async (__, desligar) => {
    desligar();

    await expect(service('t-1', JANELA)).resolves.toEqual([]);
    expect(repositorio[leitura]).not.toHaveBeenCalled();
  });
});

describe('situacaoDaConversaSemResposta', () => {
  it.each([
    [SITUACOES.SEM_RESPOSTA, { id: 'm-1', direcao: 'saida' }],
    [SITUACOES.CLIENTE_RESPONDEU, { id: 'm-2', direcao: 'entrada' }],
    [SITUACOES.CONVERSA_ANDOU, { id: 'm-2', direcao: 'saida' }],
    [SITUACOES.CONVERSA_ANDOU, null],
  ])('%s', async (situacao, ultima) => {
    repositorio.buscarUltimaMensagem.mockResolvedValue(ultima);

    await expect(
      situacaoDaConversaSemResposta('t-1', { conversaId: 'c', ultimaMensagemId: 'm-1' }),
    ).resolves.toBe(situacao);
  });
});

describe('ultimasMensagensDoCliente', () => {
  it('repassa tenant e pessoas', async () => {
    repositorio.buscarUltimasEntradas.mockResolvedValue([]);

    await ultimasMensagensDoCliente('t-1', ['p-1']);

    expect(repositorio.buscarUltimasEntradas).toHaveBeenCalledWith('t-1', ['p-1']);
  });
});
