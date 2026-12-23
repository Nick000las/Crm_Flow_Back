/**
 * @file Constantes dos documentos da base de conhecimento (S2-C01, BC-03): tipos, limites,
 * estados, motivos de erro, fila do processamento, divisão em trechos, embeddings e busca.
 * Os valores fechados espelham os CHECKs da migration 0121: mudar um é mudar o outro.
 */

const BYTES_POR_MB = 1_024 * 1_024;

/** `documentos_conhecimento.tipo`, com o MIME guardado no C5 e a extensão esperada. */
export const TIPOS_DE_DOCUMENTO = Object.freeze({
  pdf: Object.freeze({ mime: 'application/pdf', extensao: 'pdf' }),
  docx: Object.freeze({
    mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    extensao: 'docx',
  }),
  txt: Object.freeze({ mime: 'text/plain', extensao: 'txt' }),
});

/** MIMEs que o C5 só aceita quando a base de conhecimento pede (`tiposSobPedido`). */
export const MIMES_SOB_PEDIDO = Object.freeze([
  TIPOS_DE_DOCUMENTO.docx.mime,
  TIPOS_DE_DOCUMENTO.txt.mime,
]);

/** `documentos_conhecimento.estado`. */
export const ESTADOS_DO_DOCUMENTO = Object.freeze({
  ENVIADO: 'enviado',
  PROCESSANDO: 'processando',
  PRONTO: 'pronto',
  ERRO: 'erro',
});

/** `documentos_conhecimento.motivo_erro` (lista fechada; a tela traduz). */
export const MOTIVOS_DE_ERRO = Object.freeze({
  /** O original sumiu do armazenamento (C5) ou não abre. */
  ARQUIVO_INDISPONIVEL: 'arquivo_indisponivel',
  /** O arquivo não abre como o tipo detectado (PDF ou DOCX quebrado, texto binário). */
  ARQUIVO_CORROMPIDO: 'arquivo_corrompido',
  PROTEGIDO_POR_SENHA: 'protegido_por_senha',
  /** Nada de texto extraível (PDF só de imagem, documento vazio). */
  SEM_TEXTO: 'sem_texto',
  /** Páginas, caracteres ou trechos acima do limite. */
  MUITO_GRANDE: 'muito_grande',
  /** Sem `IA_MODELO_EMBEDDINGS`/chave, ou modelo fora da tabela de preços. */
  IA_NAO_CONFIGURADA: 'ia_nao_configurada',
  /** `podeUsarIA` barrou (IA desligada, sem teto ou teto do mês atingido). */
  IA_BLOQUEADA: 'ia_bloqueada',
  /** O provedor de embeddings falhou em todas as tentativas. */
  FALHA_NA_IA: 'falha_na_ia',
  /** Não deu para pôr o job na fila (Redis fora): reprocesse depois. */
  FILA_INDISPONIVEL: 'fila_indisponivel',
  /** Erro inesperado na última tentativa. */
  FALHA_INTERNA: 'falha_interna',
});

/** Limites do envio (validados no service; o multipart corta no `TAMANHO_MAXIMO_BYTES + 1`). */
export const LIMITES_DOS_DOCUMENTOS = Object.freeze({
  TAMANHO_MAXIMO_BYTES: 10 * BYTES_POR_MB,
  TAMANHO_MAXIMO_MB: 10,
  DOCUMENTOS_POR_TENANT: 100,
  NOME_MAXIMO: 200,
  /** PDF acima disso não é processado (`muito_grande`). */
  PAGINAS_MAXIMAS: 300,
  /** Texto extraído acima disso não é processado (`muito_grande`). */
  CARACTERES_MAXIMOS: 2_000_000,
  /** Trechos acima disso não são processados (`muito_grande`). */
  TRECHOS_MAXIMOS: 1_500,
  /** Teto da descompressão de cada parte do DOCX (protege contra ZIP-bomba). */
  DESCOMPRIMIDO_MAXIMO_BYTES: 50 * BYTES_POR_MB,
  /** Reprocessar um documento parado em `enviado`/`processando` só depois disso. */
  PROCESSAMENTO_TRAVADO_MS: 15 * 60 * 1_000,
});

/**
 * O PDF é extraído num processo à parte (`extracao/pdf-isolado.js`), com prazo e memória próprios: um
 * arquivo feito para travar ou encher a memória não derruba o worker.
 */
export const ISOLAMENTO_DO_PDF = Object.freeze({
  PRAZO_MS: 90_000,
  /** Teto do processo inteiro (o Node parado já ocupa cerca de 170 MB dele), imposto pelo kernel. */
  MEMORIA_MB: 768,
  HEAP_MB: 384,
  /** Descritor por onde o texto volta: a saída padrão não é usada, uma biblioteca pode escrever nela. */
  DESCRITOR_DA_SAIDA: 3,
  MARCA_DE_INICIO: '>',
  /** Acima do `CARACTERES_MAXIMOS` com folga para o escape do JSON. */
  SAIDA_MAXIMA: 5_000_000,
});

