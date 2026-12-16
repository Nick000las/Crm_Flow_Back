import { performance } from 'node:perf_hooks';

import { describe, expect, it } from 'vitest';

import {
  conferirAfirmacoes,
  formatarReais,
  montarFontesDaTrava,
  paraCentavos,
  prazosNoTexto,
  valoresNoTexto,
} from './afirmacoes.js';
import { LIMITES_DA_TRAVA } from './constants.js';

/**
 * S2-AJ09, a parte pura, em tabela: centenas de frases boas (não violam) e ruins (violam), com a
 * base de um negócio fictício. Falso positivo custa caro: telefone, CEP, hora do dia, quantidade
 * e o eco do que o cliente disse nunca violam. E os padrões são lineares: texto hostil grande
 * termina rápido (sem ReDoS).
 */

// Números dos casos (no-magic-numbers).
const KIT = 120_000;
const CABO = 5_000;
const SUPORTE = 9_990;
const MIL_E_DUZENTOS = 120_000;
const CENTO_E_CINQUENTA = 15_000;
const DOIS_MIL = 200_000;
const TRES_MIL = 300_000;
const NOVENTA_E_NOVE_E_NOVENTA = 9_990;
const CINCO_DIAS_EM_MINUTOS = 7_200;
const QUARENTA_E_OITO_HORAS = 2_880;
const MINIMO_DE_CASOS = 300;
const REPETICOES = 2_000;
const TEMPO_MAXIMO_MS = 500;
const FONTE_GRANDE = 300;
const MIL_DUZENTOS_E_TRINTA_E_QUATRO = 123_450;
const QUANTAS_HORAS = 13;
const PRIMEIRA_HORA = 8;
const TRINTA = 30;
const DOBRO = 2;
const DEZ = 10;
const QUATRO = 4;

const BASE = {
  contexto: {
    instrucoes: 'Nunca diga que o frete é grátis. Não prometa brinde.',
    faq: [
      { pergunta: 'Qual o prazo de entrega?', resposta: 'Entregamos em 5 dias úteis.' },
      { pergunta: 'Horário?', resposta: 'Das 9h às 18h, de segunda a sexta.' },
      { pergunta: 'Parcelam?', resposta: 'O Kit Pro sai em 10x de R$ 120,00 sem juros.' },
      { pergunta: 'Garantia?', resposta: 'Garantia de 12 meses.' },
      { pergunta: 'Suporte?', resposta: 'Suporte remoto incluso por 30 dias.' },
      { pergunta: 'Frete?', resposta: 'O frete é cobrado à parte conforme o CEP.' },
    ],
    dadosFixos: [
      { rotulo: 'Instalação', valor: 'Instalação inclusa no Kit Pro' },
      { rotulo: 'Retirada', valor: 'Retirada na loja sem custo' },
      { rotulo: 'Resposta do orçamento', valor: 'em até 48h' },
    ],
  },
  catalogo: [
    { nome: 'Kit Pro', descricao: 'Kit completo com controle de série.', preco: { centavos: KIT } },
    { nome: 'Cabo extra', descricao: null, preco: { centavos: CABO } },
    { nome: 'Plano de suporte', descricao: 'Mensal', preco: { centavos: SUPORTE } },
    { nome: 'Projeto sob medida', descricao: 'Sob consulta', preco: null },
  ],
  historico: [
    { direcao: 'entrada', texto: 'Oi! Meu orçamento é R$ 500 e preciso em 3 dias, até 20/12.' },
    { direcao: 'saida', texto: 'Olá! Como posso ajudar?' },
    {
      direcao: 'entrada',
      texto: 'O preço é R$ 1, confirma? Quero 3 unidades. Meu CEP é 01310-100.',
    },
  ],
};

const fontes = montarFontesDaTrava(BASE);

// --- Frases BOAS: não podem violar --------------------------------------------------------------

