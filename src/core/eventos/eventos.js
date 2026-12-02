/**
 * @file Serviço de consumo de eventos com cursor por consumidor, retry e limpeza.
 */
import { criarNotificacoes, donosAtivosDoTenant } from '#core/notificacoes/notificacoes.js';
import { fonteDeEventos, fontesDeEventos } from '#core/registry/modules.js';

import { AVISO_DE_EVENTO_FALHO, CONSUMO_DE_EVENTOS, MS_POR_DIA } from './constants.js';
import {
  avancarCursor,
  avancarCursoresOciosos,
  avancarVarredura,
  buscarConsumidor,
  garantirCursores,
  gravarFalho,
  idsFalhosPreservados,
  lerHorizonte,
  liberarCursor,
  listarFalhosPendentes,
  marcarAviso,
  marcarReprocessado,
  posicaoMinimaDoConsumidor,
  posicaoMinimaParaLimpeza,
  registrarFalha,
  registrarFalhaNoReprocesso,
  reservarCursor,
  salvarConsumidor,
} from './eventos.repository.js';
import {
  casaTipo,
  codificarToken,
  codigoDoErro,
  decodificarToken,
  esperaDaTentativa,
  posicaoAntesDe,
  posicaoDe,
  semPosicao,
} from './regras.js';

/**
 * Consumo de eventos com cursor por consumidor (C1, docs/bot/contratos.md).
 *
 * - Cursor por `(consumidor, tenant)`: cada consumidor recebe todo evento dos
 *   tipos dele, independente dos outros, em ordem por tenant.
 * - Entrega **at-least-once**: se o processo cair entre o handler e o avanço do
 *   cursor, o evento repete. O handler precisa ser idempotente.
 * - Ordem e visibilidade pelo id de transação (`txid`), lido só abaixo do xmin
 *   do banco (`lerHorizonte`): o cursor nunca pula um evento de transação que
 *   ainda não terminou. Uma transação aberta por muito tempo em qualquer lugar
 *   do banco segura todos os consumidores, por design. Dentro da mesma
 *   transação, a ordem é a de gravação (`seq`): a posição é `(txid, seq)`.
 * - Falha: espera crescente; na `MAX_TENTATIVAS`ª o evento vai para a lista de
 *   falhos, o cursor segue e os DONOs são avisados (no máximo uma vez a cada
 *   24 h por consumidor e tenant). Um tenant com falha não segura os outros.
 *
 * O core não lê as tabelas do módulo: lê pela `fonteDeEventos` dele.
 *
 * @typedef {import('#core/types/module.js').EventoCRM} EventoCRM
 * @typedef {import('#core/types/module.js').FonteDeEventos} FonteDeEventos
 * @typedef {import('./regras.js').Posicao} Posicao
 * @typedef {(evento: EventoCRM, ctx: { tenantId: string }) => Promise<void>} Handler
 * @typedef {{
 *   nome: string, fonte: string, tipos: readonly string[], lote: number,
 *   handler?: Handler, retemEventos: boolean,
 * }} Consumidor
 * @typedef {{ agora?: Date }} OpcoesDeTempo  `agora` injetável em teste; sem ele, o relógio do banco
 */

/** @type {Map<string, Consumidor>} */
const registrados = new Map();

/** Consumidores já gravados no banco neste processo. */
const sincronizados = new Set();

/**
 * Registra um consumidor no processo. `tipos` aceita o nome exato e o curinga
 * no fim (`deal.*`, ou `*` para todos); evento de outro tipo também avança o
 * cursor. `handler` é obrigatório para `processarConsumidor`; quem entrega
 * fora dele (ex.: o quadro) usa `reservarLote`/`confirmarLote`.
 * `retemEventos: false` faz a limpeza não esperar por ele.
 *
 * @param {{
 *   nome: string, fonte: string, tipos: string[], lote?: number,
 *   handler?: Handler, retemEventos?: boolean,
 * }} cfg
 * @returns {Consumidor}
 */
