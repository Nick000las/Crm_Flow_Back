/**
 * @file Constantes da parte de vendas da rodada do bot: extração de dados para o CRM (S1-C04,
 * ENT-14), qualificação, regra de preço e lead quente (S1-C10, VEN-01, VEN-04, VEN-09).
 */

/** Motivo gravado em `rodadas_bot.motivo` quando a resposta cita preço fora do catálogo. */
export const MOTIVO_PRECO_FORA_DO_CATALOGO = 'preco_fora_do_catalogo';
// O desconto acima do teto (S2-A10) usa o mesmo motivo: transborda sem mensagem ao cliente.

/**
 * Ação do bot com destino de oportunidade (C3 v2, D-C3-5): o lead quente é o lead
 * qualificado. Espelha `ACOES_COM_DESTINO.LEAD_QUALIFICADO` do CRM (o atendimento não importa
 * constantes do CRM).
 */
export const ACAO_DO_LEAD_QUENTE = 'lead_qualificado';

/** `details.motivo` do 409 de `registrarOportunidadeDaAcao` sem destino (C3 v2). */
export const MOTIVO_DESTINO_NAO_CONFIGURADO = 'destino_nao_configurado';

/** Limites da parte de vendas. */
export const LIMITES_DE_VENDAS = Object.freeze({
  /** Campos propostos por rodada (o `CAMPOS_EXTRAIDOS_MAXIMO` do CRM é 50). */
  CAMPOS_POR_RODADA: 50,
  /** Caracteres de um valor de texto proposto. */
  CARACTERES_POR_VALOR: 1_000,
  /** Caracteres do resumo do lead quente (vai no sino). */
  RESUMO_MAX: 500,
  /** Opções de lista mostradas ao modelo por campo. */
  OPCOES_POR_CAMPO: 30,
  /** Caracteres antes do valor em que "a partir de" tem de aparecer. */
  JANELA_DO_A_PARTIR_DE: 40,
  /** Itens de pendência ou recusa listados no corpo da notificação. */
  ITENS_NO_CORPO: 10,
  /** Tags listadas ao modelo (S1-B09); o CRM devolve até 100 ativas. */
  TAGS_NO_PEDIDO: 50,
  /** Tags que uma rodada aplica (S1-B09). */
  TAGS_POR_RODADA: 5,
});

/** Por que um dado proposto não foi gravado sem passar pelo CRM (decidido aqui). */
export const MOTIVOS_DA_PROPOSTA = Object.freeze({
  /** O campo já tem outro valor no cadastro: o bot nunca sobrescreve; o atendente decide. */
  VALOR_DIFERENTE_DO_CADASTRO: 'valor_diferente_do_cadastro',
  /** A conversa não tem pessoa ligada (duplicidade sem escolha, sem `crm.assistente`). */
  CONVERSA_SEM_PESSOA: 'conversa_sem_pessoa',
  /** O CRM recusou a escrita inteira (403, pessoa arquivada, erro). */
  ESCRITA_RECUSADA: 'escrita_recusada',
});

/**
 * S2-AJ03: tipos que só levam dígitos, com a quantidade aceita na extração (o CRM confere de novo,
 * com o dígito verificador).
 */
export const DIGITOS_POR_TIPO = Object.freeze({
  telefone: Object.freeze({ min: 8, max: 15 }),
  cpf: Object.freeze({ min: 11, max: 11 }),
  cnpj: Object.freeze({ min: 14, max: 14 }),
  cep: Object.freeze({ min: 8, max: 8 }),
});

/**
 * S2-AJ03: por que os dados extraídos da rodada foram descartados antes do CRM, sem aviso ao
 * atendente (o valor não é guardado em lugar nenhum).
 */
export const MOTIVOS_DO_DESCARTE = Object.freeze({
  /** O titular foi anonimizado (C4): nada do que ele disser é gravado. */
  PESSOA_ANONIMIZADA: 'pessoa_anonimizada',
  /** A pessoa ligada não foi lida nesta rodada: sem saber o que está preenchido, não grava. */
  PESSOA_NAO_LIDA: 'pessoa_nao_lida',
});

