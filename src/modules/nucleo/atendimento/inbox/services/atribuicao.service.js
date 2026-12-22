/**
 * @file Atribuir e transferir conversa (S1-E03, INB-08) e o histórico dela. Regras: OPERADOR pega
 * conversa sem dono e transfere as suas; DONO faz tudo; MASTER só lê. O destino é usuário ativo
 * DONO ou OPERADOR do tenant. A troca é condicional ao dono lido: quem perde a corrida recebe 409.
 * Avisa pelo C12 (`atribuicao`) depois de gravar; a visibilidade é a de `visibilidade.js`.
 * @layer service
 */
import {
  AppError,
  erroDeConflito,
  erroDeValidacao,
  erroNaoEncontrado,
} from '#core/errors/app-error.js';
import {
  avisoDeLimite,
  situacaoDosAtendentes,
} from '#modules/nucleo/atendimento/roteamento/roteamento.publico.js';
import { avisarSemFalhar } from '#modules/nucleo/atendimento/services/avisar-conversa.service.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import {
  buscarDonoDaConversa,
  listarDestinosPossiveis,
  listarHistoricoDaConversa,
  trocarDono,
  usuarioPodeReceber,
} from '../adapters/atribuicao.repository.js';
import { PAPEIS_QUE_ATRIBUEM, TIPOS_DE_EVENTO_DA_CONVERSA } from '../atribuicao.constants.js';
import { TIPOS_DE_AVISO } from '../constants.js';
import { podeVerConversa } from '../visibilidade.js';

/** @typedef {{ tenantId: string, userId: string, role: string }} Leitor */

const MENSAGEM_NAO_ENCONTRADA = 'Conversa não encontrada';

/** @param {string} mensagem */
const erroProibido = (mensagem) =>
  new AppError({
    statusCode: HTTP_STATUS.FORBIDDEN,
    code: ERROR_CODES.FORBIDDEN,
    message: mensagem,
  });

/**
 * A conversa existe e o leitor a vê (EQP-06); senão 404, sem revelar a conversa de outro.
 *
 * @param {Leitor} leitor
 * @param {string} conversaId
 */
async function conversaVisivel(leitor, conversaId) {
  const conversa = await buscarDonoDaConversa(leitor.tenantId, conversaId);

  if (
    !conversa ||
    !podeVerConversa(
      { usuarioId: leitor.userId, papel: leitor.role },
      { responsavelId: conversa.responsavelId },
    )
  ) {
    throw erroNaoEncontrado(MENSAGEM_NAO_ENCONTRADA);
  }

  return conversa;
}

/** @param {Leitor} leitor */
function exigirQuemAtribui(leitor) {
  if (!PAPEIS_QUE_ATRIBUEM.includes(leitor.role)) {
    throw erroProibido('Seu perfil não pode atribuir ou transferir conversas');
  }
}

/** @param {Leitor} leitor @param {string} destinoId */
async function exigirDestinoValido(leitor, destinoId) {
  if (!(await usuarioPodeReceber(leitor.tenantId, destinoId))) {
    throw erroDeValidacao('paraUsuarioId', 'O destino precisa ser um usuário ativo do atendimento');
  }
}

/**
 * Grava a troca e avisa. Perdeu a corrida (o dono mudou desde a leitura): 409, nada alterado.
 *
 * @param {Leitor} leitor
 * @param {{ conversaId: string, esperadoId: string | null, paraUsuarioId: string, tipo: string, nota?: string }} troca
 */
async function gravarTroca(leitor, troca) {
  const { gravou, eventoId } = await trocarDono(leitor.tenantId, {
    ...troca,
    autorId: leitor.userId,
  });

  if (!gravou) {
    throw erroDeConflito('conversaId', 'A conversa mudou de responsável. Atualize e tente de novo');
  }

  await avisarSemFalhar(leitor.tenantId, troca.conversaId, TIPOS_DE_AVISO.ATRIBUICAO, {
    ...(troca.esperadoId ? { responsavelAnteriorId: troca.esperadoId } : {}),
  });

  const aviso = await avisoDeLimiteSemFalhar(leitor.tenantId, troca.paraUsuarioId);

  return {
    conversaId: troca.conversaId,
    responsavelId: troca.paraUsuarioId,
    eventoId,
    alterou: true,
    // S3-C03 (EQP-04): a atribuição manual passa do limite, mas avisa.
    ...(aviso ? { aviso } : {}),
  };
}

/**
 * O aviso de limite do destino; falha na leitura não desfaz a troca já gravada (sem aviso).
 *
 * @param {string} tenantId
 * @param {string} usuarioId
 */
