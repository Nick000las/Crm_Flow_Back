/**
 * @file O que nunca sai no log nem no monitoramento de erros: padrões de texto e nomes de campo.
 */
export const OCULTO = '[oculto]';

/** Campos com dado pessoal ou conteúdo de cliente: o valor sai oculto, seja qual for o tipo. */
export const CAMPOS_PESSOAIS =
  /^(e-?mails?|(.*_)?telefones?|celular|phone(_?number)?|whatsapp|wa_id|cpf|cnpj|documento|nome(_?completo)?|endereco|textos?|conteudo|mensagem|legenda|resumo|busca|corpo|body|headers|query|ip|remoteAddress)$/i;

/** Campos com segredo. Número passa: `tokensEntrada` é contagem, não credencial. */
export const CAMPOS_SECRETOS =
  /token|secret|segredo|senha|password|^pass$|authorization|cookie|api_?key|app_?key|dsn/i;

export const LIMITES_DO_LOG = Object.freeze({
  PROFUNDIDADE: 5,
  ITENS: 50,
  CAUSAS: 3,
  TEXTO: 8_000,
});

/** Nomes de parâmetro da URL cujo valor é segredo ou dado de cliente. */
const PARAMETROS =
  'busca|filtros|q|termo|nome|e-?mail|telefone|celular|cpf|cnpj|documento|token|access_token|refresh_token|id_token|input_token|code|state|senha|password|secret|client_secret|key|api_key|signature|x-amz-[a-z-]+|hub\\.verify_token|hub\\.challenge';

/** O mesmo, para conferir um nome de parâmetro já separado da URL. */
export const PARAMETRO_OCULTO = new RegExp(`^(?:${PARAMETROS})$`, 'i');

/**
 * Trocas em ordem: as que dependem de contexto (Prisma, Postgres, URL) antes das genéricas.
 * O telefone solto vai de 10 a 14 dígitos: ids da Meta (15 ou mais) continuam no log.
 */
export const TROCAS = Object.freeze([
  // O Prisma cola os argumentos da chamada na mensagem: fica só a última linha, o motivo.
  [/Invalid `[^`]*` invocation[\s\S]*\n(?=[^\n]*\S\s*$)/g, 'Chamada do Prisma falhou: '],
  // Postgres: valor da chave repetida, linha recusada e valor com formato inválido.
  [/(Key \([^)]*\)=)\((?:[^)]|\)(?! (?:already|is|conflicts)))*\)/g, `$1(${OCULTO})`],
  [/(Failing row contains )\([\s\S]*\)/g, `$1(${OCULTO})`],
  [/(invalid input (?:syntax for|value for)[^:]*: )(\\?")[\s\S]*?\2/g, `$1${OCULTO}`],
  // Link público: o que vem depois do recurso é o token.
  [/(\/public\/[^/\s?"'`]+)\/[^\s"'`]+/g, `$1/${OCULTO}`],
  [new RegExp(`([?&](?:${PARAMETROS})=)[^&\\s"'\`]*`, 'gi'), `$1${OCULTO}`],
  // Usuário e senha dentro de URL de conexão.
  [/([a-z][a-z0-9+.-]*:\/\/)[^\s/@"'`]*(?::[^\s@"'`]*)?@/gi, `$1${OCULTO}@`],
  [/\b(Bearer|Basic)\s+[\w.~+/=-]+/gi, `$1 ${OCULTO}`],
  [/\beyJ[\w-]+\.[\w-]+(?:\.[\w-]*)?/g, OCULTO],
  [/\b(?:EAA[A-Za-z0-9]{20,}|(?:sk|gsk)[-_][\w-]{16,}|ya29\.[\w-]+|GOCSPX-[\w-]+)/g, OCULTO],
  // O id de mensagem do WhatsApp é um base64 que carrega o telefone.
  [/\bwamid\.[\w+/=-]+/g, OCULTO],
  // O `(?<!)` inicial evita tentar de cada letra de um texto longo sem `@`.
  [/(?<![\w.!#$&'*+/=?^{|}~-])[\w.!#$&'*+/=?^{|}~-]+(?:@|%40)[\w-]+(?:\.[\w-]+)+/gi, OCULTO],
  [/(?<![\w-])\d{3}\.\d{3}\.\d{3}-\d{2}(?![\w-])/g, OCULTO],
  [/(?<![\w-])\d{2}\.\d{3}\.\d{3}(?:\/|%2F)\d{4}-\d{2}(?![\w-])/gi, OCULTO],
  [/(?:\+|%2B)\d[\d\s().-]{6,18}\d(?![\w-])/gi, OCULTO],
  [/(?<![\w-])(?:55[\s.-]?)?\(?\d{2}\)?[\s.-]?9?\d{4}[\s.-]\d{4}(?![\w-])/g, OCULTO],
  [/(?<![\w-])\d{10,14}(?![\w-])/g, OCULTO],
]);
