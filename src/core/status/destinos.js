/**
 * @file Destinos plugáveis da página de status (M4): para onde vão as checagens e os
 * incidentes além do banco. A página é nossa (decisão do dono, 11/12), mas uma ferramenta
 * externa (Sentry, Better Stack, Statuspage...) entra registrando um destino aqui, sem
 * mexer no resto.
 */

/**
 * @typedef {{ tipo: 'checagem', componente: string, estado: string, minuto: string, latenciaMs: number | null, detalhe: string | null }} EventoDeChecagem
 * @typedef {{ tipo: 'incidente', acao: 'criado' | 'atualizado', incidente: object }} EventoDeIncidente
 * @typedef {EventoDeChecagem | EventoDeIncidente} EventoDeStatus
 *
 * @typedef {object} DestinoDeStatus
 * @property {string} nome
 * @property {(evento: EventoDeStatus) => Promise<void>} publicar
 */

/** @type {DestinoDeStatus[]} */
const destinos = [];

/**
 * Registra um destino. Devolve a função que o remove (teste, desligamento).
 *
 * @param {DestinoDeStatus} destino
 */
export function registrarDestino(destino) {
  if (typeof destino?.nome !== 'string' || typeof destino.publicar !== 'function') {
    throw new Error('Destino de status precisa de `nome` e `publicar(evento)`');
  }

  if (destinos.some((item) => item.nome === destino.nome)) {
    throw new Error(`Destino de status "${destino.nome}" já registrado`);
  }

  destinos.push(destino);

  return () => {
    const indice = destinos.indexOf(destino);

    if (indice >= 0) {
      destinos.splice(indice, 1);
    }
  };
}

/**
 * Entrega a todos os destinos. Um destino que falha não atrapalha os outros
 * nem quem publicou: o erro vai para o log.
 *
 * @param {EventoDeStatus[]} eventos
 */
export async function publicarNosDestinos(eventos) {
  await Promise.all(
    destinos.flatMap((destino) =>
      eventos.map((evento) =>
        destino.publicar(evento).catch((erro) => {
          console.error(`[status] destino "${destino.nome}" falhou:`, erro?.message ?? erro);
        }),
      ),
    ),
  );
}
