/**
 * @file Constantes do financeiro (M7.1): chave do módulo, listas fixas, limites e mensagens.
 */
import { ROLES } from '#shared/constants/index.js';

export const MODULO_FINANCEIRO = 'financeiro';

/** Só o DONO usa o financeiro (decisão do dono, 19/12). */
export const PAPEIS_DO_FINANCEIRO = Object.freeze([ROLES.DONO]);

export const NATUREZAS = Object.freeze({ RECEBER: 'receber', PAGAR: 'pagar' });

export const TIPOS_DE_CATEGORIA = Object.freeze({ RECEITA: 'receita', DESPESA: 'despesa' });

/** A categoria casa com a natureza: receita ↔ a receber, despesa ↔ a pagar. */
export const TIPO_DA_NATUREZA = Object.freeze({
  [NATUREZAS.RECEBER]: TIPOS_DE_CATEGORIA.RECEITA,
  [NATUREZAS.PAGAR]: TIPOS_DE_CATEGORIA.DESPESA,
});

/** Lista fixa (decisão do dono): a do pagamento manual do M1 mais dinheiro, e cartão separado. */
export const FORMAS_DE_PAGAMENTO = Object.freeze([
  'pix',
  'boleto',
  'transferencia',
  'cartao_credito',
  'cartao_debito',
  'dinheiro',
  'outro',
]);

export const FREQUENCIAS = Object.freeze({
  SEMANAL: 'semanal',
  QUINZENAL: 'quinzenal',
  MENSAL: 'mensal',
  ANUAL: 'anual',
});

export const TIPOS_DE_SERIE = Object.freeze({
  PARCELAMENTO: 'parcelamento',
  RECORRENCIA: 'recorrencia',
});

/** Numa série, a edição ou a exclusão atinge esta ocorrência, ou esta e as próximas. */
export const ESCOPOS = Object.freeze({ ESTA: 'esta', PROXIMAS: 'proximas' });

export const STATUS_DO_LANCAMENTO = Object.freeze({
  ABERTO: 'aberto',
  PARCIAL: 'parcial',
  QUITADO: 'quitado',
});

/** Filtro da lista: os três status, mais "atrasado" (saldo em aberto e vencimento antes de hoje). */
export const FILTROS_DE_STATUS = Object.freeze([...Object.values(STATUS_DO_LANCAMENTO), 'atrasado']);

export const AGRUPAMENTOS_DO_FLUXO = Object.freeze({ DIA: 'dia', SEMANA: 'semana', MES: 'mes' });

export const LIMITES = Object.freeze({
  /** A recorrência mantém as próximas 12 ocorrências criadas (decisão do dono). */
  OCORRENCIAS_A_FRENTE: 12,
  MAX_PARCELAS: 120,
  /** Teto de ocorrências criadas numa rodada do job por série (série parada há muito tempo). */
  MAX_GERADAS_POR_RODADA: 520,
  DIAS_NA_LIXEIRA: 30,
  MAX_DIAS_DO_FLUXO: 731,
  PRIMEIRO_DIA: '2000-01-01',
  ULTIMO_DIA: '2100-12-31',
  /** Até centenas de milhões de reais, longe do teto do BIGINT e do inteiro seguro do JS. */
  MAX_CENTAVOS: 100_000_000_000,
  NOME: 80,
  DESCRICAO: 200,
  CONTRAPARTE: 120,
  OBSERVACAO: 1000,
  MOTIVO: 500,
});

/** Tipos aceitos no comprovante da baixa: PDF ou imagem. */
export const MIMES_DO_COMPROVANTE = Object.freeze([
  'application/pdf',
  'image/jpeg',
  'image/png',
  'image/webp',
]);

/** Job do financeiro no `worker:crm`: recorrências, lixeira e vínculos com pessoas mescladas. */
export const MANUTENCAO_FINANCEIRO = Object.freeze({ INTERVALO_DO_JOB_MS: 3_600_000 });

