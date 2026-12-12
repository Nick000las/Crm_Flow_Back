/**
 * @file Ferramenta `criar_tarefa` (S2-A05, C13): cria uma tarefa em aberto na ficha da pessoa da
 * conversa (aparece para o atendente), com prazo e, se pedido, responsável e negócio.
 */
import { z } from 'zod';

import { ROLES } from '#shared/constants/index.js';

import { apiDoCrm, pessoaDaConversa } from './api-do-crm.js';
import { AUTONOMIAS, LIMITES_DO_PEDIDO, TEMPO_DAS_FERRAMENTAS_DO_CRM } from './constants.js';

export default {
  nome: 'criar_tarefa',
  descricao:
    'Cria uma tarefa para a equipe na ficha da pessoa da conversa, com título e prazo. ' +
    'Opcionalmente indica o responsável e o negócio.',
  entrada: z.object({
    titulo: z
      .string()
      .trim()
      .min(1)
      .max(LIMITES_DO_PEDIDO.TITULO_DA_TAREFA)
      .describe('o que precisa ser feito'),
    prazo: z
      .string()
      .datetime({ offset: true })
      .describe('data e hora limite, no formato ISO 8601'),
    notas: z.string().trim().min(1).max(LIMITES_DO_PEDIDO.NOTAS_DA_TAREFA).optional(),
    responsavelId: z.string().uuid().optional().describe('uma pessoa ativa da equipe'),
    oportunidadeId: z.string().uuid().optional().describe('o negócio da pessoa a que se refere'),
  }),
  saida: z.object({
    tarefaId: z.string().uuid(),
    criada: z.boolean(),
    titulo: z.string(),
    prazo: z.string().nullable(),
    responsavel: z.object({ id: z.string().uuid(), nome: z.string() }).nullable(),
  }),
  modulo: 'crm',
  feature: 'crm.assistente',
  acaoC2: 'atividade.criar',
  papel: ROLES.BOT,
  autonomiaPadrao: AUTONOMIAS.SOMBRA,
  autonomiaMaxima: AUTONOMIAS.AUTONOMO,
  reversivel: true,
  idempotente: true,
  timeoutMs: TEMPO_DAS_FERRAMENTAS_DO_CRM.PADRAO_MS,

  async executar(ctx) {
    const e = ctx.entrada;
    const { criada, tarefa } = await apiDoCrm().criarTarefa(ctx.ator, pessoaDaConversa(ctx), {
      titulo: e.titulo,
      prazo: e.prazo,
      ...(e.notas ? { notas: e.notas } : {}),
      ...(e.responsavelId ? { responsavelId: e.responsavelId } : {}),
      ...(e.oportunidadeId ? { oportunidadeId: e.oportunidadeId } : {}),
      chave: ctx.chaveIdempotencia,
    });

    return {
      tarefaId: tarefa.id,
      criada,
      titulo: tarefa.titulo,
      prazo: tarefa.prazo ? new Date(tarefa.prazo).toISOString() : null,
      responsavel: tarefa.responsavel,
    };
  },

  resumoParaHumano(e) {
    const prazo = new Date(e.prazo);
    const quando = Number.isNaN(prazo.getTime())
      ? ''
      : ` até ${prazo.toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' })}`;

    return `Criar a tarefa "${e.titulo}"${quando}`;
  },
};
