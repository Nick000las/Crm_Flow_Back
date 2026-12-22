/**
 * @file Constantes dos lembretes da agenda (S2-B06 e S2-B07, C14 v1.3): confirmação, lembrete com
 * botões e anamnese antes da consulta. Migration 0171.
 */

/** `lembretes_enviados.tipo`. */
export const TIPOS_DE_LEMBRETE = Object.freeze({
  CONFIRMACAO: 'confirmacao',
  LEMBRETE: 'lembrete',
  /** O de 2 h quando o dono liga as duas antecedências (S3-A04). Usa o template do lembrete. */
  LEMBRETE_2H: 'lembrete_2h',
  ANAMNESE: 'anamnese',
});

/** `lembretes_enviados.estado`. */
export const ESTADOS_DO_LEMBRETE = Object.freeze({
  TENTANDO: 'tentando',
  ENVIADO: 'enviado',
  NAO_ENVIADO: 'nao_enviado',
  FALHOU: 'falhou',
  CANCELADO: 'cancelado',
});

/** `lembretes_enviados.motivo`: lista fechada (a tela traduz cada um). */
export const MOTIVOS_DO_LEMBRETE = Object.freeze({
  DESLIGADO: 'desligado',
  JANELA_FECHADA: 'janela_fechada',
  OPT_OUT: 'opt_out',
  CONTATO_BLOQUEADO: 'contato_bloqueado',
  ANONIMIZADA: 'anonimizada',
  ARQUIVADA: 'arquivada',
  SEM_PESSOA: 'sem_pessoa',
  SEM_CONVERSA: 'sem_conversa',
  SEM_HORARIO_DE_ENVIO: 'sem_horario_de_envio',
  JA_PREENCHIDA: 'ja_preenchida',
  JA_ENVIADA: 'ja_enviada',
  RESERVA_CANCELADA: 'reserva_cancelada',
  RESERVA_REMARCADA: 'reserva_remarcada',
  RESERVA_JA_PASSOU: 'reserva_ja_passou',
  REJEITADO_PELO_CANAL: 'rejeitado_pelo_canal',
  ENVIO_FALHOU: 'envio_falhou',
  /** S3-D04: número em vermelho; o template fora da janela espera e tenta de novo. */
  NUMERO_PAUSADO: 'numero_pausado',
});

/** Motivos de `nao_enviado` que voltam a tentar até o horário da reserva. */
export const MOTIVOS_COM_NOVA_TENTATIVA = Object.freeze([
  MOTIVOS_DO_LEMBRETE.JANELA_FECHADA,
  MOTIVOS_DO_LEMBRETE.NUMERO_PAUSADO,
]);

/** `lembretes_enviados.forma`. */
export const FORMAS_DO_ENVIO = Object.freeze({
  TEXTO: 'texto',
  BOTOES: 'botoes',
  TEMPLATE: 'template',
});

/** `lembretes_enviados.resposta`. */
export const RESPOSTAS_DO_LEMBRETE = Object.freeze({
  CONFIRMOU: 'confirmou',
  QUER_REMARCAR: 'quer_remarcar',
});

/** `lembretes_config.lembrete_antecedencia`: o dono escolhe. */
export const ANTECEDENCIAS_DO_LEMBRETE = Object.freeze({
  UM_DIA: '24h',
  DUAS_HORAS: '2h',
  /** As duas: o de 24 h e, depois, o de 2 h. */
  AS_DUAS: '24h_2h',
  DESLIGADO: 'desligado',
});

/** Padrão quando o tenant nunca configurou. */
export const ANTECEDENCIA_PADRAO = ANTECEDENCIAS_DO_LEMBRETE.UM_DIA;

/** Horas de cada opção do lembrete (`desligado` não tem). */
export const HORAS_DA_ANTECEDENCIA = Object.freeze({
  [ANTECEDENCIAS_DO_LEMBRETE.UM_DIA]: 24,
  [ANTECEDENCIAS_DO_LEMBRETE.DUAS_HORAS]: 2,
  /** Nas duas, esta é a do primeiro lembrete; o segundo é o LEMBRETE_2H. */
  [ANTECEDENCIAS_DO_LEMBRETE.AS_DUAS]: 24,
});

/** Os dois botões do lembrete (o texto é o do botão, o `acao` vai no id). */
export const BOTOES_DO_LEMBRETE = Object.freeze({
  CONFIRMAR: Object.freeze({ acao: 'confirmar', titulo: 'Confirmo', indice: 0 }),
  REMARCAR: Object.freeze({ acao: 'remarcar', titulo: 'Quero remarcar', indice: 1 }),
});

/** Prefixo do id do botão (`lemb:<lembreteId>:<acao>`). Cabe nos 256 do botão e nos 128 do payload. */
export const PREFIXO_DO_BOTAO = 'lemb:';

/** Resposta ao cliente que confirmou (texto curto, sem dado pessoal). */
export const TEXTO_DA_PRESENCA_CONFIRMADA = 'Presença confirmada. Obrigado! Até lá.';

/** Variáveis tipadas que um template aceita (a posição é a da lista do dono). */
export const VARIAVEIS_DO_TEMPLATE = Object.freeze({
  NOME: 'nome',
  DATA: 'data',
  HORA: 'hora',
  SERVICO: 'servico',
  PROFISSIONAL: 'profissional',
  LINK: 'link',
});

