/**
 * @file Orçamentos do negócio (S2-D02, VEN-05, migration 0145): situações, limites, eventos do
 * outbox, motivos de recusa e mensagens. O teto de desconto é a chave do atendimento
 * (`atendimento.vendas.teto_desconto`), lida pelo id na configuração por tenant: o CRM não
 * importa o atendimento.
 */

/** Situação gravada (`crm_orcamento.situacao`). */
export const SITUACOES_GRAVADAS_ORCAMENTO = Object.freeze({
  RASCUNHO: 'rascunho',
  ENVIADO: 'enviado',
  ACEITO: 'aceito',
  RECUSADO: 'recusado',
});

/** Situação exibida: a gravada ou `expirado`, calculada na consulta (sem job). */
export const SITUACOES_ORCAMENTO = Object.freeze({
  ...SITUACOES_GRAVADAS_ORCAMENTO,
  EXPIRADO: 'expirado',
});

/** Situações que vencem quando a validade passa. Aceito e recusado são finais. */
export const SITUACOES_QUE_EXPIRAM = Object.freeze([
  SITUACOES_GRAVADAS_ORCAMENTO.RASCUNHO,
  SITUACOES_GRAVADAS_ORCAMENTO.ENVIADO,
]);

/** Para onde cada situação gravada pode ir pela rota de situação. */
export const TRANSICOES_ORCAMENTO = Object.freeze({
  [SITUACOES_GRAVADAS_ORCAMENTO.RASCUNHO]: Object.freeze([SITUACOES_GRAVADAS_ORCAMENTO.ENVIADO]),
  [SITUACOES_GRAVADAS_ORCAMENTO.ENVIADO]: Object.freeze([
    SITUACOES_GRAVADAS_ORCAMENTO.ACEITO,
    SITUACOES_GRAVADAS_ORCAMENTO.RECUSADO,
  ]),
  [SITUACOES_GRAVADAS_ORCAMENTO.ACEITO]: Object.freeze([]),
  [SITUACOES_GRAVADAS_ORCAMENTO.RECUSADO]: Object.freeze([]),
});

/** Transições que exigem o orçamento dentro da validade. Recusar um vencido pode. */
export const TRANSICOES_QUE_EXIGEM_VALIDADE = Object.freeze([
  SITUACOES_GRAVADAS_ORCAMENTO.ENVIADO,
  SITUACOES_GRAVADAS_ORCAMENTO.ACEITO,
]);

/** `crm_orcamento_historico.acao`. */
export const ACOES_DO_HISTORICO_ORCAMENTO = Object.freeze({
  CRIADO: 'criado',
  EDITADO: 'editado',
  ENVIADO: 'enviado',
  ACEITO: 'aceito',
  RECUSADO: 'recusado',
  EXCLUIDO: 'excluido',
  EXCECAO_TETO: 'excecao_teto',
});

/** Limites (os do banco estão nos CHECKs da 0145). */
export const LIMITES_ORCAMENTO = Object.freeze({
  ITENS_MAXIMOS: 50,
  QUANTIDADE_MAXIMA: 9999,
  /** R$ 10 milhões por unidade: o mesmo teto de valor do motor de ferramentas (S2-A10). */
  PRECO_MAXIMO_CENTAVOS: 1_000_000_000,
  NOME_MAXIMO: 120,
  OBSERVACOES_MAXIMAS: 500,
  /** A validade vai de hoje até um ano à frente. */
  VALIDADE_MAXIMA_DIAS: 365,
  /** Sem validade informada (bot, nova versão de um vencido): hoje + 15 dias. */
  VALIDADE_PADRAO_DIAS: 15,
  HISTORICO_MAXIMO: 100,
});

/** Moeda única por enquanto (CHECK da 0145). */
export const MOEDA_DO_ORCAMENTO = 'BRL';

/** `crm_event.entidade` do orçamento; no contrato C1 sai como `orcamento`. */
export const ENTIDADE_DO_EVENTO_DO_ORCAMENTO = 'quote';

/**
 * `crm_event.tipo` (C1). Payload só com ids, números e códigos, em texto: nunca nome de item,
 * observação ou dado da pessoa.
 */
export const EVENTOS_ORCAMENTO = Object.freeze({
  SALVO: 'orcamento.salvo',
  ENVIADO: 'orcamento.enviado',
  ACEITO: 'orcamento.aceito',
  RECUSADO: 'orcamento.recusado',
  EXCLUIDO: 'orcamento.excluido',
});

