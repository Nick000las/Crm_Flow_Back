/**
 * @file Worker BullMQ do módulo de atendimento (entrada, mídia, envio, transcrição e retenção).
 */
import { clearInterval, setInterval } from 'node:timers';

import { Worker } from 'bullmq';

import { MODULES } from '#api/modules.js';
import {
  configurarArmazenamento,
  reprocessarExclusoesPendentes,
} from '#core/armazenamento/armazenamento.js';
import { EXCLUSAO_PENDENTE } from '#core/armazenamento/constants.js';
import { encerrarCache } from '#core/cache/cache.js';
import { encerrarContadores } from '#core/cache/contador-janela.js';
import { loadEnv } from '#core/config/env.js';
import { disconnectDatabase } from '#core/db/tenantClient.js';
import {
  encerrarComErro,
  iniciarObservabilidade,
  relatarFalha,
} from '#core/observabilidade/processo.js';
import { criarConexaoRedis } from '#core/queue/connection.js';
import { registrarModulos } from '#core/registry/modules.js';
import { RETOMADA_DAS_PAUSAS } from '#modules/nucleo/atendimento/bot/bot-na-conversa.constants.js';
import { AINDA_ESTA_AI } from '#modules/nucleo/atendimento/bot/comportamento/constants.js';
import { reengajarConversasParadas } from '#modules/nucleo/atendimento/bot/comportamento/services/ainda-esta-ai.service.js';
import { FILA_DO_BOT } from '#modules/nucleo/atendimento/bot/constants.js';
import { INTERVALO_DO_PRAZO_MS } from '#modules/nucleo/atendimento/bot/prazo/constants.js';
import { aplicarPrazosDeAprovacao } from '#modules/nucleo/atendimento/bot/prazo/services/prazo.service.js';
import { retomarPausasVencidas } from '#modules/nucleo/atendimento/bot/services/bot-na-conversa.service.js';
import { encerrarPorInatividade } from '#modules/nucleo/atendimento/bot/services/inatividade.service.js';
import { responderMensagem } from '#modules/nucleo/atendimento/bot/services/orquestrador.service.js';
import { INATIVIDADE } from '#modules/nucleo/atendimento/bot/textos/constants.js';
import { FILA_DE_DOCUMENTOS } from '#modules/nucleo/atendimento/conhecimento/documentos/constants.js';
import { processarDocumento } from '#modules/nucleo/atendimento/conhecimento/documentos/services/processamento.service.js';
import { aplicarRetencaoDasLacunas } from '#modules/nucleo/atendimento/conhecimento/lacunas/lacunas.publico.js';
import { FILA_DE_ENTRADA, FILA_DE_MIDIA } from '#modules/nucleo/atendimento/constants.js';
import { FILA_DE_LEITURA_DE_DOCUMENTO } from '#modules/nucleo/atendimento/documentos-do-cliente/constants.js';
import { lerDocumentoDaMensagem } from '#modules/nucleo/atendimento/documentos-do-cliente/services/leitura-de-documento.service.js';
import { FILA_DE_ENVIO } from '#modules/nucleo/atendimento/envio/constants.js';
import {
  criarProcessadorDoEnvio,
  esperaDoEnvio,
  limiteDeTaxaNoRedis,
} from '#modules/nucleo/atendimento/envio/services/fila-de-envio.service.js';
import { CONSUMIDOR_DAS_ETAPAS } from '#modules/nucleo/atendimento/gatilhos-de-etapa/constants.js';
import { ligarGanchoDasEtapas } from '#modules/nucleo/atendimento/gatilhos-de-etapa/registro.js';
import { processarEventosDasEtapas } from '#modules/nucleo/atendimento/gatilhos-de-etapa/services/consumidor.service.js';
import { FILA_DE_LEITURA_DE_IMAGEM } from '#modules/nucleo/atendimento/imagens/constants.js';
import { lerImagemDaMensagem } from '#modules/nucleo/atendimento/imagens/services/leitura-de-imagem.service.js';
import { devolverAdiadasVencidas } from '#modules/nucleo/atendimento/inbox/services/situacao.service.js';
import { ADIAMENTO } from '#modules/nucleo/atendimento/inbox/situacao.constants.js';
import { encerrarAvisos } from '#modules/nucleo/atendimento/inbox/tempo-real.publico.js';
import { CONSUMIDOR_DA_PESQUISA } from '#modules/nucleo/atendimento/pesquisa-de-satisfacao/constants.js';
import { processarEventosDaPesquisa } from '#modules/nucleo/atendimento/pesquisa-de-satisfacao/services/consumidor.service.js';
import {
  CONSUMIDOR_DA_PONTUACAO,
  VARREDURA_DA_PONTUACAO,
} from '#modules/nucleo/atendimento/pontuacao/constants.js';
import { processarEventosDaPontuacao } from '#modules/nucleo/atendimento/pontuacao/services/consumidor.service.js';
import { varrerPontuacaoPeloTempo } from '#modules/nucleo/atendimento/pontuacao/services/pontuacao.service.js';
import {
  JOB_DA_QUALIDADE_DO_NUMERO,
  VARREDURA_DA_QUALIDADE,
} from '#modules/nucleo/atendimento/qualidade/constants.js';
import {
  tratarEventoDeQualidade,
  varrerQualidade,
} from '#modules/nucleo/atendimento/qualidade/services/qualidade.service.js';
import { FIM_DE_CICLO } from '#modules/nucleo/atendimento/resumo-da-conversa/constants.js';
import { resumirFimDeCiclo } from '#modules/nucleo/atendimento/resumo-da-conversa/services/resumo-da-conversa.service.js';
import { processarEntrada } from '#modules/nucleo/atendimento/services/entrada.service.js';
import { baixarMidia } from '#modules/nucleo/atendimento/services/midia.service.js';
import {
  aplicarRetencao,
  INTERVALO_DA_RETENCAO_MS,
} from '#modules/nucleo/atendimento/services/retencao.service.js';
import { transcreverMensagem } from '#modules/nucleo/atendimento/services/transcricao.service.js';
import { encerrarFilasDoAtendimento } from '#modules/nucleo/atendimento/services/webhook.service.js';
import { VARREDURA_DO_SLA } from '#modules/nucleo/atendimento/sla/constants.js';
import { varrerSla } from '#modules/nucleo/atendimento/sla/services/sla.service.js';
import { JOB_DO_STATUS_DE_TEMPLATE } from '#modules/nucleo/atendimento/templates/constants.js';
import { tratarStatusDeTemplate } from '#modules/nucleo/atendimento/templates/templates.publico.js';
import { FILA_DE_TRANSCRICAO } from '#modules/nucleo/atendimento/transcricao/constants.js';
import {
  CONSUMIDOR as CONSUMIDOR_DAS_AUTOMACOES,
  VARREDURA as VARREDURA_DAS_AUTOMACOES,
} from '#modules/nucleo/automacoes/constants.js';
import { processarEventosDasAutomacoes } from '#modules/nucleo/automacoes/services/consumidor.service.js';
import { varrerGatilhosPorTempo } from '#modules/nucleo/automacoes/services/tempo.service.js';