async function avisoDeLimiteSemFalhar(tenantId, usuarioId) {
  try {
    return await avisoDeLimite(tenantId, usuarioId);
  } catch {
    return null;
  }
}

/**
 * Pegar para si (sem `paraUsuarioId`) ou, só o DONO, atribuir a alguém. O OPERADOR só pega
 * conversa sem dono. Já ser o dono: sucesso sem gravar e sem aviso.
 *
 * @param {Leitor} leitor
 * @param {string} conversaId
 * @param {{ paraUsuarioId?: string }} entrada
 */
export async function atribuirConversa(leitor, conversaId, entrada) {
  exigirQuemAtribui(leitor);

  const { responsavelId } = await conversaVisivel(leitor, conversaId);
  const destinoId = entrada.paraUsuarioId ?? leitor.userId;

  if (leitor.role !== ROLES.DONO && destinoId !== leitor.userId) {
    throw erroProibido('Só o dono da conta atribui a conversa a outra pessoa');
  }

  if (responsavelId === destinoId) {
    return { conversaId, responsavelId, alterou: false };
  }

  if (leitor.role !== ROLES.DONO && responsavelId !== null) {
    throw erroDeConflito('conversaId', 'A conversa já tem responsável');
  }

  await exigirDestinoValido(leitor, destinoId);

  return gravarTroca(leitor, {
    conversaId,
    esperadoId: responsavelId,
    paraUsuarioId: destinoId,
    tipo: TIPOS_DE_EVENTO_DA_CONVERSA.ATRIBUICAO,
  });
}

/**
 * Transfere para outro usuário, com nota opcional. O OPERADOR só transfere as suas; o DONO,
 * qualquer uma. Transferir para quem já é o dono: 400.
 *
 * @param {Leitor} leitor
 * @param {string} conversaId
 * @param {{ paraUsuarioId: string, nota?: string }} entrada
 */
export async function transferirConversa(leitor, conversaId, { paraUsuarioId, nota }) {
  exigirQuemAtribui(leitor);

  const { responsavelId } = await conversaVisivel(leitor, conversaId);

  if (leitor.role !== ROLES.DONO && responsavelId !== leitor.userId) {
    throw erroProibido('Você só transfere conversas que são suas');
  }

  if (responsavelId === paraUsuarioId) {
    throw erroDeValidacao('paraUsuarioId', 'A conversa já é dessa pessoa');
  }

  await exigirDestinoValido(leitor, paraUsuarioId);

  return gravarTroca(leitor, {
    conversaId,
    esperadoId: responsavelId,
    paraUsuarioId,
    tipo: TIPOS_DE_EVENTO_DA_CONVERSA.TRANSFERENCIA,
    nota,
  });
}

/**
 * O histórico de quem vê a conversa (inclui o MASTER, que só lê).
 *
 * @param {Leitor} leitor
 * @param {string} conversaId
 */
export async function historicoDaConversa(leitor, conversaId) {
  await conversaVisivel(leitor, conversaId);

  const eventos = await listarHistoricoDaConversa(leitor.tenantId, conversaId);

  return {
    itens: eventos.map((evento) => ({
      id: evento.id,
      tipo: evento.tipo,
      criadoEm: evento.criadoEm instanceof Date ? evento.criadoEm.toISOString() : evento.criadoEm,
      nota: evento.nota ?? null,
      autor: pessoa(evento.autorId, evento.autorNome),
      de: pessoa(evento.deUsuarioId, evento.deNome),
      para: pessoa(evento.paraUsuarioId, evento.paraNome),
      // S1-D04: só no `tipo = 'transbordo'`.
      transbordo: evento.gatilho
        ? { gatilho: evento.gatilho, motivo: evento.motivo ?? null, termo: evento.termo ?? null }
        : null,
    })),
  };
}

/** @param {string | null} id @param {string | null} nome */
const pessoa = (id, nome) => (id ? { id, nome: nome ?? null } : null);

/**
 * Quem pode receber a conversa, para o seletor da transferência.
 *
 * @param {Leitor} leitor
 */
export async function destinosDaTransferencia(leitor) {
  exigirQuemAtribui(leitor);

  const [destinos, situacao] = await Promise.all([
    listarDestinosPossiveis(leitor.tenantId),
    situacaoDosAtendentes(leitor.tenantId).catch(() => null),
  ]);

  // S3-C03: com o roteamento ligado, a presença e a carga de cada um (só informação).
  if (!situacao?.roteamentoAtivo) {
    return { itens: destinos, roteamentoAtivo: false };
  }

  return {
    roteamentoAtivo: true,
    itens: destinos.map((destino) => ({
      ...destino,
      ...(situacao.porUsuario.get(destino.id) ?? {}),
    })),
  };
}
