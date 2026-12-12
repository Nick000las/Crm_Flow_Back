/**
 * @file Erros tipados da agenda: cada fábrica devolve um `AppError` público (404, 409 ou 400 com
 * `fields`), para os services falarem de domínio sem montar resposta HTTP.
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
