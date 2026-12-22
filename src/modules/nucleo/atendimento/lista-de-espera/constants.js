/**
 * @file Constantes dos avisos da lista de espera (S3-B02, AG-05; migration 0209): estados e motivos
 * da vaga e do aviso, a configuração padrão do dono, os limites, o consumidor do C1 e o template de
 * utilidade sugerido para a Meta.
 */

/** `lista_de_espera_vagas.estado`. */
export const ESTADOS_DA_VAGA = Object.freeze({ ABERTA: 'aberta', ENCERRADA: 'encerrada' });

/** `lista_de_espera_vagas.motivo` (só na encerrada). */
export const MOTIVOS_DA_VAGA = Object.freeze({
  /** O horário foi ocupado (por quem foi avisado ou por outra pessoa). */
  PREENCHIDA: 'preenchida',
  /** Ninguém compatível (ou todos já foram avisados desta vaga). */
  SEM_INTERESSADOS: 'sem_interessados',
  /** O horário já começou ou está em cima da hora. */
  PASSOU: 'passou',
  /** Avisos desligados pelo dono ou módulo sem contrato. */
  DESLIGADO: 'desligado',
});

/** `lista_de_espera_avisos.estado`. */
export const ESTADOS_DO_AVISO = Object.freeze({
  TENTANDO: 'tentando',
  ENVIADO: 'enviado',
  NAO_ENVIADO: 'nao_enviado',
  FALHOU: 'falhou',
});

/** `lista_de_espera_avisos.motivo`: lista fechada (os do CRM vêm como estão). */
export const MOTIVOS_DO_AVISO = Object.freeze({
  JANELA_FECHADA: 'janela_fechada',
  OPT_OUT: 'opt_out',
  CONTATO_BLOQUEADO: 'contato_bloqueado',
  ANONIMIZADA: 'anonimizada',
  ARQUIVADA: 'arquivada',
  SEM_PESSOA: 'sem_pessoa',
  SEM_CONVERSA: 'sem_conversa',
  REJEITADO_PELO_CANAL: 'rejeitado_pelo_canal',
  ENVIO_FALHOU: 'envio_falhou',
  /** S3-D04: número em vermelho; o template fora da janela não sai (a vez passa adiante). */
  NUMERO_PAUSADO: 'numero_pausado',
});

/** `lista_de_espera_avisos.forma`. */
export const FORMAS_DO_AVISO = Object.freeze({ TEXTO: 'texto', TEMPLATE: 'template' });

/** Variáveis tipadas que o template aceita (a posição é a da lista do dono). */
export const VARIAVEIS_DO_AVISO = Object.freeze([
  'nome',
  'data',
  'hora',
  'servico',
  'profissional',
]);

export const LIMITES_DA_LISTA_DE_ESPERA = Object.freeze({
  /** Interessados avisados por vez. */
  LOTE_MINIMO: 1,
  LOTE_MAXIMO: 5,
  /** Quanto tempo cada lote tem para responder antes do próximo ser avisado (minutos). */
  JANELA_MINIMA_MIN: 15,
  JANELA_MAXIMA_MIN: 1440,
  /** Validade da entrada (dias). */
  VALIDADE_MINIMA_DIAS: 1,
  VALIDADE_MAXIMA_DIAS: 90,
  /** Quanto a rodada segura a vaga (outra instância não a pega enquanto isso). */
  POSSE_MS: 300_000,
  /** Fora do horário de atendimento ou falha passageira: tenta de novo depois disto. */
  ESPERA_MS: 900_000,
  /** Vaga que começa em menos disto não é mais oferecida. */
  MARGEM_ANTES_DA_VAGA_MIN: 30,
  /** Interessados lidos por vaga (o lote é menor). */
  INTERESSADOS_LIDOS: 50,
  /** Vagas processadas por tenant e rodada. */
  VAGAS_POR_RODADA: 50,
  /** Intervalo do job no worker da agenda. */
  INTERVALO_DO_JOB_MS: 60_000,
  /** Variáveis no template. */
  VARIAVEIS_POR_TEMPLATE: 8,
});

/** Sem linha de configuração: avisos ligados, um interessado por vez, 1 h para responder. */
export const CONFIGURACAO_PADRAO = Object.freeze({
  avisosAtivos: true,
  lote: 1,
  janelaRespostaMinutos: 60,
  validadeDias: 30,
  template: null,
});

/** Consumidor do C1 (fonte `agenda`): horário liberado e reserva confirmada. */
export const CONSUMIDOR_DA_LISTA_DE_ESPERA = Object.freeze({
  NOME: 'atendimento_lista_de_espera',
  FONTE: 'agenda',
  TIPOS: Object.freeze([
    'agenda.reserva_cancelada',
    'agenda.reserva_remarcada',
    'agenda.reserva_confirmada',
  ]),
  INTERVALO_MS: 5000,
});

/**
 * O texto do template de utilidade que sugerimos ao dono para aprovar na Meta. É só sugestão: o
 * dono cadastra e a Meta aprova (pendência humana). Categoria sempre UTILIDADE.
 */
export const TEMPLATE_SUGERIDO_DA_LISTA_DE_ESPERA = Object.freeze({
  nome: 'vaga_na_lista_de_espera',
  idioma: 'pt_BR',
  categoria: 'utility',
  corpo:
    'Olá, {{1}}! Abriu um horário de {{2}} em {{3}} às {{4}}, como você pediu na nossa lista ' +
    'de espera. Se quiser, responda esta mensagem para agendar. O horário só fica reservado ' +
    'depois da nossa confirmação.',
  variaveis: Object.freeze(['nome', 'servico', 'data', 'hora']),
  botoes: Object.freeze([]),
  exemplo: Object.freeze(['Maria', 'Consulta', 'qua, 04/03/2026', '14:00']),
});

/** O módulo e a flag da agenda, como texto (um módulo não importa constantes de outro). */
export const DEPENDENCIAS_DA_AGENDA = Object.freeze({ MODULO: 'agenda', FEATURE: 'agenda.base' });

export const PREFIXO_DO_LOG = '[atendimento:lista-de-espera]';
