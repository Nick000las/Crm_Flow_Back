import { describe, expect, it } from 'vitest';

import { LIMITES_DOS_TESTES } from './constants.js';
import {
  avaliacaoSchema,
  casoSchema,
  desligarOuroSchema,
  executarSchema,
  numeroDeTesteSchema,
  publicarSchema,
} from './schemas/testes.schema.js';

const PAR = 2;
const L = LIMITES_DOS_TESTES;
const BASE = {
  titulo: 'Pergunta de preço',
  mensagens: [{ direcao: 'entrada', texto: 'Quanto custa?' }],
  esperado: { contem: ['R$'] },
};

describe('casoSchema', () => {
  it('aceita o caso mínimo e preenche os padrões', () => {
    const caso = casoSchema.parse(BASE);

    expect(caso.ativo).toBe(true);

    expect(caso.esperado).toEqual({
      contem: ['R$'],
      naoContem: [],
      ferramentasDeve: [],
      ferramentasNaoDeve: [],
      transbordar: null,
    });
  });

  it('exige ao menos um critério', () => {
    expect(casoSchema.safeParse({ ...BASE, esperado: {} }).success).toBe(false);
    expect(casoSchema.safeParse({ ...BASE, esperado: { transbordar: false } }).success).toBe(true);
  });

  it('limita turnos e exige a última mensagem do cliente', () => {
    const turno = (direcao) => ({ direcao, texto: 'x' });
    const muitos = Array.from({ length: LIMITES_DOS_TESTES.TURNOS_POR_CASO + 1 }, (_, i) =>
      turno(i % PAR === 0 ? 'entrada' : 'saida'),
    );

    expect(casoSchema.safeParse({ ...BASE, mensagens: muitos }).success).toBe(false);
    expect(casoSchema.safeParse({ ...BASE, mensagens: [turno('saida')] }).success).toBe(false);
    expect(casoSchema.safeParse({ ...BASE, mensagens: [] }).success).toBe(false);
  });

  it('recusa campo desconhecido (inclusive tenantId) e ferramenta inválida', () => {
    expect(casoSchema.safeParse({ ...BASE, tenantId: 'x' }).success).toBe(false);

    expect(
      casoSchema.safeParse({ ...BASE, esperado: { ferramentasDeve: ['Mover Etapa'] } }).success,
    ).toBe(false);
  });
});

describe('executarSchema e publicarSchema', () => {
  it('rodar exige a confirmação do custo', () => {
    expect(executarSchema.safeParse({}).success).toBe(false);
    expect(executarSchema.safeParse({ confirmaCusto: false }).success).toBe(false);
    expect(executarSchema.parse({ confirmaCusto: true }).tipo).toBe('manual');
  });

  it('publicar traz os avisos não confirmados por padrão', () => {
    const dados = publicarSchema.parse({ execucaoId: '00000000-0000-4000-8000-000000000001' });

    expect(dados).toEqual({
      execucaoId: '00000000-0000-4000-8000-000000000001',
      confirmarAvisos: false,
      observacao: null,
    });
  });

  it('publicar não aceita mais "publicar com reprovado" (S2-AJ11)', () => {
    expect(
      publicarSchema.safeParse({
        execucaoId: '00000000-0000-4000-8000-000000000001',
        confirmarReprovados: true,
      }).success,
    ).toBe(false);
  });
});

describe('desligarOuroSchema (S2-AJ11)', () => {
  it('desligar sem confirmação chega como falso (o service recusa)', () => {
    expect(desligarOuroSchema.parse({ ativo: false })).toEqual({
      ativo: false,
      confirmaDesligar: false,
    });
  });

  it('religar não exige confirmação e rejeita campos a mais', () => {
    expect(desligarOuroSchema.parse({ ativo: true }).ativo).toBe(true);
    expect(desligarOuroSchema.safeParse({ ativo: true, outro: 1 }).success).toBe(false);
  });
});

