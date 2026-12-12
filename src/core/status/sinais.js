/**
 * @file Sinais dos serviços de terceiros para a página de status (M4): cada chamada ao
 * WhatsApp (Meta) e ao provedor de IA conta como sucesso ou erro num contador por minuto
 * (Redis quando há), lido em janela de 15 minutos pela checagem.
 */
import { incrementarContador, lerContador } from '#core/cache/contador-janela.js';

import { LIMIARES, TEMPOS_STATUS } from './constants.js';

/** Componentes medidos pela taxa de erro, com a chave usada aqui. */
export const COMPONENTE_EXTERNO = Object.freeze({ WHATSAPP: 'whatsapp', IA: 'ia' });

const PREFIXO = 'status:sinal:';

/** @param {Date} quando */
const minutoDe = (quando) => Math.floor(quando.getTime() / TEMPOS_STATUS.MS_POR_MINUTO);

/**
 * @param {string} componente
 * @param {'ok' | 'erro'} resultado
 * @param {number} minuto
 */
const chave = (componente, resultado, minuto) => `${PREFIXO}${componente}:${resultado}:${minuto}`;

/**
 * Conta uma chamada. Só o erro do serviço conta como erro (rede, 5xx, 429):
 * erro de configuração de um tenant (token inválido, 4xx) não é queda do
 * serviço. Nunca lança: o status não pode atrapalhar o envio.
 *
 * @param {string} componente  um de `COMPONENTE_EXTERNO`
 * @param {boolean} ok
 * @param {Date} [quando]
 */
export async function registrarResultadoExterno(componente, ok, quando = new Date()) {
  try {
    await incrementarContador(
      chave(componente, ok ? 'ok' : 'erro', minutoDe(quando)),
      TEMPOS_STATUS.CONTADOR_TTL_MS,
    );
  } catch {
    // Contador fora: a checagem vê menos amostras, e abaixo da mínima fica operacional.
  }
}

/**
 * Sucessos e erros dos últimos 15 minutos (o minuto atual incluso).
 *
 * @param {string} componente
 * @param {Date} agora
 */
export async function janelaDoComponente(componente, agora) {
  const atual = minutoDe(agora);
  const minutos = Array.from({ length: LIMIARES.JANELA_TAXA_MINUTOS }, (_, i) => atual - i);
  const contar = async (resultado) => {
    const totais = await Promise.all(
      minutos.map((minuto) => lerContador(chave(componente, resultado, minuto))),
    );

    return totais.reduce((soma, { total }) => soma + total, 0);
  };

  const [sucessos, erros] = await Promise.all([contar('ok'), contar('erro')]);

  return { sucessos, erros };
}
