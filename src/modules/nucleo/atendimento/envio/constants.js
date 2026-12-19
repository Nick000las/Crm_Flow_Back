/**
 * @file Constantes do envio de mensagens (S1-A02): estados do envio, tipo `interativo`, quem envia
 * pela rota do inbox e as mensagens de erro do serviço; e da fila de envio (S1-A03): tentativas,
 * prazo do incerto e limite por número.
 */
import { ROLES } from '#shared/constants/index.js';

import { TIPOS_DE_MIDIA_DE_SAIDA, TIPOS_DE_SAIDA } from '../canais/constants.js';
import { TIPOS_DA_MENSAGEM } from '../constants.js';

/**
 * Ficam aqui, e não em `../constants.js`, para o S1-A02 não mexer no arquivo
 * comum do módulo. Os valores fechados espelham os CHECKs da migration 0074:
 * mudar um é mudar o outro.
 */

/** `mensagens.envio_estado` (0074, decisão 8 do C9). */
export const ESTADOS_DO_ENVIO = Object.freeze({
  /** Gravada e ainda não foi à Meta (ou voltou para repetir, S1-A03). */
  PENDENTE: 'pendente',
  /** Um processo tomou posse e chamou o adaptador. */
  ENVIANDO: 'enviando',
  /** A Meta devolveu o id (`external_id`). */
  ENVIADO: 'enviado',
  /** Falha definitiva: o código do C9 está em `erro_codigo`. */
  FALHOU: 'falhou',
});

/** `mensagens.tipo` dos botões e da lista (0074). */
export const TIPO_INTERATIVO = 'interativo';

/** `mensagem.tipo` (C9) → `mensagens.tipo`. Mídia usa o próprio `mensagem.midia`. */
export const TIPO_GRAVADO_DA_SAIDA = Object.freeze({
  [TIPOS_DE_SAIDA.TEXTO]: TIPOS_DA_MENSAGEM.TEXTO,
  [TIPOS_DE_SAIDA.BOTOES]: TIPO_INTERATIVO,
  [TIPOS_DE_SAIDA.LISTA]: TIPO_INTERATIVO,
  [TIPOS_DE_SAIDA.TEMPLATE]: TIPOS_DA_MENSAGEM.TEMPLATE,
});

/** `mensagem.midia` (C9) → `mensagens.tipo`. */
export const TIPO_GRAVADO_DA_MIDIA = Object.freeze({
  [TIPOS_DE_MIDIA_DE_SAIDA.IMAGEM]: TIPOS_DA_MENSAGEM.IMAGEM,
  [TIPOS_DE_MIDIA_DE_SAIDA.AUDIO]: TIPOS_DA_MENSAGEM.AUDIO,
  [TIPOS_DE_MIDIA_DE_SAIDA.VIDEO]: TIPOS_DA_MENSAGEM.VIDEO,
  [TIPOS_DE_MIDIA_DE_SAIDA.DOCUMENTO]: TIPOS_DA_MENSAGEM.DOCUMENTO,
});

/**
 * Tipos que a rota de mensagens aceita. Template fica fora: tem rota própria
 * (S1-F04), que passa pelo C10 para conferir aprovação e variáveis.
 */
export const TIPOS_DA_ROTA_DE_ENVIO = Object.freeze([
  TIPOS_DE_SAIDA.TEXTO,
  TIPOS_DE_SAIDA.BOTOES,
  TIPOS_DE_SAIDA.LISTA,
  TIPOS_DE_SAIDA.MIDIA,
]);

/**
 * Quem envia pela rota do inbox. MASTER fica de fora: é a equipe da
 * plataforma, não fala com o cliente da empresa (e não é usuário do tenant,
 * então não caberia em `mensagens.usuario_id`).
 */
export const PAPEIS_DO_ENVIO = Object.freeze([ROLES.DONO, ROLES.OPERADOR]);

/** `arquivos.estado` do C5 que pode ser enviado. */
export const ARQUIVO_DISPONIVEL = 'disponivel';

/**
 * Fila de envio (S1-A03, OPS-01): um job por mensagem de saída, com
 * `jobId` = `envio_<mensagemId>` (o BullMQ recusa `:` no id, então não é o
 * `envio:<id>` do C9). O job leva só `{ tenantId, mensagemId }`.
 */
