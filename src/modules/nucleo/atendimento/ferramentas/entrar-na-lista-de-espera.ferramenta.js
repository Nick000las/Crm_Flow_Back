/**
 * @file Ferramenta `entrar_na_lista_de_espera` (S3-B02, AG-05; C13 sobre o C14
 * `entrarNaListaDeEspera`): põe o CLIENTE DA CONVERSA na lista de espera quando não há horário no
 * dia ou no período que ele quer. Quando uma reserva compatível é cancelada ou remarcada, o
 * sistema avisa pela conversa, na ordem de entrada; nada é reservado sozinho.
 *
 * Serviço, unidade e profissional saem de `resolverEscolhaDaAgenda` (como na consulta): com
 * ambiguidade ou nome que não existe, a saída traz `escolha` e ninguém entra na lista. A pessoa é
 * sempre a da conversa (vem do motor, nunca do modelo). Idempotente pela chave da chamada e pelo
 * pedido (o mesmo pedido ativo não duplica).
 *
 * Autonomia: padrão "Pede minha aprovação" e, sem liberação do dono, desligada (o modelo nem a
 * vê). Reversível: a equipe remove a entrada na Agenda. Decisão 7: não muda etapa nem o bot.
 */
import { z } from 'zod';

import { carregarConfiguracaoDaListaDeEspera } from '../lista-de-espera/services/configuracao.service.js';
import { apiDaAgenda, lancarComoErroDeFerramenta } from './agenda/api-da-agenda.js';
import {
  DEPENDENCIAS_DA_AGENDA,
  FORMATO_DO_DIA,
  LIMITES_DA_AGENDA_NO_BOT as L,
  NOMES_DAS_FERRAMENTAS_DA_AGENDA,
} from './agenda/constants.js';
import { esquemaDaEscolha, textoDaEscolha } from './agenda/escolha-do-bot.js';
import { pessoaDaConversa } from './api-do-crm.js';
import { AUTONOMIAS } from './constants.js';

const nome = z.string().trim().min(1).max(L.NOME);
const PERIODOS = /** @type {const} */ (['manha', 'tarde', 'noite', 'qualquer']);
const ROTULO_DO_PERIODO = Object.freeze({
  manha: 'de manhã',
  tarde: 'à tarde',
  noite: 'à noite',
  qualquer: 'em qualquer horário',
});
/** Motivos do 409 da agenda que viram resposta (não falha). */
const MOTIVOS = Object.freeze({
  limite_da_pessoa:
    'O cliente já está em várias listas de espera. Ofereça os horários livres ou passe para a equipe.',
  periodo_passado: 'Esse período já passou. Pergunte ao cliente outra data.',
});

const entrada = z.object({
  servico: nome.optional().describe('o serviço, pelo nome que o cliente usou'),
  profissional: nome.optional().describe('o profissional, se o cliente quer um específico'),
  unidade: nome.optional().describe('a unidade (endereço/filial), se o cliente disse'),
  dia: z
    .string()
    .regex(FORMATO_DO_DIA)
    .describe('o primeiro dia que serve ao cliente (AAAA-MM-DD, no calendário do negócio)'),
  ateDia: z
    .string()
    .regex(FORMATO_DO_DIA)
    .optional()
    .describe('o último dia que serve (AAAA-MM-DD); sem ele, só o primeiro dia'),
  periodo: z
    .enum(PERIODOS)
    .optional()
    .describe('a parte do dia que serve ao cliente; padrão "qualquer"'),
});

const saida = z.object({
  entrou: z.boolean(),
  jaEstava: z.boolean(),
  entradaId: z.string().uuid().nullable(),
  validaAte: z.string().nullable(),
  escolha: esquemaDaEscolha,
  motivo: z.enum(['limite_da_pessoa', 'periodo_passado']).nullable(),
  mensagem: z.string(),
});

/** @param {string} dia  `AAAA-MM-DD` */
const diaLegivel = (dia) => dia.split('-').reverse().join('/');

/** @param {unknown} erro */
function motivoDoConflito(erro) {
  const motivo = /** @type {{ statusCode?: number, details?: { motivo?: unknown } } | null} */ (
    erro
  )?.details?.motivo;

  return typeof motivo === 'string' && Object.hasOwn(MOTIVOS, motivo)
    ? /** @type {keyof typeof MOTIVOS} */ (motivo)
    : null;
}

