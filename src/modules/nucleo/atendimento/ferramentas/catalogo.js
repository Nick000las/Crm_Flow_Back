/**
 * @file Catálogo das ferramentas do bot (S2-A01, C13): o registro em memória, por nome, das
 * definições conferidas por `definirFerramenta`. As ferramentas de produção entram na lista
 * `FERRAMENTAS_DO_ATENDIMENTO` (uma por `<nome>.ferramenta.js`, a partir do S2-A04); hoje a
 * lista está vazia e o bot se comporta como antes.
 */
import abrirCardServico from './abrir-card-servico.ferramenta.js';
import atribuirResponsavel from './atribuir-responsavel.ferramenta.js';
import criarTarefa from './criar-tarefa.ferramenta.js';
import { definirFerramenta } from './definicao.js';
import etiquetar from './etiquetar.ferramenta.js';
import moverEtapa from './mover-etapa.ferramenta.js';
import transferirParaEquipe from './transferir-para-equipe.ferramenta.js';

/**
 * As ferramentas de produção. Cada item é o `default` de um `<nome>.ferramenta.js` desta pasta,
 * que chama a API pública do módulo dono (C3 v3, C14...). Vazia até o S2-A04.
 *
 * @type {readonly import('./definicao.js').DefinicaoDeFerramenta[]}
 */
const FERRAMENTAS_DO_ATENDIMENTO = Object.freeze([
  etiquetar, // S2-A07 (INB-20): etiqueta de conversa do catálogo do tenant
  moverEtapa, // S2-A04: mover o negócio de etapa (decisão 7)
  criarTarefa, // S2-A05: tarefa na ficha, para o atendente
  atribuirResponsavel, // S2-A05: responsável da equipe (nunca MASTER)
  abrirCardServico, // S2-A06: card no funil de serviço, idempotente
  transferirParaEquipe, // S2-AJ03: transbordo com resumo e motivo (etapa só pela decisão 7)
]);

/** @type {Map<string, ReturnType<typeof definirFerramenta>>} */
const catalogo = new Map();

/**
 * Registra uma ferramenta. Nome repetido é erro de programação (lança): duas ferramentas não
 * podem disputar a mesma configuração do tenant.
 *
 * @param {import('./definicao.js').DefinicaoDeFerramenta} definicao
 */
export function registrarFerramenta(definicao) {
  const ferramenta = definirFerramenta(definicao);

  if (catalogo.has(ferramenta.nome)) {
    throw new Error(`Ferramenta "${ferramenta.nome}" registrada duas vezes.`);
  }

  catalogo.set(ferramenta.nome, ferramenta);

  return ferramenta;
}

/**
 * A ferramenta pelo nome, ou `null`. O nome vem do modelo: é só uma chave de busca no mapa.
 *
 * @param {unknown} nome
 */
export function obterFerramenta(nome) {
  return typeof nome === 'string' ? (catalogo.get(nome) ?? null) : null;
}

/** Todas as ferramentas registradas, em ordem de nome. */
export function listarFerramentas() {
  return [...catalogo.values()].sort((a, b) => a.nome.localeCompare(b.nome));
}

/** Se há alguma ferramenta registrada (atalho para não consultar o banco sem precisar). */
export function haFerramentas() {
  return catalogo.size > 0;
}

/** Só para testes: tira todas as ferramentas (inclusive as de produção). */
export function esvaziarCatalogo() {
  catalogo.clear();
}

/** Só para testes: volta ao catálogo de produção. */
export function restaurarCatalogo() {
  catalogo.clear();

  for (const definicao of FERRAMENTAS_DO_ATENDIMENTO) {
    registrarFerramenta(definicao);
  }
}

restaurarCatalogo();