/** Versão do payload dos eventos do orçamento. */
export const VERSAO_DO_EVENTO_ORCAMENTO = '1';

/** `details.motivo` das recusas do orçamento (o front decide pelo código, não pelo texto). */
export const MOTIVOS_ORCAMENTO = Object.freeze({
  DESCONTO_ACIMA_DO_TETO: 'desconto_acima_do_teto',
  VERSAO_DESATUALIZADA: 'versao_desatualizada',
  NAO_EDITAVEL: 'orcamento_nao_editavel',
  TRANSICAO_INVALIDA: 'transicao_invalida',
  EXPIRADO: 'orcamento_expirado',
  PRECO_ABAIXO_DO_CATALOGO: 'preco_abaixo_do_catalogo',
  ITEM_DO_CATALOGO_INDISPONIVEL: 'item_do_catalogo_indisponivel',
});

/** Mensagens públicas do orçamento. */
export const MENSAGENS_ORCAMENTO = Object.freeze({
  NAO_ENCONTRADO: 'Orçamento não encontrado',
  NAO_EDITAVEL: 'Só um orçamento em rascunho pode ser alterado. Crie uma nova versão.',
  VERSAO_DESATUALIZADA: 'Este orçamento foi alterado por outra pessoa. Carregue a versão atual.',
  TRANSICAO_INVALIDA: 'Este orçamento não pode ir para essa situação.',
  EXPIRADO: 'A validade deste orçamento já passou. Crie uma nova versão com outra validade.',
  SEM_ITENS: 'Inclua ao menos um item no orçamento.',
  SO_O_DONO_EXCEDE: 'Só o dono pode passar do teto de desconto.',
  SEM_TETO: 'Não há teto de desconto definido: nenhum desconto é aceito.',
  /** @param {number} teto */
  ACIMA_DO_TETO: (teto) =>
    `O desconto passa do teto de ${String(teto).replace('.', ',')}% definido pelo dono.`,
  VALIDADE_NO_PASSADO: 'A validade não pode ser antes de hoje.',
  VALIDADE_LONGE: 'A validade pode ser de até um ano a partir de hoje.',
  ITEM_INDISPONIVEL: 'Este item não está ativo no catálogo.',
  PRECO_OBRIGATORIO: 'Informe o preço do item.',
  NOME_OBRIGATORIO: 'Informe o nome do item.',
  PRECO_ABAIXO_DO_CATALOGO: 'O preço não pode ser menor que o do catálogo. Use o desconto.',
  REVISE_OS_CAMPOS: 'Revise os campos destacados',
  PERCENTUAL_INVALIDO: 'O desconto vai de 0 a 100, com até 2 casas decimais.',
  NEGOCIO_ARQUIVADO: 'Restaure o negócio antes de mexer nos orçamentos.',
});

/**
 * A chave do teto de desconto na configuração por tenant (S2-A18), declarada pelo atendimento
 * (`ferramentas/configuracoes.js`). O CRM lê pelo id, como a dos gatilhos de etapa.
 */
export const CHAVE_DO_TETO_DE_DESCONTO = 'atendimento.vendas.teto_desconto';

/**
 * PDF do orçamento (S2-D03): gerado sob demanda por biblioteca JavaScript (pdfkit, sem navegador),
 * nunca gravado em disco. Limites de custo e a marca padrão quando o tenant não tem tema.
 */
export const PDF_ORCAMENTO = Object.freeze({
  CONTENT_TYPE: 'application/pdf',
  /** Meta medida no teste com 50 itens. */
  TEMPO_MAXIMO_MS: 10_000,
  /** Gerações ao mesmo tempo, por processo; as demais esperam numa fila curta. */
  CONCORRENCIA_MAXIMA: 3,
  FILA_MAXIMA: 10,
  /** Passou disso, a rota responde 503 com `Retry-After`. */
  RETRY_AFTER_SEGUNDOS: 5,
  TAMANHO_MAXIMO_BYTES: 2 * 1024 * 1024,
  LOGO_MAXIMA_BYTES: 200 * 1024,
  /** Corpo do PUT da logo: base64 de 200 KB, mais o prefixo `data:` e o JSON. */
  LOGO_CORPO_MAXIMO_BYTES: 320 * 1024,
  COR_PADRAO: '#1e3a5f',
  /** `audit_log`: quem baixou, nunca o conteúdo. */
  ACAO_AUDITORIA: 'crm.orcamento.pdf_baixado',
  ENTIDADE_AUDITORIA: 'crm_orcamento',
  PRODUTOR: 'Flow CRM',
});

