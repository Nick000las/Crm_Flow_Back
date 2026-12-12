/**
 * @file Colunas que só o export conhece (M10): as referências fixas do layout que não são
 * mapeáveis no import. Com elas, as colunas padrão (as da tabela do usuário) saem inteiras.
 */
/**
 * Colunas de planilha que não são "campos" do formulário (não estão em
 * `GET /crm/leads/fields`) mas fazem sentido em import/export: o estágio do
 * funil pelo nome (no import, casado contra o nome dos status
 * ativos do pipeline padrão).
 */
export const CAMPOS_EXTRAS_PLANILHA = Object.freeze([
  { chave: 'funilEstagio', label: 'Estágio do funil', tipo: 'texto', obrigatorio: false },
  // Pelo nome do usuário ativo (M12): linha com responsável não entra na distribuição automática.
  { chave: 'usuarioResponsavelId', label: 'Responsável', tipo: 'usuario', obrigatorio: false },
]);

export const ESTRATEGIAS_DUPLICATA = Object.freeze(['pular', 'atualizar', 'criar']);

/** Espelha o CHECK de `modulo_crm.import_jobs.status` (migration 0010). */
export const IMPORT_JOB_STATUS = Object.freeze({
  PENDENTE: 'pendente',
  PROCESSANDO: 'processando',
  CONCLUIDO: 'concluido',
  FALHOU: 'falhou',
});

export const IMPORT_FILA = 'crm-import';

export const IMPORTACAO = Object.freeze({
  MAX_LINHAS: 5_000,
  LINHAS_PREVIEW: 10,
  /** De quantas em quantas linhas o worker grava progresso no job. */
  LOTE_PROGRESSO: 50,
  /** Primeira linha de dado da planilha (linha 1 é o cabeçalho). */
  PRIMEIRA_LINHA_DADOS: 2,
  TAMANHO_MAXIMO_ARQUIVO_BYTES: 10 * 1024 * 1024,
  TIMEOUT_ENFILEIRAR_MS: 5_000,
});

/**
 * Colunas que só o export conhece (M10): as referências fixas do layout
 * que não são mapeáveis no import. Com elas, as colunas padrão (as da
 * tabela do usuário) saem inteiras.
 */
export const CAMPOS_SO_EXPORTACAO = Object.freeze([
  { chave: 'usuarioResponsavelId', label: 'Responsável', tipo: 'texto', obrigatorio: false },
  { chave: 'createdAt', label: 'Criado em', tipo: 'data', obrigatorio: false },
]);

export const FORMATOS_EXPORTACAO = Object.freeze({ XLSX: 'xlsx', CSV: 'csv' });

export const LISTA_FORMATOS_EXPORTACAO = Object.freeze(Object.values(FORMATOS_EXPORTACAO));

export const EXPORTACAO = Object.freeze({
  MAX_LINHAS: 10_000,
  CONTENT_TYPE: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  // CSV pro Excel pt-BR (M10): `;` (a vírgula é o decimal), BOM pra ele
  // ler UTF-8 (acentos) e CRLF.
  CONTENT_TYPE_CSV: 'text/csv; charset=utf-8',
  CSV_SEPARADOR: ';',
  CSV_QUEBRA_LINHA: '\r\n',
  CSV_BOM: '﻿',
});

/**
 * Exportação por tipo (M5 da sprint de negócio, decisões do dono em 12/12):
 * pessoas (`POST /crm/export`, acima), oportunidades e tarefas.
 */
export const TIPOS_EXPORTACAO = Object.freeze({
  PESSOAS: 'pessoas',
  OPORTUNIDADES: 'oportunidades',
  TAREFAS: 'tarefas',
});

/**
 * Colunas de cada tipo, na ordem padrão. `campos`: as chaves do schema da
 * pessoa que a coluna mostra; qualquer uma desligada ou oculta para o papel
 * tira a coluna (a mesma regra de `SAIDA_DOS_CAMPOS_DA_OPORTUNIDADE`, como
 * `ganhaEm`, que depende de `status` e de `dataConversao`). Vazio: sempre sai.
 */
export const COLUNAS_EXPORTACAO = Object.freeze({
  [TIPOS_EXPORTACAO.OPORTUNIDADES]: Object.freeze([
    { chave: 'titulo', label: 'Título', campos: ['tituloOportunidade'] },
    { chave: 'pessoaNome', label: 'Pessoa', campos: [] },
    { chave: 'pessoaEmail', label: 'E-mail', campos: ['email'] },
    { chave: 'pessoaTelefone', label: 'Telefone', campos: ['telefone'] },
    { chave: 'pipeline', label: 'Pipeline', campos: [] },
    { chave: 'etapa', label: 'Etapa', campos: ['status'] },
    { chave: 'situacao', label: 'Situação', campos: ['status'] },
    { chave: 'valor', label: 'Valor', campos: ['valor'] },
    { chave: 'previsaoFechamento', label: 'Previsão de fechamento', campos: ['dataPrevistaFechamento'] },
    { chave: 'responsavel', label: 'Responsável', campos: ['usuarioResponsavelId'] },
    { chave: 'motivoPerda', label: 'Motivo da perda', campos: ['motivoPerda'] },
    { chave: 'criadaEm', label: 'Criada em', campos: [] },
    { chave: 'ganhaEm', label: 'Ganha em', campos: ['status', 'dataConversao'] },
    { chave: 'perdidaEm', label: 'Perdida em', campos: ['status'] },
  ]),
  [TIPOS_EXPORTACAO.TAREFAS]: Object.freeze([
    { chave: 'tipo', label: 'Tipo', campos: [] },
    { chave: 'titulo', label: 'Título', campos: [] },
    { chave: 'notas', label: 'Notas', campos: [] },
    { chave: 'pessoaNome', label: 'Pessoa', campos: [] },
    { chave: 'agendadaPara', label: 'Agendada para', campos: [] },
    { chave: 'concluidaEm', label: 'Concluída em', campos: [] },
    { chave: 'autor', label: 'Autor', campos: [] },
    { chave: 'criadaEm', label: 'Criada em', campos: [] },
  ]),
});

/** Rótulo da situação da oportunidade (`status_category`). */
export const ROTULO_SITUACAO_OPORTUNIDADE = Object.freeze({
  aberto: 'Aberta',
  ganho: 'Ganha',
  perdido: 'Perdida',
});

/** Filtro de oportunidade → coluna que ele revela: o papel que não vê a coluna não filtra por ela. */
export const COLUNA_DO_FILTRO_DE_OPORTUNIDADE = Object.freeze({
  status: 'etapa',
  situacao: 'situacao',
  responsavelId: 'responsavel',
});

export const SITUACOES_TAREFA = Object.freeze({ PENDENTE: 'pendente', CONCLUIDA: 'concluida' });

/** Nome da aba do .xlsx e do arquivo de cada tipo. */
export const ARQUIVOS_EXPORTACAO = Object.freeze({
  [TIPOS_EXPORTACAO.PESSOAS]: { aba: 'Leads', nome: 'leads' },
  [TIPOS_EXPORTACAO.OPORTUNIDADES]: { aba: 'Oportunidades', nome: 'oportunidades' },
  [TIPOS_EXPORTACAO.TAREFAS]: { aba: 'Tarefas', nome: 'tarefas' },
});