export const FILA_DE_ENVIO = Object.freeze({
  NOME: 'atendimento-envio',
  JOB: 'enviar-mensagem',
  PREFIXO_DO_JOB: 'envio_',
  /** Tentativas pelo erro `transitorio` (o adiamento pelo limite e pelo incerto não conta). */
  TENTATIVAS: 8,
  /** Tipo do `backoff` do job: a espera é calculada pelo worker (`esperaDoEnvio`). */
  TIPO_DA_ESPERA: 'envio',
  /** Espera crescente: 2 s, 4 s, 8 s… até 5 min (ou o `tentarAposMs` do canal, se maior). */
  ESPERA_INICIAL_MS: 2_000,
  FATOR_DA_ESPERA: 2,
  ESPERA_MAXIMA_MS: 300_000,
  /** Quanto o servidor espera o Redis aceitar o job antes de dar a mensagem como falha. */
  TIMEOUT_ENFILEIRAR_MS: 3_000,
  MANTER_CONCLUIDOS: 1_000,
  MANTER_FALHOS: 5_000,
  CONCORRENCIA: 8,
  /** Ordem na conversa (S1-A04): de quanto em quanto o job confere se a anterior terminou. */
  ESPERA_DA_ANTERIOR_MS: 1_000,
  /**
   * Anterior `pendente` mais velha que isto é tida como perdida (job que sumiu do Redis) e não
   * trava mais a conversa. As 8 tentativas do transitório somam menos que isso.
   */
  IDADE_MAXIMA_DA_ANTERIOR_MS: 1_800_000,
});

/**
 * Prazo do envio `incerto` (decisão 2 do C9): se o webhook não trouxer o
 * status pela `referencia` em 2 min desde a posse, a fila marca `falhou` com
 * `resultado_incerto`. O reenvio é sempre manual (nova linha, nova chave).
 */
export const PRAZO_DO_INCERTO_MS = 120_000;

/**
 * Limite de envio por número (canal). A Cloud API aceita 80 mensagens por
 * segundo por número no nível padrão; ficamos na metade, com folga para o
 * que outros processos (lida, digitando, templates) mandam pelo mesmo número.
 * Janela fixa no Redis; quem passa do limite espera o fim da janela.
 */
export const LIMITE_POR_NUMERO = Object.freeze({
  MENSAGENS: 40,
  JANELA_MS: 1_000,
  /** Chaves no Redis: contagem da janela e pausa pedida pela Meta (429 com Retry-After). */
  CHAVE_DA_JANELA: 'atendimento:envio:taxa:',
  CHAVE_DA_PAUSA: 'atendimento:envio:pausa:',
});

/** Códigos do C9 (e o `erro_externo`) que a fila grava; não vêm do adaptador. */
export const CODIGOS_DA_FILA = Object.freeze({
  /** `incerto` que não se resolveu no prazo. */
  RESULTADO_INCERTO: 'resultado_incerto',
  /** Não deu para pôr na fila (Redis fora): a mensagem não saiu. */
  REDE: 'rede',
  /** Vem do adaptador (`transitorio`): com `tentarAposMs`, pausa o número inteiro. */
  LIMITE_TAXA: 'limite_taxa',
  /** `erro_externo` quando a fila não aceitou o job. */
  FILA_INDISPONIVEL: 'fila_indisponivel',
  /** `erro_externo` quando as tentativas do `transitorio` acabaram. */
  TENTATIVAS_ESGOTADAS: 'tentativas_esgotadas',
  /** M1: o tenant foi suspenso ou cancelado com a mensagem na fila; ela não sai nem repete. */
  TENANT_BLOQUEADO: 'tenant_bloqueado',
});

/**
 * Leitura e "digitando" (S1-A06, RESP-08). Tempo máximo que o envio espera o
 * aviso à Meta: passou disso, segue sem ele (o aviso nunca atrasa a mensagem).
 */
export const TEMPO_LIMITE_DO_AVISO_MS = 3000;

/**
 * Último `external_id` marcado como lido por conversa, no cache (Redis com
 * `REDIS_URL`). Evita repetir o "lida" da mesma mensagem recebida. Perder a
 * chave só faz repetir: é cache, não fonte da verdade.
 */
