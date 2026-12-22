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
  /** O texto livre da categoria "Outro" (decisão do dono, 20/12). */
  DETALHE_DA_CATEGORIA: 120,
  OBSERVACAO: 1000,
  /** Movimentos de um extrato importado de uma vez (M7.2). */
  MAX_LINHAS_DO_EXTRATO: 5000,
  /** Datas do extrato a menos de 3 dias do vencimento viram sugestão de par (decisão do dono, 20/12). */
  TOLERANCIA_DO_PAR_EM_DIAS: 3,
  MAX_SUGESTOES: 3,
  NOME_DO_ARQUIVO: 255,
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

/**
 * As categorias "Outro" (decisão do dono, 20/12): não são arquivadas, e o lançamento nelas leva o
 * texto livre `categoriaDetalhe`.
 */
export const CHAVES_DO_OUTRO = Object.freeze(['outras_receitas', 'outras_despesas']);

/** Comissão e repasse (M7.4). */
export const COMISSAO = Object.freeze({
  TIPO_DE_REGRA: `${MODULO_FINANCEIRO}.comissao`,
  CATEGORIA_CHAVE: 'comissoes',
  MAX_PROFISSIONAIS_POR_CONTA: 20,
  MAX_DIAS_DO_VENCIMENTO: 365,
  /** Percentuais com até 2 casas: a conta usa centésimos de ponto inteiros. */
  CENTESIMOS: 100,
  PARTE_INTEIRA: 100,
  EXEMPLO: { VALOR_CENTAVOS: 100_000, CUSTO_CENTAVOS: 20_000, PERCENTUAL: 10 },
});

export const TIPOS_DE_CLASSIFICACAO = Object.freeze({
  ESPECIALIDADE: 'especialidade',
  CONVENIO: 'convenio',
});

export const TIPOS_DE_CALCULO = Object.freeze({ PERCENTUAL: 'percentual', FIXO: 'fixo' });

export const VENCIMENTOS_DA_COMISSAO = Object.freeze({
  MESMO_DIA: 'mesmo_dia',
  DIAS_DEPOIS: 'dias_depois',
  DIA_DO_MES_SEGUINTE: 'dia_do_mes_seguinte',
});

/**
 * `pendente`: o pagamento de origem foi estornado depois de a comissão ser paga, ou (`excedente`)
 * o desconto que quitou a conta deixou a comissão já gerada maior que a devida.
 */
export const ESTADOS_DA_COMISSAO = Object.freeze({
  GERADA: 'gerada',
  CANCELADA: 'cancelada',
  PENDENTE: 'pendente',
  RESOLVIDA: 'resolvida',
});

export const MENSAGENS_DA_COMISSAO = Object.freeze({
  PROFISSIONAL_NAO_ENCONTRADO: 'Profissional não encontrado',
  PROFISSIONAL_REPETIDO: 'Já existe um profissional com este nome ou ligado a este usuário',
  PROFISSIONAL_INVALIDO: 'Profissional não encontrado ou arquivado',
  USUARIO_INVALIDO: 'Usuário não encontrado',
  CLASSIFICACAO_NAO_ENCONTRADA: 'Especialidade ou convênio não encontrado',
  CLASSIFICACAO_REPETIDA: 'Já existe um cadastro com este nome',
  ESPECIALIDADE_INVALIDA: 'Especialidade não encontrada ou arquivada',
  CONVENIO_INVALIDO: 'Convênio não encontrado ou arquivado',
  CATEGORIA_INVALIDA: 'Categoria de receita não encontrada ou arquivada',
  SO_A_RECEBER: 'Só a conta a receber gera comissão',
  PESSOA_REPETIDA: 'A mesma pessoa aparece mais de uma vez',
  PARTES: 'As partes têm de somar 100%',
  COMISSAO_NAO_ENCONTRADA: 'Comissão não encontrada',
  NAO_PENDENTE: 'Esta comissão não está pendente',
  CANCELADA_NAO_VOLTA: 'Esta comissão foi cancelada: o pagamento que a gerou foi estornado',
});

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
  DETALHE_OBRIGATORIO: 'Descreva a categoria "Outro" no texto livre',
  DETALHE_SO_NO_OUTRO: 'O texto livre é só para a categoria "Outro"',
  OUTRO_NAO_ARQUIVA: 'A categoria "Outro" não pode ser arquivada',
  RECORRENCIA_ANTIGA: 'Na recorrência, o primeiro vencimento pode ser no máximo 1 mês antes de hoje',
  CONTA_INVALIDA: 'Conta não encontrada ou arquivada',
  PESSOA_INVALIDA: 'Pessoa não encontrada no CRM',
  COM_BAIXA_SO_DESCRITIVO:
    'Este lançamento tem baixa: estorne as baixas antes de mudar valor, vencimento ou comissão',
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

/** Conciliação do extrato (M7.2). */
export const MENSAGENS_DO_EXTRATO = Object.freeze({
  VAZIO: 'O arquivo está vazio',
  SEM_MOVIMENTOS: 'Nenhum movimento encontrado no arquivo',
  MUITAS_LINHAS: 'O extrato passa de 5000 movimentos: envie por períodos menores',
  ASPAS_ABERTAS: 'O CSV tem aspas abertas sem fechar: confira o arquivo',
  MOVIMENTO_INVALIDO: 'Data ou valor ilegível no extrato',
  CSV_SEM_COLUNAS:
    'O CSV precisa de uma coluna de data, uma de descrição (ou histórico) e uma de valor, na primeira linha',
  NAO_MULTIPART: 'Envie o extrato como multipart/form-data (campo "arquivo")',
  SEM_ARQUIVO: 'Envie o extrato no campo "arquivo"',
  TAMANHO_EXCEDIDO: 'O extrato passa do tamanho máximo',
  LINHA_NAO_ENCONTRADA: 'Linha do extrato não encontrada',
  LINHA_CONCILIADA: 'Esta linha já está conciliada',
  LINHA_IGNORADA: 'Esta linha está ignorada: reabra antes de conciliar',
  LINHA_NAO_CONCILIADA: 'Esta linha não está conciliada',
  LINHA_NAO_PENDENTE: 'Só uma linha pendente pode ser ignorada',
  LINHA_NAO_IGNORADA: 'Esta linha não está ignorada',
  NATUREZA_DA_LINHA: 'Entrada concilia com lançamento a receber, e saída com a pagar',
  VALOR_DA_BAIXA: 'O valor da baixa tem de ser igual ao da linha do extrato',
  CONTA_DA_BAIXA: 'A baixa é de outra conta',
  BAIXA_ESTORNADA: 'Esta baixa foi estornada',
  BAIXA_JA_CONCILIADA: 'Esta baixa já está conciliada com outra linha',
  LINHA_MUDOU: 'A linha mudou enquanto era conciliada: recarregue e tente de novo',
});

/**
 * O financeiro da plataforma (M7.3): onde o pagamento de um cliente é lançado (decisão do dono,
 * 21/12). A conta é achada pela `chave`, então o DONO pode renomeá-la.
 */
export const CONTA_DA_PLATAFORMA = Object.freeze({
  chave: 'recebimentos_clientes',
  nome: 'Recebimentos de clientes',
  categoriaChave: 'venda_servico',
  descricao: 'Assinatura',
  semNome: '(sem nome)',
  origem: 'cobranca',
});
