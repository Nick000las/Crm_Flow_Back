/**
 * @file Ferramenta `consultar_status_do_pedido` (S3-D05, CRM-09, C13): o texto público da etapa
 * onde está o pedido ou serviço da pessoa da conversa, pela API pública do CRM. Só lê e não tem
 * entrada: o modelo não escolhe pessoa, telefone nem negócio. Sem texto, sem negócio ou com
 * vários que não dão a mesma resposta, não há o que dizer e a rodada passa para a equipe
 * (`status-do-pedido.js`). Nasce desligada, como toda ferramenta; o dono libera na tela.
 */
import { z } from 'zod';

import { lerTelefoneDaConversa } from './adapters/ferramentas.repository.js';
import { apiDoCrm, pessoaDaConversa } from './api-do-crm.js';
import { AUTONOMIAS } from './constants.js';
import {
  NOME_DA_FERRAMENTA_DE_STATUS,
  sanearTextoPublico,
  SITUACAO_INFORMADA,
  TEXTOS_DO_STATUS as T,
} from './status-do-pedido.js';

const entrada = z.object({});

const saida = z.object({
  situacao: z.string(),
  texto: z.string().nullable(),
  mensagem: z.string(),
});

/** @type {import('./definicao.js').DefinicaoDeFerramenta} */
const consultarStatusDoPedido = {
  nome: NOME_DA_FERRAMENTA_DE_STATUS,
  descricao:
    'Consulta o status do pedido ou serviço do cliente desta conversa. Use sempre que ele ' +
    'perguntar em que pé está, se ficou pronto ou quando sai. Nunca responda status sem consultar.',
  entrada,
  saida,
  modulo: 'crm',
  // Sem ação do C2: só lê um texto que o dono escreveu para o cliente.
  acaoC2: null,
  autonomiaPadrao: AUTONOMIAS.AUTONOMO,
  autonomiaMaxima: AUTONOMIAS.AUTONOMO,
  reversivel: true,
  idempotente: true,
  leitura: true,

  async executar(ctx) {
    const pessoaId = pessoaDaConversa(ctx);
    const telefone = await lerTelefoneDaConversa(ctx.tenantId, ctx.conversaId);
    const lido = await apiDoCrm().statusPublicoDaPessoa(ctx.tenantId, {
      pessoaId,
      telefone: telefone ? `+${telefone}` : null,
    });
    const texto = lido.situacao === SITUACAO_INFORMADA ? sanearTextoPublico(lido.texto ?? '') : '';

    if (texto) {
      return { situacao: SITUACAO_INFORMADA, texto, mensagem: T.INFORMADO };
    }

    return {
      situacao: lido.situacao === SITUACAO_INFORMADA ? 'sem_texto' : lido.situacao,
      texto: null,
      mensagem: T.SEM_RESPOSTA,
    };
  },

  resumoParaHumano: () => 'Consultar o status do pedido do cliente',
};

export default consultarStatusDoPedido;
