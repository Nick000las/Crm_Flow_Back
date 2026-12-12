/**
 * @file Ferramenta `atribuir_responsavel` (S2-A05, C13): passa o negócio (ou a pessoa) da conversa
 * para uma pessoa ativa da equipe. Só DONO e OPERADOR recebem (os candidatos da distribuição
 * automática); MASTER, o próprio Assistente e usuário inativo ou de outra conta nunca. Mexe com
 * a carteira de alguém: sempre pede aprovação.
 */
import { z } from 'zod';

import { ROLES } from '#shared/constants/index.js';

import { apiDoCrm, pessoaDaConversa } from './api-do-crm.js';
import { AUTONOMIAS, TEMPO_DAS_FERRAMENTAS_DO_CRM } from './constants.js';

export default {
  nome: 'atribuir_responsavel',
  descricao:
    'Atribui o negócio da conversa (ou a pessoa) a uma pessoa ativa da equipe. ' +
    'Sempre depende de uma pessoa aprovar.',
  entrada: z.object({
    responsavelId: z.string().uuid().describe('a pessoa da equipe que vai receber'),
    alvo: z.enum(['oportunidade', 'pessoa']).optional().describe('padrão: oportunidade'),
    oportunidadeId: z.string().uuid().optional().describe('o negócio; padrão: o aberto da pessoa'),
  }),
  saida: z.object({
    alvo: z.enum(['oportunidade', 'pessoa']),
    oportunidadeId: z.string().uuid().nullable(),
    responsavel: z.object({ id: z.string().uuid(), nome: z.string() }),
    mudou: z.boolean(),
  }),
  modulo: 'crm',
  feature: 'crm.assistente',
  acaoC2: 'responsavel.atribuir',
  papel: ROLES.BOT,
  autonomiaPadrao: AUTONOMIAS.SOMBRA,
  autonomiaMaxima: AUTONOMIAS.SOMBRA,
  reversivel: true,
  idempotente: true,
  timeoutMs: TEMPO_DAS_FERRAMENTAS_DO_CRM.PADRAO_MS,

  async executar(ctx) {
    const e = ctx.entrada;

    return apiDoCrm().atribuirResponsavel(ctx.ator, pessoaDaConversa(ctx), {
      responsavelId: e.responsavelId,
      ...(e.alvo ? { alvo: e.alvo } : {}),
      ...(e.oportunidadeId ? { oportunidadeId: e.oportunidadeId } : {}),
    });
  },

  resumoParaHumano(e) {
    return e.alvo === 'pessoa'
      ? 'Passar a pessoa da conversa para o responsável indicado'
      : 'Passar o negócio da conversa para o responsável indicado';
  },
};