/**
 * Entrypoint do worker do Atendimento: processo separado do HTTP
 * (`pnpm worker:atendimento`).
 *
 * - `atendimento-entrada`: o que o webhook do WhatsApp recebeu (C8, B6), um
 *   `changes[].value` da Meta por job. Idempotente pelo id da mensagem.
 * - `atendimento-midia`: download da mídia das mensagens recebidas, com
 *   `atendimento.midia` ligada.
 * - `atendimento-envio`: envio das mensagens de saída já gravadas (S1-A03,
 *   OPS-01), um job por mensagem (`jobId` = `envio_<mensagemId>`), com o
 *   limite por número, a espera crescente do `transitorio` e o prazo do
 *   `incerto`. Idempotente pela posse no banco (regra do C9).
 * - `atendimento-transcricao`: texto dos áudios recebidos, depois que o
 *   arquivo foi guardado (S1-C05); ator `sistema`, uso em minutos (C6 v2).
 * - `atendimento-leitura-de-imagem`: o que o cliente mostrou na imagem recebida (S2-D05), só
 *   com a chave "entender imagens" do tenant ligada; uso em tokens (C6).
 * - `atendimento-leitura-de-documento`: o texto do PDF recebido (S3-F04), só com a chave "entender
 *   documentos" do tenant ligada; sem IA.
 * - `atendimento-bot`: a rodada do bot de cada mensagem recebida (S1-C01), um job por
 *   mensagem (`jobId` = `bot_<tenant>_<mensagem>`). Idempotente pela rodada no banco
 *   (`rodadas_bot`): uma resposta por mensagem.
 * - A cada minuto, o prazo de aprovação dos rascunhos do modo sombra (S1-D02).
 * - A cada minuto, o prazo de primeira resposta: sino e reencaminhamento (S3-C04, S3-C05).
 * - A cada 6 h (e ao subir), a qualidade dos números na Meta e a taxa de erro dos envios: pausa e
 *   retoma os envios automáticos (S3-D04).
 * - A cada minuto, a pausa do bot vencida volta ao modo de antes (S1-D07), sem esperar alguém
 *   abrir a conversa.
 * - A cada minuto, a conversa adiada volta ao foco na data (S2-G05, INB-15) e avisa o responsável
 *   pelo sino; cada adiamento devolve uma vez.
 * - A cada 5 s, o consumidor `atendimento_etapas` do C1 lê os `deal.*` do CRM e para o bot nas
 *   conversas da pessoa quando alguém da equipe move o card para uma etapa com "parar o bot"
 *   (S2-A09, C15 v0).
 * - A cada intervalo, tenta de novo apagar no provedor os arquivos com
 *   exclusão pendente (C5).
 * - Uma vez por dia (e ao subir), o expurgo (anonimização) das conversas vencidas, só no tenant que o
 *   ligou (S0-12, S3-F03).
 * - A cada 5 minutos, encerra as conversas paradas por inatividade (S1-C09).
 * - A cada 2 minutos, o "ainda está aí?" (S2-G09, RESP-15): uma mensagem só, na janela de 24 h,
 *   para quem parou no meio de uma rotina (só com o dono ligando).
 * - A cada 10 minutos, resume na ficha da pessoa as conversas no fim de um ciclo (resolvidas ou
 *   com a janela de 24 h vencida) que tiveram mensagem nova (S1-B10).
 *
 * Log só com ids e códigos de erro: nunca o conteúdo do job (o `value` da
 * Meta tem telefone, nome e texto).
 */

