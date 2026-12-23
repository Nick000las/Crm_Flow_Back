/**
 * @file Constantes da pontuação do lead pela conversa (S2-E06, VEN-02): a chave da configuração por
 * tenant (S2-A18), os sinais, os limites, o consumidor do C1 e os textos que ensinam o dono.
 */
import { ROLES } from '#shared/constants/index.js';

/**
 * Id estável da chave (S2-A18; prefixo `atendimento.`). O CRM lê as faixas por este mesmo id
 * (`CHAVE_DA_PONTUACAO_DA_CONVERSA` do CRM), sem importar este arquivo.
 */
export const CHAVE_DA_PONTUACAO = 'atendimento.pontuacao.pesos';

/** Versão do formato de `sinais` guardado no CRM. Mudou o sentido de um sinal: sobe. */
export const VERSAO_DOS_SINAIS = 1;

/** Os sinais que entram na nota, na ordem de desempate da explicação. */
export const SINAIS = Object.freeze({
  PEDIU_ORCAMENTO: 'pediuOrcamento',
  PEDIU_AGENDAMENTO: 'pediuAgendamento',
  PERGUNTOU_PRECO: 'perguntouPreco',
  INTENCAO: 'intencao',
  CAMPOS: 'campos',
  RESPONDEU_RAPIDO: 'respondeuRapido',
  TROCAS: 'trocas',
  ORIGEM_ANUNCIO: 'origemAnuncio',
  OBJECAO: 'objecao',
  SEM_RESPOSTA: 'semResposta',
});

export const MS_POR_MINUTO = 60 * 1_000;
export const MS_POR_DIA = 24 * 60 * MS_POR_MINUTO;
/** Casas da média na prévia (uma). */
export const ARREDONDAR_MEDIA = 10;
/** A metade, para a mediana. */
export const DOIS = 2;

/** Pontos de uma chave de peso: inteiros de -50 a 50. */
export const LIMITES_DA_PONTUACAO = Object.freeze({
  PONTOS_MINIMO: -50,
  PONTOS_MAXIMO: 50,
  /** Mensagens do cliente que o cálculo considera (as mais recentes). */
  MENSAGENS_LIDAS: 200,
  /** Degraus de "sem resposta". */
  DEGRAUS_MAXIMO: 8,
  /** Dias de um degrau. */
  DIAS_MAXIMO: 365,
  FAIXAS_MINIMO: 2,
  FAIXAS_MAXIMO: 5,
  ROTULO_DA_FAIXA: 20,
  CHAVE_DA_FAIXA: 20,
  NOTA_MINIMA: 0,
  NOTA_MAXIMA: 100,
  /** Linhas da explicação (os sinais que mais pesaram). */
  EXPLICACAO_MAXIMO: 5,
  /** Últimos valores guardados para a tendência. */
  HISTORICO: 10,
  /** Mudança (em pontos) a partir da qual a tendência é "subiu" ou "caiu". */
  TENDENCIA_MINIMA: 5,
  /** Mediana do tempo até o cliente responder, abaixo da qual ele "respondeu rápido". */
  RESPOSTA_RAPIDA_MINUTOS: 10,
  /** Respostas medidas para valer "respondeu rápido". */
  RESPOSTAS_PARA_MEDIR: 2,
  /** Pessoas por lote ao recalcular (mudança de peso, passagem do tempo). */
  LOTE_DO_RECALCULO: 200,
  /** Pessoas que a prévia lê. */
  PREVIA_MAXIMA: 5000,
});

export const CORES_DA_FAIXA = Object.freeze([
  'cinza',
  'azul',
  'amarelo',
  'laranja',
  'verde',
  'vermelho',
]);

/** Intenções que o bot classifica (espelha `INTENCOES_DO_CLIENTE` do bot; o CHECK da 0078). */
export const INTENCOES_PONTUADAS = Object.freeze([
  'compra',
  'orcamento',
  'agendamento',
  'duvida',
  'saudacao',
  'suporte',
  'reclamacao',
  'cancelamento',
  'falar_com_pessoa',
  'agradecimento',
  'outro',
]);

/**
 * Eventos da conversa (C1) que pedem recalcular. `mensagem.enviada` entra porque a rodada do bot
 * grava a resposta DEPOIS de extrair os dados do cliente: é o "fim da rodada" visível no outbox.
 */
export const CONSUMIDOR_DA_PONTUACAO = Object.freeze({
  NOME: 'atendimento_pontuacao',
  FONTE: 'atendimento',
  TIPOS: Object.freeze([
    'mensagem.recebida',
    'mensagem.enviada',
    'conversa.intencao_definida',
    'conversa.pessoa_vinculada',
    'conversa.ferramenta_executada',
    'conversa.transbordo',
    'conversa.etiquetada',
  ]),
  /** A cada 5 s no worker do atendimento. */
  INTERVALO_MS: 5_000,
});

/** A passagem do tempo ("sem resposta há N dias") muda a nota sem evento: uma varredura por hora. */
export const VARREDURA_DA_PONTUACAO = Object.freeze({
  INTERVALO_MS: 60 * 60 * 1_000,
});

/** Quem lê e quem grava a configuração: o dono grava; o operador lê (a nota aparece para ele). */
export const PAPEIS_DA_PONTUACAO = Object.freeze({
  LER: Object.freeze([ROLES.DONO, ROLES.OPERADOR]),
  GRAVAR: Object.freeze([ROLES.DONO]),
});

export const PREFIXO_DO_LOG = '[atendimento:pontuacao]';

