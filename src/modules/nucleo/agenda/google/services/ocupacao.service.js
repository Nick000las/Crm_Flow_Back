/**
 * @file SERVICE: o adaptador de LEITURA do Google para a disponibilidade da agenda (S2-B04,
 * D-S2-4 a): os eventos ocupados do calendário vinculado ao recurso viram `ocupacoes` (bloqueios
 * externos) no cálculo puro de horários livres, sem reescrevê-lo. Cache curto no banco (só
 * intervalo e id do evento); se o Google falhar, usa o último cache e avisa
 * `google_indisponivel`. NUNCA lança: a reserva não depende do Google.
 */
import { buscarFusoDoTenant } from '#modules/nucleo/agenda/adapters/agenda-tenant.repository.js';
import { lerInstante } from '#modules/nucleo/agenda/services/fuso.js';

import {
  buscarConexao,
  buscarVinculoDoRecurso,
  listarOcupadosDoVinculo,
  marcarLeituraIndisponivel,
  trocarOcupadosDoVinculo,
} from '../adapters/google.repository.js';
import {
  AVISO_GOOGLE_INDISPONIVEL,
  ESTADOS_DA_CONEXAO,
  ESTADOS_DA_LEITURA,
  PREFIXO_DO_EVENTO,
  TEMPOS_DO_GOOGLE,
} from '../constants.js';
import { codigoDoErroDoGoogle } from '../erro-do-google.js';
import { configuracaoDoGoogle, obterProvedorDoGoogle } from '../provedor.js';
import { comTokenDeAcesso } from './acesso.service.js';

/** Evento que a própria Matiz criou (`reserva` + 32 hex): já está na agenda como reserva. */
const EVENTO_DA_MATIZ = new RegExp(`^${PREFIXO_DO_EVENTO}[0-9a-f]{32}$`, 'u');

/**
 * @typedef {{ inicio: Date, fim: Date }} Ocupacao
 * @typedef {{ ocupacoes: Ocupacao[], avisos: string[] }} OcupacaoDoGoogle
 */

const VAZIO = Object.freeze({ ocupacoes: [], avisos: [] });

/**
 * O cache do vínculo ainda serve para `[de, ate)`? (lido há menos que o TTL e cobrindo a janela)
 *
 * @param {import('../adapters/google.repository.js').VinculoRow} vinculo
 * @param {{ de: Date, ate: Date }} janela
 * @param {number} agoraMs  relógio de parede (o cache não segue o `agora` de negócio)
 */
export function cacheFresco(vinculo, { de, ate }, agoraMs) {
  if (vinculo.leitura_estado !== ESTADOS_DA_LEITURA.OK || !vinculo.ocupado_lido_em) {
    return false;
  }

  const lidoHaMs = agoraMs - new Date(vinculo.ocupado_lido_em).getTime();

  return (
    lidoHaMs >= 0 &&
    lidoHaMs < TEMPOS_DO_GOOGLE.CACHE_DE_OCUPADO_MS &&
    vinculo.ocupado_de !== null &&
    vinculo.ocupado_ate !== null &&
    new Date(vinculo.ocupado_de).getTime() <= de.getTime() &&
    new Date(vinculo.ocupado_ate).getTime() >= ate.getTime()
  );
}

/**
 * Ocupado do Google → intervalo da agenda. Dia inteiro (`AAAA-MM-DD`) é lido no fuso do tenant;
 * o evento criado pela Matiz e o intervalo inválido saem (`null`).
 *
 * @param {import('../adapters/google-calendar.provider.js').OcupadoDoGoogle} ocupado
 * @param {string} fuso
 * @returns {{ eventoId: string, inicio: Date, fim: Date } | null}
 */