/** Uma rodada por vez nesta instância; entre instâncias, apagar de novo é inofensivo. */
let rodando = false;

async function reprocessarExclusoes() {
  if (rodando) {
    return;
  }

  rodando = true;

  try {
    const { tentados, concluidos } = await reprocessarExclusoesPendentes();

    if (tentados > 0) {
      console.info(`[atendimento] exclusões pendentes: ${concluidos} de ${tentados} concluída(s)`);
    }
  } catch (erro) {
    relatarFalha(
      `[atendimento] reprocessar exclusões pendentes falhou: ${codigoDoErro(erro)}`,
      erro,
    );
  } finally {
    rodando = false;
  }
}

/** Uma varredura das adiadas por vez nesta instância (o `SKIP LOCKED` cuida do resto). */
let devolvendoAdiadas = false;

async function rodarDevolucaoDasAdiadas() {
  if (devolvendoAdiadas) {
    return;
  }

  devolvendoAdiadas = true;

  try {
    const { devolvidas, falhas } = await devolverAdiadasVencidas();

    if (devolvidas > 0 || falhas > 0) {
      console.info(
        `[atendimento] adiadas devolvidas: ${devolvidas} (tenants com falha: ${falhas})`,
      );
    }
  } catch (erro) {
    relatarFalha(`[atendimento] devolver adiadas falhou: ${codigoDoErro(erro)}`, erro);
  } finally {
    devolvendoAdiadas = false;
  }
}

/** Uma rodada da retenção por vez nesta instância. */
let retendo = false;

async function rodarRetencao() {
  if (retendo) {
    return;
  }

  retendo = true;

  try {
    const relatorio = await aplicarRetencao({ agora: new Date() });

    console.info(
      `[atendimento] expurgo: ${relatorio.conversas} conversa(s), ${relatorio.mensagens} mensagem(ns), ${relatorio.midias} mídia(s), ${relatorio.contatos} contato(s) em ${relatorio.tenants} tenant(s); ${relatorio.falhas.length} falha(s)`,
    );

    // Perguntas sem resposta (S2-C06): 90 dias sem nova ocorrência e o grupo sai.
    const lacunas = await aplicarRetencaoDasLacunas();

    console.info(
      `[atendimento] retenção das lacunas: ${lacunas.grupos} grupo(s), ${lacunas.ocorrencias} ocorrência(s); ${lacunas.falhas} falha(s)`,
    );
  } catch (erro) {
    relatarFalha(`[atendimento] retenção falhou: ${codigoDoErro(erro)}`, erro);
  } finally {
    retendo = false;
  }
}

/** Um resumo de fim de ciclo por vez nesta instância (S1-B10); entre instâncias, a marca no banco. */
let resumindo = false;

async function rodarResumoDeFimDeCiclo() {
  if (resumindo) {
    return;
  }

  resumindo = true;

  try {
    const { registrados, falhas } = await resumirFimDeCiclo();

    if (registrados > 0 || falhas > 0) {
      console.info(
        `[atendimento] resumo da conversa: ${registrados} gravado(s), ${falhas} falha(s)`,
      );
    }
  } catch (erro) {
    relatarFalha(`[atendimento] resumo da conversa falhou: ${codigoDoErro(erro)}`, erro);
  } finally {
    resumindo = false;
  }
}

/** Um encerramento por inatividade por vez nesta instância (S1-C09). */
let encerrando = false;

async function rodarInatividade() {
  if (encerrando) {
    return;
  }

  encerrando = true;

  try {
    const { encerradas, falhas } = await encerrarPorInatividade();

    if (encerradas > 0 || falhas > 0) {
      console.info(`[atendimento] inatividade: ${encerradas} encerrada(s), ${falhas} falha(s)`);
    }
  } catch (erro) {
    relatarFalha(`[atendimento] inatividade falhou: ${codigoDoErro(erro)}`, erro);
  } finally {
    encerrando = false;
  }
}