/** Lista padrão semeada pelo reconcile (decisão do dono, 19/12). */
export const CATEGORIAS_PADRAO = Object.freeze([
  { chave: 'venda_servico', tipo: TIPOS_DE_CATEGORIA.RECEITA, nome: 'Venda de serviço' },
  { chave: 'venda_produto', tipo: TIPOS_DE_CATEGORIA.RECEITA, nome: 'Venda de produto' },
  { chave: 'outras_receitas', tipo: TIPOS_DE_CATEGORIA.RECEITA, nome: 'Outras receitas' },
  { chave: 'aluguel', tipo: TIPOS_DE_CATEGORIA.DESPESA, nome: 'Aluguel' },
  { chave: 'salarios', tipo: TIPOS_DE_CATEGORIA.DESPESA, nome: 'Salários' },
  { chave: 'comissoes', tipo: TIPOS_DE_CATEGORIA.DESPESA, nome: 'Comissões' },
  { chave: 'impostos', tipo: TIPOS_DE_CATEGORIA.DESPESA, nome: 'Impostos' },
  { chave: 'fornecedores', tipo: TIPOS_DE_CATEGORIA.DESPESA, nome: 'Fornecedores' },
  { chave: 'marketing', tipo: TIPOS_DE_CATEGORIA.DESPESA, nome: 'Marketing' },
  { chave: 'software', tipo: TIPOS_DE_CATEGORIA.DESPESA, nome: 'Software e sistemas' },
  { chave: 'tarifas_bancarias', tipo: TIPOS_DE_CATEGORIA.DESPESA, nome: 'Tarifas bancárias' },
  { chave: 'outras_despesas', tipo: TIPOS_DE_CATEGORIA.DESPESA, nome: 'Outras despesas' },
]);

export const MENSAGENS = Object.freeze({
  LANCAMENTO_NAO_ENCONTRADO: 'Lançamento não encontrado',
  CATEGORIA_NAO_ENCONTRADA: 'Categoria não encontrada',
  CONTA_NAO_ENCONTRADA: 'Conta não encontrada',
  BAIXA_NAO_ENCONTRADA: 'Baixa não encontrada',
  TRANSFERENCIA_NAO_ENCONTRADA: 'Transferência não encontrada',
  COMPROVANTE_NAO_ENCONTRADO: 'Esta baixa não tem comprovante',
  CATEGORIA_REPETIDA: 'Já existe uma categoria com este nome',
  CONTA_REPETIDA: 'Já existe uma conta com este nome',
  CATEGORIA_INVALIDA: 'Categoria não encontrada ou arquivada',
  CATEGORIA_DA_NATUREZA: 'A categoria não é do tipo deste lançamento (receita ↔ a receber)',
  CONTA_INVALIDA: 'Conta não encontrada ou arquivada',
  PESSOA_INVALIDA: 'Pessoa não encontrada no CRM',
  COM_BAIXA_SO_DESCRITIVO:
    'Este lançamento tem baixa: estorne as baixas antes de mudar valor ou vencimento',
  COM_BAIXA_NAO_EXCLUI: 'Este lançamento tem baixa: estorne as baixas antes de excluir',
  NA_LIXEIRA: 'Este lançamento está na lixeira',
  QUITADO: 'Este lançamento já está quitado',
  ACIMA_DO_SALDO: 'O valor passa do saldo em aberto: informe o excedente em juros/multa',
  DESCONTO_QUITA: 'Com desconto, valor + desconto tem de quitar o saldo em aberto',
  DATA_FUTURA: 'A data não pode ser futura',
  CHAVE_DE_OUTRO: 'Esta chave já foi usada em outro pedido',
  JA_ESTORNADA: 'Já estornada',
  ESTORNADA_SEM_COMPROVANTE: 'Baixa estornada não recebe comprovante',
  MESMA_CONTA: 'Escolha contas de origem e destino diferentes',
  PERIODO_INVALIDO: 'O fim do período tem de ser igual ou depois do início',
  PERIODO_LONGO: 'Período de no máximo 731 dias',
  PARCELAS_SEM_CENTAVOS: 'O valor tem de ter ao menos 1 centavo por parcela',
  TERMINO_ANTES: 'O término tem de ser igual ou depois do primeiro vencimento',
  SEM_SERIE: 'Este lançamento não faz parte de uma série',
  MIME_NAO_ACEITO: 'Envie um PDF ou uma imagem (JPEG, PNG ou WebP)',
  ARQUIVO_VAZIO: 'O arquivo está vazio',
  INDISPONIVEL: 'Não foi possível guardar o arquivo agora. Tente novamente',
});

export const MENSAGENS_DO_UPLOAD = Object.freeze({
  NAO_MULTIPART: 'Envie o comprovante como multipart/form-data (campo "arquivo")',
  SEM_ARQUIVO: 'Envie o comprovante no campo "arquivo"',
  TAMANHO_EXCEDIDO: 'O comprovante passa do tamanho máximo',
});
