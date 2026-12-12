/**
 * @file Dados das tabelas dos testes da pontuação do lead no CRM (S2-E06): faixas, notas e
 * históricos com os números esperados. Ficam aqui porque o lint do projeto só admite número solto
 * em `constants`. Não é código de produção.
 */

export const FAIXAS_DO_TENANT = Object.freeze([
  Object.freeze({ chave: 'frio', rotulo: 'Frio', minimo: 0, cor: 'azul' }),
  Object.freeze({ chave: 'morno', rotulo: 'Morno', minimo: 35, cor: 'amarelo' }),
  Object.freeze({ chave: 'quente', rotulo: 'Quente', minimo: 65, cor: 'vermelho' }),
]);

export const NOTAS_E_FAIXAS = Object.freeze([
  { score: 0, chave: 'frio' },
  { score: 34, chave: 'frio' },
  { score: 35, chave: 'morno' },
  { score: 64, chave: 'morno' },
  { score: 65, chave: 'quente' },
  { score: 100, chave: 'quente' },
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

/** Notas usadas nos testes de banco. */
export const NOTAS = Object.freeze({
  QUENTE: 70,
  MORNA: 40,
  MEIA: 50,
  FRIA: 10,
  MUITO_QUENTE: 90,
  PASSO: 2,
  ACIMA_DO_LIMITE: 101,
  ABAIXO_DO_LIMITE: -1,
  PONTOS_DO_ORCAMENTO: 25,
  PONTO_DE_CORTE: 50,
  TEXTO_ENORME: 5_000,
  NOTAS_NO_HISTORICO: 15,
  LIMITE_DA_PAGINA: 2,
  ESTAVEL: 'estavel',
  ALTA: 80,
  SESSENTA: 60,
  CEM: 100,
  NOTAS_EXTRAS: 5,
});
