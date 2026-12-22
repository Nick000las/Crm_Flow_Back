/**
 * @file Constantes da qualidade do número do WhatsApp (S3-D04, PRO-14): o webhook
 * `phone_number_quality_update`, a leitura `quality_rating` da Graph, os níveis de pausa dos envios
 * automáticos, a regra da taxa de erro e o aviso no sino. Espelham os CHECKs da migration 0213.
 */

/** `changes[].field` do webhook da Meta (assinado em cada WABA no app da Meta). */
export const CAMPO_DA_QUALIDADE_DO_NUMERO = 'phone_number_quality_update';

/** Nome do job na fila de entrada (o mesmo worker do webhook). */
export const JOB_DA_QUALIDADE_DO_NUMERO = 'whatsapp-qualidade-do-numero';

/** `qualidade_do_numero.qualidade`: o `quality_rating` da Graph (`NA` vira `UNKNOWN`). */
export const QUALIDADES = Object.freeze({
  VERDE: 'GREEN',
  AMARELO: 'YELLOW',
  VERMELHO: 'RED',
  DESCONHECIDA: 'UNKNOWN',
});

/** `qualidade_do_numero.qualidade_origem`. */
export const ORIGENS_DA_QUALIDADE = Object.freeze({ GRAPH: 'graph', WEBHOOK: 'webhook' });

/**
 * `event` do formato antigo do webhook (ainda no exemplo de Embedded Signup da Meta; a referência
 * atual só lista `ONBOARDING` e `THROUGHPUT_UPGRADE`). Usado só quando a Graph não responde:
 * `FLAGGED` é queda (vermelho). `UNFLAGGED` não libera sozinho: só a Graph confirma o verde.
 */
export const QUALIDADE_DO_EVENTO_ANTIGO = Object.freeze({ FLAGGED: QUALIDADES.VERMELHO });

/** `qualidade_do_numero.nivel` e `liberado_ate`, em ordem crescente. */
export const NIVEIS_DE_PAUSA = Object.freeze({
  NENHUMA: 'nenhuma',
  PARCIAL: 'parcial',
  TOTAL: 'total',
});

export const ORDEM_DOS_NIVEIS = Object.freeze([
  NIVEIS_DE_PAUSA.NENHUMA,
  NIVEIS_DE_PAUSA.PARCIAL,
  NIVEIS_DE_PAUSA.TOTAL,
]);

/**
 * O que cada envio automático é para a pausa:
 *
 * - `automacao`: o que o módulo `automacoes` manda (régua, reativação, follow-up, marketing).
 *   Para na pausa parcial (amarelo ou erros altos) e na total.
 * - `lembrete`: lembrete, confirmação e anamnese da agenda e o aviso da lista de espera
 *   (utilidade). Só para na pausa total (vermelho), e só fora da janela de 24 h (template).
 *
 * Envio manual, respostas do bot e mensagens dentro da janela não passam por aqui.
 */
export const TIPOS_DE_ENVIO_AUTOMATICO = Object.freeze({
  AUTOMACAO: 'automacao',
  LEMBRETE: 'lembrete',
});

/** Motivo gravado pelo envio que não saiu por causa da pausa (automação, lembrete, aviso). */
export const MOTIVO_NUMERO_PAUSADO = 'numero_pausado';

/**
 * Taxa de erro e bloqueio das saídas do número nas últimas 24 h (todas as saídas do canal):
 *
 * - `BLOQUEIOS_MAX` falhas de `limite_da_meta` (131048, spam) ou `conta_restrita`; ou
 * - pelo menos `MINIMO_DE_ENVIOS` saídas e `PROPORCAO_MAX` delas recusadas pela Meta
 *   (`limite_da_meta`, `conta_restrita`, `marketing_recusado` 131049/131050,
 *   `destinatario_invalido`).
 *
 * Erro nosso (formato, mídia, template, rede) não conta.
 */
export const TAXA_DE_ERRO = Object.freeze({
  JANELA_MS: 24 * 60 * 60 * 1_000,
  BLOQUEIOS_MAX: 3,
  MINIMO_DE_ENVIOS: 20,
  PROPORCAO_MAX: 0.2,
  CODIGOS_DE_BLOQUEIO: Object.freeze(['limite_da_meta', 'conta_restrita']),
  CODIGOS_DE_RECUSA: Object.freeze([
    'limite_da_meta',
    'conta_restrita',
    'marketing_recusado',
    'destinatario_invalido',
  ]),
});

/** Consulta à Graph: a qualidade não vem no webhook, só no `GET /{phone_number_id}`. */
export const LEITURA_NA_GRAPH = Object.freeze({
  CAMPOS: 'quality_rating',
  /** Repetidas dentro deste intervalo (webhook repetido, botão) não chamam a Meta. */
  INTERVALO_MINIMO_MS: 60_000,
});

/** Varredura do worker: relê a qualidade e a taxa de erro de todos os números ativos. */
export const VARREDURA_DA_QUALIDADE = Object.freeze({
  INTERVALO_MS: 6 * 60 * 60 * 1_000,
});

/** Aviso no sino do DONO quando a pausa efetiva muda. `dados.rota` leva à tela de canais. */
export const NOTIFICACAO_DA_QUALIDADE = Object.freeze({
  TIPO: 'qualidade_do_numero',
  ROTA: '/atendimento/canais',
  TITULOS: Object.freeze({
    [NIVEIS_DE_PAUSA.TOTAL]: 'Número com qualidade baixa: envios automáticos pausados',
    [NIVEIS_DE_PAUSA.PARCIAL]: 'Número em atenção: automações pausadas',
    [NIVEIS_DE_PAUSA.NENHUMA]: 'Envios automáticos retomados',
  }),
  CORPOS: Object.freeze({
    [NIVEIS_DE_PAUSA.TOTAL]:
      'A Meta marcou a qualidade do canal {canal} como baixa. Automações, réguas e lembretes fora da janela de 24 h estão pausados. Envio manual e respostas seguem.',
    [NIVEIS_DE_PAUSA.PARCIAL]:
      'O canal {canal} está em atenção (qualidade média ou muitas recusas de envio). Automações, réguas e reativações estão pausadas; lembretes de agendamento seguem.',
    [NIVEIS_DE_PAUSA.NENHUMA]: 'O canal {canal} voltou ao normal. Os envios automáticos voltaram.',
  }),
});
