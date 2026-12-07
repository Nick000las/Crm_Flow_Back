/**
 * @file Marcar como lida e "digitando…" (S1-A06, RESP-08). Ao abrir a conversa, marca a última
 * mensagem recebida como lida; ao responder, marca e mostra "digitando" antes de a mensagem sair.
 * Falha ou demora aqui nunca impede o envio nem a abertura da conversa.
 */
import { cacheGet, cacheSet } from '#core/cache/cache.js';
import { erroNaoEncontrado } from '#core/errors/app-error.js';
import { obterAdaptador } from '#modules/nucleo/atendimento/canais/adaptadores.js';
import { ErroDoCanal } from '#modules/nucleo/atendimento/canais/erro-do-canal.js';
import { MODOS_DA_IA, TIPOS_DE_ENVIO } from '#modules/nucleo/atendimento/constants.js';
import { podeVerConversa } from '#modules/nucleo/atendimento/inbox/visibilidade.js';
import { uuidSchema } from '#shared/validators/index.js';

import { buscarConversaParaEnvio, buscarUltimaRecebida } from '../adapters/envio.repository.js';
import {
  MENSAGENS_DO_ENVIO,
  TEMPO_LIMITE_DO_AVISO_MS,
  TTL_DA_LEITURA_SEGUNDOS,
} from '../constants.js';

/**
 * Regras que este arquivo garante (contrato C9, decisão 3, e S1-A06):
 *
 * - "Lida" e "digitando" saem pelo adaptador do canal da conversa (`obterAdaptador`), com o id
 *   da última mensagem RECEBIDA. Sem mensagem recebida, não há o que marcar: não chama a Meta.
 * - A Meta recebe o "digitando" junto com o "lida" (o adaptador faz os dois numa chamada).
 * - Não se marca duas vezes a mesma mensagem recebida: o último `external_id` marcado fica no
 *   cache por conversa. Sem Redis (ou cache perdido), a leitura é repetida: aceito, é idempotente.
 * - Modo sombra: envio de IA numa conversa em `shadow` não mostra nada. Pelo fluxo, uma mensagem
 *   de IA só é enviada depois da aprovação; nada indica "digitando" antes disso.
 * - Token inválido e conta restrita (o adaptador os relança) são o gancho do S1-A07; hoje só vão
 *   ao log, com o código.
 * - Log: tenant, canal e código. Nunca destinatário, texto ou id da mensagem.
 */

const PREFIXO_DO_LOG = '[atendimento:leitura]';

/**
 * @param {string} tenantId
 * @param {string} conversaId
 */
const chaveDaLeitura = (tenantId, conversaId) => `atendimento:lida:${tenantId}:${conversaId}`;

/**
 * Espera a promessa no máximo `TEMPO_LIMITE_DO_AVISO_MS`. Passou disso, o aviso segue em
 * segundo plano e quem chamou segue sem ele.
 *
 * @template T
 * @param {Promise<T>} promessa
 * @returns {Promise<T>}
 */
function noLimite(promessa) {
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;

  const limite = new Promise((_, rejeita) => {
    timer = globalThis.setTimeout(
      () => rejeita(new Error('tempo_limite_do_aviso')),
      TEMPO_LIMITE_DO_AVISO_MS,
    );
  });

  return Promise.race([promessa, limite]).finally(() => globalThis.clearTimeout(timer));
}

/**
 * @param {string} acao
 * @param {string} tenantId
 * @param {string} canalId
 * @param {unknown} erro
 */
function registrarFalha(acao, tenantId, canalId, erro) {
  const codigo = erro instanceof ErroDoCanal ? erro.codigo : 'erro_inesperado';

  console.warn(
    `${PREFIXO_DO_LOG} ${acao} falhou no canal ${canalId} (tenant ${tenantId}): ${codigo}`,
  );
}

/**
 * Abrir a conversa (inbox): marca a última mensagem recebida como lida. A regra de quem vê a
 * conversa é a do inbox (`podeVerConversa`); quem não vê recebe 404, como inexistente.
 *
 * Devolve `marcada: true` quando o pedido foi feito à Meta. Falha de rede ou da Meta só vai
 * ao log (o adaptador já trata): o resultado diz só que o pedido saiu.
 *
 * @param {{ tenantId: string, conversaId: string, ator: { usuarioId: string, papel: string } }} pedido
 * @returns {Promise<{ marcada: boolean, motivo?: 'sem_mensagem_recebida' | 'ja_marcada' | 'falhou_no_canal' }>}
 */
export async function marcarConversaComoLida({ tenantId, conversaId, ator }) {
  const conversa =
    ator && uuidSchema.safeParse(conversaId).success
      ? await buscarConversaParaEnvio(tenantId, conversaId)
      : null;

  if (!conversa || !podeVerConversa(ator, conversa)) {
    throw erroNaoEncontrado(MENSAGENS_DO_ENVIO.CONVERSA_NAO_ENCONTRADA);
  }

  const externalId = await buscarUltimaRecebida(tenantId, conversaId);

  if (!externalId) {
    return { marcada: false, motivo: 'sem_mensagem_recebida' };
  }

  const chave = chaveDaLeitura(tenantId, conversaId);

  if ((await cacheGet(chave)) === externalId) {
    return { marcada: false, motivo: 'ja_marcada' };
  }

  try {
    await noLimite(
      obterAdaptador(conversa.canalTipo).marcarComoLida({
        tenantId,
        canalId: conversa.canalId,
        externalId,
      }),
    );
  } catch (erro) {
    registrarFalha('marcarComoLida', tenantId, conversa.canalId, erro);

    return { marcada: false, motivo: 'falhou_no_canal' };
  }

  await cacheSet(chave, externalId, TTL_DA_LEITURA_SEGUNDOS);

  return { marcada: true };
}

/**
 * Responder (S1-A06): antes de a mensagem sair, marca a última recebida como lida e mostra
 * "digitando…". Nunca lança: qualquer falha (banco, Meta, tempo) vai ao log e o envio segue.
 *
 * @param {{
 *   tenantId: string,
 *   adaptador: import('../../canais/whatsapp.canal.js').AdaptadorDeCanal,
 *   posse: { conversaId: string, canalId: string, para: string, modoIa: string, tipoEnvio: string | null },
 * }} pedido  `posse` é a linha que `tomarPosseDoEnvio` devolve
 * @returns {Promise<void>}
 */
export async function avisarAntesDeEnviar({ tenantId, adaptador, posse }) {
  try {
    if (posse.modoIa === MODOS_DA_IA.SHADOW && posse.tipoEnvio === TIPOS_DE_ENVIO.IA) {
      return;
    }

    const externalId = await buscarUltimaRecebida(tenantId, posse.conversaId);

    if (!externalId) {
      return;
    }

    await noLimite(
      adaptador.indicarDigitando({
        tenantId,
        canalId: posse.canalId,
        para: posse.para,
        externalId,
      }),
    );

    await cacheSet(chaveDaLeitura(tenantId, posse.conversaId), externalId, TTL_DA_LEITURA_SEGUNDOS);
  } catch (erro) {
    registrarFalha('indicarDigitando', tenantId, posse.canalId, erro);
  }
}
