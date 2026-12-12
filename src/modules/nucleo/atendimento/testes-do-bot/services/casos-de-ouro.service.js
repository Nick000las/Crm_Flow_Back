/**
 * @file Casos de ouro para o tenant (S2-AJ11): listar com o estado (ligado ou desligado) e
 * ligar ou desligar um caso. Os casos são do código e não se editam nem se apagam; só o
 * tenant pode desligar um, e desligar pede confirmação explícita (igual a caso reprovado).
 * @layer service
 */
import { AppError, erroNaoEncontrado } from '#core/errors/app-error.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import {
  comTransacaoDosTestes,
  definirCasoDeOuroDoTenant,
  lerDosTestes,
  selecionarCasosDeOuroDoTenant,
} from '../adapters/testes.repository.js';
import { CASOS_DE_OURO, ehCasoDeOuro } from '../casos-de-ouro.js';
import { CODIGOS_DOS_TESTES } from '../constants.js';

/**
 * Todos os casos de ouro com o estado do tenant. `ativo` vale `true` sem linha (ligado).
 *
 * @param {string} tenantId
 */
export async function listarCasosDeOuro(tenantId) {
  const mudancas = await lerDosTestes(tenantId, (tx) =>
    selecionarCasosDeOuroDoTenant(tx, tenantId),
  );
  const porId = new Map(mudancas.map((linha) => [linha.casoId, linha]));

  return CASOS_DE_OURO.map((caso) => {
    const mudanca = porId.get(caso.id);

    return {
      id: caso.id,
      titulo: caso.titulo,
      porQue: caso.porQue,
      mensagens: caso.mensagens,
      esperado: caso.esperado,
      ouro: true,
      ativo: mudanca ? mudanca.ativo : true,
      atualizadoEm: mudanca?.atualizadoEm ?? null,
      atualizadoPorNome: mudanca?.atualizadoPorNome ?? null,
    };
  });
}

/**
 * Liga ou desliga um caso de ouro para o tenant. Desligar sem `confirmaDesligar` é 409 com a
 * explicação (o dono vê o porquê antes de confirmar). Religar não pede confirmação.
 *
 * @param {string} tenantId
 * @param {string} casoId
 * @param {{ ativo: boolean, confirmaDesligar: boolean }} dados
 * @param {string} usuarioId
 */
export async function definirCasoDeOuro(tenantId, casoId, { ativo, confirmaDesligar }, usuarioId) {
  if (!ehCasoDeOuro(casoId)) {
    throw erroNaoEncontrado('Caso de ouro não encontrado.');
  }

  if (!ativo && confirmaDesligar !== true) {
    throw new AppError({
      statusCode: HTTP_STATUS.CONFLICT,
      code: ERROR_CODES.RESOURCE_CONFLICT,
      message:
        'Desligar um caso de ouro deixa a regressão passar sem aviso. Confirme que quer desligá-lo para esta empresa.',
      details: { codigo: CODIGOS_DOS_TESTES.CONFIRMACAO_NECESSARIA, casoId },
    });
  }

  return comTransacaoDosTestes(tenantId, async (tx) => {
    const linha = await definirCasoDeOuroDoTenant(tx, tenantId, casoId, ativo, usuarioId);

    console.info(
      `[atendimento][testes-do-bot] caso de ouro ${casoId} ${ativo ? 'ligado' : 'desligado'}: tenant=${tenantId}`,
    );

    return { id: linha.casoId, ativo: linha.ativo, atualizadoEm: linha.atualizadoEm };
  });
}