/** Um "ainda está aí?" por vez nesta instância; entre instâncias, a marca no banco (S2-G09). */
let reengajando = false;

async function rodarAindaEstaAi() {
  if (reengajando) {
    return;
  }

  reengajando = true;

  try {
    const { enviadas, falhas } = await reengajarConversasParadas();

    if (enviadas > 0 || falhas > 0) {
      console.info(`[atendimento] ainda está aí: ${enviadas} enviada(s), ${falhas} falha(s)`);
    }
  } catch (erro) {
    relatarFalha(`[atendimento] ainda está aí falhou: ${codigoDoErro(erro)}`, erro);
  } finally {
    reengajando = false;
  }
}

/** Uma retomada das pausas por vez nesta instância; entre instâncias, `SKIP LOCKED`. */
let retomandoPausas = false;

async function rodarRetomadaDasPausas() {
  if (retomandoPausas) {
    return;
  }

  retomandoPausas = true;

  try {
    const { retomadas, falhas } = await retomarPausasVencidas();

    if (retomadas > 0 || falhas > 0) {
      console.info(`[atendimento] pausas do bot: ${retomadas} retomada(s), ${falhas} falha(s)`);
    }
  } catch (erro) {
    relatarFalha(`[atendimento] retomada das pausas falhou: ${codigoDoErro(erro)}`, erro);
  } finally {
    retomandoPausas = false;
  }
}

/** Uma rodada do consumidor das etapas por vez nesta instância; entre instâncias, o cursor do C1. */
let lendoEtapas = false;

async function rodarEventosDasEtapas() {
  if (lendoEtapas) {
    return;
  }

  lendoEtapas = true;

  try {
    const { entregues, falhas, falhos } = await processarEventosDasEtapas();

    if (falhas > 0 || falhos > 0) {
      console.info(
        `[atendimento] etapas do funil: ${entregues} evento(s), ${falhas} falha(s), ${falhos} falho(s)`,
      );
    }
  } catch (erro) {
    relatarFalha(`[atendimento] etapas do funil falhou: ${codigoDoErro(erro)}`, erro);
  } finally {
    lendoEtapas = false;
  }
}

/** S2-F01: uma rodada do consumidor das automações por vez nesta instância (cursor do C1 entre elas). */
let lendoAutomacoes = false;

async function rodarEventosDasAutomacoes() {
  if (lendoAutomacoes) {
    return;
  }

  lendoAutomacoes = true;

  try {
    const { entregues, falhas, falhos } = await processarEventosDasAutomacoes();

    if (falhas > 0 || falhos > 0) {
      console.info(
        `[atendimento] automações: ${entregues} evento(s), ${falhas} falha(s), ${falhos} falho(s)`,
      );
    }
  } catch (erro) {
    relatarFalha(`[atendimento] automações falhou: ${codigoDoErro(erro)}`, erro);
  } finally {
    lendoAutomacoes = false;
  }
}

/** S2-F02/F03: uma varredura dos gatilhos por tempo (pós-venda vencido, follow-up) por vez nesta instância. */
let varrendoAutomacoes = false;

async function rodarVarreduraDasAutomacoes() {
  if (varrendoAutomacoes) {
    return;
  }

  varrendoAutomacoes = true;

  try {
    const { agendadas, followUps, datas, reativacoes, falhas } = await varrerGatilhosPorTempo();

    if (agendadas + followUps + datas + reativacoes + falhas > 0) {
      console.info(
        `[atendimento] automações por tempo: ${agendadas} agendada(s), ${followUps} follow-up(s), ${datas} por data, ${reativacoes} reativação(ões), ${falhas} falha(s)`,
      );
    }
  } catch (erro) {
    relatarFalha(`[atendimento] automações por tempo falhou: ${codigoDoErro(erro)}`, erro);
  } finally {
    varrendoAutomacoes = false;
  }
}

/** Uma rodada do consumidor da pontuação por vez nesta instância; entre instâncias, o cursor do C1. */
let lendoPontuacao = false;

async function rodarEventosDaPontuacao() {
  if (lendoPontuacao) {
    return;
  }

  lendoPontuacao = true;

  try {
    const { entregues, falhas, falhos } = await processarEventosDaPontuacao();

    if (falhas > 0 || falhos > 0) {
      console.info(
        `[atendimento] pontuação do lead: ${entregues} evento(s), ${falhas} falha(s), ${falhos} falho(s)`,
      );
    }
  } catch (erro) {
    relatarFalha(`[atendimento] pontuação do lead falhou: ${codigoDoErro(erro)}`, erro);
  } finally {
    lendoPontuacao = false;
  }
}