/** Por que uma conversa não foi pontuada (só para o log; nunca dado do cliente). */
export const MOTIVOS_SEM_PONTUACAO = Object.freeze({
  DESLIGADA: 'desligada',
  SEM_PESSOA: 'sem_pessoa',
  SEM_CRM: 'sem_crm',
  SEM_BOT: 'sem_bot',
  PESSOA_ANONIMIZADA: 'pessoa_anonimizada',
  PESSOA_ARQUIVADA: 'pessoa_arquivada',
});

/** Catálogo dos sinais em português simples (a tela "O que mais conta" e a explicação usam). */
export const CATALOGO_DOS_SINAIS = Object.freeze([
  {
    chave: 'base',
    rotulo: 'Ponto de partida',
    descricao: 'Quanto toda conversa começa valendo, antes de qualquer sinal.',
  },
  {
    chave: SINAIS.PEDIU_ORCAMENTO,
    rotulo: 'Pediu orçamento',
    descricao: 'O cliente pediu orçamento, proposta ou cotação.',
  },
  {
    chave: SINAIS.PEDIU_AGENDAMENTO,
    rotulo: 'Pediu agendamento',
    descricao: 'O cliente quer marcar um horário ou o bot já agendou para ele.',
  },
  {
    chave: SINAIS.PERGUNTOU_PRECO,
    rotulo: 'Perguntou o preço',
    descricao: 'O cliente perguntou quanto custa ou qual é o valor.',
  },
  {
    chave: SINAIS.INTENCAO,
    rotulo: 'Intenção entendida pela IA',
    descricao: 'O que o bot entendeu que o cliente quer agora (compra, dúvida, reclamação…).',
  },
  {
    chave: SINAIS.CAMPOS,
    rotulo: 'Preencheu dados',
    descricao: 'Proporção dos dados que o bot coleta que o cliente já informou.',
  },
  {
    chave: SINAIS.RESPONDEU_RAPIDO,
    rotulo: 'Respondeu rápido',
    descricao: 'O cliente costuma responder em poucos minutos.',
  },
  {
    chave: SINAIS.TROCAS,
    rotulo: 'Mensagens do cliente',
    descricao: 'Cada mensagem do cliente soma um pouco, até um máximo: conversa longa é interesse.',
  },
  {
    chave: SINAIS.ORIGEM_ANUNCIO,
    rotulo: 'Veio de anúncio',
    descricao: 'O cliente chegou clicando num anúncio.',
  },
  {
    chave: SINAIS.OBJECAO,
    rotulo: 'Falou de preço alto ou dúvida na compra',
    descricao: 'O cliente disse que está caro, que vai pensar ou comparou com outro lugar.',
  },
  {
    chave: SINAIS.SEM_RESPOSTA,
    rotulo: 'Tempo sem resposta',
    descricao: 'Quanto mais dias o cliente fica sem responder, mais a nota cai.',
  },
]);

export const MENSAGENS_DA_PONTUACAO = Object.freeze({
  REVISE: 'Revise os campos destacados antes de salvar.',
  PONTOS: 'Use um número inteiro de -50 a 50.',
  FAIXA_INICIAL: 'A primeira faixa começa em 0.',
  FAIXA_ORDEM: 'As faixas devem estar em ordem crescente, sem repetir o ponto de início.',
  FAIXA_CHAVE_REPETIDA: 'Cada faixa precisa de um nome diferente.',
  DEGRAU_INICIAL: 'O primeiro degrau começa em 0 dias.',
  DEGRAU_ORDEM: 'Os degraus devem estar em ordem crescente de dias.',
  SO_DA_EMPRESA: 'O interesse é da empresa: entre com um usuário da empresa.',
});

/** Os pesos e as faixas de fábrica, por segmento (a tela mostra e restaura). */
const FAIXAS_PADRAO = [
  { chave: 'frio', rotulo: 'Frio', minimo: 0, cor: 'azul' },
  { chave: 'morno', rotulo: 'Morno', minimo: 35, cor: 'amarelo' },
  { chave: 'quente', rotulo: 'Quente', minimo: 65, cor: 'vermelho' },
];

const PESOS_GENERICOS = {
  base: 10,
  campos: 15,
  perguntouPreco: 12,
  pediuOrcamento: 20,
  pediuAgendamento: 20,
  respondeuRapido: 8,
  objecao: -10,
  origemAnuncio: 5,
  trocasPorMensagem: 2,
  trocasMaximo: 10,
  intencoes: {
    compra: 15,
    orcamento: 5,
    agendamento: 5,
    duvida: 2,
    saudacao: 0,
    suporte: -5,
    reclamacao: -10,
    cancelamento: -20,
    falar_com_pessoa: 0,
    agradecimento: 0,
    outro: 0,
  },
  semResposta: [
    { aPartirDeDias: 0, pontos: 5 },
    { aPartirDeDias: 2, pontos: 0 },
    { aPartirDeDias: 3, pontos: -10 },
    { aPartirDeDias: 5, pontos: -20 },
    { aPartirDeDias: 10, pontos: -30 },
  ],
};

const PADRAO_GENERICO = { ativo: true, pesos: PESOS_GENERICOS, faixas: FAIXAS_PADRAO };

const PADRAO_CLINICA = {
  ...PADRAO_GENERICO,
  pesos: { ...PESOS_GENERICOS, pediuAgendamento: 25, pediuOrcamento: 10, perguntouPreco: 8 },
};

const PADRAO_TATUAGEM = {
  ...PADRAO_GENERICO,
  pesos: { ...PESOS_GENERICOS, pediuOrcamento: 25, pediuAgendamento: 20, campos: 20 },
};

export const PADROES_DA_PONTUACAO = Object.freeze({
  PADRAO_GENERICO,
  PADRAO_CLINICA,
  PADRAO_TATUAGEM,
});
