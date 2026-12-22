/**
 * @file O tipo de regra "comissão" (M7.4) no registro de regras versionadas do core (M8.1): os
 * ids dos limites têm de existir na empresa, e duas com os mesmos limites não ficam ativas juntas.
 */
import { erroDeValidacao } from '#core/errors/app-error.js';

import { nomesAtivos } from '../adapters/comissao.repository.js';
import { COMISSAO, MENSAGENS_DA_COMISSAO } from '../constants.js';
import { regraDeComissaoSchema } from '../schemas/comissao.schema.js';
import { mesmosLimites, previaDaComissao } from './comissao.calculo.js';

const INVALIDO = Object.freeze({
  profissionalId: MENSAGENS_DA_COMISSAO.PROFISSIONAL_INVALIDO,
  especialidadeId: MENSAGENS_DA_COMISSAO.ESPECIALIDADE_INVALIDA,
  convenioId: MENSAGENS_DA_COMISSAO.CONVENIO_INVALIDO,
  categoriaId: MENSAGENS_DA_COMISSAO.CATEGORIA_INVALIDA,
});

/** @param {string | null | undefined} id */
const lista = (id) => (id ? [id] : []);

/**
 * @param {import('./comissao.calculo.js').Limites} limites
 * @param {Map<string, string>} nomes os cadastros ativos da empresa
 */
export function conferirLimites(limites, nomes) {
  for (const [limite, mensagem] of Object.entries(INVALIDO)) {
    if (limites[limite] && !nomes.has(limites[limite])) {
      throw erroDeValidacao(`dados.limites.${limite}`, mensagem);
    }
  }
}

/** @type {import('#core/types/module.js').TipoDeRegra} */
export const regraDeComissao = Object.freeze({
  tipo: COMISSAO.TIPO_DE_REGRA,
  titulo: 'Comissão e repasse',
  sensivel: true,
  schema: regraDeComissaoSchema,
  exemplo: {
    limites: {},
    calculo: { tipo: 'percentual', percentual: COMISSAO.EXEMPLO.PERCENTUAL },
    vencimento: { tipo: 'mesmo_dia' },
  },
  previa: previaDaComissao,
  conflita: mesmosLimites,
  async contexto(tx, tenantId, { limites }) {
    const nomes = await nomesAtivos(tx, tenantId, {
      profissionais: lista(limites.profissionalId),
      especialidades: lista(limites.especialidadeId),
      convenios: lista(limites.convenioId),
      categorias: lista(limites.categoriaId),
    });

    conferirLimites(limites, nomes);

    return { nomes: Object.fromEntries(nomes) };
  },
});
