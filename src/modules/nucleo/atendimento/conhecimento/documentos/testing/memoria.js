/**
 * @file Medição de memória para os testes da extração isolada (Linux, por `/proc`).
 */
/* eslint-disable no-magic-numbers -- intervalo da medição e KB por MB */
import { readdirSync, readFileSync } from 'node:fs';
import { clearInterval, setInterval } from 'node:timers';

/** Um campo de `/proc/<pid>/status`, em número; `0` se o processo já saiu. */
const campo = (pid, nome) => {
  try {
    return Number(
      new RegExp(`^${nome}:\\s+(\\d+)`, 'mu').exec(
        readFileSync(`/proc/${pid}/status`, 'utf8'),
      )?.[1] ?? 0,
    );
  } catch {
    return 0;
  }
};

/** Os processos filhos vivos deste. */
export const filhos = () =>
  readdirSync('/proc').filter((pid) => /^\d+$/u.test(pid) && campo(pid, 'PPid') === process.pid);

/** Roda e mede o maior RSS (MB) deste processo, acima do inicial, e o maior de um filho. */
export async function medindo(executar) {
  const antes = campo(process.pid, 'VmRSS');
  let daqui = 0;
  let doFilho = 0;
  const relogio = setInterval(() => {
    daqui = Math.max(daqui, campo(process.pid, 'VmRSS') - antes);
    doFilho = Math.max(doFilho, ...filhos().map((pid) => campo(pid, 'VmHWM')));
  }, 20);

  try {
    return { extracao: await executar(), daquiMb: daqui / 1024, doFilhoMb: doFilho / 1024 };
  } finally {
    clearInterval(relogio);
  }
}
