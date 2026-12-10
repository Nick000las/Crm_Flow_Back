/**
 * @file Padrões das configurações de funil do CRM por tenant (S2-A18): o limite de funis e os
 * modelos oferecidos ao criar um funil (S2-008). São só os valores de fábrica; o que vale para o
 * tenant é lido em `#core/configuracao-tenant`.
 */
import { SUGESTAO_DIAS_ESFRIAR, SUGESTAO_DIAS_ESFRIAR_ATENDIMENTO } from './inatividade.js';
import { CATEGORIAS_STATUS, PROBABILIDADE_PADRAO } from './listas.js';
import { PIPELINES } from './pipelines.js';

/** Ids estáveis das chaves de configuração do CRM. Nunca renomeie: é o que fica no banco. */
export const CHAVES_CONFIG_CRM = Object.freeze({
  LIMITE_FUNIS: 'crm.funis.limite',
  MODELOS_FUNIL: 'crm.funis.modelos',
});

/** Tipo por trás do modelo, na língua da configuração (`crm_pipeline.type` é `sales`/`service`). */
export const TIPOS_MODELO_FUNIL = Object.freeze({ VENDAS: 'vendas', ATENDIMENTO: 'atendimento' });

/** Limites de validação das duas chaves. O teto é trava de sanidade, não regra comercial. */
export const LIMITES_CONFIG_FUNIS = Object.freeze({
  LIMITE_MINIMO: 1,
  LIMITE_MAXIMO: 100,
  MAX_MODELOS: 20,
  MAX_ETAPAS: 20,
  MAX_NOME: 60,
  MAX_ID_MODELO: 40,
  MAX_EFEITO: 240,
});

const AZUL = '#3B82F6';
const ANIL = '#6366F1';
const VIOLETA = '#8B5CF6';
const AMBAR = '#F59E0B';
const VERDE = '#22C55E';
const VERMELHO = '#EF4444';

const GANHO = PROBABILIDADE_PADRAO.FIXA[CATEGORIAS_STATUS.GANHO];
const PERDIDO = PROBABILIDADE_PADRAO.FIXA[CATEGORIAS_STATUS.PERDIDO];
const SUGERIDA = PROBABILIDADE_PADRAO.SUGERIDA;

/**
 * @param {string} nome
 * @param {string} cor
 * @param {number} probabilidade
 * @param {number} diasParaEsfriar
 */
const aberta = (nome, cor, probabilidade, diasParaEsfriar) => ({
  nome,
  cor,
  categoria: CATEGORIAS_STATUS.ABERTO,
  probabilidade,
  diasParaEsfriar,
});

/** @param {string} nome */
const ganha = (nome) => ({
  nome,
  cor: VERDE,
  categoria: CATEGORIAS_STATUS.GANHO,
  probabilidade: GANHO,
  diasParaEsfriar: null,
});

/** @param {string} nome */
const perdida = (nome) => ({
  nome,
  cor: VERMELHO,
  categoria: CATEGORIAS_STATUS.PERDIDO,
  probabilidade: PERDIDO,
  diasParaEsfriar: null,
});

const EFEITO_DE_VENDA = 'Ganhar aqui conta como venda: a pessoa vira Cliente e entra na previsão.';

/**
 * Modelos de funil de fábrica (S2-008). Cada etapa traz a categoria (regras e
 * relatórios usam a categoria, não o nome) e os valores sugeridos; todo funil
 * de modelo tem ao menos uma etapa aberta, uma ganha e uma perdida, para o
 * funil funcionar do primeiro dia.
 */
export const MODELOS_FUNIL_PADRAO = Object.freeze([
  {
    id: 'vendas_simples',
    nome: 'Vendas simples',
    tipo: TIPOS_MODELO_FUNIL.VENDAS,
    efeito: EFEITO_DE_VENDA,
    etapas: [
      aberta('Novo', AZUL, SUGERIDA.novo, SUGESTAO_DIAS_ESFRIAR.novo),
      aberta('Em contato', ANIL, SUGERIDA.em_contato, SUGESTAO_DIAS_ESFRIAR.em_contato),
      aberta('Qualificado', VIOLETA, SUGERIDA.qualificado, SUGESTAO_DIAS_ESFRIAR.qualificado),
      aberta('Proposta', AMBAR, SUGERIDA.proposta, SUGESTAO_DIAS_ESFRIAR.proposta),
      aberta('Negociação', AMBAR, SUGERIDA.negociacao, SUGESTAO_DIAS_ESFRIAR.negociacao),
      ganha('Ganho'),
      perdida('Perdido'),
    ],
  },
  {
    id: 'clinica_agendamento',
    nome: 'Clínica com agendamento',
    tipo: TIPOS_MODELO_FUNIL.VENDAS,
    efeito:
      'Ganhar aqui conta como venda: quem fecha o tratamento vira Cliente e entra na previsão.',
    etapas: [
      aberta('Novo contato', AZUL, 10, 1),
      aberta('Qualificado', ANIL, 30, 3),
      aberta('Consulta agendada', VIOLETA, 50, 2),
      aberta('Compareceu', AMBAR, 70, 5),
      ganha('Fechou tratamento'),
      perdida('Perdido'),
    ],
  },
  {
    id: 'servico_orcamento',
    nome: 'Serviço com orçamento',
    tipo: TIPOS_MODELO_FUNIL.VENDAS,
    efeito: 'Ganhar aqui conta como venda: o orçamento fechado vira Cliente e entra na previsão.',
    etapas: [
      aberta('Novo', AZUL, 10, 1),
      aberta('Orçamento enviado', VIOLETA, 40, 5),
      aberta('Negociação', AMBAR, 70, 7),
      ganha('Fechado'),
      perdida('Perdido'),
    ],
  },
  {
    id: 'pos_venda',
    nome: 'Pós-venda',
    tipo: TIPOS_MODELO_FUNIL.ATENDIMENTO,
    efeito:
      'Não conta como venda nem entra na previsão: acompanha o que acontece depois da venda ganha.',
    etapas: [
      aberta(
        'Aguardando início',
        AZUL,
        PROBABILIDADE_PADRAO.ABERTO_SEM_SUGESTAO,
        SUGESTAO_DIAS_ESFRIAR_ATENDIMENTO.aguardando,
      ),
      aberta(
        'Em atendimento',
        AMBAR,
        PROBABILIDADE_PADRAO.ABERTO_SEM_SUGESTAO,
        SUGESTAO_DIAS_ESFRIAR_ATENDIMENTO.em_atendimento,
      ),
      ganha('Concluído'),
      perdida('Cancelado'),
    ],
  },
  {
    id: 'em_branco',
    nome: 'Em branco',
    tipo: TIPOS_MODELO_FUNIL.VENDAS,
    efeito:
      'Começa só com Novo, Ganho e Perdido para você criar as suas etapas. Ganhar aqui conta como venda.',
    etapas: [
      aberta('Novo', AZUL, SUGERIDA.novo, SUGESTAO_DIAS_ESFRIAR.novo),
      ganha('Ganho'),
      perdida('Perdido'),
    ],
  },
]);

/**
 * Padrão de cada chave por segmento do tenant. Só `generico` está preenchido
 * agora; `clinica` e `tatuagem` entram quando houver o modelo do segmento.
 */
export const PADROES_CONFIG_FUNIS = Object.freeze({
  [CHAVES_CONFIG_CRM.LIMITE_FUNIS]: Object.freeze({ generico: PIPELINES.LIMITE_POR_TENANT }),
  [CHAVES_CONFIG_CRM.MODELOS_FUNIL]: Object.freeze({ generico: MODELOS_FUNIL_PADRAO }),
});
