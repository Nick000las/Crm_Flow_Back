/**
 * @file Função pura da linha do tempo da pessoa (E04): o título curto de cada evento, a linha que a
 * API devolve (só tipo, data, título e id de referência) e a intercalação das fontes em ordem
 * cronológica decrescente, com o corte da página. Não lê banco nem altera o que recebe.
 */
import {
  ROTULO_DA_SITUACAO_DO_ORCAMENTO,
  ROTULO_DO_CANAL,
  ROTULO_DO_ESTADO_DA_RESERVA,
  TAMANHO_DO_TITULO,
  TIPOS_DO_HISTORICO,
} from './constants.js';

/** @param {unknown} texto  @param {string} reserva  texto usado quando não há o que mostrar */
const curto = (texto, reserva) => {
  const limpo = String(texto ?? '').trim();

  return limpo ? limpo.slice(0, TAMANHO_DO_TITULO) : reserva;
};

/**
 * O título curto de um evento, montado só com os campos que a fonte já expõe.
 *
 * @param {{ tipo: string, [campo: string]: any }} evento
 * @returns {string}
 */
export function tituloDoEvento(evento) {
  switch (evento.tipo) {
    case TIPOS_DO_HISTORICO.CONVERSA:
      return `Conversa pelo ${ROTULO_DO_CANAL[evento.canalTipo] ?? 'canal'}`;
    case TIPOS_DO_HISTORICO.TRANSBORDO:
      return 'Transbordo para a equipe';
    case TIPOS_DO_HISTORICO.ATIVIDADE:
      return curto(evento.titulo, 'Atividade');
    case TIPOS_DO_HISTORICO.AGENDAMENTO: {
      const situacao = ROTULO_DO_ESTADO_DA_RESERVA[evento.estado] ?? 'agendado';
      const servico = curto(evento.servicoNome, '');

      return servico ? `Agendamento de ${servico} (${situacao})` : `Agendamento (${situacao})`;
    }

    case TIPOS_DO_HISTORICO.ORCAMENTO: {
      const situacao = ROTULO_DA_SITUACAO_DO_ORCAMENTO[evento.situacao] ?? evento.situacao;

      return `Orçamento nº ${evento.numero} (${situacao})`;
    }

    case TIPOS_DO_HISTORICO.FORMULARIO:
      return `Formulário respondido: ${curto(evento.formNome, 'sem nome')}`;
    default:
      return 'Evento';
  }
}

/**
 * A linha que a API devolve: só o mínimo por evento. Sem texto de mensagem, sem respostas de
 * formulário, sem notas, sem valores.
 *
 * @param {{ tipo: string, id: string, instante: string, [campo: string]: any }} evento
 * @returns {{ tipo: string, data: string, titulo: string, referenciaId: string }}
 */
export function linhaDoHistorico(evento) {
  return {
    tipo: evento.tipo,
    data: new Date(evento.instante.replace(/(\.\d{3})\d*Z$/u, '$1Z')).toISOString(),
    titulo: tituloDoEvento(evento),
    referenciaId: evento.id,
  };
}

/**
 * Ordem da linha do tempo: instante (texto UTC com microssegundos, que ordena como o tempo) e, no
 * empate, o id. Comparação por código, sem localidade, para ser a mesma do cursor.
 *
 * @param {{ instante: string, id: string }} a
 * @param {{ instante: string, id: string }} b
 */
export function compararNaLinhaDoTempo(a, b) {
  if (a.instante !== b.instante) {
    return a.instante < b.instante ? 1 : -1;
  }

  if (a.id === b.id) {
    return 0;
  }

  return a.id < b.id ? 1 : -1;
}

/**
 * Intercala as fontes (cada uma já com o seu corte) e devolve a página de `limite` eventos. Como cada
 * fonte devolve até `limite + 1` itens na mesma ordem, o topo intercalado é o certo; `temMais` diz
 * se sobrou algo para a próxima página.
 *
 * @template {{ instante: string, id: string }} E
 * @param {E[]} eventos
 * @param {number} limite
 * @returns {{ pagina: E[], temMais: boolean }}
 */
export function intercalarHistorico(eventos, limite) {
  const ordenados = [...eventos].sort(compararNaLinhaDoTempo);

  return { pagina: ordenados.slice(0, limite), temMais: ordenados.length > limite };
}
