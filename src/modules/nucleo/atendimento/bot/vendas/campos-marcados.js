/**
 * @file O recorte da extração (S1-C04) pelo que o dono marcou na configuração (S1-G03, CFG-05):
 * o bot só pede e só grava os campos marcados, e o marcado como obrigatório vai assim ao
 * pedido. Função pura.
 */

/**
 * @typedef {import('./extracao.js').CampoDaExtracao} CampoDaExtracao
 * @typedef {import('../../conhecimento/campos-do-crm.js').CampoDoContexto} CampoDoContexto
 * @typedef {CampoDaExtracao & { obrigatorio: boolean }} CampoMarcado
 */

/**
 * O campo do contexto no formato da extração (opções só com a chave). Usado só quando não há
 * a lista do CRM (o simulador sem `camposDaExtracao`).
 *
 * @param {CampoDoContexto} campo
 * @returns {CampoDaExtracao}
 */
const campoDoContexto = ({ chave, rotulo, tipo, opcoes }) => ({
  chave,
  rotulo,
  tipo: tipo ?? null,
  opcoes: Array.isArray(opcoes) ? opcoes.map((opcao) => ({ chave: opcao, rotulo: opcao })) : null,
});

/**
 * Os campos que a rodada pede ao modelo e grava: os liberados pelo CRM para a extração
 * (`listarCamposDaExtracao`) **e** marcados pelo dono (`contexto.campos`), na ordem do CRM.
 *
 * - Nada marcado (lista vazia ou ausente): nenhum campo. Lado conservador: o bot não pede nem
 *   grava dado que o dono não escolheu.
 * - `liberados` nulo (simulador sem o dublê): vale a própria lista do contexto, que já é o
 *   marcado e liberado conferido no CRM.
 *
 * @param {CampoDaExtracao[] | null | undefined} liberados
 * @param {CampoDoContexto[] | null | undefined} marcados
 * @returns {CampoMarcado[]}
 */
export function camposMarcadosPeloDono(liberados, marcados) {
  const doDono = Array.isArray(marcados) ? marcados : [];

  if (doDono.length === 0) {
    return [];
  }

  const obrigatorio = new Map(doDono.map((campo) => [campo.chave, Boolean(campo.obrigatorio)]));
  const base = Array.isArray(liberados) ? liberados : doDono.map(campoDoContexto);

  return base
    .filter((campo) => obrigatorio.has(campo.chave))
    .map((campo) => ({ ...campo, obrigatorio: Boolean(obrigatorio.get(campo.chave)) }));
}