export function intervaloDoOcupado(ocupado, fuso) {
  if (EVENTO_DA_MATIZ.test(ocupado.eventoId)) {
    return null;
  }

  const inicio = lerInstante(ocupado.inicio, fuso);
  const fim = lerInstante(ocupado.fim, fuso);

  if (inicio === null || fim === null || fim <= inicio) {
    return null;
  }

  return { eventoId: ocupado.eventoId, inicio: new Date(inicio), fim: new Date(fim) };
}

/**
 * Lê o Google para o vínculo e troca o cache. Lança o erro do Google (quem chama trata).
 *
 * @param {string} tenantId
 * @param {import('../adapters/google.repository.js').VinculoRow} vinculo
 * @param {{ de: Date, ate: Date, agoraMs: number }} pedido
 */
async function lerDoGoogle(tenantId, vinculo, { de, ate, agoraMs }) {
  const conexao = await buscarConexao(tenantId, vinculo.conexao_id);

  if (!conexao || conexao.estado !== ESTADOS_DA_CONEXAO.CONECTADA) {
    throw new Error('conexao_indisponivel');
  }

  const fuso = (await buscarFusoDoTenant(tenantId)) ?? 'UTC';
  const lerDe = new Date(de.getTime() - TEMPOS_DO_GOOGLE.FOLGA_DE_LEITURA_MS);
  const lerAte = new Date(ate.getTime() + TEMPOS_DO_GOOGLE.FOLGA_DE_LEITURA_MS);
  const lidos = await comTokenDeAcesso(tenantId, conexao, (accessToken) =>
    obterProvedorDoGoogle().listarOcupados({
      accessToken,
      calendarioId: vinculo.calendario_id,
      de: lerDe,
      ate: lerAte,
    }),
  );
  const ocupados = lidos
    .map((ocupado) => intervaloDoOcupado(ocupado, fuso))
    .filter((ocupado) => ocupado !== null);

  await trocarOcupadosDoVinculo(tenantId, vinculo.id, {
    de: lerDe,
    ate: lerAte,
    lidoEm: new Date(agoraMs),
    ocupados: /** @type {{ eventoId: string, inicio: Date, fim: Date }[]} */ (ocupados),
  });
}

/**
 * Os intervalos ocupados no Google Calendar vinculado ao recurso, em `[de, ate)`.
 *
 * - Sem a integração configurada ou sem vínculo: nada (sem custo de rede).
 * - Cache fresco: do banco.
 * - Senão, lê o Google e troca o cache; se o Google (ou a conexão) falhar, usa o último cache
 *   que houver e devolve o aviso `google_indisponivel`.
 *
 * @param {string} tenantId
 * @param {string} recursoId
 * @param {{ de: Date, ate: Date }} janela
 * @param {{ relogio?: () => number }} [opcoes]
 * @returns {Promise<OcupacaoDoGoogle>}
 */
export async function ocupacoesDoGoogle(tenantId, recursoId, { de, ate }, opcoes = {}) {
  if (!configuracaoDoGoogle()) {
    return VAZIO;
  }

  try {
    const vinculo = await buscarVinculoDoRecurso(tenantId, recursoId);

    if (!vinculo) {
      return VAZIO;
    }

    const agoraMs = (opcoes.relogio ?? Date.now)();
    const avisos = [];

    if (!cacheFresco(vinculo, { de, ate }, agoraMs)) {
      try {
        await lerDoGoogle(tenantId, vinculo, { de, ate, agoraMs });
      } catch (erro) {
        avisos.push(AVISO_GOOGLE_INDISPONIVEL);
        await marcarLeituraIndisponivel(tenantId, vinculo.id, codigoDoErroDoGoogle(erro));
      }
    }

    const guardados = await listarOcupadosDoVinculo(tenantId, vinculo.id, { de, ate });

    return {
      ocupacoes: guardados.map((linha) => ({ inicio: linha.inicio, fim: linha.fim })),
      avisos,
    };
  } catch {
    // Falha do próprio banco ao ler o cache: a reserva segue sem o Google.
    return { ocupacoes: [], avisos: [AVISO_GOOGLE_INDISPONIVEL] };
  }
}