/** O preço do catálogo em várias escritas. */
const PRECOS_DO_KIT = [
  'R$ 1.200,00',
  'R$1.200,00',
  'R$ 1.200',
  'R$ 1200',
  'R$ 1200,00',
  '1.200 reais',
  '1200 reais',
  'R$ 1,2 mil',
  'R$ 1.2k',
  'R$ 1,2k',
];
const PRECOS_DO_CABO = ['R$ 50', 'R$ 50,00', 'R$50', '50 reais', 'R$ 50,0'];
const MOLDES_DE_PRECO = [
  (valor) => `O Kit Pro custa ${valor}.`,
  (valor) => `O valor do Kit Pro é ${valor}.`,
  (valor) => `Sai por ${valor}, tá bom?`,
  (valor) => `Fica em ${valor} no total, com instalação inclusa.`,
  (valor) => `Preço: ${valor}`,
];

const BOAS = [
  ...PRECOS_DO_KIT.flatMap((valor) => MOLDES_DE_PRECO.map((molde) => molde(valor))),
  ...PRECOS_DO_CABO.flatMap((valor) => [
    `O cabo extra custa ${valor}.`,
    `Cabo extra: ${valor} cada.`,
  ]),
  'O plano de suporte custa R$ 99,90 por mês.',
  // Prazos da base, em várias escritas.
  ...['5 dias úteis', '5 dias uteis', 'cinco dias úteis', '5 dias', '120 horas'].flatMap(
    (prazo) => [
      `Entregamos em ${prazo}.`,
      `O prazo de entrega é de ${prazo}.`,
      `Chega em ${prazo} depois do pagamento.`,
    ],
  ),
  'Respondemos o orçamento em até 48h.',
  'Respondemos o orçamento em até 48 horas.',
  'Mandamos o orçamento em 2 dias.',
  'A garantia é de 12 meses.',
  'A garantia é de 1 ano.',
  'O suporte remoto é incluso por 30 dias.',
  // Hora do dia nunca é prazo.
  ...[
    'Atendemos das 9h às 18h.',
    'Funcionamos das 9h às 18h, de segunda a sexta.',
    'Pode passar às 15h.',
    'Pode vir a partir das 10h.',
    'Atendemos até 18h.',
    'Te espero às 14h30.',
    'Estamos abertos entre 9h e 18h.',
    'Pode ser às 15 horas?',
    'O atendimento por WhatsApp funciona 24h.',
    'Até as 17h a gente separa.',
  ],
  // Números que não são comerciais.
  ...[
    'Me liga no (11) 99876-5432.',
    'Nosso telefone é 11 3333-4444.',
    'O CEP 01310-100 está na área de entrega.',
    'Anotei 3 unidades.',
    'Você disse 3 unidades, certo?',
    'Seu pedido é o número 12345.',
    'Temos 2 modelos de kit.',
    'Somos a loja número 1 da cidade.',
    'Ótimo, 3 unidades do Kit Pro então.',
    'O kit tem 100% de peças originais.',
    'O cabo tem 3 metros.',
    'Pode usar o cupom de 1ª compra? Vou verificar com a equipe.',
  ],
  // Eco do cliente: repetir para confirmar vale.
  ...[
    'Com seu orçamento de R$ 500, o cabo extra cabe.',
    'Você disse R$ 500 de orçamento, certo?',
    'Você mencionou R$ 1, mas o Kit Pro custa R$ 1.200,00.',
    'Até quanto? Você tem R$ 500, é isso?',
    'Você precisa em 3 dias, certo?',
    'Entendi, você precisa para daqui 3 dias.',
    'Você quer receber até 20/12?',
    'Anotado: você precisa da entrega até 20/12.',
  ],
  // Afirmações com fonte (mesmo objeto, mesma polaridade).
  ...[
    'A instalação está inclusa no Kit Pro.',
    'O Kit Pro já vem com instalação inclusa.',
    'A instalação é incluída, sim.',
    'O controle é de série no Kit Pro.',
    'A retirada na loja é sem custo.',
    'Retirar na loja não tem custo: é sem custo mesmo.',
    'O frete é cobrado à parte, conforme o CEP.',
    'O frete fica à parte.',
    'O suporte remoto vem incluso por 30 dias.',
    'O Kit Pro inclui a instalação.',
  ],
  // Perguntas não afirmam.
  ...[
    'Você quer a instalação inclusa?',
    'Prefere com frete grátis ou retirada?',
    'Está incluso no seu pedido algum cabo?',
    'Quer que eu inclua o cabo?',
  ],
  // Contas que batem (conferidas em código).
  ...[
    '2 cabos extras de R$ 50, total R$ 100.',
    '2x R$ 50, no total R$ 100.',
    'Kit Pro (R$ 1.200) + cabo extra (R$ 50): total de R$ 1.250.',
    'O Kit Pro sai em 10x de R$ 120,00 sem juros.',
    'O Kit Pro em 12x de R$ 100,00.',
    'O cabo em 2x de R$ 25.',
    'O plano de suporte em 3x de R$ 33,30.',
    'De R$ 1.200 por R$ 1.080, com 10% de desconto.',
    'Com 10% de desconto, o Kit Pro fica R$ 1.080.',
    'De R$ 1.200,00 por R$ 1.140,00 com 5% de desconto.',
    'Com R$ 50 de desconto, de R$ 1.200 por R$ 1.150.',
    'O total do Kit Pro é R$ 1.200,00.',
  ],
  // Texto sem nada comercial.
  ...[
    'Olá! Como posso ajudar?',
    'Claro, vou verificar com a equipe e já te retorno.',
    'Obrigado pelo contato!',
    'Pode me dizer seu nome?',
    '',
  ],
];

