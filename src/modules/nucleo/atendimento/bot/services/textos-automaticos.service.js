/**
 * @file Textos automáticos na rodada do bot (S1-C09 e S1-D06): boas-vindas, aviso de fora do
 * horário e a promessa de retorno do transbordo. Nunca criam uma segunda mensagem: entram na
 * que a rodada já vai enviar (resposta, rascunho, aviso do C07 ou plano B do C12) ou são a
 * única mensagem do transbordo.
 * @layer service
 */
import {
  haHumanoNoHorario,
  obterContextoDoNegocio,
} from '#modules/nucleo/atendimento/conhecimento/contexto.publico.js';
import { MODOS_DA_IA } from '#modules/nucleo/atendimento/constants.js';

import { reservarAvisoAutomatico } from '../adapters/avisos-automaticos.repository.js';
import { DECISOES_DO_BOT, LIMITES_DA_RODADA } from '../constants.js';
import { PLANO_B } from '../protecao/constants.js';
import { documentosDaBase, mascararResposta } from '../protecao/prompt.js';
import { avisoDoAssistente } from '../regras/regras-de-resposta.js';
import { juntarPartes, promessaDeRetorno, semApresentacaoRepetida } from '../textos/composicao.js';
import {
  AVISO_DE_TRANSBORDO_FORA_DO_HORARIO,
  CHAVE_DAS_BOAS_VINDAS,
  CHAVE_SEM_ABERTURA,
  MOTIVOS_SEM_MENSAGEM,
  PERIODO_DAS_BOAS_VINDAS_SEGUNDOS,
  TIPOS_DE_AVISO_AUTOMATICO,
} from '../textos/constants.js';

/**
 * Regras:
 *
 * - `shadow`: transbordo não ganha texto (nada sai sem aprovação); na resposta, os textos vão
 *   no rascunho, que a equipe aprova.
 * - Anti-loop: nada.
 * - Boas-vindas: antes da primeira mensagem da empresa na conversa (uma por contato em 24 h).
 *   Se já se apresentam como assistente virtual, o aviso do RESP-03 sai.
 * - Fora do horário, resposta: o texto do dono com a data de retorno, uma vez por período
 *   fechado. Sem texto do dono, nada.
 * - Fora do horário, transbordo (S1-D06): a promessa entra no aviso do C07; no plano B vai como
 *   `complemento`; sem aviso nenhum, a rodada ganha uma mensagem (mesmo sem texto do dono).
 * - Dentro do horário, ou sem horário cadastrado: o transbordo não muda.
 * - Os textos do dono passam pelo mascaramento do C11, como a resposta do modelo.
 * - Nunca lança: na falha, a decisão da rodada segue como estava.
 *
 * @param {{
 *   tenantId: string, rodadaId: string, agora: Date, teste?: boolean,
 *   situacao: { conversa: { id: string, modoIa: string }, ultimaDecisao: string | null },
 *   decidida: any,
 * }} pedido
 * @returns {Promise<any>} a decisão, com `resposta`, `avisarCliente` ou `complemento` ajustados
 */
export async function aplicarTextosAutomaticos(pedido) {
  const { tenantId, rodadaId, decidida } = pedido;

  try {
    return await compor(pedido);
  } catch {
    console.warn(
      `[atendimento] textos automáticos fora da rodada ${rodadaId} (tenant ${tenantId}): erro`,
    );

    return decidida;
  }
}

/** @param {Parameters<typeof aplicarTextosAutomaticos>[0]} pedido */
async function compor({ tenantId, rodadaId, situacao, decidida, agora, teste = false }) {
  const { conversa } = situacao;
  const transbordo = decidida.decisao === DECISOES_DO_BOT.TRANSBORDAR;
  const sombra = conversa.modoIa === MODOS_DA_IA.SHADOW;

  if ((transbordo && sombra) || MOTIVOS_SEM_MENSAGEM.includes(decidida.motivo)) {
    return decidida;
  }

  const contexto = await obterContextoDoNegocio(tenantId);
  const horario = haHumanoNoHorario(contexto.horario, agora);
  const promessa = horario.disponivel
    ? null
    : promessaDeRetorno(horario.proximaAbertura, contexto.horario.fuso);

  // Plano B (C12): a mensagem é dele; a promessa vai junto.
  if (transbordo && PLANO_B.MOTIVOS.includes(decidida.motivo)) {
    return promessa ? { ...decidida, complemento: promessa } : decidida;
  }

  const avisoPronto = Boolean(decidida.resposta) && (!transbordo || decidida.avisarCliente);
  const soDoTransbordo = transbordo && !avisoPronto;

  if (!avisoPronto && !(soDoTransbordo && promessa)) {
    return decidida;
  }

  const textos = contexto.mensagens;
  const permitidos = documentosDaBase(contexto);
  const doDono = (texto) => (texto ? mascararResposta(texto, permitidos) : null);

  /** No simulador não há marca: primeira resposta é a conversa sem saída. */
  const reservar = async (tipo, chave, periodoDoContatoSegundos) => {
    if (teste) {
      return tipo !== TIPOS_DE_AVISO_AUTOMATICO.BOAS_VINDAS || !situacao.ultimaDecisao;
    }

    return reservarAvisoAutomatico(tenantId, {
      conversaId: conversa.id,
      rodadaId,
      tipo,
      chave,
      periodoDoContatoSegundos,
      posseSegundos: LIMITES_DA_RODADA.POSSE_SEGUNDOS,
    }).catch(() => false);
  };

  const boasVindas = doDono(textos?.boasVindas);
  const comBoasVindas =
    boasVindas &&
    (await reservar(
      TIPOS_DE_AVISO_AUTOMATICO.BOAS_VINDAS,
      CHAVE_DAS_BOAS_VINDAS,
      PERIODO_DAS_BOAS_VINDAS_SEGUNDOS,
    ));
  // No aviso de transbordo do C07 entra só a promessa: o texto do dono não é reservado.
  const usaForaDoHorario = Boolean(promessa) && (!transbordo || soDoTransbordo);
  const foraDoHorario = usaForaDoHorario ? doDono(textos?.foraDoHorario) : null;
  const comForaDoHorario =
    foraDoHorario &&
    (await reservar(
      TIPOS_DE_AVISO_AUTOMATICO.FORA_DO_HORARIO,
      horario.proximaAbertura ?? CHAVE_SEM_ABERTURA,
    ));

  let corpo;
  let fim = null;

  if (soDoTransbordo) {
    corpo = `${comForaDoHorario ? foraDoHorario : AVISO_DE_TRANSBORDO_FORA_DO_HORARIO}\n${promessa}`;
  } else {
    corpo = comBoasVindas
      ? semApresentacaoRepetida(decidida.resposta, {
          boasVindas,
          avisoDoAssistente: avisoDoAssistente(contexto),
        })
      : decidida.resposta;

    if (transbordo) {
      fim = promessa;
    } else if (comForaDoHorario) {
      fim = `${foraDoHorario}\n${promessa}`;
    }
  }

  const resposta = juntarPartes({ inicio: comBoasVindas ? boasVindas : null, corpo, fim });

  if (!resposta || resposta === decidida.resposta) {
    return decidida;
  }

  return { ...decidida, resposta, ...(transbordo ? { avisarCliente: true } : {}) };
}
