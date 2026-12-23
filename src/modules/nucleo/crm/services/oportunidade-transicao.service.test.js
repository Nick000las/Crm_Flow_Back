import { describe, expect, it } from 'vitest';

import { EVENTOS_OPORTUNIDADE } from '../constants/oportunidades.js';
import {
  AVISOS_OPORTUNIDADE,
  avisosDoPlano,
  diffDaOportunidade,
  novaOportunidadeDoLead,
  planejarEdicaoDoLead,
  planejarStatus,
  planejarTrocaDeFunil,
  probabilidadeEfetiva,
  separarComerciais,
  validarComerciais,
} from './oportunidade-transicao.service.js';

describe('planejarTrocaDeFunil (S2-015)', () => {
  const OVERRIDE = 70;
  const vendas = { id: 'p-vendas', nome: 'Vendas', tipo: 'sales' };
  const posVenda = { id: 'p-pos', nome: 'Pós-venda', tipo: 'service' };
  const etapa = (key, category) => ({ key, label: key.toUpperCase(), category, ativo: true });
  const base = (extras = {}) => ({
    status: 'novo',
    status_category: 'aberto',
    won_at: null,
    lost_at: null,
    lost_reason: null,
    probability_override: null,
    ...extras,
  });
  const trocar = (negocio, destino, etapas, contexto = { atendimentoJaCriado: false }) =>
    planejarTrocaDeFunil(negocio, destino, etapas, {}, AGORA_DA_TROCA, contexto);
  const AGORA_DA_TROCA = new Date('2026-12-10T12:00:00.000Z');

  it('troca o funil, a etapa, e grava evento e histórico próprios', () => {
    const plano = trocar(
      base(),
      { origem: vendas, destino: posVenda },
      { origem: etapa('novo', 'aberto'), destino: etapa('aguardando', 'aberto') },
    );

    expect(plano.mudancas).toMatchObject({ pipeline_id: 'p-pos', status: 'aguardando' });
    expect(plano.evento).toBe(EVENTOS_OPORTUNIDADE.FUNIL_MUDOU);
    expect(plano.historico).toBe('oportunidade_movida_de_funil');

    expect(plano.extras).toEqual({
      pipelineAnteriorId: 'p-vendas',
      categoria: 'aberto',
      categoriaAnterior: 'aberto',
    });

    expect(plano.detalhesDoHistorico).toMatchObject({
      resumo: 'Movido de Vendas para Pós-venda',
      statusAnteriorNome: 'NOVO',
      statusNome: 'AGUARDANDO',
    });
  });

  it('mesma chave nos dois funis ainda é troca de etapa: a probabilidade volta ao padrão', () => {
    const plano = trocar(
      base({ probability_override: OVERRIDE }),
      { origem: vendas, destino: { ...vendas, id: 'p-outro' } },
      { origem: etapa('novo', 'aberto'), destino: etapa('novo', 'aberto') },
    );

    expect(plano.statusMudou).toBe(true);
    expect(plano.mudancas.probability_override).toBeNull();

    expect(avisosDoPlano(plano)).toEqual([
      {
        codigo: AVISOS_OPORTUNIDADE.PROBABILIDADE_REDEFINIDA,
        campo: 'probabilidadeFechamento',
        anterior: OVERRIDE,
      },
    ]);
  });

  it('ganhar no destino não recria o pós-venda de uma venda que já o gerou', () => {
    const funis = { origem: posVenda, destino: vendas };
    const etapas = { origem: etapa('aguardando', 'aberto'), destino: etapa('ganho', 'ganho') };

    expect(trocar(base(), funis, etapas).ganhou).toBe(true);
    expect(trocar(base(), funis, etapas, { atendimentoJaCriado: true }).ganhou).toBe(false);
  });

  it('venda ganha levada para o Pós-venda mantém a data do ganho e não vira "origem reaberta"', () => {
    const ganha = base({ status: 'ganho', status_category: 'ganho', won_at: ANTES });
    const paraConcluido = trocar(
      ganha,
      { origem: vendas, destino: posVenda },
      { origem: etapa('ganho', 'ganho'), destino: etapa('concluido', 'ganho') },
    );
    const paraAberta = trocar(
      ganha,
      { origem: vendas, destino: posVenda },
      { origem: etapa('ganho', 'ganho'), destino: etapa('aguardando', 'aberto') },
    );

    expect(paraConcluido.mudancas.won_at).toBe(ANTES);
    expect(paraConcluido.ganhou).toBe(false);
    expect(paraAberta.reabriu).toBe(false);
    expect(paraAberta.mudancas.won_at).toBeNull();
  });

  it('destino perdido grava o motivo mandado', () => {
    const plano = planejarTrocaDeFunil(
      base(),
      { origem: vendas, destino: posVenda },
      { origem: etapa('novo', 'aberto'), destino: etapa('cancelado', 'perdido') },
      { motivoPerda: 'preco' },
      AGORA_DA_TROCA,
      { atendimentoJaCriado: false },
    );

    expect(plano.mudancas).toMatchObject({ lost_reason: 'preco', lost_at: AGORA_DA_TROCA });
  });
});