export const TTL_DA_LEITURA_SEGUNDOS = 86_400;

/** Mensagens das respostas de erro do serviço de envio (só códigos no log). */
export const MENSAGENS_DO_ENVIO = Object.freeze({
  CONVERSA_NAO_ENCONTRADA: 'Conversa não encontrada',
  MENSAGEM_INVALIDA: 'A mensagem não está no formato aceito pelo canal',
  NAO_SUPORTADO: 'O canal desta conversa não aceita este tipo de mensagem',
  MIDIA_INVALIDA: 'O arquivo não pode ser enviado por este canal',
  CANAL_NAO_SUPORTADO: 'O canal desta conversa não está disponível para envio',
  JANELA_FECHADA:
    'A janela de 24 horas desta conversa está fechada. Só é possível enviar um template aprovado.',
});

/**
 * Opt-out de marketing (S1-B05, C7/C10): recusa do template de marketing antes de gravar.
 */
export const MENSAGENS_DO_MARKETING = Object.freeze({
  RECUSADO: 'Esta pessoa não pode receber mensagens de marketing',
});

/** `categoria` do template (C10): só `marketing` passa pelo opt-out; `utility` não. */
export const CATEGORIAS_DE_TEMPLATE = Object.freeze({
  MARKETING: 'marketing',
  UTILIDADE: 'utility',
});

/** `details.motivo` da recusa de marketing: os do CRM (`podeReceberMarketing`) mais `sem_pessoa`. */
export const MOTIVO_SEM_PESSOA = 'sem_pessoa';

/** Motivo quando a API do CRM não responde: na dúvida, marketing não sai. */
export const MOTIVO_CRM_INDISPONIVEL = 'crm_indisponivel';

/**
 * Confirmação do opt-out (S1-B05, PRO-12, C7): sai pelo envio normal, logo depois do "PARAR" (a
 * janela de 24 h está aberta). Como voltar a receber: o sprint-1 não define um comando, então a
 * frase só diz que basta escrever de novo (a conversa segue aberta para atendimento).
 */
export const CONFIRMACAO_DO_OPT_OUT =
  'Pronto, você não vai mais receber nossas mensagens de divulgação. Se quiser voltar a recebê-las, é só nos avisar por aqui.';

/** Código do domínio da recusa por janela fechada (`details.codigo`); é o `fora_da_janela` do C9. */
export const CODIGO_DA_JANELA_FECHADA = 'fora_da_janela';

/**
 * Motivo do erro de entrega (S1-A05, OPS-07), em português para o atendente: uma frase curta, sem
 * jargão técnico, sem código da Meta. Chaves: a lista fechada `CODIGOS_DO_CANAL` (C9, que já tem o
 * `resultado_incerto` da fila de envio e o `fora_da_janela`) e os códigos que outros jobs gravam em
 * `mensagens.erro_codigo`: `midia_indisponivel` (job de mídia) e os da transcrição (S1-C05,
 * `MOTIVOS_DA_TRANSCRICAO`). O `tentativas_esgotadas` da fila vai só para `erro_externo`.
 */
