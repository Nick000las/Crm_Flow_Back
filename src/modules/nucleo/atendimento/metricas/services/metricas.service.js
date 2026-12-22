/**
 * @file Serviço dos números do atendimento (S2-H01 e S2-H02): resolução pelo bot, transbordo e
 * motivos, leads e oportunidades gerados, tempos de resposta e de resolução, e volume por dia,
 * hora e canal.
 */
import { erroNaoEncontrado } from '#core/errors/app-error.js';
import { uuidSchema } from '#shared/validators/index.js';

import {
  buscarFusoDoTenant,
  canalExiste,
  hojeNoFuso,
  lerConversasPorDiaEHora,
  lerFunilDasConversas,
  lerGeradosNoCrm,
  lerMensagensRecebidasPorDiaEHora,
  lerMotivosDoTransbordo,
  lerNomesDosCanais,
  lerReceitaInfluenciada,
  lerResumoDasConversas,
} from '../adapters/metricas.repository.js';
import {
  diasEntre,
  periodoPadrao,
  serieDaHora,
  serieDoDia,
  taxa,
  tempoMedido,
} from '../calculo.js';
import { ETAPAS_DO_FUNIL, JANELA_DE_INFLUENCIA_DIAS } from '../constants.js';

/**
 * SERVICE: monta os números do período. As conversas contadas são as ABERTAS no período (no fuso da
 * empresa); o que aconteceu com elas depois também entra (resolvida, transbordo, lead e
 * oportunidade criados no período).
 *
 * - "Resolvida pelo bot": conversa `resolvida` em que só o bot respondeu (nenhum atendente) e sem
 *   transbordo. Hoje a conversa só é resolvida pela inatividade, sem humano.
 * - "Primeira resposta": do primeiro recado do cliente à primeira saída depois dele (bot ou
 *   atendente); a humana conta só a de um atendente.
 * - "Resolução": do primeiro recado do cliente à última mensagem da conversa resolvida.
 * - Tempos em segundos (mediana e média, com a amostra); taxas de 0 a 1, ou `null` sem base.
 *
 * - Receita influenciada (MET-07) e funil (MET-13): as regras estão no repositório. A receita é dos
 *   negócios GANHOS no período; o funil é das conversas abertas nele, com taxa sobre as iniciadas.
 *
 * Nada de texto de conversa, nome ou telefone na resposta.
 *
 * @typedef {{ amostra: number, medianaSegundos: number | null, mediaSegundos: number | null }} TempoMedido
 */

const MENSAGEM_EMPRESA_NAO_ENCONTRADA = 'Empresa não encontrada.';
const MENSAGEM_CANAL_NAO_ENCONTRADO = 'Canal não encontrado.';

/**
 * @param {string} tenantId
 * @param {{ de?: string, ate?: string, canalId?: string }} [consulta]
 */