const COMUNS = [
  VARIAVEIS_DO_TEMPLATE.NOME,
  VARIAVEIS_DO_TEMPLATE.DATA,
  VARIAVEIS_DO_TEMPLATE.HORA,
  VARIAVEIS_DO_TEMPLATE.SERVICO,
  VARIAVEIS_DO_TEMPLATE.PROFISSIONAL,
];

/** Variáveis aceitas em cada tipo de template (o link só na anamnese). */
export const VARIAVEIS_POR_TIPO = Object.freeze({
  [TIPOS_DE_LEMBRETE.CONFIRMACAO]: Object.freeze([...COMUNS]),
  [TIPOS_DE_LEMBRETE.LEMBRETE]: Object.freeze([...COMUNS]),
  [TIPOS_DE_LEMBRETE.ANAMNESE]: Object.freeze([...COMUNS, VARIAVEIS_DO_TEMPLATE.LINK]),
});

/** Limites e tempos do envio. */
export const LIMITES_DOS_LEMBRETES = Object.freeze({
  /** Tentativas de envio por lembrete antes de `falhou`. */
  TENTATIVAS: 5,
  /** Espera da 1ª nova tentativa; dobra a cada falha (2 min, 4, 8...). */
  ESPERA_BASE_MS: 120_000,
  /** Quanto a rodada segura a linha que pegou (outra instância não a pega enquanto isso). */
  POSSE_MS: 300_000,
  /** De quanto em quanto tempo a janela fechada é conferida de novo (15 min). */
  ESPERA_DA_JANELA_FECHADA_MS: 900_000,
  /** Intervalo do job no worker da agenda. */
  INTERVALO_DO_JOB_MS: 60_000,
  /** O lembrete não sai a menos de 30 min da reserva. */
  MARGEM_ANTES_DA_RESERVA_MIN: 30,
  /** Passo da busca do primeiro minuto dentro do horário de envio. */
  PASSO_DA_BUSCA_MIN: 5,
  /** Quanto a busca recua quando o horário ideal cai fora do expediente. */
  RECUO_MAXIMO_H: 48,
  /** A rodada olha reservas das próximas 24 h (mais o recuo); anamnese e retomadas olham as suas. */
  HORAS_DA_JANELA_DA_ROTINA: 24,
  /** Reservas lidas por página e páginas por tenant e rodada. */
  PAGINA: 200,
  PAGINAS: 10,
  /** Linhas retomadas por tenant e rodada. */
  RETOMADAS: 100,
  /** Horas do segundo lembrete (S3-A04). */
  HORAS_DO_SEGUNDO_LEMBRETE: 2,
  /** Com as duas ligadas, o segundo não sai a menos disto do primeiro. */
  INTERVALO_MINIMO_ENTRE_LEMBRETES_H: 2,
  /** Na confirmação, a anamnese enviada há menos disto não sai de novo (várias reservas seguidas). */
  HORAS_SEM_REPETIR_A_ANAMNESE: 24,
  /** Antecedência da anamnese: de 1 h a 30 dias. */
  HORAS_MINIMAS_DA_ANAMNESE: 1,
  HORAS_MAXIMAS_DA_ANAMNESE: 720,
  /** Quanto tempo o pedido de remarcar fica no contexto do bot (48 h). */
  VALIDADE_DO_PEDIDO_DE_REMARCAR_MS: 172_800_000,
  /** Reservas por consulta de estado (tela). */
  RESERVAS_POR_CONSULTA: 50,
  /** Serviços com anamnese por tenant. */
  SERVICOS_COM_ANAMNESE: 200,
  /** Variáveis por template (a Meta aceita bem mais; aqui o corpo é curto). */
  VARIAVEIS_POR_TEMPLATE: 8,
});

/** Horário de envio quando o tenant não cadastrou o horário de atendimento (nunca de madrugada). */
export const HORARIO_PADRAO_DE_ENVIO = Object.freeze({ inicio: '08:00', fim: '20:00' });

/** Consumidor do C1 (fonte `crm`): avisa o profissional quando o cliente preenche a anamnese. */
export const CONSUMIDOR_DA_ANAMNESE_RESPONDIDA = Object.freeze({
  NOME: 'atendimento_anamnese_respondida',
  FONTE: 'crm',
  TIPOS: Object.freeze(['form.submitted']),
});

/** Aviso do sino (S3-A06). Sem nome, resposta nem dado de saúde. */
export const TIPO_DE_NOTIFICACAO_DA_ANAMNESE = 'anamnese_preenchida';

/** Consumidor do C1 (fonte `agenda`): a confirmação e o cancelamento por evento. */
export const CONSUMIDOR_DOS_LEMBRETES = Object.freeze({
  NOME: 'atendimento_lembretes',
  FONTE: 'agenda',
  TIPOS: Object.freeze([
    'agenda.reserva_confirmada',
    'agenda.reserva_remarcada',
    'agenda.reserva_cancelada',
  ]),
  INTERVALO_MS: 5000,
});

/** Estados da anamnese que a ficha e a reserva mostram. */
export const SITUACOES_DA_ANAMNESE = Object.freeze({
  PENDENTE: 'pendente',
  ENVIADA: 'enviada',
  PREENCHIDA: 'preenchida',
});

/**
 * O módulo e a flag da agenda, como texto (um módulo não importa constantes de outro; o registro
 * entrega a API pelo nome).
 */
export const DEPENDENCIAS_DA_AGENDA = Object.freeze({ MODULO: 'agenda', FEATURE: 'agenda.base' });

export const PREFIXO_DO_LOG = '[atendimento:lembretes]';
