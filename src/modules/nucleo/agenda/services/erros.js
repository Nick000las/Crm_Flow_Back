/**
 * @file Erros tipados da agenda: cada fábrica devolve um `AppError` público (404, 409 ou 400 com
 * `fields`), para os services falarem de domínio sem montar resposta HTTP. A reserva (S2-B02,
 * C14) acrescenta o 409 de horário indisponível com `details.motivo` (lista fechada).
 */
import { AppError } from '#core/errors/app-error.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

function naoEncontrado(mensagem) {
  return new AppError({
    statusCode: HTTP_STATUS.NOT_FOUND,
    code: ERROR_CODES.RESOURCE_NOT_FOUND,
    message: mensagem,
  });
}

function conflito(campo, mensagem) {
  return new AppError({
    statusCode: HTTP_STATUS.CONFLICT,
    code: ERROR_CODES.RESOURCE_CONFLICT,
    message: mensagem,
    fields: { [campo]: [mensagem] },
  });
}

function invalido(campo, mensagem) {
  return new AppError({
    statusCode: HTTP_STATUS.BAD_REQUEST,
    code: ERROR_CODES.VALIDATION_ERROR,
    message: mensagem,
    fields: { [campo]: [mensagem] },
  });
}

export const erroRecursoNaoEncontrado = () => naoEncontrado('Recurso não encontrado');
export const erroServicoNaoEncontrado = () => naoEncontrado('Serviço não encontrado');
export const erroBloqueioNaoEncontrado = () => naoEncontrado('Bloqueio não encontrado');
export const erroRegraNaoEncontrada = () => naoEncontrado('Regra do recurso não encontrada');

export const erroNomeDeRecursoEmUso = () =>
  conflito('nome', 'Já existe um recurso desse tipo com esse nome');
export const erroNomeDeServicoEmUso = () => conflito('nome', 'Já existe um serviço com esse nome');

export const erroUsuarioInvalido = () =>
  invalido('usuarioId', 'Usuário não encontrado nesta empresa');
export const erroUsuarioSoParaProfissional = () =>
  invalido('usuarioId', 'Só um profissional pode estar ligado a um usuário');
export const erroEnderecoSoParaUnidade = () =>
  invalido('endereco', 'Só uma unidade tem endereço e link do mapa');
export const erroUnidadeInvalida = () =>
  invalido('unidadeId', 'Informe um recurso do tipo unidade desta empresa');
export const erroUnidadeNaoPodeTerUnidade = () =>
  invalido('unidadeId', 'Uma unidade não pertence a outra unidade');
export const erroRecursosInvalidos = () =>
  invalido('recursoIds', 'Há recurso que não existe nesta empresa');
export const erroRecursoInativo = () => invalido('recursoId', 'O recurso está inativo');
export const erroServicoInativo = () => invalido('servicoId', 'O serviço está inativo');
export const erroServicoNaoAtendido = () =>
  invalido('servicoId', 'Esse recurso não atende esse serviço');
export const erroRecursoDoBloqueioInvalido = () =>
  invalido('recursoId', 'Recurso não encontrado nesta empresa');
export const erroPeriodoInvalido = (campo = 'fim') =>
  invalido(campo, 'O fim deve ser depois do início');
export const erroJanelaGrande = (dias) =>
  invalido('ate', `Consulte no máximo ${dias} dias por vez`);
export const erroFusoDoTenant = () =>
  invalido('tenant', 'O fuso horário da empresa não está configurado');
export const erroExpedienteSobreposto = () =>
  invalido('intervalos', 'Há intervalos do expediente que se sobrepõem no mesmo dia');

export const erroReservaNaoEncontrada = () => naoEncontrado('Reserva não encontrada');
export const erroHorarioInvalido = (campo = 'inicio') =>
  invalido(campo, 'Informe o horário em ISO 8601 com fuso ou AAAA-MM-DDTHH:MM (hora local)');
export const erroMinutoQuebrado = (campo = 'inicio') =>
  invalido(campo, 'O horário deve cair em minuto cheio');
export const erroDuracaoInvalida = (campo = 'duracaoMinutos') =>
  invalido(campo, 'Informe o serviço ou a duração, de 5 a 1440 minutos');
export const erroFimNaoBateComServico = () =>
  invalido('fim', 'O fim não bate com a duração do serviço');
export const erroConsultaSemAlvo = () => invalido('recursoId', 'Informe o recurso ou o serviço');
export const erroCampoInvalido = (campo, mensagem) => invalido(campo, mensagem);
export const erroRecursoComReservas = () =>
  conflito('id', 'O recurso tem reservas; desative em vez de excluir');

/**
 * 409 do horário que não pode ser reservado. `details.motivo` é um de
 * `MOTIVOS_DE_INDISPONIBILIDADE`, para quem chama explicar ao cliente sem ler a mensagem.
 *
 * @param {string} motivo
 */
export function erroHorarioIndisponivel(motivo) {
  return new AppError({
    statusCode: HTTP_STATUS.CONFLICT,
    code: ERROR_CODES.RESOURCE_CONFLICT,
    message: 'Esse horário não está disponível',
    fields: { inicio: ['Esse horário não está disponível'] },
    details: { motivo },
  });
}

/**
 * 409 de uma mudança que o estado da reserva não permite (`details.motivo`: `cancelada`,
 * `expirada`, `chave_reutilizada`).
 *
 * @param {string} motivo
 * @param {string} mensagem
 */
export function erroEstadoDaReserva(motivo, mensagem) {
  return new AppError({
    statusCode: HTTP_STATUS.CONFLICT,
    code: ERROR_CODES.RESOURCE_CONFLICT,
    message: mensagem,
    details: { motivo },
  });
}