export const MOTIVOS_DO_ERRO = Object.freeze({
  rede: 'Não foi possível conectar ao WhatsApp. Tente enviar de novo em instantes.',
  indisponivel: 'O WhatsApp não respondeu. Não foi possível confirmar o envio.',
  limite_taxa: 'Muitas mensagens em pouco tempo. Aguarde um pouco e tente de novo.',
  token_invalido:
    'A conexão com o WhatsApp expirou ou perdeu permissão. Peça a um administrador para reconectar o canal.',
  conta_restrita:
    'A conta do WhatsApp está bloqueada ou com pendência. Verifique a situação da conta.',
  canal_inativo: 'O canal do WhatsApp está desligado ou com erro. Reative-o nas configurações.',
  canal_nao_encontrado: 'O canal desta conversa não foi encontrado.',
  canal_nao_suportado: 'O tipo de canal desta conversa não é suportado pelo sistema.',
  fora_da_janela:
    'Passaram mais de 24 horas desde a última mensagem do cliente. Envie um modelo aprovado para retomar a conversa.',
  destinatario_invalido:
    'Este número não recebe mensagens pelo WhatsApp. Confira o telefone do cliente.',
  marketing_recusado: 'O cliente não aceita mensagens de marketing.',
  limite_da_meta:
    'O WhatsApp limitou o envio desta conta por causa da qualidade das mensagens. Tente mais tarde.',
  template_invalido: 'O modelo de mensagem não está disponível ou tem erro. Escolha outro modelo.',
  midia_invalida:
    'O arquivo não pode ser enviado. Escolha outro arquivo dentro do tamanho e do formato aceitos.',
  mensagem_invalida:
    'A mensagem não pôde ser enviada por causa de um erro de formato. Tente de novo; se continuar, avise o suporte.',
  nao_suportado: 'Este canal não aceita este tipo de mensagem.',
  resultado_incerto:
    'Não foi possível confirmar o envio. A mensagem pode ter chegado ao cliente; confira antes de reenviar.',
  midia_indisponivel:
    'O arquivo recebido não pôde ser carregado. Peça ao cliente para enviar de novo.',
  transcricao_acima_do_limite:
    'O áudio é longo demais para ser transcrito automaticamente. Ouça a gravação.',
  transcricao_falhou: 'Não foi possível transcrever este áudio. Ouça a gravação.',
});

/** Motivo para código que não está em `MOTIVOS_DO_ERRO` (código novo ou valor inesperado). */
export const MOTIVO_DO_ERRO_GENERICO =
  'Não foi possível enviar a mensagem. Tente de novo ou avise o suporte.';

/** Tipos de mídia que o atendente sobe pelo inbox (INB-09). Vídeo fica fora desta rota. */
export const MIDIAS_DO_UPLOAD = Object.freeze([
  TIPOS_DE_MIDIA_DE_SAIDA.IMAGEM,
  TIPOS_DE_MIDIA_DE_SAIDA.AUDIO,
  TIPOS_DE_MIDIA_DE_SAIDA.DOCUMENTO,
]);

/** Mensagens das respostas de erro do upload do atendente. */
export const MENSAGENS_DO_UPLOAD = Object.freeze({
  NAO_MULTIPART: 'Envie o arquivo como multipart/form-data (campo "arquivo")',
  SEM_ARQUIVO: 'Envie o arquivo no campo "arquivo"',
  MIME_NAO_ACEITO: 'Tipo de arquivo não aceito pelo canal desta conversa',
  TAMANHO_EXCEDIDO: 'O arquivo é maior que o limite do canal para este tipo',
  ARQUIVO_VAZIO: 'O arquivo está vazio',
  INDISPONIVEL: 'Não foi possível guardar o arquivo agora. Tente novamente',
});

// ---- Template pelo inbox (S1-F04, INB-12) -----------------------------------

/**
 * O mesmo template, com o mesmo texto, na mesma conversa, só sai uma vez a cada janela: duplo
 * clique, repetição da requisição ou duas abas não viram duas mensagens cobradas. Contador de
 * janela fixa do core (Redis; sem ele, por processo).
 */
export const ENVIO_REPETIDO = Object.freeze({
  JANELA_MS: 60_000,
  CHAVE: 'atendimento:envio:template:',
  /** `details.motivo` do 409. */
  MOTIVO: 'envio_repetido',
  MENSAGEM: 'Este template acabou de ser enviado nesta conversa. Aguarde um minuto para repetir.',
});

/** Valor usado só para o preparo da prévia nas posições sem valor; nunca é devolvido nem enviado. */
export const VALOR_DE_PREVIA = '-';

/** Teto do texto que o corpo da requisição aceita por variável (o preparo ainda corta). */
export const VALOR_NO_PEDIDO_MAX = 1_000;

/** `details.motivo` da recusa do envio do lembrete de tarefa (M6.3); o CRM os traduz em histórico. */
export const MOTIVOS_DO_LEMBRETE = Object.freeze({
  TELEFONE_INVALIDO: 'telefone_invalido',
  TEMPLATE_INDISPONIVEL: 'template_indisponivel',
  CANAL_INDISPONIVEL: 'canal_indisponivel',
  CONTATO_DE_OUTRA_PESSOA: 'contato_de_outra_pessoa',
});