const VALOR = 100;
const ACIMA_DO_LIMITE = 101;
const QUEBRADA = 1.5;
const AGORA = new Date('2026-11-05T12:00:00.000Z');
const ANTES = new Date('2026-10-01T12:00:00.000Z');
const opcao = (key, category) => ({ key, label: key, category, ativo: true });
const deal = (extras = {}) => ({
  status: 'novo',
  status_category: 'aberto',
  won_at: null,
  lost_at: null,
  lost_reason: null,
  ...extras,
});

describe('planejarStatus', () => {
  it('ganhar: carimba a data e pede o atendimento', () => {
    const plano = planejarStatus(deal(), opcao('ganho', 'ganho'), {}, AGORA);

    expect(plano.mudancas).toMatchObject({
      status_category: 'ganho',
      won_at: AGORA,
      lost_at: null,
    });

    expect(plano).toMatchObject({
      evento: EVENTOS_OPORTUNIDADE.GANHA,
      ganhou: true,
      statusMudou: true,
    });
  });

  it('perder: guarda o motivo', () => {
    const plano = planejarStatus(
      deal(),
      opcao('perdido', 'perdido'),
      { motivoPerda: 'preco' },
      AGORA,
    );

    expect(plano.mudancas).toMatchObject({ lost_at: AGORA, lost_reason: 'preco' });
    expect(plano.evento).toBe(EVENTOS_OPORTUNIDADE.PERDIDA);
    expect(plano.ganhou).toBe(false);
  });

  it('reabrir uma venda: limpa a data e avisa os atendimentos', () => {
    const plano = planejarStatus(
      deal({ status: 'ganho', status_category: 'ganho', won_at: ANTES }),
      opcao('novo', 'aberto'),
      {},
      AGORA,
    );

    expect(plano.mudancas.won_at).toBeNull();
    expect(plano).toMatchObject({ evento: EVENTOS_OPORTUNIDADE.REABERTA, reabriu: true });
  });

  it('reabrir uma perda: limpa o motivo, mas não há atendimento para avisar', () => {
    const plano = planejarStatus(
      deal({ status: 'perdido', status_category: 'perdido', lost_at: ANTES, lost_reason: 'preco' }),
      opcao('novo', 'aberto'),
      {},
      AGORA,
    );

    expect(plano.mudancas).toMatchObject({ lost_at: null, lost_reason: null });
    expect(plano.evento).toBe(EVENTOS_OPORTUNIDADE.REABERTA);
    expect(plano.reabriu).toBe(false);
  });

  it('perder com motivo nulo limpa o motivo; omitido mantém', () => {
    const perdida = deal({ status: 'perdido', status_category: 'perdido', lost_reason: 'preco' });
    const opcaoPerdida = opcao('perdido', 'perdido');

    expect(
      planejarStatus(perdida, opcaoPerdida, { motivoPerda: null }, AGORA).mudancas.lost_reason,
    ).toBeNull();

    expect(planejarStatus(perdida, opcaoPerdida, {}, AGORA).mudancas.lost_reason).toBe('preco');
  });

  it('andar entre status abertos não é evento de ganho nem de perda', () => {
    const plano = planejarStatus(deal(), opcao('proposta', 'aberto'), {}, AGORA);

    expect(plano.evento).toBe(EVENTOS_OPORTUNIDADE.STATUS_MUDOU);
    expect(plano.ganhou).toBe(false);
  });

  it('trocar de status dentro da mesma categoria mantém a data e não ganha de novo', () => {
    const plano = planejarStatus(
      deal({ status: 'ganho', status_category: 'ganho', won_at: ANTES }),
      opcao('ganho_parcial', 'ganho'),
      {},
      AGORA,
    );

    expect(plano.mudancas.won_at).toBe(ANTES);
    expect(plano.ganhou).toBe(false);
  });

  it('mesmo status: não conta como interação', () => {
    expect(planejarStatus(deal(), opcao('novo', 'aberto'), {}, AGORA).statusMudou).toBe(false);
  });
});