/** Uma rodada do consumidor da pesquisa de satisfação por vez nesta instância (S2-F04). */
let lendoPesquisa = false;

async function rodarEventosDaPesquisa() {
  if (lendoPesquisa) {
    return;
  }

  lendoPesquisa = true;

  try {
    const { entregues, falhas, falhos } = await processarEventosDaPesquisa();

    if (falhas > 0 || falhos > 0) {
      console.info(
        `[atendimento] pesquisa de satisfação: ${entregues} evento(s), ${falhas} falha(s), ${falhos} falho(s)`,
      );
    }
  } catch (erro) {
    relatarFalha(`[atendimento] pesquisa de satisfação falhou: ${codigoDoErro(erro)}`, erro);
  } finally {
    lendoPesquisa = false;
  }
}

/** Uma varredura do tempo por vez nesta instância (a nota muda com os dias sem resposta). */
let varrendoPontuacao = false;

async function rodarVarreduraDaPontuacao() {
  if (varrendoPontuacao) {
    return;
  }

  varrendoPontuacao = true;

  try {
    const { gravadas, falhas } = await varrerPontuacaoPeloTempo();

    if (gravadas > 0 || falhas > 0) {
      console.info(`[atendimento] pontuação pelo tempo: ${gravadas} nota(s), ${falhas} falha(s)`);
    }
  } catch (erro) {
    relatarFalha(`[atendimento] varredura da pontuação falhou: ${codigoDoErro(erro)}`, erro);
  } finally {
    varrendoPontuacao = false;
  }
}

/** Uma varredura do prazo de resposta por vez nesta instância (S3-C04 e S3-C05). */
/** Uma varredura da qualidade do número por vez nesta instância (S3-D04). */
let varrendoQualidade = false;

async function rodarVarreduraDaQualidade() {
  if (varrendoQualidade) {
    return;
  }

  varrendoQualidade = true;

  try {
    const { canais, mudaram, falhas } = await varrerQualidade();

    if (mudaram > 0 || falhas > 0) {
      console.info(
        `[atendimento] qualidade do número: ${canais} canal(is), ${mudaram} mudança(s) de pausa, ${falhas} falha(s)`,
      );
    }
  } catch (erro) {
    relatarFalha(`[atendimento] qualidade do número falhou: ${codigoDoErro(erro)}`, erro);
  } finally {
    varrendoQualidade = false;
  }
}

let varrendoSla = false;

async function rodarSla() {
  if (varrendoSla) {
    return;
  }

  varrendoSla = true;

  try {
    const { avisos, reencaminhadas, falhas } = await varrerSla();

    if (avisos > 0 || reencaminhadas > 0 || falhas > 0) {
      console.info(
        `[atendimento] prazo de resposta: ${avisos} aviso(s), ${reencaminhadas} reencaminhada(s), ${falhas} falha(s)`,
      );
    }
  } catch (erro) {
    relatarFalha(`[atendimento] prazo de resposta falhou: ${codigoDoErro(erro)}`, erro);
  } finally {
    varrendoSla = false;
  }
}

/** Uma varredura do prazo por vez nesta instância; entre instâncias, a posse no banco decide. */
let tratandoPrazos = false;

async function rodarPrazosDeAprovacao() {
  if (tratandoPrazos) {
    return;
  }

  tratandoPrazos = true;

  try {
    const { enviado, avisado, segurado, obsoleto, adiado, falhas } =
      await aplicarPrazosDeAprovacao();

    if (enviado + avisado + segurado + obsoleto + adiado + falhas > 0) {
      console.info(
        `[atendimento] prazo de aprovação: ${enviado} enviado(s), ${avisado} avisado(s), ${segurado} segurado(s), ${obsoleto} obsoleto(s), ${adiado} adiado(s) pela fila fora, ${falhas} falha(s)`,
      );
    }
  } catch (erro) {
    relatarFalha(`[atendimento] prazo de aprovação falhou: ${codigoDoErro(erro)}`, erro);
  } finally {
    tratandoPrazos = false;
  }
}

/** Nome e código do erro, nunca a mensagem (pode ter dado do job). @param {unknown} erro */
function codigoDoErro(erro) {
  const { name, code } = /** @type {{ name?: unknown, code?: unknown }} */ (erro ?? {});

  return [name, code].filter((parte) => typeof parte === 'string' && parte).join('/') || 'erro';
}

/** É a última tentativa do job? @param {import('bullmq').Job} job */
function ultimaTentativa(job) {
  return job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
}

