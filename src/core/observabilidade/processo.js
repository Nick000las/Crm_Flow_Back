/**
 * @file Partida da observabilidade em cada processo (API e workers): console redigido, erros no
 * monitoramento e queda registrada antes de sair.
 */
import process from 'node:process';

import { capturarErro, esvaziarMonitoramento, iniciarMonitoramento } from './monitoramento.js';
import { redigirValor, textoDoErro } from './redacao.js';

const CODIGO_DE_FALHA = 1;
const METODOS = /** @type {const} */ (['log', 'info', 'warn', 'error', 'debug']);
const PROTEGIDO = Symbol.for('flow-crm.console-protegido');

/** `relatarFalha` já mandou o erro com a pilha: o `console.error` dela não manda de novo. */
let jaCapturado = false;

/** @param {unknown} item */
const redigirArgumento = (item) => (item instanceof Error ? textoDoErro(item) : redigirValor(item));

/** Redige todo `console.*` do processo; `console.error` vai também para o monitoramento. */
export function protegerConsole() {
  const alvo = /** @type {any} */ (console);

  if (alvo[PROTEGIDO]) {
    return;
  }

  for (const metodo of METODOS) {
    const original = alvo[metodo];

    alvo[metodo] = (...args) => {
      if (metodo === 'error' && !jaCapturado) {
        const texto = args.filter((item) => typeof item === 'string').join(' ');

        capturarErro(
          args.find((item) => item instanceof Error),
          texto ? { texto } : {},
        );
      }

      original.apply(alvo, args.map(redigirArgumento));
    };
  }

  Object.defineProperty(alvo, PROTEGIDO, { value: true, configurable: true });
}

/** @param {string} texto */
function escreverSemCapturar(texto) {
  jaCapturado = true;

  try {
    console.error(texto);
  } finally {
    jaCapturado = false;
  }
}

/**
 * Loga só o texto (com o código do erro, sem a mensagem dele) e manda o erro, com a pilha, para
 * o monitoramento.
 *
 * @param {string} texto
 * @param {unknown} erro
 */
export function relatarFalha(texto, erro) {
  capturarErro(erro, { texto });
  escreverSemCapturar(texto);
}

/** Fim de linha de um processo: registra, espera o envio e sai com 1. @param {unknown} erro */
export async function encerrarComErro(erro) {
  capturarErro(erro, { texto: 'Processo encerrado por erro' });
  escreverSemCapturar(textoDoErro(erro));
  await esvaziarMonitoramento().catch(() => {});
  process.exit(CODIGO_DE_FALHA);
}

/**
 * Chame logo depois do `loadEnv()`. Exceção não tratada (e promise rejeitada sem `catch`)
 * continua derrubando o processo, como no padrão do Node, mas redigida e avisada.
 *
 * @param {string} servico  `api`, `worker-crm`, `worker-kanban`, `worker-atendimento`, `worker-agenda`
 * @param {{ SENTRY_DSN?: string, NODE_ENV?: string }} config
 */
export async function iniciarObservabilidade(servico, config) {
  protegerConsole();
  process.on('uncaughtException', (erro) => void encerrarComErro(erro));

  await iniciarMonitoramento({ dsn: config.SENTRY_DSN, ambiente: config.NODE_ENV, servico });
}