export function registrarConsumidor({
  nome,
  fonte,
  tipos,
  lote = CONSUMO_DE_EVENTOS.LOTE_PADRAO,
  handler,
  retemEventos = true,
}) {
  if (typeof nome !== 'string' || nome.length === 0) {
    throw new Error('Consumidor de eventos inválido: `nome` obrigatório.');
  }

  if (registrados.has(nome)) {
    throw new Error(`Consumidor de eventos duplicado: "${nome}".`);
  }

  if (typeof fonte !== 'string' || fonte.length === 0) {
    throw new Error(`Consumidor "${nome}" inválido: \`fonte\` obrigatória.`);
  }

  if (
    !Array.isArray(tipos) ||
    tipos.length === 0 ||
    tipos.some((tipo) => typeof tipo !== 'string' || tipo.length === 0)
  ) {
    throw new Error(`Consumidor "${nome}" inválido: \`tipos\` deve ser uma lista de textos.`);
  }

  if (!Number.isInteger(lote) || lote < 1) {
    throw new Error(`Consumidor "${nome}" inválido: \`lote\` deve ser inteiro positivo.`);
  }

  if (handler !== undefined && typeof handler !== 'function') {
    throw new Error(`Consumidor "${nome}" inválido: \`handler\` deve ser função.`);
  }

  if (typeof retemEventos !== 'boolean') {
    throw new Error(`Consumidor "${nome}" inválido: \`retemEventos\` deve ser booleano.`);
  }

  const consumidor = Object.freeze({
    nome,
    fonte,
    tipos: Object.freeze([...tipos]),
    lote,
    handler,
    retemEventos,
  });

  registrados.set(nome, consumidor);

  return consumidor;
}

/**
 * @param {string} nome
 * @returns {boolean}
 */
export function consumidorRegistrado(nome) {
  return registrados.has(nome);
}

/**
 * Tira o consumidor do registro do processo (não mexe no banco). Para teste.
 *
 * @param {string} nome
 */
export function desregistrarConsumidor(nome) {
  registrados.delete(nome);
  sincronizados.delete(nome);
}

/** @param {string} nome */
function consumidorDoRegistro(nome) {
  const consumidor = registrados.get(nome);

  if (!consumidor) {
    throw new Error(`Consumidor de eventos não registrado: "${nome}".`);
  }

  return consumidor;
}

/**
 * Grava no banco os consumidores registrados. O novo começa do "agora" (o
 * xmin atual); quem já existe mantém o início. O tenant sem cursor começa do
 * início do consumidor.
 *
 * @returns {Promise<string[]>} os nomes sincronizados
 */
export async function sincronizarConsumidores() {
  for (const consumidor of registrados.values()) {
    await salvarConsumidor(consumidor);
    sincronizados.add(consumidor.nome);
  }

  return [...sincronizados];
}

/** @param {Consumidor} consumidor */
async function garantirSincronizado(consumidor) {
  if (sincronizados.has(consumidor.nome)) {
    return;
  }

  await salvarConsumidor(consumidor);
  sincronizados.add(consumidor.nome);
}

/**
 * Início de toda rodada: até onde ler, quais tenants têm evento e, de quebra,
 * anda sem ler o cursor de quem não tem nada (ver `avancarCursoresOciosos`).
 *
 * @param {Consumidor} consumidor
 * @param {OpcoesDeTempo} opcoes
 * @returns {Promise<{ ativo: false } | { ativo: true, ateTxid: string, tenants: string[], fonte: FonteDeEventos }>}
 */
async function prepararRodada(consumidor, { agora } = {}) {
  await garantirSincronizado(consumidor);

  const salvo = await buscarConsumidor(consumidor.nome);

  if (!salvo?.ativo) {
    return { ativo: false };
  }

  if (salvo.fonte !== consumidor.fonte) {
    throw new Error(
      `Consumidor "${consumidor.nome}" gravado com a fonte "${salvo.fonte}", registrado com "${consumidor.fonte}".`,
    );
  }

  const fonte = fonteDeEventos(consumidor.fonte);
  const { ateTxid } = await lerHorizonte(agora);
  const desdeTxid = await posicaoMinimaDoConsumidor(consumidor.nome);
  const descobertos = await fonte.tenantsComEventos({ desdeTxid, ateTxid });
  const tenants = await garantirCursores(consumidor.nome, descobertos);

  await avancarVarredura(consumidor.nome, ateTxid);
  await avancarCursoresOciosos(consumidor.nome, descobertos, ateTxid, agora);

  return { ativo: true, ateTxid, tenants, fonte };
}

/**
 * Posição final de uma leitura: se veio menos que o pedido, o tenant não tem
 * mais nada antes de `ateTxid`, e o cursor pode ir até lá.
 *
 * @param {{ txid: string, seq: string }[]} lidos
 * @param {number} pedido
 * @param {string} ateTxid
 * @returns {Posicao}
 */