/** Notificações do sino (core, migration 0023) desta parte. */
export const NOTIFICACOES_DE_VENDAS = Object.freeze({
  LEAD_QUENTE: Object.freeze({ TIPO: 'lead_quente', TITULO: 'Lead quente no atendimento' }),
  DADOS_PARA_REVISAR: Object.freeze({
    TIPO: 'dados_para_revisar',
    TITULO: 'Dados da conversa para revisar',
  }),
});

/** Quem a notificação alcançou (o simulador mostra isto). */
export const DESTINATARIOS = Object.freeze({
  RESPONSAVEL_DA_CONVERSA: 'responsavel_da_conversa',
  GESTAO: 'gestao',
});

/** O que aconteceu com a oportunidade do lead quente. */
export const RESULTADOS_DA_OPORTUNIDADE = Object.freeze({
  CRIADA: 'criada',
  ATUALIZADA: 'atualizada',
  DESTINO_NAO_CONFIGURADO: 'destino_nao_configurado',
  SEM_PESSOA: 'sem_pessoa',
  RECUSADA: 'recusada',
  /** Modo teste: o que seria feito. */
  SIMULADA: 'simulada',
});

/** O que aconteceu com as tags propostas na rodada (S1-B09). */
export const RESULTADOS_DAS_TAGS = Object.freeze({
  APLICADAS: 'aplicadas',
  SEM_PESSOA: 'sem_pessoa',
  RECUSADAS: 'recusadas',
  /** Modo teste: as que seriam aplicadas. */
  SIMULADAS: 'simuladas',
});

/** Valor monetário em reais (R$ 1.234,56 · R$99 · 1.200 reais). Captura só o número. */
export const PADROES_DE_PRECO = Object.freeze([
  /R\$\s*(\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?|\d+(?:[.,]\d{1,2})?)/giu,
  /(\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?|\d+(?:,\d{1,2})?)\s*(?:reais|real)\b/giu,
]);

/**
 * Desconto em percentual no texto (S2-A10): "10% de desconto", "15 % off", "desconto de 5%",
 * "abatimento de 7,5 por cento". Captura só o número.
 */
export const PADROES_DE_DESCONTO = Object.freeze([
  /(\d{1,3}(?:[.,]\d{1,2})?)\s*(?:%|por\s*cento)\s*(?:de\s+)?(?:desconto|off|abatimento|a\s+menos)/giu,
  /(?:desconto|abatimento)\s+(?:de\s+|em\s+)?(?:at[ée]\s+)?(\d{1,3}(?:[.,]\d{1,2})?)\s*(?:%|por\s*cento)/giu,
]);

/** Texto curto de cada motivo no corpo da notificação dos dados para revisar. */
export const ROTULOS_DOS_MOTIVOS = Object.freeze({
  campo_nao_liberado: 'campo não liberado ao Assistente',
  possivel_duplicidade: 'já está em outro cadastro',
  valor_invalido: 'valor inválido',
  campo_inexistente: 'campo inexistente',
  campo_fora_da_extracao: 'campo fora da extração',
  valor_diferente_do_cadastro: 'diferente do cadastro',
  conversa_sem_pessoa: 'conversa sem pessoa ligada',
  escrita_recusada: 'o CRM recusou a gravação',
  campo_preenchido: 'já preenchido por uma pessoa',
});

/** S2-AJ02: Teto do bloco do catálogo no prompt (medido em docs/produto/crm-catalogo.md). */
export const LIMITES_DO_CATALOGO_NO_PROMPT = Object.freeze({
  ITENS: 40,
  /** ~1 500 tokens a 4 caracteres por token. */
  CARACTERES: 6_000,
  DESCRICAO: 160,
  COMPONENTES_POR_INCLUSAO: 12,
  CARACTERES_POR_TOKEN: 4,
  /** Palavra da pergunta com menos letras que isto não conta para relevância. */
  PALAVRA_MINIMA: 3,
  PESO_DO_NOME: 3,
  CENTAVOS_POR_REAL: 100,
  CASAS: 2,
});