/** @type {import('./definicao.js').DefinicaoDeFerramenta} */
const entrarNaListaDeEspera = {
  nome: NOMES_DAS_FERRAMENTAS_DA_AGENDA.LISTA_DE_ESPERA,
  descricao:
    'Põe o cliente DESTA conversa na lista de espera quando a consulta de horários não achou ' +
    'vaga no dia ou no período que ele quer. Antes, pergunte se ele quer entrar na lista. Avise ' +
    'que ele será chamado por aqui se abrir um horário, na ordem da lista, e que o horário não ' +
    'fica reservado até a confirmação. Se a saída trouxer "escolha", pergunte e chame de novo.',
  entrada,
  saida,
  modulo: DEPENDENCIAS_DA_AGENDA.MODULO,
  feature: DEPENDENCIAS_DA_AGENDA.FEATURE,
  acaoC2: null,
  autonomiaPadrao: AUTONOMIAS.SOMBRA,
  reversivel: true,
  idempotente: true,
  timeoutMs: L.CONSULTAR_MS,

  async executar(ctx) {
    const e = /** @type {Record<string, any>} */ (ctx.entrada);
    const pessoaId = pessoaDaConversa(ctx);
    const api = apiDaAgenda();
    const vazio = { entradaId: null, validaAte: null, escolha: null, motivo: null };

    try {
      const escolhido = await api.resolverEscolhaDaAgenda(ctx.tenantId, {
        servico: e.servico ?? null,
        unidade: e.unidade ?? null,
        profissional: e.profissional ?? null,
        qualquerProfissional: !e.profissional,
      });

      if (escolhido.escolha) {
        return {
          ...vazio,
          entrou: false,
          jaEstava: false,
          escolha: escolhido.escolha,
          mensagem: textoDaEscolha(escolhido.escolha),
        };
      }

      const { validadeDias } = await carregarConfiguracaoDaListaDeEspera(ctx.tenantId);
      const { entrada: lida, criada } = await api.entrarNaListaDeEspera(ctx.tenantId, {
        pessoaId,
        conversaId: ctx.conversaId,
        servicoId: escolhido.servico?.id ?? null,
        recursoId: escolhido.profissional?.id ?? null,
        unidadeId: escolhido.unidade?.id ?? null,
        dataDe: e.dia,
        dataAte: e.ateDia ?? e.dia,
        periodo: e.periodo ?? 'qualquer',
        origem: 'bot',
        criadoPorId: ctx.ator.usuarioId,
        chaveDeIdempotencia: `bot:${ctx.chaveIdempotencia}`,
        validadeDias,
      });
      const periodo =
        ROTULO_DO_PERIODO[/** @type {keyof typeof ROTULO_DO_PERIODO} */ (lida.periodo)];
      const dias =
        lida.dataDe === lida.dataAte
          ? `em ${diaLegivel(lida.dataDe)}`
          : `de ${diaLegivel(lida.dataDe)} a ${diaLegivel(lida.dataAte)}`;

      return {
        ...vazio,
        entrou: true,
        jaEstava: !criada,
        entradaId: lida.id,
        validaAte: lida.expiraEm,
        mensagem: `${criada ? 'Na lista de espera' : 'Já estava na lista de espera'}: ${dias}, ${periodo}. O cliente será avisado por aqui se abrir um horário; nada fica reservado até a confirmação.`,
      };
    } catch (erro) {
      const motivo = motivoDoConflito(erro);

      if (motivo) {
        return { ...vazio, entrou: false, jaEstava: false, motivo, mensagem: MOTIVOS[motivo] };
      }

      return lancarComoErroDeFerramenta(erro);
    }
  },

  resumoParaHumano(e) {
    const alvo = [e.servico && `"${e.servico}"`, e.profissional && `com ${e.profissional}`]
      .filter(Boolean)
      .join(' ');
    const ate = e.ateDia && e.ateDia !== e.dia ? ` a ${diaLegivel(e.ateDia)}` : '';

    return `Pôr o cliente na lista de espera${alvo ? ` de ${alvo}` : ''} (${diaLegivel(e.dia)}${ate})`;
  },
};

export default entrarNaListaDeEspera;