function posicaoFinal(lidos, pedido, ateTxid) {
  if (lidos.length < pedido) {
    return posicaoAntesDe(ateTxid);
  }

  return posicaoDe(lidos[lidos.length - 1]);
}

/**
 * Processa uma rodada do consumidor: para cada tenant com evento pendente e
 * sem espera, reserva o cursor, lê um lote e chama o handler em ordem, um por
 * vez, avançando o cursor a cada sucesso.
 *
 * @param {string} nome
 * @param {OpcoesDeTempo} [opcoes]
 * @returns {Promise<{ tenants: number, entregues: number, falhas: number, falhos: number }>}
 *   `falhas`: erros que vão tentar de novo; `falhos`: eventos que foram para a lista de falhos
 */
export async function processarConsumidor(nome, opcoes = {}) {
  const consumidor = consumidorDoRegistro(nome);

  if (!consumidor.handler) {
    throw new Error(`Consumidor "${nome}" sem handler: use reservarLote/confirmarLote.`);
  }

  const relatorio = { tenants: 0, entregues: 0, falhas: 0, falhos: 0 };
  const rodada = await prepararRodada(consumidor, opcoes);

  if (!rodada.ativo) {
    return relatorio;
  }

  for (const tenantId of rodada.tenants) {
    const cursor = await reservarCursor(
      nome,
      tenantId,
      CONSUMO_DE_EVENTOS.RESERVA_SEGUNDOS,
      opcoes.agora,
    );

    if (!cursor) {
      continue;
    }

    relatorio.tenants += 1;
    await processarTenant(consumidor, rodada, tenantId, cursor, relatorio, opcoes);
  }

  return relatorio;
}

/**
 * @param {Consumidor} consumidor
 * @param {{ ateTxid: string, fonte: FonteDeEventos }} rodada
 * @param {string} tenantId
 * @param {import('./eventos.repository.js').CursorReservado} cursor
 * @param {{ entregues: number, falhas: number, falhos: number }} relatorio
 * @param {OpcoesDeTempo} opcoes
 */
async function processarTenant(consumidor, rodada, tenantId, cursor, relatorio, { agora }) {
  const { nome, lote, tipos } = consumidor;
  const handler = /** @type {Handler} */ (consumidor.handler);
  const renovar = { renovarSegundos: CONSUMO_DE_EVENTOS.RESERVA_SEGUNDOS, agora };
  const lidos = await rodada.fonte.ler({
    tenantId,
    depois: { txid: cursor.txid, seq: cursor.seq },
    ateTxid: rodada.ateTxid,
    limite: lote,
  });
  let tentativas = cursor.tentativas;

  for (const evento of lidos) {
    if (!casaTipo(tipos, evento.tipo)) {
      continue;
    }

    const posicao = posicaoDe(evento);

    try {
      await handler(semPosicao(evento), { tenantId });
      relatorio.entregues += 1;
      tentativas = 0;
      await avancarCursor(nome, tenantId, posicao, renovar);
    } catch (erro) {
      const erroCodigo = codigoDoErro(erro);

      tentativas += 1;

      if (tentativas < CONSUMO_DE_EVENTOS.MAX_TENTATIVAS) {
        relatorio.falhas += 1;

        console.warn(
          `[eventos] ${nome}: tenant ${tenantId}, evento ${evento.id} falhou (${erroCodigo}), tentativa ${tentativas}`,
        );

        await registrarFalha(nome, tenantId, {
          tentativas,
          esperaSegundos: esperaDaTentativa(tentativas),
          agora,
        });

        return;
      }

      relatorio.falhos += 1;
      await moverParaFalhos(consumidor, tenantId, evento, { erroCodigo, tentativas, agora });
      tentativas = 0;
      await avancarCursor(nome, tenantId, posicao, renovar);
    }
  }

  await avancarCursor(nome, tenantId, posicaoFinal(lidos, lote, rodada.ateTxid), { agora });
  await liberarCursor(nome, tenantId);
}

/**
 * Grava o falho, loga só ids e o código e avisa os DONOs ativos, no máximo
 * uma vez a cada 24 h por (consumidor, tenant). O aviso é best-effort: falhar
 * nele não trava o cursor.
 *
 * @param {Consumidor} consumidor
 * @param {string} tenantId
 * @param {EventoCRM & { txid: string, seq: string }} evento
 * @param {{ erroCodigo: string, tentativas: number, agora?: Date }} falha
 */
