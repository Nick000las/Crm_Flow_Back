/**
 * @file A conferência da configuração do bot (S2-AJ10): roda as regras do catálogo sobre o retrato
 * da configuração e devolve as inconsistências, ordenadas (bloqueia primeiro), mais o resumo que
 * a publicação grava. Função pura e determinística: sem IA, banco ou rede.
 */
import './regras-base.js';

import { LIMITES_DA_CONFERENCIA, SEVERIDADES } from './constants.js';
import { listarRegras } from './registro.js';

/**
 * Roda as regras e junta as inconsistências. Uma regra que lança não derruba as demais: vira uma
 * inconsistência `avisa` de "conferência incompleta" (para o dono não publicar no escuro).
 *
 * @param {import('./regras-base.js').Retrato} retrato
 * @param {{ regras?: import('./registro.js').Regra[] }} [opcoes]
 * @returns {{ inconsistencias: import('./registro.js').Inconsistencia[],
 *   bloqueios: number, avisos: number, tudoCerto: boolean }}
 */
export function conferirConfiguracao(retrato, { regras = listarRegras() } = {}) {
  /** @type {import('./registro.js').Inconsistencia[]} */
  const todas = [];

  for (const regra of regras) {
    /** @type {import('./registro.js').Achado[]} */
    let achados;

    try {
      achados = regra.avaliar(retrato) ?? [];
    } catch {
      achados = [
        {
          chaveDoItem: 'falhou',
          oQue: `Não foi possível conferir: ${regra.titulo.toLowerCase()}.`,
          porQue: 'A conferência dessa regra falhou, então ela não foi verificada.',
          comoCorrigir: 'Tente conferir de novo. Se repetir, fale com o suporte.',
          onde: { tela: 'rotinas', itemId: null, itemNome: null },
        },
      ];
    }

    for (const { chaveDoItem, ...achado } of achados) {
      todas.push({
        regra: regra.id,
        severidade: regra.severidade,
        chave: `${regra.id}:${chaveDoItem ?? achado.onde.itemId ?? ''}`,
        titulo: regra.titulo,
        ...achado,
      });
    }
  }

  const ordem = { [SEVERIDADES.BLOQUEIA]: 0, [SEVERIDADES.AVISA]: 1 };
  const inconsistencias = todas
    .toSorted((a, b) => ordem[a.severidade] - ordem[b.severidade])
    .slice(0, LIMITES_DA_CONFERENCIA.INCONSISTENCIAS);
  const bloqueios = todas.filter((item) => item.severidade === SEVERIDADES.BLOQUEIA).length;

  return {
    inconsistencias,
    bloqueios,
    avisos: todas.length - bloqueios,
    tudoCerto: todas.length === 0,
  };
}

/**
 * O resumo que a publicação guarda (sem texto do dono): contagens, os ids das regras e se os
 * avisos foram confirmados.
 *
 * @param {{ inconsistencias: { regra: string }[], bloqueios: number, avisos: number }} resultado
 * @param {{ confirmouAvisos: boolean }} confirmacao
 */
export function resumirConferencia(resultado, { confirmouAvisos }) {
  return {
    bloqueios: resultado.bloqueios,
    avisos: resultado.avisos,
    confirmouAvisos,
    regras: [...new Set(resultado.inconsistencias.map((item) => item.regra))].slice(
      0,
      LIMITES_DA_CONFERENCIA.REGRAS_NO_RESUMO,
    ),
  };
}
