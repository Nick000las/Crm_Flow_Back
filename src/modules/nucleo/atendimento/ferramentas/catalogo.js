/**
 * @file Catálogo das ferramentas do bot (S2-A01, C13): o registro em memória, por nome, das
 * definições conferidas por `definirFerramenta`. As ferramentas de produção entram na lista
 * `FERRAMENTAS_DO_ATENDIMENTO` (uma por `<nome>.ferramenta.js`, a partir do S2-A04); hoje a
 * lista está vazia e o bot se comporta como antes.
 */
import abrirCardServico from './abrir-card-servico.ferramenta.js';
import aceitarOrcamento from './aceitar-orcamento.ferramenta.js';
import agendarHorario from './agendar-horario.ferramenta.js';
import atribuirResponsavel from './atribuir-responsavel.ferramenta.js';
import cancelarAgendamento from './cancelar-agendamento.ferramenta.js';
import confirmarAgendamento from './confirmar-agendamento.ferramenta.js';
import consultarDisponibilidade from './consultar-disponibilidade.ferramenta.js';
import consultarStatusDoPedido from './consultar-status-do-pedido.ferramenta.js';
import criarTarefa from './criar-tarefa.ferramenta.js';
import { definirFerramenta } from './definicao.js';
import entrarNaListaDeEspera from './entrar-na-lista-de-espera.ferramenta.js';
import enviarArquivo from './enviar-arquivo.ferramenta.js';
import enviarOrcamento from './enviar-orcamento.ferramenta.js';
import etiquetar from './etiquetar.ferramenta.js';
import montarOrcamento from './montar-orcamento.ferramenta.js';
import moverEtapa from './mover-etapa.ferramenta.js';
import remarcarAgendamento from './remarcar-agendamento.ferramenta.js';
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
  consultarDisponibilidade, // S2-B02: horários livres da agenda (C14), só leitura
  agendarHorario, // S2-B02 (S2-B05: pendente até o "sim"): reserva na agenda (C14), decisão 7
  confirmarAgendamento, // S2-B05: o "sim" do cliente confirma a pendente desta conversa
  remarcarAgendamento, // S2-B05: só agendamento da pessoa da conversa; sempre pede aprovação
  cancelarAgendamento, // S2-B05: só agendamento da pessoa da conversa; irreversível
  entrarNaListaDeEspera, // S3-B02: sem vaga, a pessoa da conversa entra na lista; nada reserva
  enviarArquivo, // S2-D01: um arquivo da biblioteca, pela fila e pela janela de 24 h; teto sombra
  montarOrcamento, // S2-D04: rascunho com itens do catálogo por id; desconto acima do teto: só o dono
  enviarOrcamento, // S2-D04: PDF do orçamento pela fila e pela janela de 24 h; teto sombra
  aceitarOrcamento, // S2-D04: o "aceito" do cliente; negócio na etapa do aceite; teto sombra
  consultarStatusDoPedido, // S3-D05: texto público da etapa do negócio da pessoa, só leitura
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
