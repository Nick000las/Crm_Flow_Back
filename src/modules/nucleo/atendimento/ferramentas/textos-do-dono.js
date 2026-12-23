/**
 * @file Textos das ações do bot para a tela do dono (S2-A08, Atendimento → Configurações → O que
 * o bot pode fazer): nome curto e explicação em linguagem simples, e os casos que sempre pedem
 * aprovação. A `descricao` da definição é para o modelo; esta é para a pessoa. Ferramenta nova
 * sem texto aqui aparece com o nome técnico e a descrição do modelo (funciona, mas fica feio).
 */

/**
 * @typedef {{ titulo: string, explicacao: string, casosQuePedemAprovacao?: string }} TextoDoDono
 */

/** @type {Readonly<Record<string, TextoDoDono>>} */
export const TEXTOS_PARA_O_DONO = Object.freeze({
  transferir_para_equipe: {
    titulo: 'Passar a conversa para a equipe',
    explicacao:
      'Quando o cliente está pronto para fechar ou precisa de uma pessoa, passa a conversa para a equipe com um resumo.',
  },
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
  consultar_disponibilidade: {
    titulo: 'Consultar horários livres',
    explicacao:
      'Olha a agenda e encontra os próximos horários livres de um serviço ou profissional. Só consulta: não marca nada.',
  },
  agendar_horario: {
    titulo: 'Reservar horário',
    explicacao:
      'Segura na agenda o horário que o cliente escolheu por até 1 hora, à espera do "sim" dele. Se o horário não estiver livre, não reserva e sugere outros. Não muda a etapa do negócio.',
  },
  confirmar_agendamento: {
    titulo: 'Confirmar o agendamento',
    explicacao:
      'Quando o cliente responde "sim", confirma o horário que o bot reservou nesta mesma conversa. Nunca confirma horário de outra pessoa nem reserva vencida.',
  },
  remarcar_agendamento: {
    titulo: 'Remarcar agendamento',
    explicacao:
      'Muda para outro horário um agendamento do próprio cliente da conversa, com o mesmo profissional. Se o novo horário não estiver livre, sugere outros.',
    casosQuePedemAprovacao:
      'Sempre pede sua aprovação: o horário antigo fica livre na hora e outra pessoa pode pegá-lo.',
  },
  cancelar_agendamento: {
    titulo: 'Cancelar agendamento',
    explicacao:
      'Cancela um agendamento do próprio cliente da conversa, quando ele pede. Nunca de outra pessoa.',
    casosQuePedemAprovacao: 'Sempre pede sua aprovação: um agendamento cancelado não volta.',
  },
  entrar_na_lista_de_espera: {
    titulo: 'Pôr na lista de espera',
    explicacao:
      'Quando não há horário no dia ou no período que o cliente quer, coloca o cliente na lista de espera. Se um horário compatível for liberado (cancelamento ou remarcação), o cliente é avisado pela conversa, na ordem da lista. Nada é reservado sozinho: ele responde e o agendamento segue normal. Você vê e remove as entradas em Agenda > Lista de espera.',
  },
  enviar_arquivo: {
    titulo: 'Enviar arquivo da biblioteca',
    explicacao:
      'Manda ao cliente um dos arquivos que você marcou como enviáveis nas Configurações do atendimento > Arquivos (cardápio, tabela, catálogo, fotos). O bot só escolhe entre os arquivos ativos da lista e nunca envia outro.',
    casosQuePedemAprovacao:
      'Sempre pede sua aprovação: uma mensagem enviada ao cliente não se desfaz. Se o cliente não escreve há mais de 24 horas, o WhatsApp não deixa enviar.',
  },
  montar_orcamento: {
    titulo: 'Montar orçamento',
    explicacao:
      'Monta o orçamento do cliente com os itens do seu catálogo e as quantidades que ele pediu. O preço vem sempre do catálogo e o total é calculado pelo sistema. Fica como rascunho no negócio do cliente: não envia nada e não muda a etapa.',
    casosQuePedemAprovacao:
      'Desconto acima do teto que você definiu (ou sem teto definido) sempre pede aprovação, e só o dono pode aprovar.',
  },
  enviar_orcamento: {
    titulo: 'Enviar orçamento ao cliente',
    explicacao:
      'Manda ao cliente o PDF do orçamento dele, com a sua marca, e marca o orçamento como enviado. Só envia o orçamento do próprio cliente da conversa.',
    casosQuePedemAprovacao:
      'Sempre pede sua aprovação: o orçamento enviado compromete o preço e não se desfaz. Se o cliente não escreve há mais de 24 horas, o WhatsApp não deixa enviar.',
  },
  registrar_aceite_do_orcamento: {
    titulo: 'Registrar o aceite do orçamento',
    explicacao:
      'Quando o cliente diz na conversa que aceita o orçamento enviado, marca o orçamento como aceito e move o negócio para a etapa que você escolheu em CRM > Configurações > Assistente ("Quando o cliente aceita o orçamento"). Sem etapa escolhida para o funil, só marca o aceite.',
    casosQuePedemAprovacao:
      'Sempre pede sua aprovação: o aceite não se desfaz. Mover para Ganho ou para uma etapa que para o bot conta como movimento de quem aprovou.',
  },
  consultar_status_do_pedido: {
    titulo: 'Responder o status do pedido',
    explicacao:
      'Quando o cliente pergunta em que pé está o pedido ou serviço dele, responde com o texto que você escreveu para a etapa (CRM > Configurações > Funis). Sem texto na etapa, sem negócio aberto ou com vários que não dão a mesma resposta, passa a conversa para a equipe. Use "Faz sozinho": em "Pede minha aprovação" o bot não consulta e também passa para a equipe.',
  },
  // S3-A07 (SOM-04): assuntos com nível próprio (não são ferramentas que o modelo pede).
  informar_preco: {
    titulo: 'Informar preço',
    explicacao:
      'Diz ao cliente o preço dos produtos e serviços do seu catálogo, seguindo a política de preço de cada item (mostrar, só depois de entender a necessidade ou não mostrar). Em "Passa para a equipe", quando o cliente pergunta preço, o bot não responde e passa a conversa para a equipe.',
  },
  aplicar_desconto: {
    titulo: 'Dar desconto',
    explicacao:
      'Oferece desconto na conversa ou no orçamento. Em "Faz sozinho", só até o teto de desconto que você definiu. Em "Pede minha aprovação", todo desconto do orçamento espera você aprovar e o bot não promete desconto na conversa. Em "Passa para a equipe", quando o cliente pede desconto, o bot passa a conversa para a equipe.',
    casosQuePedemAprovacao:
      'Desconto acima do teto (ou sem teto definido) sempre pede aprovação, e só o dono pode aprovar.',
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

/** S3-A07: o tipo do item na tela (ação que o modelo pede ou assunto com nível próprio). */
export const TIPOS_DO_ITEM = Object.freeze({ FERRAMENTA: 'ferramenta', ASSUNTO: 'assunto' });

/** No histórico, o "de" de um assunto que nunca tinha sido escolhido (valia o padrão). */
export const NIVEL_PADRAO = 'padrao';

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
