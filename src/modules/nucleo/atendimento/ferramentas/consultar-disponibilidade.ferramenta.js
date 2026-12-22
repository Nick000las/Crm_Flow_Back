/**
 * @file Ferramenta `consultar_disponibilidade` (S2-B02, C13 sobre o C14): os próximos horários
 * livres de um serviço e/ou profissional, pela API pública da agenda. Só lê: não segura horário,
 * não muda etapa nem o estado do bot. Sugestão padrão "Faz sozinho" (leitura); o motor ainda
 * transforma em sugestão fora do `autopilot`, como toda ferramenta (C13), MENOS no laço de
 * leitura (S2-B05, extensão do C13): liberada em "Faz sozinho", ela é `leitura` e o resultado
 * volta ao modelo na mesma rodada em qualquer modo da conversa (só lê e alimenta a resposta, que
 * no modo sombra continua rascunho para a equipe aprovar).
 *
 * S3-A05 (AG-07): serviço, unidade e profissional saem de `resolverEscolhaDaAgenda` (nome sem
 * acento e por trecho). Com mais de uma opção relevante, ambiguidade, nome que não existe ou
 * profissional que não atende, a saída traz `escolha` (até cinco nomes do cadastro) e nenhum
 * horário: a agenda só é consultada depois que o cliente escolhe. Com uma única opção, não
 * pergunta. Escolhida a unidade, só os profissionais dela.
 */
import { z } from 'zod';

import {
  apiDaAgenda,
  lancarComoErroDeFerramenta,
  rotuloDoHorario,
  somarDias,
} from './agenda/api-da-agenda.js';
import {
  DEPENDENCIAS_DA_AGENDA,
  FORMATO_DO_DIA,
  LIMITES_DA_AGENDA_NO_BOT as L,
  NOMES_DAS_FERRAMENTAS_DA_AGENDA,
  TEXTOS_DA_AGENDA_NO_BOT as T,
} from './agenda/constants.js';
import { esquemaDaEscolha, textoDaEscolha } from './agenda/escolha-do-bot.js';
import { AUTONOMIAS, CODIGOS_DA_FERRAMENTA } from './constants.js';
import { ErroDeFerramenta } from './erros.js';

const nome = z.string().trim().min(1).max(L.NOME);

const entrada = z.object({
  servico: nome.optional().describe('o serviço, pelo nome que o cliente usou (ex.: "Consulta")'),
  profissional: nome.optional().describe('o profissional ou a sala, pelo nome que o cliente usou'),
  unidade: nome.optional().describe('a unidade (endereço/filial), pelo nome que o cliente usou'),
  qualquerProfissional: z
    .boolean()
    .optional()
    .describe('true só quando o cliente disse que tanto faz o profissional'),
  duracaoMinutos: z
    .number()
    .int()
    .min(L.DURACAO_MINIMA)
    .max(L.DURACAO_MAXIMA)
    .optional()
    .describe('só sem serviço: quanto tempo o atendimento dura'),
  dia: z
    .string()
    .regex(FORMATO_DO_DIA)
    .optional()
    .describe(
      'a partir de que dia (AAAA-MM-DD, no calendário do negócio); sem ele, a partir de agora',
    ),
  dias: z
    .number()
    .int()
    .min(1)
    .max(L.DIAS_MAXIMO)
    .optional()
    .describe('quantos dias olhar (padrão 7)'),
});

const opcao = z.object({
  inicio: z.string(),
  data: z.string(),
  hora: z.string(),
  profissional: z.string(),
  rotulo: z.string(),
});

const saida = z.object({
  servico: z.string().nullable(),
  profissional: z.string().nullable(),
  unidade: z.string().nullable(),
  fuso: z.string(),
  opcoes: z.array(opcao),
  escolha: esquemaDaEscolha,
  mensagem: z.string(),
});

/** @param {Record<string, any>} e */
function janelaDaConsulta(e) {
  const dias = e.dias ?? L.DIAS_PADRAO;

  if (e.dia) {
    return { de: e.dia, ate: somarDias(e.dia, dias) };
  }

  const agora = Date.now();

  return { de: new Date(agora), ate: new Date(agora + dias * L.MS_POR_DIA) };
}