describe('avaliacaoSchema (S2-A17)', () => {
  const RESPOSTA = 'O corte custa R$ 50.';
  const CASO = '5b0c2d9e-0000-4000-8000-000000000000';
  const EXECUCAO = '5b0c2d9e-0000-4000-8000-0000000000e1';

  it('aceita a avaliação do Simulador sem caso nem execução', () => {
    const dados = avaliacaoSchema.parse({
      origem: 'simulador',
      avaliacao: 'ruim',
      trechoDaResposta: RESPOSTA,
    });

    expect(dados).toMatchObject({ comentario: null, casoReferencia: null, execucaoId: null });
  });

  it('aceita a avaliação de um resultado do caso (caso do dono ou de ouro) com a execução', () => {
    expect(
      avaliacaoSchema.safeParse({
        origem: 'caso',
        avaliacao: 'boa',
        trechoDaResposta: RESPOSTA,
        casoReferencia: CASO,
        execucaoId: EXECUCAO,
      }).success,
    ).toBe(true);

    expect(
      avaliacaoSchema.safeParse({
        origem: 'caso',
        avaliacao: 'ruim',
        trechoDaResposta: RESPOSTA,
        casoReferencia: 'ouro-4',
        execucaoId: EXECUCAO,
      }).success,
    ).toBe(true);
  });

  it('recusa origem caso sem o caso ou a execução, e o simulador com eles', () => {
    expect(
      avaliacaoSchema.safeParse({ origem: 'caso', avaliacao: 'ruim', trechoDaResposta: RESPOSTA })
        .success,
    ).toBe(false);

    expect(
      avaliacaoSchema.safeParse({
        origem: 'simulador',
        avaliacao: 'boa',
        trechoDaResposta: RESPOSTA,
        execucaoId: EXECUCAO,
      }).success,
    ).toBe(false);
  });

  it('limita o comentário a 200 caracteres e a resposta a 500, e recusa nota fora de boa ou ruim', () => {
    expect(
      avaliacaoSchema.safeParse({
        origem: 'simulador',
        avaliacao: 'ruim',
        comentario: 'x'.repeat(L.COMENTARIO_DA_AVALIACAO + 1),
        trechoDaResposta: RESPOSTA,
      }).success,
    ).toBe(false);

    expect(
      avaliacaoSchema.safeParse({
        origem: 'simulador',
        avaliacao: 'ruim',
        trechoDaResposta: 'x'.repeat(L.TRECHO_DA_RESPOSTA + 1),
      }).success,
    ).toBe(false);

    expect(
      avaliacaoSchema.safeParse({
        origem: 'simulador',
        avaliacao: 'talvez',
        trechoDaResposta: RESPOSTA,
      }).success,
    ).toBe(false);
  });
});

describe('avaliação do WhatsApp de teste e número de teste (S2-A17)', () => {
  const MENSAGEM = '5b0c2d9e-0000-4000-8000-0000000000a1';

  it('aceita a origem whatsapp, com ou sem a mensagem avaliada', () => {
    const base = { origem: 'whatsapp', avaliacao: 'boa', trechoDaResposta: 'Oi, tudo bem?' };

    expect(avaliacaoSchema.parse(base)).toMatchObject({ mensagemId: null, execucaoId: null });
    expect(avaliacaoSchema.parse({ ...base, mensagemId: MENSAGEM }).mensagemId).toBe(MENSAGEM);
  });

  it('recusa whatsapp com caso ou execução, e a mensagem fora do whatsapp', () => {
    expect(
      avaliacaoSchema.safeParse({
        origem: 'whatsapp',
        avaliacao: 'boa',
        trechoDaResposta: 'Oi',
        execucaoId: MENSAGEM,
      }).success,
    ).toBe(false);

    expect(
      avaliacaoSchema.safeParse({
        origem: 'simulador',
        avaliacao: 'boa',
        trechoDaResposta: 'Oi',
        mensagemId: MENSAGEM,
      }).success,
    ).toBe(false);
  });

  it('o número vira só dígitos com DDI 55; inválido é recusado', () => {
    expect(numeroDeTesteSchema.parse({ numero: '5511912345678' }).numero).toBe('5511912345678');
    expect(numeroDeTesteSchema.parse({ numero: '(11) 91234-5678' }).numero).toBe('5511912345678');
    expect(numeroDeTesteSchema.parse({ numero: '+55 11 3456-7890' }).numero).toBe('551134567890');
    expect(numeroDeTesteSchema.safeParse({ numero: '1234' }).success).toBe(false);
    expect(numeroDeTesteSchema.safeParse({ numero: '' }).success).toBe(false);
    expect(numeroDeTesteSchema.safeParse({}).success).toBe(false);
    expect(numeroDeTesteSchema.safeParse({ numero: '5511912345678', x: 1 }).success).toBe(false);
  });
});