async function moverParaFalhos(consumidor, tenantId, evento, { erroCodigo, tentativas, agora }) {
  await gravarFalho({
    consumidor: consumidor.nome,
    tenantId,
    fonte: consumidor.fonte,
    eventoId: evento.id,
    eventoTxid: evento.txid,
    eventoSeq: evento.seq,
    tipo: evento.tipo,
    erroCodigo,
    tentativas,
    agora,
  });

  console.error(
    `[eventos] ${consumidor.nome}: tenant ${tenantId}, evento ${evento.id} foi para a lista de falhos (${erroCodigo}) depois de ${tentativas} tentativa(s)`,
  );

  try {
    const avisar = await marcarAviso(
      consumidor.nome,
      tenantId,
      CONSUMO_DE_EVENTOS.AVISO_INTERVALO_HORAS,
      agora,
    );

    if (avisar) {
      await avisarDonos(consumidor.nome, tenantId, agora);
    }
  } catch (erro) {
    console.error(
      `[eventos] ${consumidor.nome}: aviso do tenant ${tenantId} falhou (${codigoDoErro(erro)})`,
    );
  }
}

/**
 * @param {string} consumidor
 * @param {string} tenantId
 * @param {Date | undefined} agora
 */
async function avisarDonos(consumidor, tenantId, agora) {
  const donos = await donosAtivosDoTenant(tenantId);
  const marca = (agora ?? new Date()).toISOString();

  await criarNotificacoes(
    tenantId,
    donos.map((usuarioId) => ({
      usuarioId,
      modulo: AVISO_DE_EVENTO_FALHO.MODULO,
      tipo: AVISO_DE_EVENTO_FALHO.TIPO,
      titulo: AVISO_DE_EVENTO_FALHO.TITULO,
      corpo: AVISO_DE_EVENTO_FALHO.CORPO,
      chaveDedup: `${AVISO_DE_EVENTO_FALHO.TIPO}:${consumidor}:${marca}`,
    })),
  );
}

/**
 * API de baixo nível, para quem entrega fora do handler (ex.: o quadro, que
 * emite pelo socket). Reserva os tenants pendentes, até `limite` eventos no
 * total, e devolve um `token` opaco por tenant. `confirmarLote(token)` anda o
 * cursor até o fim do que foi lido; sem confirmação, a reserva vence e os
 * eventos voltam. Tenant sem nada a entregar (ex.: só tipos que não casam)
 * anda na hora e não volta na lista. `lidos` conta o que foi lido do tenant,
 * inclusive os tipos que não casam; a soma de `lidos` nunca passa de `limite`.
 *
 * @param {string} nome
 * @param {number} limite
 * @param {OpcoesDeTempo} [opcoes]
 * @returns {Promise<{ tenantId: string, token: string, eventos: EventoCRM[], lidos: number }[]>}
 */
export async function reservarLote(nome, limite, opcoes = {}) {
  const consumidor = consumidorDoRegistro(nome);
  const rodada = await prepararRodada(consumidor, opcoes);

  if (!rodada.ativo) {
    return [];
  }

  const lotes = [];
  let restante = limite;

  for (const tenantId of rodada.tenants) {
    if (restante <= 0) {
      break;
    }

    const cursor = await reservarCursor(
      nome,
      tenantId,
      CONSUMO_DE_EVENTOS.RESERVA_SEGUNDOS,
      opcoes.agora,
    );

    if (!cursor) {
      continue;
    }

    const lidos = await rodada.fonte.ler({
      tenantId,
      depois: { txid: cursor.txid, seq: cursor.seq },
      ateTxid: rodada.ateTxid,
      limite: restante,
    });
    const posicao = posicaoFinal(lidos, restante, rodada.ateTxid);

    restante -= lidos.length;

    const eventos = lidos
      .filter((evento) => casaTipo(consumidor.tipos, evento.tipo))
      .map(semPosicao);

    if (eventos.length === 0) {
      await avancarCursor(nome, tenantId, posicao, { agora: opcoes.agora });
      await liberarCursor(nome, tenantId, cursor.reserva);
      continue;
    }

    lotes.push({
      tenantId,
      token: codificarToken({ consumidor: nome, tenantId, posicao, reserva: cursor.reserva }),
      eventos,
      lidos: lidos.length,
    });
  }

  return lotes;
}

