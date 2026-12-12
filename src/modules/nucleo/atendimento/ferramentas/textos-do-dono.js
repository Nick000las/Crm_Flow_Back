/**
 * @file Textos das ações do bot para a tela do dono (S2-A08, Atendimento → Configurações →
 * Autonomia): nome curto e explicação em linguagem simples, e os casos que sempre pedem
 * aprovação. A `descricao` da definição é para o modelo; esta é para a pessoa. Ferramenta nova
 * sem texto aqui aparece com o nome técnico e a descrição do modelo (funciona, mas fica feio).
 */

/**
 * @typedef {{ titulo: string, explicacao: string, casosQuePedemAprovacao?: string }} TextoDoDono
 */

/** @type {Readonly<Record<string, TextoDoDono>>} */
export const TEXTOS_PARA_O_DONO = Object.freeze({
  etiquetar: {
    titulo: 'Pôr etiqueta na conversa',
    explicacao:
      'Marca a conversa com uma das etiquetas que você já criou (ex.: "Orçamento", "Urgente"). O bot nunca cria etiqueta nova.',
  },
  mover_etapa: {
    titulo: 'Mover o negócio de etapa',
    explicacao:
      'Leva o negócio do cliente para outra etapa do funil quando a conversa avança (ex.: de "Contato" para "Proposta").',
    casosQuePedemAprovacao:
      'Marcar Ganho ou Perdido, ou levar para uma etapa que para o bot, sempre pede sua aprovação, mesmo em "Faz sozinho".',
  },
  criar_tarefa: {
    titulo: 'Criar tarefa para a equipe',
    explicacao:
      'Anota uma tarefa na ficha do cliente para alguém da equipe fazer depois (ex.: "Ligar amanhã às 10h").',
  },
  atribuir_responsavel: {
    titulo: 'Escolher o responsável',
    explicacao: 'Define quem da equipe cuida deste cliente.',
  },
  abrir_card_servico: {
    titulo: 'Abrir card de serviço',
    explicacao:
      'Cria um card no funil de serviço para acompanhar o atendimento (ex.: uma visita ou um conserto). Não duplica se já existir.',
  },
});

/** Por que a ação nunca chega a "Faz sozinho". */
export const LIMITES_DO_TETO = Object.freeze({
  /** A definição limita a `sombra` (mexe em algo sensível). */
  SEMPRE_PEDE_APROVACAO: 'sempre_pede_aprovacao',
  /** Não dá para desfazer (`reversivel: false`). */
  IRREVERSIVEL: 'irreversivel',
});

/** Por que a ação não pode ser liberada agora. */
export const BLOQUEIOS_DA_ACAO = Object.freeze({
  SEM_TETO_DE_DESCONTO: 'sem_teto_de_desconto',
});

/**
 * Os textos da ação: o do mapa, ou o nome e a descrição técnica.
 *
 * @param {{ nome: string, descricao: string }} ferramenta
 * @returns {{ titulo: string, explicacao: string, casosQuePedemAprovacao: string | null }}
 */
export function textosDaAcao(ferramenta) {
  const texto = TEXTOS_PARA_O_DONO[ferramenta.nome];

  return {
    titulo: texto?.titulo ?? ferramenta.nome,
    explicacao: texto?.explicacao ?? ferramenta.descricao,
    casosQuePedemAprovacao: texto?.casosQuePedemAprovacao ?? null,
  };
}