describe('diffDaOportunidade', () => {
  const CAMPOS = { amount: 'valor', status: 'status', won_at: 'ganhaEm' };

  it('só o que mudou, nas chaves do histórico', () => {
    expect(
      diffDaOportunidade(
        { amount: null, status: 'novo' },
        { amount: VALOR, status: 'novo' },
        CAMPOS,
      ),
    ).toEqual([{ campo: 'valor', antes: null, depois: VALOR }]);
  });

  it('campo fora das mudanças não entra; data vira texto', () => {
    expect(diffDaOportunidade({ status: 'novo', won_at: null }, { won_at: AGORA }, CAMPOS)).toEqual(
      [{ campo: 'ganhaEm', antes: null, depois: AGORA.toISOString() }],
    );
  });
});

describe('campos comerciais de /crm/leads', () => {
  const OPCOES = [
    { id: 'id-novo', ...opcao('novo', 'aberto') },
    { id: 'id-ganho', ...opcao('ganho', 'ganho') },
    { id: 'id-perdido', ...opcao('perdido', 'perdido') },
  ];
  const editar = (dados, extras = {}) =>
    planejarEdicaoDoLead(deal({ amount: null, ...extras }), OPCOES, dados, AGORA);

  it('separa comercial de contato e ignora o que não veio', () => {
    expect(
      separarComerciais({ nome: 'Ana', status: 'novo', valor: null, empresa: undefined }),
    ).toEqual({ comerciais: { status: 'novo', valor: null }, contato: { nome: 'Ana' } });
  });

  it('recusa o que a oportunidade não guarda', () => {
    expect(() => validarComerciais({ status: null })).toThrow('não pode ser limpa');
    expect(() => validarComerciais({ valor: -1 })).toThrow('valor');

    expect(() => validarComerciais({ probabilidadeFechamento: ACIMA_DO_LIMITE })).toThrow(
      'inteiro',
    );

    expect(() => validarComerciais({ probabilidadeFechamento: QUEBRADA })).toThrow('inteiro');
    expect(() => validarComerciais({ valor: 0, probabilidadeFechamento: 0 })).not.toThrow();
  });

  it('sem status, nasce no primeiro aberto ativo', () => {
    const opcoes = [{ ...OPCOES[0], ativo: false }, { ...opcao('proposta', 'aberto') }];

    expect(novaOportunidadeDoLead(opcoes, {})).toMatchObject({
      status: 'proposta',
      categoria: 'aberto',
    });
  });

  it('pipeline sem status aberto ativo é erro, não oportunidade sem status', () => {
    expect(() => novaOportunidadeDoLead([], {})).toThrow('etapa aberta');
  });

  it('o estágio é o id da opção; vindo os dois, vale o status', () => {
    expect(novaOportunidadeDoLead(OPCOES, { funilEstagioId: 'id-ganho' }).status).toBe('ganho');

    expect(
      novaOportunidadeDoLead(OPCOES, { funilEstagioId: 'id-ganho', status: 'novo' }).status,
    ).toBe('novo');

    expect(() => novaOportunidadeDoLead(OPCOES, { funilEstagioId: 'outro' })).toThrow('uma etapa');
  });

  it('data de conversão só em negócio ganho', () => {
    expect(() => novaOportunidadeDoLead(OPCOES, { dataConversao: AGORA })).toThrow('negócio ganho');

    expect(novaOportunidadeDoLead(OPCOES, { status: 'ganho', dataConversao: ANTES }).ganhaEm).toBe(
      ANTES,
    );

    expect(() => editar({ dataConversao: AGORA })).toThrow('negócio ganho');
    expect(editar({ status: 'ganho', dataConversao: ANTES }).mudancas.won_at).toBe(ANTES);
  });

  it('limpar a data de conversão não desfaz o ganho', () => {
    const ganha = { status: 'ganho', status_category: 'ganho', won_at: ANTES };

    expect(editar({ dataConversao: null }, ganha)).toBeNull();
  });

  it('sem mudança real, nada a gravar', () => {
    expect(editar({ status: 'novo', valor: null })).toBeNull();
    expect(editar({ valor: VALOR }, { amount: { toString: () => '100' } })).toBeNull();
  });

  it('só valor: edição comum, não conta como troca de status', () => {
    const plano = editar({ valor: VALOR });

    expect(plano.mudancas).toEqual({ amount: VALOR });
    expect(plano.evento).toBe(EVENTOS_OPORTUNIDADE.ATUALIZADA);
    expect(plano.statusMudou).toBeUndefined();
  });

  it('status com outro campo: a transição e o campo juntos', () => {
    const plano = editar({ status: 'ganho', valor: VALOR });

    expect(plano).toMatchObject({ evento: EVENTOS_OPORTUNIDADE.GANHA, ganhou: true });
    expect(plano.mudancas).toMatchObject({ status_category: 'ganho', amount: VALOR });
  });

  it('o responsável do lead alcança a oportunidade', () => {
    expect(editar({ usuarioResponsavelId: 'u2' }, { owner_id: 'u1' }).mudancas).toEqual({
      owner_id: 'u2',
    });
  });

  it('motivo sem status fica na oportunidade; ao reabrir, some', () => {
    expect(editar({ motivoPerda: 'preco' }).mudancas.lost_reason).toBe('preco');

    const perdida = {
      status: 'perdido',
      status_category: 'perdido',
      lost_at: ANTES,
      lost_reason: 'preco',
    };

    expect(
      editar({ status: 'novo', motivoPerda: 'prazo' }, perdida).mudancas.lost_reason,
    ).toBeNull();
  });
});

