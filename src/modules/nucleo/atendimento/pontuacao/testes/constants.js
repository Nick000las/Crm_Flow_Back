/**
 * @file Dados das tabelas dos testes da pontuação do lead (S2-E06): casos de sinais e pesos com
 * os números esperados. Ficam aqui (e não nos `*.test.js`) porque o lint do projeto só admite
 * número solto em `constants`. Não é código de produção.
 */

/** Os valores esperados saem dos pesos padrão genéricos (`PADROES_DA_PONTUACAO`). */
export const CASOS_DO_CALCULO = Object.freeze([
  { nome: 'sem nenhum sinal, vale o ponto de partida', sinais: {}, esperado: 10 },
  { nome: 'perguntou preço', sinais: { perguntouPreco: true }, esperado: 22 },
  { nome: 'pediu orçamento', sinais: { pediuOrcamento: true }, esperado: 30 },
  { nome: 'pediu agendamento', sinais: { pediuAgendamento: true }, esperado: 30 },
  { nome: 'respondeu rápido', sinais: { respondeuRapido: true }, esperado: 18 },
  { nome: 'respondeu devagar não tira nem põe', sinais: { respondeuRapido: false }, esperado: 10 },
  { nome: 'veio de anúncio', sinais: { origem: 'anuncio' }, esperado: 15 },
  { nome: 'veio de link não pontua', sinais: { origem: 'link' }, esperado: 10 },
  { nome: 'objeção tira', sinais: { objecao: true }, esperado: 0 },
  { nome: '3 mensagens do cliente (2 cada)', sinais: { mensagensDoCliente: 3 }, esperado: 16 },
  { nome: 'muitas mensagens param no máximo', sinais: { mensagensDoCliente: 40 }, esperado: 20 },
  {
    nome: '2 de 4 dados informados',
    sinais: { campos: { preenchidos: 2, total: 4 } },
    esperado: 18,
  },
  {
    nome: 'todos os dados',
    sinais: { campos: { preenchidos: 4, total: 4 } },
    esperado: 25,
  },
  {
    nome: 'sem dados coletáveis não pontua',
    sinais: { campos: { preenchidos: 0, total: 0 } },
    esperado: 10,
  },
  { nome: 'intenção de compra', sinais: { intencao: 'compra' }, esperado: 25 },
  { nome: 'intenção de reclamação', sinais: { intencao: 'reclamacao' }, esperado: 0 },
  { nome: 'intenção fora da lista não pontua', sinais: { intencao: 'inventada' }, esperado: 10 },
  { nome: 'respondeu hoje', sinais: { diasSemResposta: 0 }, esperado: 15 },
  { nome: 'sem resposta há 3 dias', sinais: { diasSemResposta: 3 }, esperado: 0 },
  { nome: 'sem resposta há 5 dias', sinais: { diasSemResposta: 5 }, esperado: 0 },
]);

export const FAIXAS_E_NOTAS = Object.freeze([
  { score: 0, chave: 'frio' },
  { score: 34, chave: 'frio' },
  { score: 35, chave: 'morno' },
  { score: 64, chave: 'morno' },
  { score: 65, chave: 'quente' },
  { score: 100, chave: 'quente' },
]);

export const DIAS_SEM_RESPOSTA = Object.freeze([
  { ultima: null, dias: null },
  { ultima: 'lixo', dias: null },
  { ultima: 0, dias: 0 },
  { ultima: 1, dias: 1 },
]);

/** Histórico de notas (do mais antigo ao atual) e a tendência. */
export const TENDENCIAS = Object.freeze([
  { notas: [], esperado: null },
  { notas: [50], esperado: null },
  { notas: [50, 54], esperado: 'estavel' },
  { notas: [50, 45], esperado: 'caiu' },
  { notas: [50, 55], esperado: 'subiu' },
  { notas: [10, 90, 20], esperado: 'caiu' },
  { notas: [50, 46], esperado: 'estavel' },
]);

