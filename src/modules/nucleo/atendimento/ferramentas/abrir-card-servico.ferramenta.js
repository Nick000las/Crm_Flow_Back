/**
 * @file Ferramenta `abrir_card_servico` (S2-A06, C13): abre um card no funil de serviço escolhido,
 * na etapa inicial, para a pessoa da conversa. Não cria pessoa e não repete: se a pessoa já tem
 * card aberto naquele funil, devolve esse.
 */
import { z } from 'zod';

import { ROLES } from '#shared/constants/index.js';

import { apiDoCrm, pessoaDaConversa } from './api-do-crm.js';
import { AUTONOMIAS, LIMITES_DO_PEDIDO, TEMPO_DAS_FERRAMENTAS_DO_CRM } from './constants.js';

export default {
  nome: 'abrir_card_servico',
  descricao:
    'Abre um card de atendimento no funil de serviço indicado (pelo nome), para a pessoa da ' +
    'conversa. Se ela já tem um card aberto nesse funil, não cria outro.',
  entrada: z.object({
    funil: z
      .string()
      .trim()
      .min(1)
      .max(LIMITES_DO_PEDIDO.FUNIL)
      .describe('o funil de serviço, pelo nome'),
    titulo: z
      .string()
      .trim()
      .min(1)
      .max(LIMITES_DO_PEDIDO.TITULO_DO_CARD)
      .optional()
      .describe('título do card'),
  }),
  saida: z.object({
    criada: z.boolean(),
    oportunidadeId: z.string().uuid(),
    funil: z.object({ id: z.string().uuid(), nome: z.string() }),
    etapa: z.string().nullable(),
  }),
  modulo: 'crm',
  feature: 'crm.assistente',
  acaoC2: 'oportunidade.criar',
  papel: ROLES.BOT,
  autonomiaPadrao: AUTONOMIAS.SOMBRA,
  autonomiaMaxima: AUTONOMIAS.AUTONOMO,
  reversivel: true,
  idempotente: true,
  timeoutMs: TEMPO_DAS_FERRAMENTAS_DO_CRM.CARD_MS,

  async executar(ctx) {
    const e = ctx.entrada;
    const aberta = await apiDoCrm().abrirCardDeServico(ctx.ator, pessoaDaConversa(ctx), {
      funil: e.funil,
      ...(e.titulo ? { titulo: e.titulo } : {}),
    });

    return {
      criada: aberta.criada,
      oportunidadeId: aberta.oportunidade.id,
      funil: aberta.funil,
      etapa: aberta.oportunidade.etapa ?? aberta.oportunidade.statusKey ?? null,
    };
  },

  resumoParaHumano(e) {
    return `Abrir um card no funil de serviço "${e.funil}" para a pessoa da conversa`;
  },
};
