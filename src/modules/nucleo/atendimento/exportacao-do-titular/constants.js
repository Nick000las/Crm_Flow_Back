/**
 * @file Constantes da exportação das conversas de um titular (S2-G11, LGPD: acesso e portabilidade).
 */

/** Estados do pedido (CHECK da migration 0202). */
export const ESTADOS_DA_EXPORTACAO = Object.freeze({
  PENDENTE: 'pendente',
  PRONTA: 'pronta',
  FALHOU: 'falhou',
});

/** Códigos de falha gravados em `erro_codigo` (estáveis, sem mensagem de erro interna). */
export const ERROS_DA_EXPORTACAO = Object.freeze({
  ARMAZENAMENTO_INDISPONIVEL: 'ARMAZENAMENTO_INDISPONIVEL',
  EXPORTACAO_GRANDE_DEMAIS: 'EXPORTACAO_GRANDE_DEMAIS',
  INTERROMPIDA: 'INTERROMPIDA',
  FALHA_INTERNA: 'FALHA_INTERNA',
});

/**
 * Um pedido por titular a cada janela de uma hora. Conta o pedido `pendente`, o `pronta` e a falha
 * causada pelo próprio pedido (`EXPORTACAO_GRANDE_DEMAIS`: tentar de novo falharia igual). Falha de
 * infraestrutura (armazenamento indisponível, geração interrompida, falha interna) NÃO conta: o
 * titular tenta de novo na hora. Nenhum pedido simultâneo duplica, pela trava por pessoa no banco.
 */
export const LIMITE_DE_EXPORTACAO = Object.freeze({
  JANELA_SEGUNDOS: 60 * 60,
  PEDIDOS_POR_JANELA: 1,
});

/** Códigos de falha que contam no limite (causados pelo próprio pedido). */
export const ERROS_QUE_CONTAM_NO_LIMITE = Object.freeze([
  ERROS_DA_EXPORTACAO.EXPORTACAO_GRANDE_DEMAIS,
]);

/** Milissegundos em um segundo. */
export const MS_POR_SEGUNDO = 1000;

/** Um pedido `pendente` por mais de 30 min foi interrompido (ex.: o processo reiniciou). */
export const TEMPO_LIMITE_DA_GERACAO_SEGUNDOS = 30 * 60;

/** Validade do arquivo no armazenamento (dias); o job de retenção do core apaga depois. */
export const RETENCAO_DO_ARQUIVO_DIAS = 7;

/** Validade da URL assinada de download (segundos). Curta de propósito. */
export const TTL_DA_URL_DE_DOWNLOAD_SEGUNDOS = 120;

/** Itens na listagem de pedidos do titular. */
export const LIMITE_DA_LISTAGEM = 20;

/** Modulo dono do arquivo no armazenamento (autoriza a leitura pelo gancho do atendimento). */
export const MODULO_DO_ARQUIVO = 'atendimento';

/** Tipo MIME do arquivo gerado (aceito por `TIPOS_SOB_PEDIDO` do armazenamento). */
export const MIME_DA_EXPORTACAO = 'application/json';

/** Nome do arquivo entregue ao titular (sem dado pessoal). */
export const NOME_DO_ARQUIVO = 'exportacao-titular.json';

/** Versão do formato do JSON. Aumente ao mudar a forma do arquivo. */
export const VERSAO_DO_FORMATO = 1;

/** Nome do formato no cabeçalho do JSON. */
export const FORMATO_DA_EXPORTACAO = 'crm-flow.exportacao-do-titular';

/** Ação gravada no `audit_log` a cada pedido. */
export const AUDITORIA_DA_EXPORTACAO = Object.freeze({
  ACAO: 'exportacao_titular',
  ACAO_DOWNLOAD: 'exportacao_titular_download',
  ENTIDADE: 'atendimento',
});

/** Direção mostrada ao titular (no banco é `entrada` e `saida`). */
export const DIRECAO_NO_ARQUIVO = Object.freeze({
  entrada: 'recebida',
  saida: 'enviada',
});

/**
 * O que entra no arquivo e o que fica de fora. Fica aqui para a decisão ser lida no código.
 *
 * - Entra: o titular (id no CRM e se foi anonimizado), os contatos dele no canal (identificador
 *   do WhatsApp, nome de perfil, telefone e se está bloqueado), as conversas ligadas a ele, e em
 *   cada conversa as mensagens (texto, transcrição de áudio, tipo, direção, data) e os metadados
 *   do arquivo de mídia (tipo e tamanho), sem o conteúdo binário.
 * - Fica de fora: notas internas da equipe (são da empresa, não do titular), quem atendeu
 *   (equipe), rodadas e rascunhos do bot, chamadas de ferramentas, leitura de imagem e de
 *   documento (derivadas do arquivo, que o titular já tem), uso de IA,
 *   transbordos, tokens e segredos de canal, e qualquer dado de outro titular.
 */
export const ESCOPO_DA_EXPORTACAO = Object.freeze({
  ENTRA: Object.freeze([
    'titular',
    'contatos_do_canal',
    'conversas',
    'mensagens',
    'transcricoes',
    'metadados_de_midia',
  ]),
  FICA_DE_FORA: Object.freeze([
    'notas_da_equipe',
    'atendente',
    'rodadas_do_bot',
    'rascunhos_do_bot',
    'chamadas_de_ferramentas',
    'leitura_de_imagem',
    'leitura_de_documento',
    'uso_de_ia',
    'transbordos',
    'segredos_do_canal',
    'conteudo_binario_da_midia',
  ]),
});
