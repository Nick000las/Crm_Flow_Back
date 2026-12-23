/**
 * @file Opções do pino da API: tudo que passa pelo log sai redigido, e log de nível `error` vai
 * também para o monitoramento.
 */
import { capturarErro } from './monitoramento.js';
import { redigirErro, redigirTexto, redigirValor } from './redacao.js';

const NIVEL_ERROR = 50;

/** Têm serializador próprio e são objetos enormes do Fastify: não dá para percorrer. */
const COM_SERIALIZADOR = new Set(['req', 'res', 'err']);

/** @param {Record<string, unknown>} objeto */
function redigirCampos(objeto) {
  const proprios = Object.entries(objeto).filter(([campo]) => COM_SERIALIZADOR.has(campo));
  const demais = Object.entries(objeto).filter(([campo]) => !COM_SERIALIZADOR.has(campo));

  return {
    .../** @type {object} */ (redigirValor(Object.fromEntries(demais))),
    ...Object.fromEntries(proprios),
  };
}

/** @this {any} @param {any[]} args @param {Function} metodo @param {number} nivel */
function aoRegistrar(args, metodo, nivel) {
  // `log.error(erro)` usaria a mensagem crua do erro como texto do log.
  const [primeiro, ...resto] =
    args[0] instanceof Error
      ? [{ err: args[0] }, args[1] ?? redigirErro(args[0]).message, ...args.slice(1 + 1)]
      : args;
  const saida = [
    typeof primeiro === 'string' ? redigirTexto(primeiro) : primeiro,
    ...resto.map((item) => redigirValor(item)),
  ];

  if (nivel >= NIVEL_ERROR) {
    const texto = saida.find((item) => typeof item === 'string');

    capturarErro(primeiro?.err, { texto, requestId: this.bindings?.().reqId });
  }

  return metodo.apply(this, saida);
}

/**
 * @param {object} base  opções do pino de quem chama
 * @returns {object}
 */
export function opcoesDeLogSeguras(base) {
  const { serializers, formatters, hooks } = /** @type {any} */ (base);

  return {
    ...base,
    serializers: { ...serializers, err: (erro) => redigirErro(erro) },
    formatters: { ...formatters, log: redigirCampos },
    hooks: { ...hooks, logMethod: aoRegistrar },
  };
}
