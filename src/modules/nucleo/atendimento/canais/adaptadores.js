/**
 * @file Registro dos adaptadores de canal por `canais.tipo` (C9): quem envia pede o adaptador
 * aqui e não conhece o provedor.
 */
import { erroDoCanal } from './erro-do-canal.js';
import { adaptadorWhatsApp } from './whatsapp.canal.js';

/**
 * Um adaptador novo (ex.: `whatsapp_nao_oficial`, Bloco H) entra como mais um
 * arquivo em `canais/` e mais um item em `ADAPTADORES`, sem mudar quem envia.
 * `criarRegistroDeAdaptadores` confere a forma de cada um ao montar o
 * registro, para um adaptador mal formado quebrar no boot e não no envio.
 *
 * @typedef {import('./whatsapp.canal.js').AdaptadorDeCanal} AdaptadorDeCanal
 */

const METODOS = Object.freeze(['validar', 'enviar', 'marcarComoLida', 'indicarDigitando']);
const CAPACIDADES = Object.freeze([
  'templates',
  'janela24h',
  'botoes',
  'listas',
  'digitando',
  'statusEntrega',
  'midiaSaida',
]);

/**
 * @param {unknown} candidato
 * @returns {asserts candidato is AdaptadorDeCanal}
 */
function conferirAdaptador(candidato) {
  const adaptador = /** @type {Record<string, any>} */ (candidato ?? {});

  if (typeof adaptador.tipo !== 'string' || adaptador.tipo.length === 0) {
    throw new TypeError('Adaptador de canal sem `tipo`');
  }

  for (const metodo of METODOS) {
    if (typeof adaptador[metodo] !== 'function') {
      throw new TypeError(`Adaptador ${adaptador.tipo} sem o método ${metodo}`);
    }
  }

  for (const capacidade of CAPACIDADES) {
    if (typeof adaptador.capacidades?.[capacidade] !== 'boolean') {
      throw new TypeError(`Adaptador ${adaptador.tipo} sem a capacidade ${capacidade}`);
    }
  }

  if (typeof adaptador.limites !== 'object' || adaptador.limites === null) {
    throw new TypeError(`Adaptador ${adaptador.tipo} sem \`limites\``);
  }
}

/**
 * Monta um registro a partir de uma lista de adaptadores. `tipo` repetido ou
 * adaptador sem a forma do C9 lança na hora.
 *
 * @param {readonly AdaptadorDeCanal[]} adaptadores
 * @returns {{ obterAdaptador: (tipo: unknown) => AdaptadorDeCanal, tipos: () => string[] }}
 */
export function criarRegistroDeAdaptadores(adaptadores) {
  /** @type {Map<string, AdaptadorDeCanal>} */
  const porTipo = new Map();

  for (const adaptador of adaptadores) {
    conferirAdaptador(adaptador);

    if (porTipo.has(adaptador.tipo)) {
      throw new TypeError(`Adaptador de canal repetido: ${adaptador.tipo}`);
    }

    porTipo.set(adaptador.tipo, adaptador);
  }

  return {
    obterAdaptador(tipo) {
      const adaptador = typeof tipo === 'string' ? porTipo.get(tipo) : undefined;

      if (!adaptador) {
        throw erroDoCanal('canal_nao_suportado');
      }

      return adaptador;
    },
    tipos: () => [...porTipo.keys()],
  };
}

/** Os adaptadores de produção, um por `canais.tipo`. */
const ADAPTADORES = Object.freeze([adaptadorWhatsApp]);

const registro = criarRegistroDeAdaptadores(ADAPTADORES);

/**
 * O adaptador do `canais.tipo`; tipo sem adaptador lança
 * `ErroDoCanal('canal_nao_suportado')`.
 *
 * @param {unknown} tipo
 * @returns {AdaptadorDeCanal}
 */
export function obterAdaptador(tipo) {
  return registro.obterAdaptador(tipo);
}

/** Os tipos de canal com adaptador registrado. */
export function tiposComAdaptador() {
  return registro.tipos();
}
