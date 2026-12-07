/**
 * @file Decide o que fazer com o erro da Meta na criação do template (S1-F01, C10): rejeitar com
 * motivo em português ou manter o rascunho e pedir nova tentativa. A classificação vem do C9.
 */

/**
 * Códigos do C9 que dizem que o problema é do template (a Meta recusou o conteúdo): o template
 * fica `rejeitado`, com motivo. Qualquer outro (rede, token, conta, canal, 5xx) é do canal ou da
 * Meta fora do ar: o template segue como está e a tela pede nova tentativa.
 */
const CODIGOS_DE_REJEICAO = Object.freeze([
  'mensagem_invalida',
  'template_invalido',
  'limite_da_meta',
]);

/**
 * `error_subcode` da Meta (3º pedaço do `codigoExterno`, `meta:100:2388023`) → motivo. A conferir
 * com a Meta em produção; subcódigo fora da lista usa o motivo geral do código do C9.
 */
const SUBCODIGOS_DE_NOME_REPETIDO = Object.freeze(['2388023', '2388024']);
const MOTIVO_DE_NOME_REPETIDO = 'Já existe na Meta um template com este nome neste idioma.';

const MOTIVO_POR_CODIGO = Object.freeze({
  mensagem_invalida:
    'A Meta recusou o formato do template. Revise nome, texto, variáveis e botões e envie de novo.',
  template_invalido:
    'A Meta recusou o template. Revise nome, texto, variáveis e botões e envie de novo.',
  limite_da_meta: 'A conta atingiu o limite de templates da Meta. Apague algum e tente de novo.',
});

/**
 * @param {{ codigo: string, codigoExterno?: string }} erro  `ErroDoCanal` do adaptador
 * @returns {{ rejeitar: true, motivo: string, erroCodigo: string, erroExterno: string | null }
 *   | { rejeitar: false, erroCodigo: string, erroExterno: string | null }}
 */
export function decidirDoErroDaMeta(erro) {
  const erroExterno = erro.codigoExterno ?? null;
  const base = { erroCodigo: erro.codigo, erroExterno };

  if (!CODIGOS_DE_REJEICAO.includes(erro.codigo)) {
    return { rejeitar: false, ...base };
  }

  const subcodigo = erroExterno?.split(':')[2] ?? '';
  const motivo = SUBCODIGOS_DE_NOME_REPETIDO.includes(subcodigo)
    ? MOTIVO_DE_NOME_REPETIDO
    : MOTIVO_POR_CODIGO[/** @type {keyof typeof MOTIVO_POR_CODIGO} */ (erro.codigo)];

  return { rejeitar: true, motivo, ...base };
}