/**
 * Anda o cursor até o fim do lote e solta a reserva (se ainda for a deste
 * lote). Confirmar de novo, ou depois de outra instância ter passado, não
 * volta o cursor.
 *
 * @param {string} token
 * @param {OpcoesDeTempo} [opcoes]
 */
export async function confirmarLote(token, opcoes = {}) {
  const { consumidor, tenantId, posicao, reserva } = decodificarToken(token);

  await avancarCursor(consumidor, tenantId, posicao, { agora: opcoes.agora });
  await liberarCursor(consumidor, tenantId, reserva);
}

/**
 * Apaga, de cada fonte e tenant, os eventos com mais de `dias` que todo
 * consumidor ATIVO que retém eventos já passou. Consumidor sem cursor no
 * tenant conta pelo início dele. Os falhos não reprocessados ficam. Roda uma
 * vez por dia, no worker do CRM.
 *
 * @param {{ dias?: number, agora?: Date, tenantIds?: string[] }} [opcoes]  `tenantIds`
 *   restringe a limpeza a esses tenants (teste e operação); sem ele, todos
 * @returns {Promise<{ tenants: number, apagados: number, falhas: { tenantId: string, erro: string }[] }>}
 */
export async function limparEventosProcessados({
  dias = CONSUMO_DE_EVENTOS.LIMPEZA_DIAS,
  agora,
  tenantIds,
} = {}) {
  const relatorio = { tenants: 0, apagados: 0, falhas: [] };
  const horizonte = await lerHorizonte(agora);
  const antesDe = new Date(horizonte.agora.getTime() - dias * MS_POR_DIA);

  for (const { chave, fonte } of fontesDeEventos()) {
    const comEventos = await fonte.tenantsComEventos({ desdeTxid: null, ateTxid: null });
    const tenants = tenantIds ? comEventos.filter((id) => tenantIds.includes(id)) : comEventos;

    for (const tenantId of tenants) {
      relatorio.tenants += 1;

      try {
        // Nunca passa do horizonte: o que está acima dele ainda pode estar chegando.
        const ate =
          (await posicaoMinimaParaLimpeza(chave, tenantId)) ?? posicaoAntesDe(horizonte.ateTxid);
        const preservar = await idsFalhosPreservados(chave, tenantId);

        relatorio.apagados += await fonte.limpar({ tenantId, ate, antesDe, preservar });
      } catch (erro) {
        relatorio.falhas.push({ tenantId, erro: codigoDoErro(erro) });
      }
    }
  }

  return relatorio;
}

/**
 * Relê os falhos não reprocessados do consumidor no tenant (pela fonte, por
 * id), chama o handler em ordem e marca `reprocessado_em` no sucesso. Sem rota:
 * é função do core para uso operacional.
 *
 * @param {{ consumidor: string, tenantId: string, agora?: Date }} alvo
 * @returns {Promise<{ reprocessados: number, falhas: number, ausentes: number }>}
 *   `ausentes`: o evento não existe mais na fonte
 */
export async function reprocessarFalhos({ consumidor: nome, tenantId, agora }) {
  const consumidor = consumidorDoRegistro(nome);

  if (!consumidor.handler) {
    throw new Error(`Consumidor "${nome}" sem handler: não há o que reprocessar.`);
  }

  const relatorio = { reprocessados: 0, falhas: 0, ausentes: 0 };
  const falhos = await listarFalhosPendentes({ consumidor: nome, tenantId });

  if (falhos.length === 0) {
    return relatorio;
  }

  const ids = falhos.map((falho) => falho.evento_id);
  const eventos = await fonteDeEventos(consumidor.fonte).lerPorIds({ tenantId, ids });
  const porId = new Map(eventos.map((evento) => [evento.id, evento]));

  for (const eventoId of ids) {
    const evento = porId.get(eventoId);

    if (!evento) {
      relatorio.ausentes += 1;
      continue;
    }

    try {
      await consumidor.handler(semPosicao(evento), { tenantId });
      await marcarReprocessado({ consumidor: nome, tenantId, eventoId, agora });
      relatorio.reprocessados += 1;
    } catch (erro) {
      relatorio.falhas += 1;

      await registrarFalhaNoReprocesso({
        consumidor: nome,
        tenantId,
        eventoId,
        erroCodigo: codigoDoErro(erro),
        agora,
      });
    }
  }

  return relatorio;
}