/** @type {import('./definicao.js').DefinicaoDeFerramenta} */
const consultarDisponibilidade = {
  nome: NOMES_DAS_FERRAMENTAS_DA_AGENDA.CONSULTAR,
  descricao:
    'Consulta os próximos horários livres na agenda do negócio para um serviço e/ou ' +
    'profissional. Use antes de oferecer horários: ofereça duas ou três opções concretas, ' +
    'nunca invente horário. Se a saída trouxer "escolha", não há horário ainda: faça ao ' +
    'cliente a pergunta da mensagem, só com aquelas opções, e consulte de novo com a resposta.',
  entrada,
  saida,
  modulo: DEPENDENCIAS_DA_AGENDA.MODULO,
  feature: DEPENDENCIAS_DA_AGENDA.FEATURE,
  // Sem ação do C2: só lê a agenda, que não é do CRM.
  acaoC2: null,
  autonomiaPadrao: AUTONOMIAS.AUTONOMO,
  autonomiaMaxima: AUTONOMIAS.AUTONOMO,
  reversivel: true,
  idempotente: true,
  // S2-B05: só lê. Em "Faz sozinho", entra no laço de leitura: o resultado volta ao modelo na
  // mesma rodada, para ele oferecer os horários ao cliente.
  leitura: true,
  timeoutMs: L.CONSULTAR_MS,

  async executar(ctx) {
    const e = /** @type {Record<string, any>} */ (ctx.entrada);
    const api = apiDaAgenda();

    try {
      const escolhido = await api.resolverEscolhaDaAgenda(ctx.tenantId, {
        servico: e.servico ?? null,
        unidade: e.unidade ?? null,
        profissional: e.profissional ?? null,
        avulso: !e.servico && Boolean(e.duracaoMinutos),
        qualquerProfissional: e.qualquerProfissional === true,
      });

      if (escolhido.escolha) {
        return {
          servico: null,
          profissional: null,
          unidade: null,
          fuso: '',
          opcoes: [],
          escolha: escolhido.escolha,
          mensagem: textoDaEscolha(escolhido.escolha),
        };
      }

      const { servico, profissional, unidade } = escolhido;

      if (!servico && !e.duracaoMinutos) {
        throw new ErroDeFerramenta(CODIGOS_DA_FERRAMENTA.ENTRADA_INVALIDA, { campos: ['servico'] });
      }

      const { fuso, horarios } = await api.consultarDisponibilidade(ctx.tenantId, {
        ...(profissional ? { recursoId: profissional.id } : { recursoIds: escolhido.recursoIds }),
        servicoId: servico?.id,
        duracaoMinutos: servico ? undefined : e.duracaoMinutos,
        ...janelaDaConsulta(e),
        limite: L.OPCOES_DA_CONSULTA,
      });
      const opcoes = horarios.map((horario) => ({
        inicio: horario.inicio,
        data: horario.data,
        hora: horario.hora,
        profissional: horario.recursoNome,
        // Com quem: sempre que o cliente não disse o profissional (mesmo com um só).
        rotulo: rotuloDoHorario(horario, { comProfissional: !e.profissional }),
      }));
      const mensagem =
        opcoes.length > 0
          ? `${T.LIVRES} ${opcoes.map((item) => item.rotulo).join('; ')}.`
          : T.SEM_HORARIO;

      return {
        servico: servico?.nome ?? null,
        profissional: profissional?.nome ?? null,
        unidade: unidade?.nome ?? null,
        fuso,
        opcoes,
        escolha: null,
        mensagem,
      };
    } catch (erro) {
      return lancarComoErroDeFerramenta(erro);
    }
  },

  resumoParaHumano(e) {
    const alvo = [
      e.servico && `"${e.servico}"`,
      e.profissional && `com ${e.profissional}`,
      e.unidade && `na unidade ${e.unidade}`,
    ]
      .filter(Boolean)
      .join(' ');

    return `Consultar horários livres${alvo ? ` de ${alvo}` : ''}${e.dia ? ` a partir de ${e.dia}` : ''}`;
  },
};

export default consultarDisponibilidade;