describe('probabilidade padrão (FC1)', () => {
  const OVERRIDE = 60;
  const PADRAO = 40;

  it('efetiva: a da oportunidade, senão a do status; zero é valor', () => {
    expect(probabilidadeEfetiva(OVERRIDE, PADRAO)).toBe(OVERRIDE);
    expect(probabilidadeEfetiva(null, PADRAO)).toBe(PADRAO);
    expect(probabilidadeEfetiva(0, PADRAO)).toBe(0);
    expect(probabilidadeEfetiva(null, null)).toBeNull();
  });

  it('trocar o status limpa o override e guarda o anterior para o aviso', () => {
    const plano = planejarStatus(
      deal({ probability_override: OVERRIDE }),
      opcao('proposta', 'aberto'),
      {},
      AGORA,
    );

    expect(plano.mudancas.probability_override).toBeNull();
    expect(plano.probabilidadeRedefinida).toBe(OVERRIDE);

    expect(avisosDoPlano(plano)).toEqual([
      {
        codigo: AVISOS_OPORTUNIDADE.PROBABILIDADE_REDEFINIDA,
        campo: 'probabilidadeFechamento',
        anterior: OVERRIDE,
      },
    ]);
  });

  it('sem override, ou sem trocar de status, não há aviso', () => {
    const semOverride = planejarStatus(deal(), opcao('proposta', 'aberto'), {}, AGORA);

    expect(avisosDoPlano(semOverride)).toEqual([]);

    const mesmoStatus = planejarStatus(
      deal({ probability_override: OVERRIDE }),
      opcao('novo', 'aberto'),
      {},
      AGORA,
    );

    expect(mesmoStatus.mudancas).not.toHaveProperty('probability_override');
    expect(avisosDoPlano(mesmoStatus)).toEqual([]);
  });

  it('pela tabela: a probabilidade mandada junto com o status vence', () => {
    const atual = deal({ probability_override: OVERRIDE });
    const opcoes = [opcao('novo', 'aberto'), opcao('proposta', 'aberto')];

    const soStatus = planejarEdicaoDoLead(atual, opcoes, { status: 'proposta' }, AGORA);

    expect(soStatus.mudancas.probability_override).toBeNull();
    expect(avisosDoPlano(soStatus)).toHaveLength(1);

    const junto = planejarEdicaoDoLead(
      atual,
      opcoes,
      { status: 'proposta', probabilidadeFechamento: PADRAO },
      AGORA,
    );

    expect(junto.mudancas.probability_override).toBe(PADRAO);
    expect(avisosDoPlano(junto)).toEqual([]);
  });
});