async function main() {
  const config = loadEnv();

  await iniciarObservabilidade('worker-atendimento', config);

  // O atendimento chama o CRM pela API pública (`obterApiPublica`).
  registrarModulos(MODULES);
  configurarArmazenamento({ config });
  // S2-A09: a pausa aprovada por uma pessoa quando a ferramenta move o card (decisão 7).
  ligarGanchoDasEtapas();

  // O BullMQ não fecha a conexão que recebe pronta: quem cria é quem desliga no encerramento.
  const conexoes = [];
  const conexao = () => {
    const nova = criarConexaoRedis({ paraWorker: true, redisUrl: config.REDIS_URL });

    conexoes.push(nova);

    return nova;
  };

  const entrada = new Worker(
    FILA_DE_ENTRADA.NOME,
    (job) =>
      job.name === JOB_DO_STATUS_DE_TEMPLATE
        ? tratarStatusDeTemplate(job.data)
        : job.name === JOB_DA_QUALIDADE_DO_NUMERO
          ? tratarEventoDeQualidade(job.data)
          : processarEntrada(job.data.value, { agora: new Date() }),
    { connection: conexao(), concurrency: FILA_DE_ENTRADA.CONCORRENCIA },
  );

  entrada.on('failed', (job, erro) =>
    relatarFalha(
      `[atendimento-entrada] job ${job?.id} falhou (tentativa ${job?.attemptsMade}): ${codigoDoErro(erro)}`,
      erro,
    ),
  );

  entrada.on('error', (erro) =>
    relatarFalha(`[atendimento-entrada] erro de conexão: ${codigoDoErro(erro)}`, erro),
  );

  const midia = new Worker(
    FILA_DE_MIDIA.NOME,
    (job) =>
      baixarMidia(job.data, {
        graphUrl: config.WHATSAPP_GRAPH_URL,
        tentativaFinal: ultimaTentativa(job),
      }),
    { connection: conexao(), concurrency: FILA_DE_MIDIA.CONCORRENCIA },
  );

  midia.on('completed', (job, relatorio) => {
    if (relatorio?.resultado === 'baixada') {
      console.info(
        `[atendimento-midia] mensagem ${job.data.mensagemId}: arquivo ${relatorio.arquivoId}`,
      );
    }
  });

  midia.on('failed', (job, erro) =>
    relatarFalha(
      `[atendimento-midia] mensagem ${job?.data.mensagemId} (tenant ${job?.data.tenantId}) falhou: ${codigoDoErro(erro)}`,
      erro,
    ),
  );

  midia.on('error', (erro) =>
    relatarFalha(`[atendimento-midia] erro de conexão: ${codigoDoErro(erro)}`, erro),
  );

  // Uma conexão própria para o limite por número (a do Worker é bloqueante).
  const redisDoLimite = conexao();

  redisDoLimite.on('error', (erro) =>
    relatarFalha(`[atendimento-envio] erro de conexão do limite: ${codigoDoErro(erro)}`, erro),
  );

  const envio = new Worker(
    FILA_DE_ENVIO.NOME,
    criarProcessadorDoEnvio({ limite: limiteDeTaxaNoRedis(redisDoLimite) }),
    {
      connection: conexao(),
      concurrency: FILA_DE_ENVIO.CONCORRENCIA,
      settings: { backoffStrategy: esperaDoEnvio },
    },
  );

  envio.on('failed', (job, erro) =>
    relatarFalha(
      `[atendimento-envio] mensagem ${job?.data.mensagemId} (tenant ${job?.data.tenantId}) falhou (tentativa ${job?.attemptsMade}): ${codigoDoErro(erro)}`,
      erro,
    ),
  );

  envio.on('error', (erro) =>
    relatarFalha(`[atendimento-envio] erro de conexão: ${codigoDoErro(erro)}`, erro),
  );

  const transcricao = new Worker(
    FILA_DE_TRANSCRICAO.NOME,
    (job) => transcreverMensagem(job.data, { tentativaFinal: ultimaTentativa(job) }),
    { connection: conexao(), concurrency: FILA_DE_TRANSCRICAO.CONCORRENCIA },
  );

  transcricao.on('completed', (job, relatorio) => {
    if (relatorio?.resultado !== 'ja_resolvida') {
      console.info(
        `[atendimento-transcricao] mensagem ${job.data.mensagemId}: ${relatorio?.resultado}${relatorio?.motivo ? ` (${relatorio.motivo})` : ''}`,
      );
    }
  });

  transcricao.on('failed', (job, erro) =>
    relatarFalha(
      `[atendimento-transcricao] mensagem ${job?.data.mensagemId} (tenant ${job?.data.tenantId}) falhou: ${codigoDoErro(erro)}`,
      erro,
    ),
  );

  transcricao.on('error', (erro) =>
    relatarFalha(`[atendimento-transcricao] erro de conexão: ${codigoDoErro(erro)}`, erro),
  );

  // S2-D05: leitura das imagens recebidas (só com a chave do tenant ligada).
  const leituraDeImagem = new Worker(
    FILA_DE_LEITURA_DE_IMAGEM.NOME,
    (job) => lerImagemDaMensagem(job.data, { tentativaFinal: ultimaTentativa(job) }),
    { connection: conexao(), concurrency: FILA_DE_LEITURA_DE_IMAGEM.CONCORRENCIA },
  );

  leituraDeImagem.on('completed', (job, relatorio) => {
    if (relatorio?.resultado !== 'ja_resolvida' && relatorio?.resultado !== 'desligado') {
      console.info(
        `[atendimento-leitura-de-imagem] mensagem ${job.data.mensagemId}: ${relatorio?.resultado}${relatorio?.motivo ? ` (${relatorio.motivo})` : ''}`,
      );
    }
  });

  leituraDeImagem.on('failed', (job, erro) =>
    relatarFalha(
      `[atendimento-leitura-de-imagem] mensagem ${job?.data.mensagemId} (tenant ${job?.data.tenantId}) falhou: ${codigoDoErro(erro)}`,
      erro,
    ),
  );

  leituraDeImagem.on('error', (erro) =>
    relatarFalha(`[atendimento-leitura-de-imagem] erro de conexão: ${codigoDoErro(erro)}`, erro),
  );

  // S3-F04: leitura dos PDFs recebidos (só com a chave do tenant ligada).
  const leituraDeDocumento = new Worker(
    FILA_DE_LEITURA_DE_DOCUMENTO.NOME,
    (job) => lerDocumentoDaMensagem(job.data, { tentativaFinal: ultimaTentativa(job) }),
    { connection: conexao(), concurrency: FILA_DE_LEITURA_DE_DOCUMENTO.CONCORRENCIA },
  );

  leituraDeDocumento.on('completed', (job, relatorio) => {
    if (relatorio?.resultado !== 'ja_resolvida' && relatorio?.resultado !== 'desligado') {
      console.info(
        `[atendimento-leitura-de-documento] mensagem ${job.data.mensagemId}: ${relatorio?.resultado}${relatorio?.motivo ? ` (${relatorio.motivo})` : ''}`,
      );
    }
  });

  leituraDeDocumento.on('failed', (job, erro) =>
    relatarFalha(
      `[atendimento-leitura-de-documento] mensagem ${job?.data.mensagemId} (tenant ${job?.data.tenantId}) falhou: ${codigoDoErro(erro)}`,
      erro,
    ),
  );

  leituraDeDocumento.on('error', (erro) =>
    relatarFalha(`[atendimento-leitura-de-documento] erro de conexão: ${codigoDoErro(erro)}`, erro),
  );

  // S2-C01: extração, trechos e embeddings dos documentos da base de conhecimento.
  const documentos = new Worker(
    FILA_DE_DOCUMENTOS.NOME,
    (job) => processarDocumento(job.data, { tentativaFinal: ultimaTentativa(job) }),
    {
      connection: conexao(),
      concurrency: FILA_DE_DOCUMENTOS.CONCORRENCIA,
      lockDuration: FILA_DE_DOCUMENTOS.TRAVA_MS,
    },
  );

  documentos.on('completed', (job, relatorio) =>
    console.info(
      `[atendimento-documentos] documento ${job.data.documentoId} v${job.data.versao}: ${relatorio?.resultado}${relatorio?.motivo ? ` (${relatorio.motivo})` : ''}`,
    ),
  );

  documentos.on('failed', (job, erro) =>
    relatarFalha(
      `[atendimento-documentos] documento ${job?.data.documentoId} (tenant ${job?.data.tenantId}) falhou (tentativa ${job?.attemptsMade}): ${codigoDoErro(erro)}`,
      erro,
    ),
  );

  documentos.on('error', (erro) =>
    relatarFalha(`[atendimento-documentos] erro de conexão: ${codigoDoErro(erro)}`, erro),
  );

  const bot = new Worker(
    FILA_DO_BOT.NOME,
    (job) => responderMensagem(job.data, { tentativaFinal: ultimaTentativa(job) }),
    { connection: conexao(), concurrency: FILA_DO_BOT.CONCORRENCIA },
  );

  bot.on('completed', (job, relatorio) => {
    if (relatorio?.resultado && relatorio.resultado !== 'ignorada') {
      console.info(
        `[atendimento-bot] mensagem ${job.data.mensagemId}: ${relatorio.resultado} (${relatorio.decisao}, ${relatorio.entrega})`,
      );
    }
  });

  bot.on('failed', (job, erro) =>
    relatarFalha(
      `[atendimento-bot] mensagem ${job?.data.mensagemId} (tenant ${job?.data.tenantId}) falhou (tentativa ${job?.attemptsMade}): ${codigoDoErro(erro)}`,
      erro,
    ),
  );

  bot.on('error', (erro) =>
    relatarFalha(`[atendimento-bot] erro de conexão: ${codigoDoErro(erro)}`, erro),
  );

  const exclusoes = setInterval(() => void reprocessarExclusoes(), EXCLUSAO_PENDENTE.INTERVALO_MS);

  void reprocessarExclusoes();

  const retencao = setInterval(() => void rodarRetencao(), INTERVALO_DA_RETENCAO_MS);

  void rodarRetencao();

  const inatividade = setInterval(() => void rodarInatividade(), INATIVIDADE.INTERVALO_MS);

  void rodarInatividade();

  // S2-G09: o "ainda está aí?" para quem parou no meio de uma rotina (desligado por padrão).
  const aindaEstaAi = setInterval(() => void rodarAindaEstaAi(), AINDA_ESTA_AI.INTERVALO_MS);

  const resumos = setInterval(() => void rodarResumoDeFimDeCiclo(), FIM_DE_CICLO.INTERVALO_MS);

  const prazos = setInterval(() => void rodarPrazosDeAprovacao(), INTERVALO_DO_PRAZO_MS);
  const sla = setInterval(() => void rodarSla(), VARREDURA_DO_SLA.INTERVALO_MS);
  // S3-D04: relê a qualidade dos números (a retomada automática quando volta ao verde).
  const qualidade = setInterval(
    () => void rodarVarreduraDaQualidade(),
    VARREDURA_DA_QUALIDADE.INTERVALO_MS,
  );

  void rodarVarreduraDaQualidade();

  const pausas = setInterval(() => void rodarRetomadaDasPausas(), RETOMADA_DAS_PAUSAS.INTERVALO_MS);

  void rodarRetomadaDasPausas();

  const adiadas = setInterval(
    () => void rodarDevolucaoDasAdiadas(),
    ADIAMENTO.INTERVALO_DA_VARREDURA_MS,
  );

  void rodarDevolucaoDasAdiadas();

  const automacoes = setInterval(
    () => void rodarEventosDasAutomacoes(),
    CONSUMIDOR_DAS_AUTOMACOES.INTERVALO_MS,
  );

  const automacoesPorTempo = setInterval(
    () => void rodarVarreduraDasAutomacoes(),
    VARREDURA_DAS_AUTOMACOES.INTERVALO_MS,
  );

  const etapas = setInterval(
    () => void rodarEventosDasEtapas(),
    CONSUMIDOR_DAS_ETAPAS.INTERVALO_MS,
  );

  const pontuacao = setInterval(
    () => void rodarEventosDaPontuacao(),
    CONSUMIDOR_DA_PONTUACAO.INTERVALO_MS,
  );
  // S2-F04: a pergunta da pesquisa de satisfação quando a conversa é resolvida.
  const pesquisa = setInterval(
    () => void rodarEventosDaPesquisa(),
    CONSUMIDOR_DA_PESQUISA.INTERVALO_MS,
  );
  const pontuacaoPeloTempo = setInterval(
    () => void rodarVarreduraDaPontuacao(),
    VARREDURA_DA_PONTUACAO.INTERVALO_MS,
  );

  const encerrar = async () => {
    clearInterval(exclusoes);
    clearInterval(retencao);
    clearInterval(inatividade);
    clearInterval(aindaEstaAi);
    clearInterval(resumos);
    clearInterval(prazos);
    clearInterval(sla);
    clearInterval(qualidade);
    clearInterval(pausas);
    clearInterval(adiadas);
    clearInterval(etapas);
    clearInterval(automacoes);
    clearInterval(automacoesPorTempo);
    clearInterval(pontuacao);
    clearInterval(pontuacaoPeloTempo);
    clearInterval(pesquisa);

    await Promise.all([
      entrada.close(),
      midia.close(),
      envio.close(),
      transcricao.close(),
      leituraDeImagem.close(),
      leituraDeDocumento.close(),
      bot.close(),
      documentos.close(),
    ]);

    conexoes.forEach((aberta) => aberta.disconnect());
    // Cache e contadores abrem a própria conexão no primeiro uso.
    await encerrarCache();
    await encerrarContadores();
    // O produtor da fila de mídia (usado pelo processamento da entrada).
    await encerrarFilasDoAtendimento();
    // A conexão que publica os avisos da conversa (C12), se algum foi enviado.
    await encerrarAvisos();
    await disconnectDatabase();
  };

  process.once('SIGINT', () => void encerrar());
  process.once('SIGTERM', () => void encerrar());

  console.info(
    `[atendimento] worker no ar: filas "${FILA_DE_ENTRADA.NOME}", "${FILA_DE_MIDIA.NOME}", "${FILA_DE_ENVIO.NOME}", "${FILA_DE_TRANSCRICAO.NOME}" e "${FILA_DO_BOT.NOME}", reprocesso de exclusões de arquivo e retenção de conversas`,
  );
}

main().catch(encerrarComErro);
