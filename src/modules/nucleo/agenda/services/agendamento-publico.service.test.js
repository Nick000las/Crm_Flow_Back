/* eslint-disable no-magic-numbers -- valores literais nos casos */
/**
 * @file Testes do agendamento público (S3-B01), superfície sem login, com repositories e outros
 * módulos simulados: o mesmo 404 para todo link que não abre, o escopo, a idempotência, o limite
 * por telefone e o que volta para o visitante.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AppError } from '#core/errors/app-error.js';
import { obterApiPublica } from '#core/registry/modules.js';
import { featureAtiva } from '#core/tenant/feature-flags.js';
import { moduloAtivo } from '#core/tenant/module-access.js';
import { garantirUsuarioBot } from '#core/tenant/usuario-bot.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import { lerCatalogoDaEscolha } from '../adapters/agenda-escolha.repository.js';
import * as links from '../adapters/agenda-links.repository.js';
import { buscarReservaPorChave } from '../adapters/agenda-reservas.repository.js';
import { ESTADOS_DA_RESERVA, ORIGENS_DA_RESERVA } from '../constants.js';
import {
  horariosDoLinkPublico,
  noEscopo,
  pessoaDoTelefone,
  reservarPeloLink,
  resolverLinkPublico,
  somarDias,
} from './agendamento-publico.service.js';
import { consultarDisponibilidade, fusoDoTenant } from './disponibilidade.service.js';
import { confirmarReserva, reservarHorario } from './reservas.service.js';

vi.mock('#core/registry/modules.js', () => ({ obterApiPublica: vi.fn() }));
vi.mock('#core/tenant/feature-flags.js', () => ({ featureAtiva: vi.fn() }));
vi.mock('#core/tenant/module-access.js', () => ({ moduloAtivo: vi.fn() }));
vi.mock('#core/tenant/usuario-bot.js', () => ({ garantirUsuarioBot: vi.fn() }));
vi.mock('../adapters/agenda-escolha.repository.js', () => ({ lerCatalogoDaEscolha: vi.fn() }));

vi.mock('../adapters/agenda-links.repository.js', () => ({
  buscarLinkPeloHash: vi.fn(),
  ligarVagaAReserva: vi.fn(),
  nomeDaEmpresa: vi.fn(),
  prenderVaga: vi.fn(),
  soltarVaga: vi.fn(),
  tenantDoTokenDoLink: vi.fn(),
}));

vi.mock('../adapters/agenda-reservas.repository.js', () => ({ buscarReservaPorChave: vi.fn() }));

vi.mock('./disponibilidade.service.js', () => ({
  consultarDisponibilidade: vi.fn(),
  fusoDoTenant: vi.fn(),
}));

vi.mock('./reservas.service.js', () => ({ confirmarReserva: vi.fn(), reservarHorario: vi.fn() }));

const TOKEN = 'a'.repeat(43);
const INICIO = new Date('2030-01-10T15:00:00Z');
const LINK = { id: 'l-1', escopo: 'empresa', recurso_id: null, ligado: true, revogado_em: null };
const CORPO = {
  servicoId: 's-1',
  recursoId: 'r-1',
  inicio: INICIO,
  nome: 'Visitante',
  telefone: '48999999999',
  aceite: true,
  chave: 'k-1',
};
const identificar = vi.fn();
const oportunidade = vi.fn();

const erroHttp = (statusCode) =>
  new AppError({ statusCode, code: ERROR_CODES.RESOURCE_CONFLICT, message: 'x' });

beforeEach(() => {
  vi.resetAllMocks();
  moduloAtivo.mockResolvedValue(true);
  featureAtiva.mockResolvedValue(true);
  links.tenantDoTokenDoLink.mockResolvedValue('t-1');
  links.buscarLinkPeloHash.mockResolvedValue(LINK);
  links.prenderVaga.mockResolvedValue('v-1');

  lerCatalogoDaEscolha.mockResolvedValue({
    servicos: [
      { id: 's-1', nome: 'Corte', duracao_minutos: 30 },
      { id: 's-2', nome: 'Sem ninguém', duracao_minutos: 30 },
    ],
    recursos: [{ id: 'r-1', nome: 'Marina', tipo: 'profissional', servico_ids: ['s-1'] }],
  });

  buscarReservaPorChave.mockResolvedValue(null);
  garantirUsuarioBot.mockResolvedValue('u-bot');

  obterApiPublica.mockReturnValue({
    identificarOuCriarPessoaPeloAgendamento: identificar,
    oportunidadeAbertaUnicaDaPessoa: oportunidade,
  });

  identificar.mockResolvedValue({ pessoaId: 'p-1' });
  oportunidade.mockResolvedValue('o-1');
  reservarHorario.mockResolvedValue({ reserva: { id: 'res-1' }, criada: true });
  fusoDoTenant.mockResolvedValue('America/Sao_Paulo');
});

describe('resolverLinkPublico: todo motivo dá o mesmo 404', () => {
  const NAO_ABRE = [
    ['token mal formado', 'curto', () => {}],
    ['token sem tenant', TOKEN, () => links.tenantDoTokenDoLink.mockResolvedValue(null)],
    ['módulo desligado', TOKEN, () => moduloAtivo.mockResolvedValue(false)],
    ['flag desligada', TOKEN, () => featureAtiva.mockResolvedValue(false)],
    ['link inexistente', TOKEN, () => links.buscarLinkPeloHash.mockResolvedValue(null)],
    [
      'desligado',
      TOKEN,
      () => links.buscarLinkPeloHash.mockResolvedValue({ ...LINK, ligado: false }),
    ],
    [
      'revogado',
      TOKEN,
      () => links.buscarLinkPeloHash.mockResolvedValue({ ...LINK, revogado_em: new Date() }),
    ],
    [
      'recurso inativo',
      TOKEN,
      () =>
        links.buscarLinkPeloHash.mockResolvedValue({
          ...LINK,
          recurso_id: 'r-1',
          recurso_ativo: false,
        }),
    ],
  ];

  it.each(NAO_ABRE)('%s', async (_, token, preparar) => {
    preparar();

    await expect(resolverLinkPublico(token)).rejects.toMatchObject({
      statusCode: HTTP_STATUS.NOT_FOUND,
      message: 'Este link de agendamento não está disponível',
    });
  });
});

describe('noEscopo e somarDias', () => {
  const doRecurso = { id: 'r-1', unidade_id: 'u-1', unidade_ativa: true };

  it.each([
    ['empresa', null, doRecurso, true],
    ['unidade', 'u-1', doRecurso, true],
    ['unidade', 'u-2', doRecurso, false],
    ['profissional', 'r-1', doRecurso, true],
    ['profissional', 'r-2', doRecurso, false],
    ['empresa', null, { ...doRecurso, unidade_ativa: false }, false],
  ])('escopo %s de %s', (escopo, recursoId, recurso, esperado) => {
    expect(noEscopo({ escopo, recurso_id: recursoId }, recurso)).toBe(esperado);
  });

  it('soma dias atravessando o ano', () => {
    expect(somarDias('2029-12-30', 3)).toBe('2030-01-02');
  });
});

describe('horariosDoLinkPublico', () => {
  it('devolve só os campos do visitante', async () => {
    consultarDisponibilidade.mockResolvedValue({
      fuso: 'America/Sao_Paulo',
      horarios: [
        {
          inicio: 'i',
          data: 'd',
          hora: 'h',
          recursoId: 'r-1',
          recursoNome: 'Marina',
          pessoaId: 'interno',
        },
      ],
    });

    const { resposta } = await horariosDoLinkPublico(TOKEN, {
      servicoId: 's-1',
      de: '2030-01-10',
      dias: 2,
    });

    expect(resposta.horarios).toEqual([
      {
        inicio: 'i',
        data: 'd',
        hora: 'h',
        recursoId: 'r-1',
        recursoNome: 'Marina',
        recursoTipo: 'profissional',
      },
    ]);

    expect(consultarDisponibilidade).toHaveBeenCalledWith(
      't-1',
      expect.objectContaining({ recursoIds: ['r-1'], ate: '2030-01-12' }),
      {},
    );
  });

  it('serviço que ninguém do escopo atende: lista vazia, sem consultar a agenda', async () => {
    const { resposta } = await horariosDoLinkPublico(TOKEN, {
      servicoId: 's-2',
      de: '2030-01-10',
      dias: 2,
    });

    expect(resposta.horarios).toEqual([]);
    expect(consultarDisponibilidade).not.toHaveBeenCalled();
  });
});

describe('pessoaDoTelefone', () => {
  it('telefone inválido vira 400 no campo', async () => {
    identificar.mockRejectedValue(erroHttp(HTTP_STATUS.BAD_REQUEST));

    await expect(pessoaDoTelefone('t-1', CORPO)).rejects.toMatchObject({
      statusCode: HTTP_STATUS.BAD_REQUEST,
      fields: { telefone: expect.any(Array) },
    });
  });

  it.each([
    ['ambíguo', () => identificar.mockRejectedValue(erroHttp(HTTP_STATUS.CONFLICT))],
    ['sem pessoa', () => identificar.mockResolvedValue({ pessoaId: null })],
  ])('%s: a recusa genérica', async (_, preparar) => {
    preparar();

    await expect(pessoaDoTelefone('t-1', CORPO)).rejects.toMatchObject({
      statusCode: HTTP_STATUS.CONFLICT,
    });
  });
});

describe('reservarPeloLink', () => {
  it('reserva pendente, liga a vaga e confirma, como o usuário do Assistente', async () => {
    const resultado = await reservarPeloLink(TOKEN, CORPO);

    expect(resultado).toEqual({ linkId: 'l-1', reservaId: 'res-1', isca: false });

    expect(identificar).toHaveBeenCalledWith(
      expect.objectContaining({ usuarioId: 'u-bot', tenantId: 't-1' }),
      { telefone: CORPO.telefone, nome: CORPO.nome },
    );

    expect(reservarHorario).toHaveBeenCalledWith(
      't-1',
      expect.objectContaining({
        pessoaId: 'p-1',
        oportunidadeId: 'o-1',
        origem: ORIGENS_DA_RESERVA.LINK,
        estado: ESTADOS_DA_RESERVA.PENDENTE,
        chaveDeIdempotencia: 'link:l-1:k-1',
      }),
      {},
    );

    expect(links.ligarVagaAReserva).toHaveBeenCalledWith('t-1', 'v-1', 'res-1');
    expect(confirmarReserva).toHaveBeenCalledWith('t-1', { reservaId: 'res-1' }, {});
  });

  it('campo-isca preenchido finge sucesso e não grava nada', async () => {
    const resultado = await reservarPeloLink(TOKEN, { ...CORPO, site: 'http://spam' });

    expect(resultado).toMatchObject({ isca: true, reservaId: null });
    expect(identificar).not.toHaveBeenCalled();
    expect(links.prenderVaga).not.toHaveBeenCalled();
    expect(reservarHorario).not.toHaveBeenCalled();
  });

  it('recurso que não atende o serviço: 409 sem criar pessoa', async () => {
    await expect(reservarPeloLink(TOKEN, { ...CORPO, recursoId: 'r-9' })).rejects.toMatchObject({
      statusCode: HTTP_STATUS.CONFLICT,
    });

    expect(identificar).not.toHaveBeenCalled();
  });

  it('o mesmo pedido repetido devolve a reserva sem reservar de novo', async () => {
    buscarReservaPorChave.mockResolvedValue({ id: 'res-0', recurso_id: 'r-1', inicio: INICIO });

    await expect(reservarPeloLink(TOKEN, CORPO)).resolves.toMatchObject({ reservaId: 'res-0' });
    expect(reservarHorario).not.toHaveBeenCalled();
  });

  it('a mesma chave com outro horário é recusada', async () => {
    buscarReservaPorChave.mockResolvedValue({
      id: 'res-0',
      recurso_id: 'r-1',
      inicio: new Date(0),
    });

    await expect(reservarPeloLink(TOKEN, CORPO)).rejects.toMatchObject({
      statusCode: HTTP_STATUS.CONFLICT,
    });
  });

  it('limite por telefone (sem vaga): recusa antes de reservar', async () => {
    links.prenderVaga.mockResolvedValue(null);

    await expect(reservarPeloLink(TOKEN, CORPO)).rejects.toMatchObject({
      statusCode: HTTP_STATUS.CONFLICT,
    });

    expect(reservarHorario).not.toHaveBeenCalled();
  });

  it('recusa da agenda (4xx) solta a vaga e vira "horário não disponível"', async () => {
    reservarHorario.mockRejectedValue(erroHttp(HTTP_STATUS.BAD_REQUEST));

    await expect(reservarPeloLink(TOKEN, CORPO)).rejects.toMatchObject({
      statusCode: HTTP_STATUS.CONFLICT,
      fields: { inicio: expect.any(Array) },
    });

    expect(links.soltarVaga).toHaveBeenCalledWith('t-1', 'v-1');
  });

  it('falha inesperada solta a vaga e sobe o erro original', async () => {
    reservarHorario.mockRejectedValue(new Error('banco caiu'));

    await expect(reservarPeloLink(TOKEN, CORPO)).rejects.toThrow('banco caiu');
    expect(links.soltarVaga).toHaveBeenCalledWith('t-1', 'v-1');
    expect(confirmarReserva).not.toHaveBeenCalled();
  });

  it('corrida do duplo clique (reserva não criada): solta a vaga e não confirma de novo', async () => {
    reservarHorario.mockResolvedValue({ reserva: { id: 'res-1' }, criada: false });

    await expect(reservarPeloLink(TOKEN, CORPO)).resolves.toMatchObject({ reservaId: 'res-1' });
    expect(links.soltarVaga).toHaveBeenCalledWith('t-1', 'v-1');
    expect(confirmarReserva).not.toHaveBeenCalled();
  });

  it('CRM falhando ao buscar o negócio não impede a reserva', async () => {
    oportunidade.mockRejectedValue(new Error('crm'));

    await reservarPeloLink(TOKEN, CORPO);

    expect(reservarHorario.mock.calls[0][1].oportunidadeId).toBeUndefined();
  });
});
