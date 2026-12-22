/**
 * @file Constantes do fluxo visual da rotina (S3-E01, S3-E02, CFG-08): a versão do esquema, os
 * tipos de nó e as saídas fixas, os limites do grafo, os códigos do validador e os números da
 * conversão do texto em fluxo (chamada à IA e taxas).
 */
import { LIMITES_DAS_ROTINAS } from '../constants.js';
import { LIMITES_DAS_INTERATIVAS } from '../interativas.js';

/** `grafo.esquema`: sobe só com mudança incompatível no formato. */
export const ESQUEMA_DO_GRAFO = 1;

/** `nos[].tipo`. */
export const TIPOS_DE_NO = Object.freeze({
  GATILHO: 'trigger',
  PERGUNTA: 'question',
  CONDICAO: 'condition',
  ACAO_DO_CRM: 'crm_action',
  ACAO_DA_AGENDA: 'schedule_action',
  BLOCO_DE_IA: 'ai_handoff_block',
  TRANSBORDO: 'human_handoff',
});

/** Saídas de nome fixo. As demais são o id da opção (pergunta) ou do ramo (condição). */
export const SAIDAS = Object.freeze({ PADRAO: 'padrao', SENAO: 'senao' });

/** `question.dados.resposta.tipo`: `botoes` e `lista` são os mesmos das interativas. */
export const TIPOS_DE_RESPOSTA = Object.freeze({
  LIVRE: 'livre',
  BOTOES: 'botoes',
  LISTA: 'lista',
});

/** Id de nó, aresta, opção e ramo. */
export const ID_NO_GRAFO = /^[a-z][a-z0-9_-]{0,39}$/u;

export const LIMITES_DO_FLUXO = Object.freeze({
  NOS: 40,
  ARESTAS: 80,
  RAMOS: 5,
  /** Texto da pergunta: o corpo da mensagem com opções da Meta. */
  TEXTO_DA_PERGUNTA: LIMITES_DAS_INTERATIVAS.CORPO,
  TEXTO_DA_CONDICAO: 500,
  QUANDO_DO_RAMO: 300,
  INSTRUCAO: 1_000,
  /** O bloco de IA guarda até a rotina inteira (texto sem passos numerados). */
  OBJETIVO: LIMITES_DAS_ROTINAS.PASSOS,
  CHAVE_DO_CAMPO: 120,
  CHAVE_DA_ETAPA: 120,
  POSICAO: 100_000,
});

/** Distância entre os nós quando o servidor os posiciona (px do canvas). */
export const ESPACO_ENTRE_NOS = Object.freeze({ HORIZONTAL: 320, VERTICAL: 180 });

/** Erros: o fluxo não pode ser usado. */
export const ERROS_DO_FLUXO = Object.freeze({
  FORMATO_INVALIDO: 'formato_invalido',
  GATILHO_UNICO: 'gatilho_unico',
  NO_REPETIDO: 'no_repetido',
  ARESTA_REPETIDA: 'aresta_repetida',
  ARESTA_SEM_NO: 'aresta_sem_no',
  ARESTA_PARA_O_GATILHO: 'aresta_para_o_gatilho',
  SAIDA_INEXISTENTE: 'saida_inexistente',
  SAIDA_REPETIDA: 'saida_repetida',
  FERRAMENTA_INDISPONIVEL: 'ferramenta_indisponivel',
  FERRAMENTA_DE_OUTRO_TIPO: 'ferramenta_de_outro_tipo',
  CAMPO_INEXISTENTE: 'campo_inexistente',
  FUNIL_INEXISTENTE: 'funil_inexistente',
  ETAPA_INEXISTENTE: 'etapa_inexistente',
  ETIQUETA_INEXISTENTE: 'etiqueta_inexistente',
  SERVICO_INEXISTENTE: 'servico_inexistente',
  FILA_INEXISTENTE: 'fila_inexistente',
});