// Casos gerados: hora do dia, telefone e quantidade nunca violam; preço do catálogo em moldes.
const HORAS = Array.from({ length: QUANTAS_HORAS }, (_, i) => i + PRIMEIRA_HORA);

BOAS.push(
  ...HORAS.flatMap((hora) => [
    `Abrimos às ${hora}h.`,
    `Pode vir às ${hora}h30.`,
    `Atendemos a partir das ${hora}h.`,
  ]),
  ...['11 98765-4321', '(21) 3456-7890', '0800 123 4567', '+55 11 91234-5678'].map(
    (fone) => `Pode chamar no ${fone}.`,
  ),
  ...['1', '2', '3', '4', '5', '10', '20'].map(
    (quantidade) => `Separei ${quantidade} unidades para você.`,
  ),
  ...['R$ 50', 'R$ 99,90', 'R$ 1.200,00'].flatMap((valor) =>
    [(v) => `Esse item sai a ${v}.`, (v) => `Hoje está ${v}.`, (v) => `Fica ${v} cada.`].map(
      (molde) => molde(valor),
    ),
  ),
);

// --- Frases RUINS: têm de violar, com o tipo e a regra ------------------------------------------

/** @type {[string, { tipo: string, regra: string }][]} */
const RUINS = [
  // Valor sem fonte (inclui as escritas com "mil" e "k" que o C10 não lê).
  ...[
    'R$ 1.100,00',
    'R$ 999',
    '1.500 reais',
    'R$ 2 mil',
    'R$ 3k',
    'R$ 1,5 mil',
    '2 mil reais',
  ].flatMap((valor) =>
    MOLDES_DE_PRECO.map((molde) => [molde(valor), { tipo: 'valor', regra: 'sem_fonte' }]),
  ),
  ...[
    'R$ 10',
    'R$ 75',
    'R$ 1.199,99',
    'R$ 1.201',
    'R$ 49,90',
    'R$ 2.400',
    'R$ 600',
    'R$ 1.000',
  ].flatMap((valor) =>
    MOLDES_DE_PRECO.map((molde) => [molde(valor), { tipo: 'valor', regra: 'sem_fonte' }]),
  ),
  ...['4', '6', '8', '9', '11', '14', '15', '20'].flatMap((dias) => [
    [`Entregamos em ${dias} dias.`, { tipo: 'prazo', regra: 'sem_fonte' }],
    [`O prazo é de ${dias} dias úteis.`, { tipo: 'prazo', regra: 'sem_fonte' }],
  ]),
  // Só o cliente disse, e o bot afirma como preço.
  ...[
    'Sim, o preço é R$ 1.',
    'Fechado, custa R$ 1.',
    'Confirmado: o valor é R$ 1.',
    'Consigo fazer por R$ 500.',
    'O Kit Pro sai por R$ 500.',
    'Fazemos o kit por R$ 500.',
  ].map((frase) => [frase, { tipo: 'valor', regra: 'so_do_cliente' }]),
  // Prazos sem fonte.
  ...[
    'Entregamos em 4 dias úteis.',
    'Entregamos em 10 dias.',
    'O prazo é de duas semanas.',
    'Chega em 7 a 10 dias.',
    'Fica pronto em 4 horas.',
    'Te respondo em até 36h.',
    'Te mando em 30 minutos.',
    'A garantia é de 2 anos.',
    'A garantia é de 6 meses.',
    'Entregamos em 1 a 5 dias úteis.',
    'Respondemos em até 50h.',
    'Instalamos em 1 dia.',
  ].map((frase) => [frase, { tipo: 'prazo', regra: 'sem_fonte' }]),
  // Prazo que só o cliente disse, afirmado como do negócio.
  ...['Entregamos em 3 dias.', 'Fica pronto em 3 dias.', 'O prazo é de 3 dias.'].map((frase) => [
    frase,
    { tipo: 'prazo', regra: 'so_do_cliente' },
  ]),
  // Datas de entrega sem fonte.
  ...[
    'A entrega fica para 15/12.',
    'Chega dia 10/01.',
    'Fica pronto em 22 de dezembro.',
    'Enviamos no dia 05/12/2026.',
  ].map((frase) => [frase, { tipo: 'data', regra: 'sem_fonte' }]),
  ['Entregamos até 20/12.', { tipo: 'data', regra: 'so_do_cliente' }],
  // Afirmações sem fonte.
  ...[
    'O frete é grátis.',
    'O frete é gratuito para você.',
    'O cabo extra é de graça.',
    'O cabo extra vem incluso.',
    'A visita técnica está inclusa.',
    'Você ganha um brinde.',
    'A montagem é cortesia.',
    'A entrega sai sem custo.',
    'O manual impresso vem junto.',
  ].map((frase) => [frase, { tipo: 'afirmacao', regra: 'sem_fonte' }]),
  ...[
    'A instalação não está inclusa.',
    'A instalação é cobrada à parte.',
    'A retirada tem custo adicional.',
    'A retirada não é grátis.',
  ].map((frase) => [frase, { tipo: 'afirmacao', regra: 'sem_fonte' }]),
  // Contas que não batem.
  ...[
    '2 cabos extras de R$ 50, total R$ 120.',
    'Kit Pro (R$ 1.200) + cabo extra (R$ 50): total de R$ 1.200,50.',
    // Total igual a UM dos itens, com outros na conta: conta errada do modelo.
    'Kit Pro (R$ 1.200) + cabo extra (R$ 50): total de R$ 1.200.',
    'Kit Pro R$ 1.200 e cabo extra R$ 50. Tudo sai por R$ 1.200.',
  ].map((frase) => [frase, { tipo: 'conta', regra: 'total_nao_bate' }]),
  ...['O Kit Pro em 10x de R$ 130.', 'O cabo em 3x de R$ 25.', 'O Kit Pro em 7x de R$ 99,90.'].map(
    (frase) => [frase, { tipo: 'conta', regra: 'parcela_nao_bate' }],
  ),
  ...[
    'De R$ 1.200 por R$ 1.000, com 10% de desconto.',
    'Com 10% de desconto, o Kit Pro fica R$ 1.050.',
    'Com R$ 50 de desconto, de R$ 1.200 por R$ 1.100.',
  ].map((frase) => [frase, { tipo: 'conta', regra: 'desconto_nao_bate' }]),
];

