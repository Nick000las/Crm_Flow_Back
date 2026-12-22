/**
 * @file `campo` das entradas do diff de personalizado (o `campoId` diz qual).
 */
/**
 * Atividades e histórico do lead (M6, `docs/produto/crm-historico-arquivo-e-lgpd.md`).
 */

/** Tipos de `crm_lead_event` (sem CHECK no banco: tipo novo não exige migration). */
export const TIPOS_EVENTO_LEAD = Object.freeze({
  CRIADO: 'criado',
  ATUALIZADO: 'atualizado',
  ARQUIVADO: 'arquivado',
  DESARQUIVADO: 'desarquivado',
  EXCLUIDO: 'excluido',
  RESTAURADO: 'restaurado',
  // M7: o lead recebeu os dados de outro (o descartado vai pra lixeira).
  MESCLADO: 'mesclado',
  // M11b: dados da Receita aplicados pelo enriquecimento automático (autor nulo).
  ENRIQUECIDO: 'enriquecido',
  // M15: pedido do titular atendido (detalhes só com as contagens).
  ANONIMIZADO: 'anonimizado',
  // M2.5: ciclo de uma oportunidade da pessoa (o id vai em `detalhes`).
  OPORTUNIDADE_CRIADA: 'oportunidade_criada',
  OPORTUNIDADE_ARQUIVADA: 'oportunidade_arquivada',
  OPORTUNIDADE_DESARQUIVADA: 'oportunidade_desarquivada',
  OPORTUNIDADE_EXCLUIDA: 'oportunidade_excluida',
  OPORTUNIDADE_RESTAURADA: 'oportunidade_restaurada',
  // FM4: a pessoa respondeu um formulário (autor nulo; ids em `detalhes`).
  FORMULARIO_RESPONDIDO: 'formulario_respondido',
  // M6.4: só o `emailId` em `detalhes`; o conteúdo sai pela rota dos e-mails, com permissão.
  EMAIL_RECEBIDO: 'email_recebido',
  EMAIL_ENVIADO: 'email_enviado',
});

/**
 * Categorias do filtro do histórico (M16). Um evento pode cair em mais de
 * uma (ex.: edição que trocou o responsável é Campos e Atribuições).
 */
export const CATEGORIAS_EVENTO = Object.freeze({
  CAMPOS: 'campos',
  ATRIBUICAO: 'atribuicao',
  MESCLAGEM: 'mesclagem',
  ENRIQUECIMENTO: 'enriquecimento',
  CICLO: 'ciclo',
  EMAILS: 'emails',
});

export const OPCOES_CATEGORIA_EVENTO = Object.freeze([
  Object.freeze({ key: CATEGORIAS_EVENTO.CAMPOS, label: 'Campos' }),
  Object.freeze({ key: CATEGORIAS_EVENTO.ATRIBUICAO, label: 'Atribuições' }),
  Object.freeze({ key: CATEGORIAS_EVENTO.MESCLAGEM, label: 'Mesclagens' }),
  Object.freeze({ key: CATEGORIAS_EVENTO.ENRIQUECIMENTO, label: 'Enriquecimentos' }),
  Object.freeze({ key: CATEGORIAS_EVENTO.CICLO, label: 'Ciclo de vida' }),
  Object.freeze({ key: CATEGORIAS_EVENTO.EMAILS, label: 'E-mails' }),
]);

export const LISTA_CATEGORIAS_EVENTO = Object.freeze(
  OPCOES_CATEGORIA_EVENTO.map((opcao) => opcao.key),
);

/** Tipos da categoria "Ciclo de vida". */
export const TIPOS_CICLO_DE_VIDA = Object.freeze([
  TIPOS_EVENTO_LEAD.CRIADO,
  TIPOS_EVENTO_LEAD.ARQUIVADO,
  TIPOS_EVENTO_LEAD.DESARQUIVADO,
  TIPOS_EVENTO_LEAD.EXCLUIDO,
  TIPOS_EVENTO_LEAD.RESTAURADO,
  TIPOS_EVENTO_LEAD.ANONIMIZADO,
  TIPOS_EVENTO_LEAD.OPORTUNIDADE_CRIADA,
  TIPOS_EVENTO_LEAD.OPORTUNIDADE_ARQUIVADA,
  TIPOS_EVENTO_LEAD.OPORTUNIDADE_DESARQUIVADA,
  TIPOS_EVENTO_LEAD.OPORTUNIDADE_EXCLUIDA,
  TIPOS_EVENTO_LEAD.OPORTUNIDADE_RESTAURADA,
]);

/** Tipos da categoria "E-mails". */
export const TIPOS_DE_EMAIL = Object.freeze([
  TIPOS_EVENTO_LEAD.EMAIL_RECEBIDO,
  TIPOS_EVENTO_LEAD.EMAIL_ENVIADO,
]);

/**
 * Eventos cujo conteúdo é só o diff: sem nenhuma entrada visível pro papel
 * de quem lê, somem do histórico (M16).
 */
export const TIPOS_SO_DIFF = Object.freeze([
  TIPOS_EVENTO_LEAD.ATUALIZADO,
  TIPOS_EVENTO_LEAD.ENRIQUECIDO,
]);

/** Chave do diff (e de `PROPRIEDADES_NO_HISTORICO`) que é a atribuição do lead. */
export const CAMPO_RESPONSAVEL_NO_DIFF = 'usuarioResponsavelId';

/**
 * Dados do lead que não são campos configuráveis, no diff do evento — a
 * mesma chave da API (`AtualizarLeadInput`) e a coluna de onde sai o valor.
 * A referência do layout (M4) é a mesma de `REFERENCIAS_FIXAS`.
 */
export const PROPRIEDADES_NO_HISTORICO = Object.freeze([
  { campo: 'usuarioResponsavelId', coluna: 'usuario_responsavel_id', ref: 'lead.responsavel' },
]);

/** `campo` das entradas do diff de personalizado (o `campoId` diz qual). */
export const CAMPO_PERSONALIZADO_NO_DIFF = 'customFields';

export const LIMITES_ATIVIDADE = Object.freeze({
  TITULO: 200,
  NOTAS: 5000,
});

export const PAGINACAO_EVENTOS = Object.freeze({
  TAMANHO_PADRAO: 50,
  TAMANHO_MAXIMO: 200,
});
