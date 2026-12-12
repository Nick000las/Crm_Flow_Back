/**
 * @file Entradas das funções da API pública do CRM que as ferramentas do bot usam (C3 v3,
 * S2-A04 a S2-A06). O tenant nunca vem daqui: vem do `ator`.
 */
import { z } from 'zod';

import { ALVOS_DO_RESPONSAVEL, LIMITES_DO_PEDIDO_DO_BOT, TAREFA_DO_BOT } from '../constants.js';

const uuid = (mensagem) => z.string({ required_error: mensagem }).uuid(mensagem);

const texto = (mensagem, maximo) =>
  z
    .string({ required_error: mensagem, invalid_type_error: mensagem })
    .trim()
    .min(1, mensagem)
    .max(maximo);

const chaveDaChamada = z
  .string({ required_error: 'Informe a chave da chamada' })
  .trim()
  .min(1, 'Informe a chave da chamada')
  .max(TAREFA_DO_BOT.CHAVE_MAXIMA);

/** `resolverMovimentoDeEtapa` e `moverEtapaDaOportunidade`. */
export const moverEtapaSchema = z
  .object({
    oportunidadeId: uuid('Id de oportunidade inválido').optional(),
    /** A pessoa da conversa: sem `oportunidadeId`, vale a oportunidade aberta dela. */
    pessoaId: uuid('Id de pessoa inválido').optional(),
    etapa: texto('Informe a etapa de destino', LIMITES_DO_PEDIDO_DO_BOT.ETAPA),
    motivoPerda: texto(
      'Informe o motivo da perda',
      LIMITES_DO_PEDIDO_DO_BOT.MOTIVO_PERDA,
    ).nullish(),
  })
  .strict()
  .refine((entrada) => entrada.oportunidadeId || entrada.pessoaId, {
    message: 'Informe a oportunidade ou a pessoa',
    path: ['oportunidadeId'],
  });

/** O segundo argumento de `moverEtapaDaOportunidade`: quem aprovou, se alguém aprovou. */
export const aprovacaoSchema = z
  .object({ aprovadoPorId: uuid('Id de usuário inválido').nullish() })
  .strict()
  .default({});

/** `criarTarefa`. */
export const criarTarefaSchema = z
  .object({
    titulo: texto('Informe o título da tarefa', TAREFA_DO_BOT.TITULO_MAXIMO),
    prazo: z.coerce.date({ invalid_type_error: 'Informe um prazo válido' }),
    notas: texto('Notas inválidas', TAREFA_DO_BOT.NOTAS_MAXIMAS).nullish(),
    responsavelId: uuid('Id de responsável inválido').nullish(),
    oportunidadeId: uuid('Id de oportunidade inválido').nullish(),
    chave: chaveDaChamada,
  })
  .strict();

/** `atribuirResponsavel`. */
export const atribuirResponsavelSchema = z
  .object({
    responsavelId: uuid('Id de responsável inválido'),
    alvo: z
      .enum([ALVOS_DO_RESPONSAVEL.OPORTUNIDADE, ALVOS_DO_RESPONSAVEL.PESSOA])
      .default(ALVOS_DO_RESPONSAVEL.OPORTUNIDADE),
    oportunidadeId: uuid('Id de oportunidade inválido').nullish(),
  })
  .strict();

/** `abrirCardDeServico`: o funil por id ou nome. */
export const abrirCardDeServicoSchema = z
  .object({
    funil: texto('Informe o funil de serviço', LIMITES_DO_PEDIDO_DO_BOT.FUNIL),
    titulo: texto('Título inválido', LIMITES_DO_PEDIDO_DO_BOT.TITULO_DO_CARD).nullish(),
  })
  .strict();