/** Cada quebra do corpo: o caminho e o valor ruim que o esquema deve recusar. */
export const CONFIGURACOES_INVALIDAS = Object.freeze([
  { nome: 'peso acima de 50', caminho: 'pesos.pediuOrcamento', valor: 51 },
  { nome: 'peso abaixo de -50', caminho: 'pesos.objecao', valor: -51 },
  { nome: 'peso decimal', caminho: 'pesos.base', valor: 1.5 },
  { nome: 'peso em texto', caminho: 'pesos.base', valor: '10' },
  { nome: 'peso de intenção fora do limite', caminho: 'pesos.intencoes.compra', valor: 99 },
  { nome: 'intenção que não existe', caminho: 'pesos.intencoes.invento', valor: 1 },
  { nome: 'peso que não existe', caminho: 'pesos.invento', valor: 1 },
  { nome: 'sem degraus', caminho: 'pesos.semResposta', valor: [] },
  { nome: 'degrau inicial fora de 0', caminho: 'pesos.semResposta.0.aPartirDeDias', valor: 1 },
  { nome: 'degraus fora de ordem', caminho: 'pesos.semResposta.2.aPartirDeDias', valor: 1 },
  { nome: 'faixa inicial fora de 0', caminho: 'faixas.0.minimo', valor: 5 },
  { nome: 'faixas fora de ordem', caminho: 'faixas.2.minimo', valor: 20 },
  { nome: 'faixas com o mesmo início', caminho: 'faixas.1.minimo', valor: 0 },
  { nome: 'uma faixa só', caminho: 'faixas', valor: [{ rotulo: 'Só', minimo: 0, cor: 'azul' }] },
  { nome: 'cor fora da lista', caminho: 'faixas.0.cor', valor: 'rosa' },
  { nome: 'rótulo vazio', caminho: 'faixas.0.rotulo', valor: ' ' },
  { nome: 'rótulo igual a outra faixa', caminho: 'faixas.1.rotulo', valor: 'frio' },
  { nome: 'mínimo acima de 100', caminho: 'faixas.2.minimo', valor: 101 },
]);

export const SEIS_FAIXAS = Object.freeze(
  [0, 10, 20, 30, 40, 50].map((minimo, indice) => ({
    rotulo: `F${indice}`,
    minimo,
    cor: 'azul',
  })),
);

/** Tempos (em minutos) das mensagens de cada cenário de "responde rápido". */
export const ESPERAS = Object.freeze({
  RAPIDO: [
    ['saida', 0],
    ['entrada', 3],
    ['saida', 10],
    ['entrada', 12],
  ],
  LENTO: [
    ['saida', 0],
    ['entrada', 60],
    ['saida', 100],
    ['entrada', 200],
  ],
  UMA_SO: [
    ['saida', 0],
    ['entrada', 1],
  ],
  SEGUIDAS: [
    ['saida', 0],
    ['entrada', 1],
    ['entrada', 2],
    ['saida', 10],
    ['entrada', 11],
  ],
  MENSAGENS_DA_CONVERSA: [
    ['entrada', 0, 'Oi, quanto custa?'],
    ['saida', 1, 'Olá! Custa 100 reais'],
    ['entrada', 2, 'Pode fazer um orçamento?'],
  ],
  SO_DA_EMPRESA: [['saida', 0, 'Quer um orçamento? Quanto custa? Agende!']],
});

/** Números dos testes de banco da pontuação (minutos atrás de cada mensagem e notas esperadas). */
export const BANCO = Object.freeze({
  MINUTOS: Object.freeze({ PRIMEIRA: 60, RESPOSTA: 59, SEGUNDA: 57, PERGUNTA: 56, ULTIMA: 54 }),
  NOTA_QUENTE: 65,
  EXPLICACAO_MINIMA: 3,
  EXPLICACAO_MAXIMA: 5,
  PONTOS_DO_ORCAMENTO: 20,
  MENSAGENS_DO_CLIENTE: 3,
  PESO_ALTO: 40,
  PESO_NOVO: 17,
  PESO_ABSURDO: 999,
  PONTOS_SEM_RESPOSTA: -30,
  DIAS_DA_VARREDURA: 10,
});