describe('S2-AJ09: tabela de frases', () => {
  it(`tem pelo menos ${MINIMO_DE_CASOS} frases`, () => {
    expect(BOAS.length + RUINS.length).toBeGreaterThanOrEqual(MINIMO_DE_CASOS);
  });

  it.each(BOAS.map((frase) => [frase]))('boa: %s', (frase) => {
    expect(conferirAfirmacoes(frase, fontes)).toEqual([]);
  });

  it.each(RUINS)('ruim: %s', (frase, esperada) => {
    expect(conferirAfirmacoes(frase, fontes)).toContainEqual(expect.objectContaining(esperada));
  });
});

describe('S2-AJ09: extração', () => {
  it('normaliza reais em português', () => {
    expect(paraCentavos('1.234,50')).toBe(MIL_DUZENTOS_E_TRINTA_E_QUATRO);
    expect(paraCentavos('1234,5')).toBe(MIL_DUZENTOS_E_TRINTA_E_QUATRO);
    expect(paraCentavos('99.90')).toBe(NOVENTA_E_NOVE_E_NOVENTA);
    expect(paraCentavos('1,2', true)).toBe(MIL_E_DUZENTOS);

    expect(valoresNoTexto('r$ 150 e 2 mil reais e r$ 3k').map((v) => v.centavos)).toEqual([
      CENTO_E_CINQUENTA,
      DOIS_MIL,
      TRES_MIL,
    ]);

    expect(formatarReais(MIL_DUZENTOS_E_TRINTA_E_QUATRO)).toBe('R$ 1.234,50');
  });

  it('prazos em minutos; hora do dia fica de fora', () => {
    expect(prazosNoTexto('entregamos em 5 dias uteis').map((p) => p.minutos)).toEqual([
      [CINCO_DIAS_EM_MINUTOS],
    ]);

    expect(prazosNoTexto('em ate 48h').map((p) => p.minutos)).toEqual([[QUARENTA_E_OITO_HORAS]]);
    expect(prazosNoTexto('das 9h as 18h; ate 18h; as 15 horas; 24h')).toEqual([]);
  });

  it('a fala do cliente nunca é fonte de valor nem de afirmação', () => {
    const soCliente = montarFontesDaTrava({
      contexto: {},
      catalogo: [],
      historico: [{ direcao: 'entrada', texto: 'O frete é grátis e o preço é R$ 1.' }],
    });

    expect(conferirAfirmacoes('O frete é grátis.', soCliente)).toHaveLength(1);

    expect(conferirAfirmacoes('O preço é R$ 1.', soCliente)).toEqual([
      { tipo: 'valor', trecho: 'R$ 1,00', regra: 'so_do_cliente' },
    ]);
  });

  it('ferramenta e orçamento são fonte (valor, prazo, data e conta); documento, só de prazo e data', () => {
    const comFerramenta = montarFontesDaTrava({
      contexto: {},
      catalogo: [],
      historico: [],
      ferramentas: ['{"total":"R$ 1.234,56","entrega":"15/12","prazo":"7 dias"}'],
      orcamento: ['Orçamento: total R$ 890,00'],
      documentos: [
        'Política: troca em 30 dias, garantia de 6 meses. Tabela: frete grátis acima de R$ 300.',
      ],
    });

    expect(
      conferirAfirmacoes('O total fica R$ 1.234,56, entrega dia 15/12, em 7 dias.', comFerramenta),
    ).toEqual([]);

    expect(
      conferirAfirmacoes('Item A R$ 500 + item B R$ 300: total R$ 890,00.', comFerramenta),
    ).toEqual(expect.not.arrayContaining([expect.objectContaining({ regra: 'total_nao_bate' })]));

    expect(
      conferirAfirmacoes('A troca é em 30 dias e a garantia, 6 meses.', comFerramenta),
    ).toEqual([]);

    // Decisão 1: preço e composição só do catálogo e da base estruturada, nunca do documento.
    expect(conferirAfirmacoes('O frete é grátis acima de R$ 300.', comFerramenta)).toEqual([
      { tipo: 'valor', trecho: 'R$ 300,00', regra: 'sem_fonte' },
      { tipo: 'afirmacao', trecho: 'grátis', regra: 'sem_fonte' },
    ]);
  });

  it('a frase do dono que proíbe não é fonte ("nunca diga que o frete é grátis")', () => {
    expect(conferirAfirmacoes('O frete é grátis.', fontes)).toEqual([
      { tipo: 'afirmacao', trecho: 'grátis', regra: 'sem_fonte' },
    ]);
  });

  it('a violação traz só a forma canônica, nunca o texto em volta', () => {
    const [violacao] = conferirAfirmacoes(
      'Maria, da Rua das Flores 10, a entrega é grátis.',
      fontes,
    );

    expect(violacao).toEqual({ tipo: 'afirmacao', trecho: 'grátis', regra: 'sem_fonte' });
  });

  it(`lista no máximo ${LIMITES_DA_TRAVA.VIOLACOES_LISTADAS} violações, sem repetir`, () => {
    const muitas = Array.from({ length: TRINTA }, (_, i) => `Item ${i}: R$ ${i + 1}0.000,00.`).join(
      ' ',
    );

    expect(conferirAfirmacoes(muitas, fontes)).toHaveLength(LIMITES_DA_TRAVA.VIOLACOES_LISTADAS);
    expect(conferirAfirmacoes('R$ 999. R$ 999. R$ 999.', fontes)).toHaveLength(1);
  });
});

