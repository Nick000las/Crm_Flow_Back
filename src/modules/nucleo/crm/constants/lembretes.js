/**
 * @file Constantes dos lembretes de tarefas do CRM (M6.2 da sprint de negócio).
 */

const MINUTOS_15 = 15;
const MINUTOS_1H = 60;
const MINUTOS_2H = 120;
const MINUTOS_1D = 1440;
const MINUTOS_2D = 2880;
const MS_POR_MINUTO = 60_000;

/** Canais de lembrete (M6.2 entrega `email`; M6.3 acrescenta `whatsapp`). */
export const CANAIS_LEMBRETE = Object.freeze({
  EMAIL: 'email',
  WHATSAPP: 'whatsapp',
});

export const OPCOES_CANAL_LEMBRETE = Object.freeze([
  Object.freeze({ key: CANAIS_LEMBRETE.EMAIL, label: 'E-mail' }),
  Object.freeze({ key: CANAIS_LEMBRETE.WHATSAPP, label: 'WhatsApp' }),
]);

/** Antecedências fixas decididas pelo dono (em minutos). */
export const ANTECEDENCIAS_LEMBRETE_MINUTOS = Object.freeze([
  MINUTOS_15,
  MINUTOS_1H,
  MINUTOS_2H,
  MINUTOS_1D,
  MINUTOS_2D,
]);

export const OPCOES_ANTECEDENCIA_LEMBRETE = Object.freeze([
  Object.freeze({ minutos: MINUTOS_15, label: '15 minutos' }),
  Object.freeze({ minutos: MINUTOS_1H, label: '1 hora' }),
  Object.freeze({ minutos: MINUTOS_2H, label: '2 horas' }),
  Object.freeze({ minutos: MINUTOS_1D, label: '1 dia' }),
  Object.freeze({ minutos: MINUTOS_2D, label: '2 dias' }),
]);

/** Variáveis substituídas no assunto e no texto do lembrete por e-mail. */
export const VARIAVEIS_LEMBRETE = Object.freeze(['{nome}', '{data}', '{hora}', '{empresa_tenant}']);

/**
 * Valores que a regra de WhatsApp liga a cada variável do template (M6.3). Sem mapeamento, vale
 * o campo do CRM do próprio template.
 */
export const VALORES_DO_TEMPLATE_LEMBRETE = Object.freeze({
  NOME: 'nome',
  DATA: 'data',
  HORA: 'hora',
  EMPRESA_TENANT: 'empresa_tenant',
});

export const OPCOES_VALOR_DO_TEMPLATE_LEMBRETE = Object.freeze(
  Object.values(VALORES_DO_TEMPLATE_LEMBRETE),
);

/** Como o assistente (M8.2) lê o que o cliente escreveu, já sem acento e em minúsculas. */
export const LEITURA_DE_CITACAO = Object.freeze({
  MINUTOS_DA_UNIDADE: Object.freeze({ min: 1, h: MINUTOS_1H, dia: MINUTOS_1D }),
  NUMEROS: Object.freeze({
    meia: 0.5,
    um: 1,
    uma: 1,
    dois: 2,
    duas: 2,
    quinze: 15,
    trinta: 30,
    sessenta: 60,
    'vinte e quatro': 24,
    'quarenta e oito': 48,
  }),
  /** O começo da palavra que precisa bater ("reunioes" e "reuniao"). */
  PREFIXO_MIN: 4,
  SUFIXO_SOLTO: 3,
  PALAVRAS_VAZIAS: Object.freeze(
    'a o e as os um uma de da do das dos em no na para por com'.split(' '),
  ),
  /** Aparecem em qualquer pedido: sozinhas não escolhem um template pelo nome. */
  PALAVRAS_GENERICAS: Object.freeze(['lembrete', 'template', 'mensagem', 'aviso']),
  ORDINAIS: Object.freeze({
    primeiro: 1,
    segundo: 2,
    terceiro: 3,
    quarto: 4,
    quinto: 5,
    sexto: 6,
    setimo: 7,
    oitavo: 8,
    nono: 9,
    decimo: 10,
  }),
  /** Texto com menos palavras que isto aparece por acaso no pedido: segue como sugestão. */
  PALAVRAS_DO_TEXTO_DITADO: 2,
});

/** O lembrete do WhatsApp só confere a falha da mensagem por esta janela. */
export const JANELA_DA_CONFERENCIA_MS = 60 * MS_POR_MINUTO;

/** Limites e tempos do domínio de lembretes (M6.2). */
export const LEMBRETES = Object.freeze({
  MAX_REGRAS_POR_TIPO: 3,
  ASSUNTO_MAX: 200,
  TEXTO_MAX: 5000,
  EMAIL_MAX: 255,
  ERRO_MAX: 500,
  TOKEN_MAX: 1000,
  LOTE_POR_TENANT: 100,
  INTERVALO_DO_JOB_MS: MS_POR_MINUTO,
  // Reserva em `enviando` além disso indica crash do worker: marca falha e avisa.
  RESERVA_PRESO_MS: 5 * MS_POR_MINUTO,
  CAMINHO_DESCADASTRO_FRONT: '/lembretes/descadastro',
});

/** Estados de `modulo_crm.crm_lembrete_envio.estado` (migration 0115). */
export const ESTADO_ENVIO_LEMBRETE = Object.freeze({
  ENVIANDO: 'enviando',
  ENVIADO: 'enviado',
  FALHOU: 'falhou',
  IGNORADO: 'ignorado',
});

/** Motivos padronizados para o histórico de envios da tarefa. */
export const MOTIVO_LEMBRETE = Object.freeze({
  SEM_EMAIL: 'sem_email',
  OPT_OUT_EMAIL: 'opt_out_email',
  SEM_EMAIL_RESPOSTA: 'sem_email_resposta',
  ERRO_SMTP: 'erro_smtp',
  // M6.3 (WhatsApp).
  SEM_TELEFONE: 'sem_telefone',
  OPT_OUT_MARKETING: 'opt_out_marketing',
  TEMPLATE_INDISPONIVEL: 'template_indisponivel',
  CANAL_INDISPONIVEL: 'canal_indisponivel',
  SEM_VALOR: 'sem_valor',
  CONTATO_DE_OUTRA_PESSOA: 'contato_de_outra_pessoa',
  ERRO_WHATSAPP: 'erro_whatsapp',
  // Decisão do dono (19/12): na mesma tarefa, a regra de menor antecedência com a janela
  // aberta envia; as outras abertas ao mesmo tempo ficam como superadas.
  SUPERADA: 'superada',
});

/** Notificação no sino quando o envio de um lembrete falha. */
export const NOTIFICACAO_LEMBRETE = Object.freeze({
  MODULO: 'crm',
  TIPO: 'crm.lembrete_falhou',
  ROTA: '/crm/leads',
});
