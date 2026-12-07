/**
 * @file Canal desconectado (OPS-06): muda o canal para `erro` e avisa DONO e MASTER no sino, uma
 * vez por ciclo.
 */
import { criarNotificacoes, donosAtivosDoTenant } from '#core/notificacoes/notificacoes.js';

import { listarMasterAtivos, mudarCanalParaErro } from '../adapters/canal-com-erro.repository.js';
import { MODULO_ATENDIMENTO } from '../constants.js';
import { CODIGOS_QUE_DESCONECTAM, NOTIFICACAO_CANAL_COM_ERRO } from './constants.js';

/**
 * @param {string} canalId
 * @param {string} versao
 */
function chaveDoCiclo(canalId, versao) {
  return `${NOTIFICACAO_CANAL_COM_ERRO.TIPO}:${canalId}:${versao}`;
}

/**
 * Muda o canal para `erro` só se ainda não estiver em `erro`; só quando
 * mudou, avisa os DONO do tenant e os MASTER. Enquanto continuar em `erro`,
 * não avisa de novo; reativado o canal (o cadastro põe `ativo`), um novo
 * erro abre outro ciclo e avisa outra vez. O texto não leva token nem
 * número, só o nome do canal.
 *
 * Falha ao avisar não derruba quem chamou (o envio): vai ao log, só com
 * códigos.
 *
 * @param {{ tenantId: string, canalId: string, codigo: string }} pedido
 * @returns {Promise<{ mudou: boolean }>}
 */
export async function marcarCanalComErro({ tenantId, canalId, codigo }) {
  const canal = await mudarCanalParaErro(tenantId, canalId);

  if (!canal) {
    return { mudou: false };
  }

  try {
    const base = {
      modulo: MODULO_ATENDIMENTO,
      tipo: NOTIFICACAO_CANAL_COM_ERRO.TIPO,
      titulo: NOTIFICACAO_CANAL_COM_ERRO.TITULO,
      corpo: `O canal ${canal.nome} parou de funcionar e precisa ser reconectado. Atualize o acesso do canal e reative-o.`,
      dados: { canalId, codigo },
      chaveDedup: chaveDoCiclo(canalId, canal.versao),
    };
    const [donos, masters] = await Promise.all([
      donosAtivosDoTenant(tenantId),
      listarMasterAtivos(),
    ]);

    await criarNotificacoes(
      tenantId,
      donos.map((usuarioId) => ({ ...base, usuarioId })),
    );

    // O sino do MASTER lê no tenant dele, não no da empresa.
    const porTenant = Map.groupBy(masters, (master) => master.tenantId);

    await Promise.all(
      [...porTenant].map(([tenantDoMaster, lista]) =>
        criarNotificacoes(
          tenantDoMaster,
          lista.map((master) => ({ ...base, usuarioId: master.id })),
        ),
      ),
    );
  } catch {
    console.error(
      `[atendimento] aviso de canal com erro falhou (tenant ${tenantId}, canal ${canalId}, ${codigo})`,
    );
  }

  return { mudou: true };
}

/**
 * @param {string} codigo
 * @returns {boolean} se esse código do C9 significa canal desconectado
 */
export function desconectaOCanal(codigo) {
  return CODIGOS_QUE_DESCONECTAM.includes(codigo);
}
