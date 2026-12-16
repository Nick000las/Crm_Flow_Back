/**
 * @file Limites do catálogo de produtos e serviços (CAT-01, migration 0090) e do catálogo
 * estruturado (S2-AJ02, migrations 0183 e 0184).
 */

/** Limites do catálogo: o tamanho do nome e do preço seguem as colunas da `0090`. */
export const LIMITES_CATALOGO = Object.freeze({
  NOME_MAXIMO: 120,
  DESCRICAO_MAXIMA: 2000,
  /** `INTEGER` do Postgres: o maior valor que cabe em `preco_centavos`. */
  PRECO_MAXIMO_CENTAVOS: 2_147_483_647,
  /** Tamanho da lista: o mesmo padrão e teto do `listarCatalogo` (C3 v2). */
  LIMITE_PADRAO: 200,
  LIMITE_MAXIMO: 200,
  BUSCA_MAXIMA: 120,
});

/**
 * Limites do catálogo estruturado (S2-AJ02). Os tamanhos seguem as colunas da `0183`; os tetos de
 * itens e de componentes também estão no banco (trigger e CHECK).
 */
export const LIMITES_CATALOGO_ESTRUTURADO = Object.freeze({
  ITENS_POR_EMPRESA: 500,
  COMPONENTES_POR_ITEM: 30,
  CODIGO_MAXIMO: 40,
  CATEGORIA_MAXIMA: 60,
  DESCRICAO_CURTA_MAXIMA: 200,
  UNIDADE_MAXIMA: 30,
  COMPONENTE_NOME_MAXIMO: 80,
  QUANTIDADE_MAXIMA: 9999,
  PRAZO_TEXTO_MAXIMO: 120,
  PRAZO_VALOR_MAXIMO: 9999,
  ORDEM_MAXIMA: 9999,
  /** A lista da tela traz o catálogo inteiro. */
  LISTA_MAXIMA: 500,
  /** Importação por CSV ou tabela colada. */
  LINHAS_DA_IMPORTACAO: 500,
  TEXTO_DA_IMPORTACAO: 500_000,
  /** Corpo da requisição da importação (texto com acento ocupa mais de 1 byte). */
  CORPO_DA_IMPORTACAO_BYTES: 2_097_152,
  /** Eventos de auditoria por item na tela. */
  AUDITORIA_POR_ITEM: 50,
});

export const TIPOS_DE_ITEM = Object.freeze({ PRODUTO: 'produto', SERVICO: 'servico' });

/** Como cada componente entra no item. */
export const INCLUSOES = Object.freeze({
  INCLUSO: 'incluso',
  OPCIONAL: 'opcional',
  NAO_INCLUSO: 'nao_incluso',
});

/** Política de exibição de preço do item para o bot (S2-AJ02, estende o VEN-04). */
export const POLITICAS_DE_PRECO = Object.freeze({
  MOSTRAR: 'mostrar',
  APOS_DIAGNOSTICO: 'apos_diagnostico',
  OCULTAR: 'ocultar',
});

/** Mídias por item: arquivos da biblioteca enviável (S2-D01). */
export const MIDIAS_POR_ITEM_MAXIMO = 5;

export const UNIDADES_DO_PRAZO = Object.freeze({ DIAS: 'dias', HORAS: 'horas' });

export const MOEDA_DO_CATALOGO = 'BRL';

/** Filtro de estado da lista da tela; `atuais` = ativos e inativos, sem arquivados. */
export const ESTADOS_DA_LISTA = Object.freeze({
  ATUAIS: 'atuais',
  ATIVOS: 'ativos',
  INATIVOS: 'inativos',
  ARQUIVADOS: 'arquivados',
  TODOS: 'todos',
});

export const ACOES_DA_AUDITORIA_DO_CATALOGO = Object.freeze({
  CRIADO: 'criado',
  EDITADO: 'editado',
  ARQUIVADO: 'arquivado',
  DESARQUIVADO: 'desarquivado',
  IMPORTADO: 'importado',
});

/** Mensagens que a tela mostra como vieram. */
export const MENSAGENS_DO_CATALOGO = Object.freeze({
  NAO_ENCONTRADO: 'Item do catálogo não encontrado',
  NOME_REPETIDO: 'Já existe um item com esse nome',
  CODIGO_REPETIDO: 'Já existe um item com esse código',
  VERSAO_DESATUALIZADA:
    'Este item mudou desde que você abriu. Recarregue para ver a versão atual antes de salvar.',
  TETO_DE_ITENS:
    'O catálogo chegou a 500 itens (arquivados contam). Exclua itens que não usa mais para criar novos.',
  IMPORTACAO_COM_ERRO: 'Corrija as linhas com erro antes de importar. Nada foi gravado.',
  IMPORTACAO_ACIMA_DO_TETO:
    'A importação passaria de 500 itens no catálogo. Remova linhas ou exclua itens antigos.',
});