/** Divisão em trechos (tokens estimados por `CARACTERES_POR_TOKEN`). */
export const DIVISAO = Object.freeze({
  ALVO_TOKENS: 400,
  MAXIMO_TOKENS: 500,
  SOBREPOSICAO_TOKENS: 60,
  /** Estimativa conservadora para português (o `usage` real do provedor vai para o C6). */
  CARACTERES_POR_TOKEN: 4,
});

/** Embeddings (D-S2-5: OpenAI `text-embedding-3-small`, 1.536 dimensões). */
export const EMBEDDINGS = Object.freeze({
  DIMENSOES: 1_536,
  /** Textos por chamada ao provedor. */
  LOTE: 64,
  /** Tentativas por lote, só para falha transitória (rede, 429, 5xx). */
  TENTATIVAS_POR_LOTE: 3,
  ESPERA_INICIAL_MS: 1_000,
  FATOR_DA_ESPERA: 2,
});

/** Fila do processamento: um job por documento e versão. */
export const FILA_DE_DOCUMENTOS = Object.freeze({
  NOME: 'atendimento-conhecimento-documentos',
  JOB: 'processar-documento',
  PREFIXO_DO_JOB: 'doc_',
  TENTATIVAS: 3,
  ESPERA_INICIAL_MS: 30_000,
  MANTER_CONCLUIDOS: 500,
  MANTER_FALHOS: 2_000,
  CONCORRENCIA: 1,
  /** Extrair e gerar embeddings de um documento grande passa dos 30 s padrão do BullMQ. */
  TRAVA_MS: 120_000,
  TIMEOUT_ENFILEIRAR_MS: 3_000,
});

/** Busca por similaridade. */
export const BUSCA = Object.freeze({
  LIMITE_PADRAO: 5,
  LIMITE_MAXIMO: 20,
  /** Candidatos do HNSW por busca (o padrão do pgvector é 40). */
  EF_SEARCH: 100,
  CASAS_DA_PONTUACAO: 4,
  BASE_DECIMAL: 10,
});

/** Leitura do original pelo C5 no job. */
export const LEITURA_DO_ARQUIVO = Object.freeze({ TIMEOUT_MS: 30_000 });

/** Mensagens públicas das respostas de erro. */
/**
 * S2-C05: categoria do documento na base (`documentos_conhecimento.categoria`, CHECK da 0160). A
 * busca prefere FAQ e política; `geral` é o padrão. Preço e composição vêm do catálogo, não daqui.
 */
export const CATEGORIAS_DO_DOCUMENTO = Object.freeze({
  FAQ: 'faq',
  POLITICA: 'politica',
  GERAL: 'geral',
});

/**
 * S2-C05: a validade é uma data de calendário (AAAA-MM-DD) que vence no fim do dia. O fuso é o do
 * dia do produto (sem horário de verão desde 2019, então o deslocamento é fixo).
 */
export const VALIDADE_DO_DOCUMENTO = Object.freeze({
  FUSO: 'America/Sao_Paulo',
  DESLOCAMENTO_FIM_DO_DIA: '-03:00',
  ANO_MINIMO: 2000,
  ANO_MAXIMO: 2100,
});

/** Linhas por página da trilha de auditoria (S3-F07). */
export const PAGINA_DA_TRILHA = 30;

export const MENSAGENS_DOS_DOCUMENTOS = Object.freeze({
  TRECHO_NAO_ENCONTRADO: 'Trecho não encontrado: o documento pode ter sido reprocessado',
  CURSOR_INVALIDO: 'Página inválida: recarregue a lista',
  NAO_MULTIPART: 'Envie o documento como multipart/form-data (campo "arquivo")',
  SEM_ARQUIVO: 'Envie o documento no campo "arquivo"',
  VAZIO: 'O documento está vazio',
  GRANDE: 'O documento passa de 10 MB',
  TIPO_NAO_ACEITO: 'Envie um PDF, DOCX ou TXT',
  EXTENSAO_NAO_BATE: 'A extensão do arquivo não corresponde ao conteúdo',
  PROTEGIDO: 'Documento protegido por senha (ou .doc antigo): salve sem senha, como DOCX ou PDF',
  DUPLICADO: 'Este documento já está na base de conhecimento',
  LIMITE_DE_DOCUMENTOS: 'A base de conhecimento chegou ao limite de 100 documentos',
  NAO_ENCONTRADO: 'Documento não encontrado',
  EM_PROCESSAMENTO: 'O documento já está sendo processado',
  ARMAZENAMENTO_INDISPONIVEL: 'Não foi possível guardar o documento agora. Tente novamente',
  VALIDADE_INVALIDA: 'Informe uma data de validade válida (AAAA-MM-DD)',
  CATEGORIA_INVALIDA: 'Escolha FAQ, Política ou Geral',
});