export const MENSAGENS_PDF_ORCAMENTO = Object.freeze({
  OCUPADO: 'Muitos PDFs sendo gerados agora. Tente de novo em alguns segundos.',
  DIVERGENCIA: 'Os valores deste orçamento não conferem. Abra o orçamento e salve de novo.',
  MUITO_GRANDE: 'O PDF deste orçamento passou do tamanho permitido. Reduza as observações.',
});

/** Rótulos da situação no PDF. */
export const ROTULOS_SITUACAO_PDF = Object.freeze({
  rascunho: 'Rascunho',
  enviado: 'Enviado',
  aceito: 'Aceito',
  recusado: 'Recusado',
  expirado: 'Vencido',
});

/**
 * Orçamento montado e enviado pelo bot (S2-D04, C3 v3). O bot escolhe só itens do catálogo por id
 * e quantidade: o preço vem sempre do catálogo. Itens "a partir de" ou sem preço ficam de fora
 * (o preço final depende de uma pessoa).
 */
export const ORCAMENTO_DO_BOT = Object.freeze({
  ITENS_MAXIMOS: 20,
  QUANTIDADE_MAXIMA: 999,
});

/** `details.motivo` das recusas das funções do bot (o atendimento decide pelo código). */
export const MOTIVOS_ORCAMENTO_DO_BOT = Object.freeze({
  /** Item fora do catálogo do tenant, inativo, sem preço ou "a partir de". */
  ITEM_FORA_DO_CATALOGO: 'item_fora_do_catalogo',
  /** O orçamento não é rascunho (para montar) ou não está em rascunho/enviado válido (enviar). */
  NAO_ENVIAVEL: 'orcamento_nao_enviavel',
  /** O DONO que aprovou não é um DONO ativo deste tenant. */
  APROVADOR_INVALIDO: 'aprovador_invalido',
  /** S2-D04: o aceite só vale para um orçamento enviado e dentro da validade. */
  NAO_ACEITAVEL: 'orcamento_nao_aceitavel',
});

export const MENSAGENS_ORCAMENTO_DO_BOT = Object.freeze({
  ITEM_FORA_DO_CATALOGO: 'Escolha itens ativos do catálogo, com preço fixo.',
  NAO_ENVIAVEL: 'Este orçamento não pode ser enviado agora.',
  APROVADOR_INVALIDO: 'Só um dono ativo da conta pode aprovar o desconto acima do teto.',
  NAO_ACEITAVEL: 'Só um orçamento enviado e dentro da validade pode ser aceito.',
});

/**
 * S2-D04: a etapa para onde o negócio vai quando o cliente aceita o orçamento pela conversa. Uma
 * etapa por funil, na configuração por tenant (S2-A18, rota genérica `/configuracoes/:chave`, só o
 * DONO grava). Sem etapa no funil do negócio: o aceite é registrado e o card fica onde está.
 */
export const CHAVE_DA_ETAPA_DO_ACEITE = 'crm.orcamentos.etapa_do_aceite';

export const LIMITES_DA_ETAPA_DO_ACEITE = Object.freeze({
  /** Funis por tenant com folga (o limite de funis do S2-017 é bem menor). */
  FUNIS: 100,
  /** `crm_option.key`. */
  CHAVE_DA_ETAPA: 120,
});

/**
 * Por que o aceite registrado não moveu o card (`etapa.motivo` da saída). Lista fechada: o
 * atendimento e a tela mostram o texto pelo código.
 */
export const MOTIVOS_DA_ETAPA_DO_ACEITE = Object.freeze({
  /** O dono não escolheu etapa para o funil do negócio. */
  NAO_CONFIGURADA: 'etapa_nao_configurada',
  /** A etapa configurada não existe mais ou está desativada no funil. */
  INVALIDA: 'etapa_invalida',
  /** O negócio já está na etapa. */
  JA_NA_ETAPA: 'ja_na_etapa',
  /** O orçamento já estava aceito: só quem aceitou agora move (idempotência). */
  JA_ACEITO: 'ja_aceito',
  /** O BOT não tem `oportunidade.mover` (autonomia por ação do C2). */
  SEM_PERMISSAO: 'sem_permissao_de_mover',
  /** Ganho ou etapa que para o bot sem uma pessoa aprovando (decisão 7). */
  CONFIRMACAO_HUMANA: 'confirmacao_humana_obrigatoria',
  /** Campos obrigatórios da etapa, conflito de edição ou outra recusa do movimento. */
  NAO_MOVIDA: 'nao_movida',
});