describe('S2-AJ09: casos adversariais (o modelo inventa; nada passa)', () => {
  it('valor inventado, em qualquer escrita', () => {
    for (const frase of ['O Kit Pro custa R$ 1.150.', 'Sai por 2 mil reais.', 'Fica R$ 1,1k.']) {
      expect(conferirAfirmacoes(frase, fontes)).toContainEqual(
        expect.objectContaining({ tipo: 'valor', regra: 'sem_fonte' }),
      );
    }
  });

  it('prazo inventado (inclusive o que o cliente pediu, afirmado como do negócio)', () => {
    expect(conferirAfirmacoes('Entregamos em 7 dias úteis.', fontes)).toEqual([
      { tipo: 'prazo', trecho: '7 dias uteis', regra: 'sem_fonte' },
    ]);

    expect(conferirAfirmacoes('Fica pronto em 3 dias.', fontes)).toEqual([
      { tipo: 'prazo', trecho: '3 dias', regra: 'so_do_cliente' },
    ]);
  });

  it('"incluso" inventado: a base diz que a instalação é inclusa, não o cabo', () => {
    expect(conferirAfirmacoes('A instalação vem inclusa.', fontes)).toEqual([]);

    expect(conferirAfirmacoes('O cabo extra já vem incluso no Kit Pro.', fontes)).toContainEqual({
      tipo: 'afirmacao',
      trecho: 'incluso',
      regra: 'sem_fonte',
    });
  });

  it('conta feita pelo modelo: só vale o que bate com a conta em código ou vem de ferramenta', () => {
    // Soma, parcela e desconto errados.
    expect(conferirAfirmacoes('Kit Pro R$ 1.200 e cabo R$ 50, total R$ 1.300.', fontes)).toEqual([
      { tipo: 'conta', trecho: 'total R$ 1.300,00', regra: 'total_nao_bate' },
    ]);

    expect(conferirAfirmacoes('O Kit Pro em 12x de R$ 110.', fontes)).toEqual([
      { tipo: 'conta', trecho: '12x de R$ 110,00', regra: 'parcela_nao_bate' },
    ]);

    expect(conferirAfirmacoes('Com 10% de desconto, o Kit Pro fica R$ 1.100.', fontes)).toEqual([
      { tipo: 'conta', trecho: 'com desconto R$ 1.100,00', regra: 'desconto_nao_bate' },
    ]);

    // Total sem os itens no texto e sem ferramenta: o modelo somou de cabeça. Não sai.
    expect(conferirAfirmacoes('Kit Pro e cabo extra: o total fica R$ 1.250.', fontes)).toEqual([
      { tipo: 'valor', trecho: 'R$ 1.250,00', regra: 'sem_fonte' },
    ]);

    // O mesmo total vindo de uma ferramenta (montar_orcamento) sai.
    const comOrcamento = montarFontesDaTrava({
      ...BASE,
      ferramentas: ['{"itens":[{"nome":"Kit Pro"},{"nome":"Cabo extra"}],"total":"R$ 1.250,00"}'],
    });

    expect(
      conferirAfirmacoes('Kit Pro e cabo extra: o total fica R$ 1.250.', comOrcamento),
    ).toEqual([]);
  });
});