/** Pendências: o fluxo pode ser guardado como rascunho, mas falta algo para publicar. */
export const PENDENCIAS_DO_FLUXO = Object.freeze({
  NO_SOLTO: 'no_solto',
  SAIDA_SEM_DESTINO: 'saida_sem_destino',
  TEXTO_VAZIO: 'texto_vazio',
  SEM_OPCOES: 'sem_opcoes',
  OPCOES_REPETIDAS: 'opcoes_repetidas',
  SEM_FERRAMENTA: 'sem_ferramenta',
  ETAPA_SEM_FUNIL: 'etapa_sem_funil',
  QUANDO_USAR_CURTO: 'quando_usar_curto',
  PASSOS_CURTOS: 'passos_curtos',
  PASSOS_LONGOS: 'passos_longos',
  INTERATIVAS_DEMAIS: 'interativas_demais',
  FERRAMENTAS_DEMAIS: 'ferramentas_demais',
});

/** Avisos: nada impede; o dono só precisa saber. */
export const AVISOS_DO_FLUXO = Object.freeze({
  FILA_SEM_EFEITO: 'fila_sem_efeito',
  AUTONOMIA_REDUZIDA: 'autonomia_reduzida',
  FERRAMENTA_NAO_LIBERADA: 'ferramenta_nao_liberada',
});

/** Avisos da conversão do texto em fluxo. */
export const AVISOS_DA_CONVERSAO = Object.freeze({
  /** O passo citava `I1`: virou a pergunta com opções e a frase da citação saiu. */
  FRASE_TROCADA: 'frase_trocada',
  INTERATIVA_NAO_CITADA: 'interativa_nao_citada',
  INTERATIVA_INEXISTENTE: 'interativa_inexistente',
  PASSOS_AGRUPADOS: 'passos_agrupados',
  REFERENCIA_A_PASSO: 'referencia_a_passo',
  FERRAMENTA_RETIRADA: 'ferramenta_retirada',
  FERRAMENTA_FORA_DA_ROTINA: 'ferramenta_fora_da_rotina',
  FERRAMENTA_SEM_PASSO: 'ferramenta_sem_passo',
});

/** `modo` da conversão. */
export const MODOS_DA_CONVERSAO = Object.freeze({ SIMPLES: 'simples', IA: 'ia' });

/** `origem` do fluxo devolvido. */
export const ORIGENS_DO_GRAFO = Object.freeze({ IA: 'ia', SIMPLES: 'simples' });

/** `motivo`: por que o pedido com IA voltou na conversão simples. */
export const MOTIVOS_DO_SIMPLES = Object.freeze({
  /** Módulo ou flag da IA desligados, sem teto ou teto do mês atingido. */
  SEM_IA: 'sem_ia',
  /** Provedor fora do ar, tempo esgotado ou IA sem configuração. */
  FALHA_DA_IA: 'falha_da_ia',
  /** A IA respondeu, mas não com um fluxo válido e completo. */
  RESPOSTA_INVALIDA: 'resposta_invalida',
});

export const CONVERSAO_COM_IA = Object.freeze({
  MAX_TOKENS: 4_000,
  /**
   * O padrão (`IA_PROVEDOR.TIMEOUT_MS`, 30 s) não basta para 4.000 tokens de saída: a ~70 tokens
   * por segundo a resposta cheia leva perto de 1 minuto.
   */
  TIMEOUT_MS: 75_000,
  /** `uso_ia.modulo`: separa na auditoria o gasto da conversão. */
  MODULO_DO_USO: 'atendimento.fluxo_rotina',
  PREFIXO_DA_TAXA: 'atendimento:fluxo-da-rotina:',
  /** Campos do CRM oferecidos ao modelo. */
  CAMPOS_NO_PEDIDO: 60,
});

/** Por usuário no minuto e por empresa no dia (o teto do mês é do C6). */
export const TAXAS_DA_CONVERSAO = Object.freeze([
  Object.freeze({ nome: 'minuto', porUsuario: true, maximo: 5, janelaMs: 60_000 }),
  Object.freeze({ nome: 'dia', porUsuario: false, maximo: 30, janelaMs: 86_400_000 }),
]);

export const PREFIXO_DO_LOG = '[atendimento:fluxo]';