export async function obterMetricasDoAtendimento(tenantId, consulta = {}) {
  const fuso = uuidSchema.safeParse(tenantId).success ? await buscarFusoDoTenant(tenantId) : null;

  if (!fuso) {
    throw erroNaoEncontrado(MENSAGEM_EMPRESA_NAO_ENCONTRADA);
  }

  const canalId = consulta.canalId ?? null;

  if (canalId && !(await canalExiste(tenantId, canalId))) {
    throw erroNaoEncontrado(MENSAGEM_CANAL_NAO_ENCONTRADO);
  }

  const { de, ate } =
    consulta.de && consulta.ate
      ? { de: consulta.de, ate: consulta.ate }
      : periodoPadrao(await hojeNoFuso(fuso));
  const janela = { de, ate, fuso, canalId };

  const [resumo, motivos, gerados, conversasPorQuando, mensagensPorQuando, receita, funil] =
    await Promise.all([
      lerResumoDasConversas(tenantId, janela),
      lerMotivosDoTransbordo(tenantId, janela),
      lerGeradosNoCrm(tenantId, janela),
      lerConversasPorDiaEHora(tenantId, janela),
      lerMensagensRecebidasPorDiaEHora(tenantId, janela),
      lerReceitaInfluenciada(tenantId, janela),
      lerFunilDasConversas(tenantId, janela),
    ]);

  const geral = resumo.find((linha) => linha.total);
  const porCanalBruto = resumo.filter((linha) => !linha.total);
  const nomes = await lerNomesDosCanais(
    tenantId,
    porCanalBruto.map((linha) => linha.canal_id),
  );
  const nomeDoCanal = new Map(nomes.map((canal) => [canal.id, canal.nome]));

  const conversas = geral?.conversas ?? 0;
  const mensagensRecebidas = mensagensPorQuando
    .filter((linha) => linha.tipo === 'dia')
    .reduce((soma, linha) => soma + linha.total, 0);

  return {
    periodo: { de, ate, fuso, canalId },
    resumo: {
      conversas,
      mensagensRecebidas,
      resolvidas: geral?.resolvidas ?? 0,
      resolvidasPeloBot: geral?.resolvidas_pelo_bot ?? 0,
      taxaDeResolucaoPeloBot: taxa(geral?.resolvidas_pelo_bot ?? 0, conversas),
      comTransbordo: geral?.com_transbordo ?? 0,
      taxaDeTransbordo: taxa(geral?.com_transbordo ?? 0, conversas),
      leadsGerados: gerados.leads,
      oportunidadesGeradas: gerados.oportunidades,
      oportunidadesGanhas: gerados.ganhas,
    },
    receitaInfluenciada: {
      valor: receita.valor,
      negocios: receita.negocios,
      semValor: receita.sem_valor,
      janelaDias: JANELA_DE_INFLUENCIA_DIAS,
    },
    funil: ETAPAS_DO_FUNIL.map((etapa) => ({
      etapa,
      conversas: funil[etapa],
      taxa: taxa(funil[etapa], funil.iniciada),
    })),
    tempos: {
      primeiraResposta: tempoMedido(
        geral && {
          amostra: geral.resposta_amostra,
          mediana: geral.resposta_mediana,
          media: geral.resposta_media,
        },
      ),
      primeiraRespostaHumana: tempoMedido(
        geral && {
          amostra: geral.humana_amostra,
          mediana: geral.humana_mediana,
          media: geral.humana_media,
        },
      ),
      resolucao: tempoMedido(
        geral && {
          amostra: geral.resolucao_amostra,
          mediana: geral.resolucao_mediana,
          media: geral.resolucao_media,
        },
      ),
    },
    motivosDoTransbordo: motivos.map((linha) => ({
      motivo: linha.motivo,
      gatilho: linha.gatilho,
      conversas: linha.conversas,
    })),
    porDia: serieDoDia(
      diasEntre(de, ate),
      conversasPorQuando
        .filter((linha) => linha.tipo === 'dia')
        .map((linha) => ({ data: linha.data, conversas: linha.total, mensagens: 0 })),
      mensagensPorQuando
        .filter((linha) => linha.tipo === 'dia')
        .map((linha) => ({ data: linha.data, mensagens: linha.total })),
    ),
    porHora: serieDaHora(
      conversasPorQuando
        .filter((linha) => linha.tipo === 'hora')
        .map((linha) => ({ hora: linha.hora, conversas: linha.total })),
      mensagensPorQuando
        .filter((linha) => linha.tipo === 'hora')
        .map((linha) => ({ hora: linha.hora, mensagens: linha.total })),
    ),
    porCanal: porCanalBruto
      .map((linha) => ({
        canalId: linha.canal_id,
        nome: nomeDoCanal.get(linha.canal_id) ?? 'Canal removido',
        conversas: linha.conversas,
        resolvidasPeloBot: linha.resolvidas_pelo_bot,
        comTransbordo: linha.com_transbordo,
      }))
      .sort((a, b) => b.conversas - a.conversas || a.nome.localeCompare(b.nome, 'pt-BR')),
  };
}