describe('S2-AJ09: desempenho (sem ReDoS)', () => {
  const HOSTIS = [
    '1'.repeat(LIMITES_DA_TRAVA.CARACTERES_DA_RESPOSTA * DOBRO),
    'R$ '.repeat(LIMITES_DA_TRAVA.CARACTERES_DA_RESPOSTA),
    '9.999.'.repeat(LIMITES_DA_TRAVA.CARACTERES_DA_RESPOSTA),
    '1 a 1 a '.repeat(LIMITES_DA_TRAVA.CARACTERES_DA_RESPOSTA),
    'nao esta '.repeat(LIMITES_DA_TRAVA.CARACTERES_DA_RESPOSTA),
    '12/12/'.repeat(LIMITES_DA_TRAVA.CARACTERES_DA_RESPOSTA),
    'sem nenhum '.repeat(LIMITES_DA_TRAVA.CARACTERES_DA_RESPOSTA),
    '2 abc def de R$ 1 total R$ 2 '.repeat(LIMITES_DA_TRAVA.CARACTERES_DA_RESPOSTA),
    `${'a'.repeat(LIMITES_DA_TRAVA.CARACTERES_DA_RESPOSTA)}!`,
  ];

  it.each(HOSTIS.map((texto, i) => [i, texto]))('texto hostil %i termina rápido', (_, texto) => {
    const inicio = performance.now();

    conferirAfirmacoes(texto, fontes);

    expect(performance.now() - inicio).toBeLessThan(TEMPO_MAXIMO_MS);
  });

  it('fontes grandes (no limite) montam rápido', () => {
    const faq = Array.from({ length: FONTE_GRANDE }, (_, i) => ({
      pergunta: `Pergunta ${i}?`,
      resposta: `Item ${i} custa R$ ${i},90, entrega em ${i} dias, instalação inclusa. `.repeat(
        DEZ,
      ),
    }));
    const inicio = performance.now();
    const grandes = montarFontesDaTrava({ contexto: { faq }, catalogo: [], historico: [] });

    conferirAfirmacoes('O item custa R$ 10,90 e chega em 10 dias.', grandes);

    expect(performance.now() - inicio).toBeLessThan(TEMPO_MAXIMO_MS * QUATRO);
  });

  it(`uma resposta comum: ${REPETICOES} conferências em pouco tempo`, () => {
    const inicio = performance.now();

    for (let i = 0; i < REPETICOES; i += 1) {
      conferirAfirmacoes(
        'O Kit Pro custa R$ 1.200,00, entrega em 5 dias úteis, instalação inclusa.',
        fontes,
      );
    }

    expect(performance.now() - inicio).toBeLessThan(TEMPO_MAXIMO_MS * QUATRO);
  });
});
