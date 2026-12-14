/**
 * @file Constantes da página de status (M4 da sprint de negócio): componentes, estados,
 * limiares decididos pelo dono e os tempos do job.
 */

const MS_POR_SEGUNDO = 1000;
const SEGUNDOS_POR_MINUTO = 60;
const MS_POR_MINUTO = SEGUNDOS_POR_MINUTO * MS_POR_SEGUNDO;
const MS_POR_DIA = 24 * 60 * MS_POR_MINUTO;

/** Do melhor para o pior: a ordem é a gravidade (`gravidade`, `calculo.js`). */
export const ESTADO_COMPONENTE = Object.freeze({
  OPERACIONAL: 'operacional',
  MANUTENCAO: 'manutencao',
  DEGRADADO: 'degradado',
  PARCIAL: 'parcial',
  FORA: 'fora',
});

export const GRAVIDADE = Object.freeze([
  ESTADO_COMPONENTE.OPERACIONAL,
  ESTADO_COMPONENTE.MANUTENCAO,
  ESTADO_COMPONENTE.DEGRADADO,
  ESTADO_COMPONENTE.PARCIAL,
  ESTADO_COMPONENTE.FORA,
]);

/** `disponibilidade`: responde ou não, e quanto demora. `taxa_de_erro`: chamadas a terceiros. */
export const TIPO_CHECAGEM = Object.freeze({
  DISPONIBILIDADE: 'disponibilidade',
  TAXA_DE_ERRO: 'taxa_de_erro',
});

/** Componentes públicos, na ordem da página. */
export const COMPONENTES = Object.freeze([
  { chave: 'api', nome: 'Plataforma e API', tipo: TIPO_CHECAGEM.DISPONIBILIDADE },
  { chave: 'banco', nome: 'Banco de dados', tipo: TIPO_CHECAGEM.DISPONIBILIDADE },
  { chave: 'fila', nome: 'Filas e tarefas em segundo plano', tipo: TIPO_CHECAGEM.DISPONIBILIDADE },
  { chave: 'whatsapp', nome: 'WhatsApp (Meta)', tipo: TIPO_CHECAGEM.TAXA_DE_ERRO },
  { chave: 'ia', nome: 'Assistente de IA', tipo: TIPO_CHECAGEM.TAXA_DE_ERRO },
]);

/**
 * Decisões do dono (11/12). `AMOSTRA_MINIMA` é padrão técnico: com menos
 * chamadas na janela, uma falha isolada não vira "fora".
 */
export const LIMIARES = Object.freeze({
  FALHAS_SEGUIDAS_PARA_FORA: 3,
  LATENCIA_LENTA_MS: 2000,
  TAXA_DEGRADADO: 0.05,
  TAXA_PARCIAL: 0.25,
  TAXA_FORA: 0.9,
  JANELA_TAXA_MINUTOS: 15,
  AMOSTRA_MINIMA: 10,
});

export const ESTADO_INCIDENTE = Object.freeze({
  INVESTIGANDO: 'investigando',
  IDENTIFICADO: 'identificado',
  MONITORANDO: 'monitorando',
  RESOLVIDO: 'resolvido',
});

export const ESTADO_MANUTENCAO = Object.freeze({
  AGENDADA: 'agendada',
  EM_ANDAMENTO: 'em_andamento',
  CONCLUIDA: 'concluida',
});

export const TIPO_INCIDENTE = Object.freeze({ INCIDENTE: 'incidente', MANUTENCAO: 'manutencao' });

/** Avisos por e-mail aos inscritos (M6). Os caminhos são páginas do front. */
export const AVISOS_STATUS = Object.freeze({
  FUSO: 'America/Sao_Paulo',
  PREFIXO_ASSUNTO: '[Status Matiz]',
  ASSUNTO_MAX: 200,
  CAMINHO_INCIDENTE: '/status/incidentes',
  CAMINHO_CONFIRMAR: '/status/confirmar',
  CAMINHO_DESCADASTRO: '/status/descadastro',
  MANUTENCOES_POR_RODADA: 20,
  // O link de confirmação vale 7 dias; depois, é só inscrever de novo.
  CONFIRMACAO_VALIDADE_MS: 7 * 86_400_000,
});

/**
 * Anti-abuso da inscrição (padrão técnico, M6): cada pedido pode mandar um
 * e-mail de confirmação para um endereço de terceiro.
 */
export const LIMITES_INSCRICAO = Object.freeze({
  POR_IP_POR_HORA: 5,
  // Teto global: acima disso, a inscrição é gravada, mas a confirmação não sai
  // (quem pediu pode pedir de novo depois).
  CONFIRMACOES_POR_HORA: 200,
});

/** Prefixo do `detalhe` de uma checagem que falhou (conta para "falhas seguidas"). */
export const DETALHE_FALHA = 'falha';

export const TEMPOS_STATUS = Object.freeze({
  INTERVALO_CHECAGEM_MS: MS_POR_MINUTO,
  // Purga do log de acessos e das checagens antigas.
  INTERVALO_PURGA_MS: 60 * MS_POR_MINUTO,
  MS_POR_MINUTO,
  MS_POR_HORA: 60 * MS_POR_MINUTO,
  MS_POR_DIA,
  // Batimento da API: escrito a cada 15 s; sem batimento há 90 s, a API está fora.
  BATIMENTO_INTERVALO_MS: 15 * MS_POR_SEGUNDO,
  BATIMENTO_VALIDADE_MS: 90 * MS_POR_SEGUNDO,
  BATIMENTO_TTL_SEGUNDOS: 120,
  HISTORICO_DIAS: 90,
  // Checagens guardadas além do histórico público, para conferência.
  RETENCAO_CHECAGENS_DIAS: 100,
  CACHE_PUBLICO_SEGUNDOS: 30,
  // Padrão técnico: checagem que não responde nisso conta como falha (uma
  // conexão pendurada não trava as rodadas seguintes).
  CHECAGEM_TIMEOUT_MS: 10 * MS_POR_SEGUNDO,
  // Padrão técnico: sem checagem gravada há mais que isso, a página avisa que
  // a medição está atrasada (o monitor pode estar parado).
  MEDICAO_ATRASADA_MS: 3 * MS_POR_MINUTO,
  // Contador por minuto: vive a janela inteira mais uma folga.
  CONTADOR_TTL_MS: 20 * MS_POR_MINUTO,
});

export const LIMITES_TEXTO_STATUS = Object.freeze({
  TITULO_MAX: 200,
  MENSAGEM_MAX: 2000,
  EMAIL_MAX: 255,
  INCIDENTES_NO_HISTORICO: 50,
  FEED_ITENS: 30,
});
