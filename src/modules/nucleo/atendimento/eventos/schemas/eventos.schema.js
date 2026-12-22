/**
 * @file Schema (Zod) do payload de cada evento da conversa no outbox do C1 (S2-E01). Só ids,
 * chaves fixas e a versão, todos em texto (o C1 entrega `chaves: Record<string, string>`).
 */
import { z } from 'zod';

import { INTENCOES_DO_CLIENTE } from '#modules/nucleo/atendimento/bot/constants.js';
import { TIPOS_DE_ENVIO } from '#modules/nucleo/atendimento/constants.js';
import { TIPOS_DE_EVENTO_DA_CONVERSA } from '#modules/nucleo/atendimento/inbox/atribuicao.constants.js';
import { GATILHOS_DE_TRANSBORDO } from '#modules/nucleo/atendimento/transbordo/constants.js';

import {
  AUTORES_DA_MENSAGEM,
  EVENTOS_DA_CONVERSA,
  ORIGENS_DO_EVENTO,
  TAMANHO_MAXIMO_DO_CODIGO,
  VERSAO_DOS_EVENTOS,
} from '../constants.js';

const id = z.string().uuid();
const lista = (valores) => z.enum(/** @type {[string, ...string[]]} */ (Object.values(valores)));
const origem = (...valores) => z.enum(/** @type {[string, ...string[]]} */ (valores));

/**
 * Código fixo vindo de uma lista do módulo ou de um CHECK do banco (tipo da mensagem, motivo do
 * transbordo, do anti-loop): minúsculas, dígitos e `_`.
 */
const codigo = z
  .string()
  .max(TAMANHO_MAXIMO_DO_CODIGO)
  .regex(/^[a-z][a-z0-9_]*$/);

/** Instante em ISO 8601 (UTC). */
const instante = z.string().datetime();

/** Toda chave de todo evento. */
const base = { versao: z.literal(VERSAO_DOS_EVENTOS), conversaId: id };

const conversaAberta = z.object({ ...base, canalId: id, pessoaId: id.optional() }).strict();

const mensagemRecebida = z
  .object({
    ...base,
    mensagemId: id,
    autor: z.literal(AUTORES_DA_MENSAGEM.CLIENTE),
    tipo: codigo,
  })
  .strict();

const mensagemEnviada = z
  .object({
    ...base,
    mensagemId: id,
    autor: z.enum([AUTORES_DA_MENSAGEM.ATENDENTE, AUTORES_DA_MENSAGEM.BOT]),
    tipo: codigo,
    tipoEnvio: lista(TIPOS_DE_ENVIO),
    usuarioId: id.optional(),
  })
  .strict();

const atribuida = z
  .object({
    ...base,
    modo: lista(TIPOS_DE_EVENTO_DA_CONVERSA),
    // Ausente só no reencaminhamento (S3-C05): a conversa voltou para a fila.
    responsavelId: id.optional(),
    responsavelAnteriorId: id.optional(),
    autorId: id.optional(),
  })
  .strict()
  .refine((dados) => dados.responsavelId || dados.modo === 'reencaminhamento', {
    message: 'responsavelId obrigatório',
    path: ['responsavelId'],
  });

const resolvida = z
  .object({
    ...base,
    origem: origem(
      ORIGENS_DO_EVENTO.INATIVIDADE,
      ORIGENS_DO_EVENTO.ANONIMIZACAO,
      // S2-G05: resolvida à mão pela equipe (mesmo evento e mesma pesquisa da inatividade).
      ORIGENS_DO_EVENTO.PESSOA,
    ),
  })
  .strict();

const transbordo = z
  .object({
    ...base,
    gatilho: lista(GATILHOS_DE_TRANSBORDO),
    motivo: codigo,
    rodadaId: id.optional(),
  })
  .strict();

const botPausado = z
  .object({
    ...base,
    origem: origem(ORIGENS_DO_EVENTO.PESSOA, ORIGENS_DO_EVENTO.ANTI_LOOP),
    usuarioId: id.optional(),
    pausadoAte: instante.optional(),
    motivo: codigo.optional(),
  })
  .strict();

const botDevolvido = z
  .object({
    ...base,
    origem: origem(ORIGENS_DO_EVENTO.PESSOA, ORIGENS_DO_EVENTO.FIM_DA_PAUSA),
    usuarioId: id.optional(),
  })
  .strict();

const pessoaVinculada = z
  .object({
    ...base,
    pessoaId: id,
    origem: origem(ORIGENS_DO_EVENTO.PESSOA, ORIGENS_DO_EVENTO.CANAL),
    usuarioId: id.optional(),
  })
  .strict();

const intencaoDefinida = z.object({ ...base, intencao: lista(INTENCOES_DO_CLIENTE) }).strict();

const ferramentaExecutada = z
  .object({ ...base, chamadaId: id, ferramenta: codigo, aprovadaPor: id.optional() })
  .strict();

const etiquetaDaConversa = z
  .object({
    ...base,
    etiquetaId: id,
    origem: origem(ORIGENS_DO_EVENTO.PESSOA, ORIGENS_DO_EVENTO.BOT),
    usuarioId: id.optional(),
  })
  .strict();

/** O schema do payload, por `tipo`. Tipo fora daqui não é gravado. */
export const PAYLOAD_DO_EVENTO = Object.freeze({
  [EVENTOS_DA_CONVERSA.ABERTA]: conversaAberta,
  [EVENTOS_DA_CONVERSA.MENSAGEM_RECEBIDA]: mensagemRecebida,
  [EVENTOS_DA_CONVERSA.MENSAGEM_ENVIADA]: mensagemEnviada,
  [EVENTOS_DA_CONVERSA.ATRIBUIDA]: atribuida,
  [EVENTOS_DA_CONVERSA.RESOLVIDA]: resolvida,
  [EVENTOS_DA_CONVERSA.TRANSBORDO]: transbordo,
  [EVENTOS_DA_CONVERSA.BOT_PAUSADO]: botPausado,
  [EVENTOS_DA_CONVERSA.BOT_DEVOLVIDO]: botDevolvido,
  [EVENTOS_DA_CONVERSA.PESSOA_VINCULADA]: pessoaVinculada,
  [EVENTOS_DA_CONVERSA.INTENCAO_DEFINIDA]: intencaoDefinida,
  [EVENTOS_DA_CONVERSA.FERRAMENTA_EXECUTADA]: ferramentaExecutada,
  [EVENTOS_DA_CONVERSA.ETIQUETADA]: etiquetaDaConversa,
  [EVENTOS_DA_CONVERSA.ETIQUETA_REMOVIDA]: etiquetaDaConversa,
});
