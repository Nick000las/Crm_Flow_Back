/**
 * @file Orquestrador da resposta do bot (S1-C01): uma rodada por mensagem recebida. Monta o
 * contexto (conversa, pessoa, base do C11), chama `gerarRespostaIA`, valida a decisão
 * estruturada (responder, perguntar ou transbordar), grava a rodada e entrega a resposta.
 * Tem um modo teste, para o simulador (S1-G06), que troca o banco das rodadas, o envio e o
 * CRM por dublês.
 * @layer service
 */
import { setTimeout as esperar } from 'node:timers/promises';

import { AppError, erroDeValidacao } from '#core/errors/app-error.js';
import { obterApiPublica } from '#core/registry/modules.js';
import { featureAtiva } from '#core/tenant/feature-flags.js';
import { buscarUsuarioBot } from '#core/tenant/usuario-bot.js';
import { botEstaLigado } from '#modules/nucleo/atendimento/configuracao/services/bot.service.js';
import {
  comConhecimento,
  conhecimentoDaRodada,
} from '#modules/nucleo/atendimento/conhecimento/busca-hibrida/busca-hibrida.publico.js';
import {
  haHumanoNoHorario,
  obterContextoDoNegocio,
} from '#modules/nucleo/atendimento/conhecimento/contexto.publico.js';
import {
  lerSemConteudo,
  registrarLacunaSemFalhar,
} from '#modules/nucleo/atendimento/conhecimento/lacunas/lacunas.publico.js';
import {
  ATENDIMENTO_FEATURES,
  DEPENDENCIAS_DO_CRM,
  JANELA_DE_SERVICO_MS,
  MODOS_DA_IA,
  STATUS_DA_CONVERSA,
  TIPOS_DE_ENVIO,
} from '#modules/nucleo/atendimento/constants.js';
import { enviarMensagem } from '#modules/nucleo/atendimento/envio/services/envio.service.js';
import { lerAutonomiasDoTenant } from '#modules/nucleo/atendimento/ferramentas/adapters/ferramentas.repository.js';
import { comAgendaDoCliente } from '#modules/nucleo/atendimento/ferramentas/agenda/prompt-da-agenda.js';
import { comArquivosEnviaveis } from '#modules/nucleo/atendimento/ferramentas/arquivos/prompt-dos-arquivos.js';
import {
  acoesBloqueadasNosPedidos,
  assuntosNaResposta,
  assuntosPedidosPeloCliente,
  ORIGENS_DO_BLOQUEIO,
  tetoParaOTexto,
} from '#modules/nucleo/atendimento/ferramentas/assuntos.js';
import { obterFerramenta } from '#modules/nucleo/atendimento/ferramentas/catalogo.js';
import {
  blocosDoOrcamento,
  comBlocosDoOrcamento,
} from '#modules/nucleo/atendimento/ferramentas/orcamento/prompt-do-orcamento.js';
import {
  comFerramentas,
  lerPedidosDeFerramenta,
} from '#modules/nucleo/atendimento/ferramentas/pedidos.js';
import {
  lerAgendaDoCliente,
  precisaDaAgendaDoCliente,
} from '#modules/nucleo/atendimento/ferramentas/services/agenda-do-cliente.service.js';
import {
  lerArquivosEnviaveis,
  precisaDosArquivosEnviaveis,
} from '#modules/nucleo/atendimento/ferramentas/services/arquivos-do-prompt.service.js';
import { modoObservacaoLigado } from '#modules/nucleo/atendimento/ferramentas/services/configuracao.service.js';
import {
  ferramentasParaOModelo,
  processarPedidosDaRodada,
} from '#modules/nucleo/atendimento/ferramentas/services/executor.service.js';
import {
  executarLeitura,
  lacoDaRodada,
  leiturasDoLaco,
} from '#modules/nucleo/atendimento/ferramentas/services/laco-de-leitura.service.js';
import {
  lerOrcamentoDaRodada,
  SEM_ORCAMENTO,
} from '#modules/nucleo/atendimento/ferramentas/services/orcamento-da-rodada.service.js';
import { lerTetoDeDesconto } from '#modules/nucleo/atendimento/ferramentas/services/valores.service.js';
import { statusSemResposta } from '#modules/nucleo/atendimento/ferramentas/status-do-pedido.js';
import {
  interativaDaRodada,
  paraMensagemDeSaida,
} from '#modules/nucleo/atendimento/rotinas/interativas.js';
import {
  autonomiasDaRotina,
  comRotinas,
  ferramentasDaRotina,
} from '#modules/nucleo/atendimento/rotinas/prompt.js';
import {
  aplicarSaidaDaRotina,
  consultarComRotinas,
  fontesDaRotina,
  registrarRotinaDaRodada,
  rotinaNaRodada,
  rotinasDaRodada,
  SEM_ROTINAS,
} from '#modules/nucleo/atendimento/rotinas/services/rotina-da-rodada.service.js';
import { gerarRespostaIA } from '#modules/nucleo/atendimento/services/ia.service.js';
import { ROLES } from '#shared/constants/index.js';
import { uuidSchema } from '#shared/validators/index.js';

import {
  concluirEnvioDaRodada,
  falharEnvioDaRodada,
  lerHistorico,
  lerSituacaoDaRodada,
  liberarRodada,
  registrarDecisao,
  tomarRodada,
} from '../adapters/rodadas.repository.js';
import { montarFontes } from '../auditoria/fontes.js';
import { mensagemParaCitar } from '../comportamento/citacao.js';
import { PADRAO_DO_COMPORTAMENTO, textoDoAindaEstaAi } from '../comportamento/configuracao.js';
import {
  aindaEstaAiNoTeste,
  enviarPartesSeguintes,
  planejarEntrega,
} from '../comportamento/entrega.js';
import { transbordoPorIrritacao } from '../comportamento/irritacao.js';
import {
  idExternoParaCitar,
  lerComportamentoDoBot,
  mensagensDoBotNaConversa,
} from '../comportamento/services/comportamento.service.js';
import {
  CONVERSA_DE_TESTE,
  DECISOES_DO_BOT,
  ENTREGAS_DA_RODADA,
  ESPERA_DA_TRANSCRICAO,
  ESTADOS_DA_RODADA,
  LIMITES_DA_RODADA,
  MOTIVOS_DA_RODADA,
  MOTIVOS_PARA_IGNORAR,
} from '../constants.js';
import { interpretarDecisao, montarMensagensParaIA } from '../decisao.js';
import { lerIntencao } from '../entrada-do-cliente.js';
import { LIMITES_DO_ESTADO } from '../estado-do-lead/constants.js';
import { comEstadoDoLead, montarEstadoDoLead } from '../estado-do-lead/estado.js';
import { lerPoliticasDoTenant } from '../politicas/services/politicas.service.js';
import {
  comPrecedencia,
  MOTIVO_DIVERGENCIA_DE_FONTES,
  precedenciaDaRodada,
} from '../precedencia/da-rodada.js';
import * as protecao from '../protecao/prompt.js';
import { QUEM_RESPONDE } from '../quem-responde.js';
import { motivoDaRodadaIgnorada, quemRespondeNaRodada } from '../quem-responde-na-rodada.js';
import { SINAIS_DO_MODELO } from '../regras/constants.js';
import { aplicarRegrasDeSaida, ehPrimeiraResposta } from '../regras/regras-de-resposta.js';
import { comTravaComercial, travarAfirmacoes } from '../trava-comercial/trava.js';
import { camposMarcadosPeloDono } from '../vendas/campos-marcados.js';
import { MOTIVO_PRECO_FORA_DO_CATALOGO } from '../vendas/constants.js';
import { comPedidoDeVendas, conferirVendas } from '../vendas/pedido.js';
import { lerTagsDoBot } from '../vendas/services/tags.service.js';
import { aplicarVendas, lerCamposDaExtracao } from '../vendas/services/vendas.service.js';
import { pessoaAceitaTags } from '../vendas/tags.js';
import { botPausadoNaConversa, conferirLoop } from './anti-loop.service.js';
import {
  guardarRascunho,
  obsoletarRascunhos,
  pedirTransbordo,
  transbordoAntesDaIA,
} from './ganchos-do-bloco-d.service.js';
import { registrarIntencao } from './intencao.service.js';
import { adiarRespostaDoBot } from './pedido.service.js';
import { avisarClienteSemIA, pedeAvisoSemIA, textoDoPlanoB } from './plano-b.service.js';
import { aplicarTextosAutomaticos } from './textos-automaticos.service.js';

/**
 * Regras (produto e S1-C01):
 *
 * - Disparo: o job da fila `atendimento-bot`, depois que a entrada gravou a mensagem (nunca
 *   dentro do webhook). Uma rodada por mensagem recebida: a chave é a mensagem
 *   (`rodadas_bot`, 0077), então reprocessar o mesmo job não manda duas respostas.
 * - O bot só age com a flag `atendimento.ia`, o bot ligado (geral e canal, S1-G01), a conversa
 *   não resolvida, com o bot (não pausada em `desativado`, sem humano na conversa e sem
 *   transbordo pendente) e a janela de 24 h aberta, na ordem de precedência de `quemResponde`
 *   (S2-AJ04, `bot/quem-responde.js`). Mensagem sem texto (figurinha, reação...)
 *   ou já seguida por outra com texto não abre rodada (a seguinte responde com o histórico
 *   todo). O job é atrasado para juntar as mensagens picadas (S1-C02).
 * - Uma resposta por rajada, com o áudio (R-27): com áudio recente da conversa ainda sem
 *   transcrição, a rodada se adia (`ESPERA_DA_TRANSCRICAO`) e confere de novo; passado o teto,
 *   esgotados os adiamentos, com a falha da transcrição marcada ou com a fila fora, responde com
 *   o que tem texto. Rodada de outra mensagem aberta depois que esta chegou já é a resposta da
 *   rajada (`rajada_ja_respondida`); a tomada da rodada confere o mesmo sob a trava da conversa.
 *   Vale para `shadow` e `autopilot`.
 * - A intenção que o modelo devolve vai para a conversa (S1-C03).
 * - A decisão vem do modelo em JSON validado. Resposta inválida, IA barrada (`semIA`) ou com
 *   falha definitiva: transbordo, nunca texto quebrado ao cliente. Falha transitória solta a
 *   rodada e relança (o BullMQ repete); na última tentativa, transborda.
 * - Entrega: `autopilot` envia pelo envio normal (`tipo_envio = 'ia'`, janela e fila do C9);
 *   `shadow` deixa o rascunho para a aprovação (S1-D01); transbordo chama o Bloco D.
 * - Uma vez gravada como `enviando`, a rodada nunca reenvia: se o processo cair aí, a resposta
 *   se perde, nunca duplica.
 * - A gravação da decisão confere de novo, no mesmo comando, que a conversa segue com o bot
 *   (humano, transbordo, pausa, modo e status): a IA demora, e só depois dela vêm envio,
 *   rascunho, plano B, transbordo e CRM. Se mudou, a rodada fica `falhou` e nada sai.
 * - Uso e custo da IA: no registro do C6 (`gerarRespostaIA`). Log só com ids e códigos; o
 *   retorno do job real não leva texto (fica no Redis do BullMQ).
 *
 * @typedef {import('../decisao.js').MensagemDoHistorico} MensagemDoHistorico
 * @typedef {import('../decisao.js').PessoaDaRodada} PessoaDaRodada
 * @typedef {import('../decisao.js').ItemDoCatalogoDaRodada} ItemDoCatalogoDaRodada
 * @typedef {import('../adapters/rodadas.repository.js').SituacaoDaRodada} SituacaoDaRodada
 *
 * @typedef {object} SimulacaoDoBot  o modo teste (simulador, S1-G06)
 * @property {MensagemDoHistorico[]} historico  a conversa de teste; a última é a do cliente
 * @property {PessoaDaRodada} [pessoa]  a pessoa que o dublê do CRM devolve
 * @property {ItemDoCatalogoDaRodada[]} [catalogo]  o catálogo que o dublê do CRM devolve
 * @property {'shadow' | 'autopilot'} [modoIa]  padrão `autopilot`
 * @property {import('../vendas/extracao.js').CampoDaExtracao[]} [camposDaExtracao]  os campos
 *   que o dublê do CRM libera ao BOT (S1-C04)
 * @property {import('../vendas/tags.js').TagDoBot[]} [tags]  as tags que o dublê do CRM deixa o
 *   BOT aplicar (S1-B09)
 *
 * @typedef {object} ResultadoDaRodada
 * @property {'ignorada' | 'concluida' | 'enviando' | 'falhou'} resultado
 * @property {string} [motivo]
 * @property {string} [rodadaId]
 * @property {string} [decisao]
 * @property {string} [entrega]
 * @property {string | null} [respostaMensagemId]
 * @property {string | null} [resposta]  só no modo teste
 * @property {{ tipo: string, texto: string } | null} [envioSimulado]  só no modo teste
 */

const PREFIXO_DO_LOG = '[atendimento]';

/** Só o código do erro, para log: nunca a mensagem. @param {unknown} erro */
function codigoDoErro(erro) {
  if (erro instanceof AppError) {
    return erro.code;
  }

  const { codigo, name } = /** @type {{ codigo?: unknown, name?: unknown }} */ (erro ?? {});

  if (typeof codigo === 'string' && codigo) {
    return codigo;
  }

  return typeof name === 'string' && name ? name : 'erro';
}

/**
 * Por que esta mensagem não abre rodada; `null` se abre. Função pura: a decisão é a de
 * `quemResponde` (S2-AJ04, a ordem de precedência única), traduzida nos códigos de sempre.
 *
 * "Humano na conversa" (TRA-07, S1-D07): uma pessoa respondeu depois da última devolução ao bot,
 * ou a conversa transbordou e aguarda humano. O bot fica calado até alguém devolver a conversa.
 *
 * @param {SituacaoDaRodada} situacao
 * @param {Date} agora
 * @param {import('../quem-responde-na-rodada.js').SinaisDoTenant} [sinais]  flag, chave do bot,
 *   observação e anti-loop; sem eles, só as regras da mensagem e da conversa
 * @returns {string | null}
 */
export function motivoParaIgnorar(situacao, agora, sinais) {
  return motivoDaRodadaIgnorada(situacao, quemRespondeNaRodada(situacao, agora, sinais));
}

/**
 * Quem responde a mensagem da rodada (S2-AJ04), num ponto só. Os sinais do tenant (flag, chave
 * do bot, observação e anti-loop) só são lidos se as regras de cima, da mensagem e da conversa,
 * deixariam a conversa com o bot: elas vêm antes na precedência, então a leitura não mudaria nada.
 *
 * @param {Portas} portas
 * @param {{ tenantId: string, situacao: SituacaoDaRodada, agora: Date }} rodada
 */
async function quemRespondeARodada(portas, { tenantId, situacao, agora }) {
  const semOsDoTenant = quemRespondeNaRodada(situacao, agora);

  if (semOsDoTenant.responde !== QUEM_RESPONDE.BOT) {
    return semOsDoTenant;
  }

  const { conversa } = situacao;
  const [iaLiberada, observacao, botLigado, pausadoPorLoop] = await Promise.all([
    featureAtiva(tenantId, ATENDIMENTO_FEATURES.IA),
    typeof portas.observando === 'function' ? portas.observando(tenantId) : false,
    portas.botLigado(tenantId, conversa.canalId),
    portas.pausado(tenantId, conversa.id),
  ]);

  return quemRespondeNaRodada(situacao, agora, {
    iaLiberada: iaLiberada === true,
    botLigado: botLigado === true,
    observacao: observacao === true,
    pausadoPorLoop: pausadoPorLoop === true,
  });
}

/**
 * A rodada espera a transcrição de um áudio da rajada (R-27): adia o job da mensagem se ainda
 * cabe mais um adiamento. `true` adiou (a rodada termina aqui); `false` segue e responde com o
 * que tem texto (adiamentos esgotados ou fila fora).
 *
 * @param {Portas} portas
 * @param {{ tenantId: string, mensagemId: string, adiamento: unknown }} pedido
 * @returns {Promise<boolean>}
 */
async function adiarPelaTranscricao(portas, { tenantId, mensagemId, adiamento }) {
  const feitos = Number.isInteger(adiamento) ? /** @type {number} */ (adiamento) : 0;

  if (feitos >= ESPERA_DA_TRANSCRICAO.MAX_ADIAMENTOS) {
    console.info(
      `${PREFIXO_DO_LOG} rodada sem esperar mais o áudio (adiamentos_esgotados): tenant ${tenantId}, mensagem ${mensagemId}`,
    );

    return false;
  }

  return portas.adiar({ tenantId, mensagemId, adiamento: feitos + 1 });
}

/** A API do CRM, se o módulo está registrado (C3). */
function apiDoCrm() {
  try {
    return obterApiPublica(DEPENDENCIAS_DO_CRM.MODULO);
  } catch {
    return null;
  }
}

/** @param {string} tenantId */
async function atorDoBot(tenantId) {
  const usuarioId = await buscarUsuarioBot(tenantId);

  return usuarioId
    ? { tenantId, usuarioId, papel: /** @type {'BOT'} */ (ROLES.BOT), origem: 'bot' }
    : null;
}

/**
 * A pessoa da conversa pelo CRM (C3 `lerContextoPessoa`, só os campos liberados ao BOT). É
 * enriquecimento: sem bot, sem CRM ou com erro, a rodada segue sem pessoa.
 *
 * @param {string} tenantId
 * @param {string | null} leadId
 * @returns {Promise<PessoaDaRodada>}
 */
async function lerPessoaPeloCrm(tenantId, leadId) {
  const api = apiDoCrm();

  if (!leadId || typeof api?.lerContextoPessoa !== 'function') {
    return null;
  }

  try {
    const ator = await atorDoBot(tenantId);

    if (!ator) {
      return null;
    }

    const { campos, situacao } = await api.lerContextoPessoa(ator, leadId);

    return { campos: campos ?? {}, situacao: situacao ?? null };
  } catch (erro) {
    console.warn(`${PREFIXO_DO_LOG} bot sem a pessoa (tenant ${tenantId}): ${codigoDoErro(erro)}`);

    return null;
  }
}

/**
 * O catálogo ativo (C3 v2 `listarCatalogo`, D-C11-3). Sem flag, sem CRM ou com erro: vazio.
 *
 * @param {string} tenantId
 * @returns {Promise<ItemDoCatalogoDaRodada[]>}
 */
async function lerCatalogoPeloCrm(tenantId) {
  const api = apiDoCrm();

  if (typeof api?.listarCatalogo !== 'function') {
    return [];
  }

  try {
    const ator = await atorDoBot(tenantId);

    if (!ator) {
      return [];
    }

    const { itens } = await api.listarCatalogo(ator, { limite: LIMITES_DA_RODADA.CATALOGO });

    return itens ?? [];
  } catch {
    return [];
  }
}

/**
 * As portas reais: banco das rodadas, CRM, envio e Bloco D.
 *
 * @returns {Portas}
 */
function portasReais() {
  return {
    teste: false,
    lerSituacao: lerSituacaoDaRodada,
    botLigado: botEstaLigado,
    lerHistorico: (tenantId, conversaId, limite = LIMITES_DA_RODADA.HISTORICO) =>
      lerHistorico(tenantId, { conversaId, limite }),
    tomarRodada: (tenantId, pedido) =>
      tomarRodada(tenantId, { ...pedido, posseSegundos: LIMITES_DA_RODADA.POSSE_SEGUNDOS }),
    liberarRodada,
    registrarDecisao,
    // Pergunta sem resposta (S2-C06): só com a rodada gravada; nunca derruba a rodada.
    registrarLacuna: registrarLacunaSemFalhar,
    concluirEnvio: concluirEnvioDaRodada,
    falharEnvio: falharEnvioDaRodada,
    lerPessoa: lerPessoaPeloCrm,
    lerCatalogo: lerCatalogoPeloCrm,
    lerCampos: lerCamposDaExtracao,
    lerTags: lerTagsDoBot,
    enviar: async ({ tenantId, conversaId, texto, interativa, respondendoA }) => {
      const { mensagemId } = await enviarMensagem({
        tenantId,
        conversaId,
        // Botões ou lista da rotina (S2-A12): o mesmo envio, só muda o tipo da mensagem do C9.
        // Resposta citada (S2-G09): o id da Meta da mensagem do cliente vai no contexto.
        mensagem: interativa
          ? /** @type {any} */ (paraMensagemDeSaida(interativa))
          : { tipo: 'texto', texto, ...(respondendoA ? { respondendoA } : {}) },
        tipoEnvio: TIPOS_DE_ENVIO.IA,
        usuarioId: null,
      });

      return { mensagemId };
    },
    transbordar: pedirTransbordo,
    textosAutomaticos: aplicarTextosAutomaticos,
    guardarRascunho,
    pausado: botPausadoNaConversa,
    conferirLoop,
    avisarSemIA: avisarClienteSemIA,
    obsoletarRascunhos,
    transbordoAntesDaIA,
    adiar: adiarRespostaDoBot,
    ferramentasDisponiveis: ferramentasParaOModelo,
    processarFerramentas: processarPedidosDaRodada,
    rotinasDaRodada,
    registrarRotina: registrarRotinaDaRodada,
    observando: observacaoDoTenant,
    lerTetoDeDesconto,
    // S3-A07: os níveis das ações e dos assuntos ("Bloqueado" transborda).
    lerAutonomias: lerAutonomiasDoTenant,
    lerPoliticas: lerPoliticasDoTenant,
    // Laço de leitura (S2-B05) e agenda do cliente no prompt.
    leiturasDoLaco,
    executarLeitura,
    lerAgendaDoCliente,
    // Arquivos enviáveis (S2-D01): a lista curta no prompt, só com `enviar_arquivo` liberada.
    lerArquivosEnviaveis,
    // Orçamento (S2-D04): o vigente da pessoa e a lista curta do catálogo, pelo C3.
    lerOrcamentoDaRodada,
    // Comportamento do bot (S2-G09): irritação, resposta citada, resposta dividida.
    lerComportamento: lerComportamentoDoBot,
    idExternoParaCitar,
    mensagensDoBot: mensagensDoBotNaConversa,
    esperar: (ms) => esperar(ms),
  };
}

/**
 * Modo teste: a conversa vem do simulador; nada é lido nem gravado nas tabelas da conversa e
 * das rodadas, o envio não vai à Meta (nem à fila) e o CRM é um dublê com a pessoa e o
 * catálogo dados. Continuam reais a base do C11 (o que o dono acabou de editar aparece) e a
 * IA, com o uso registrado (custa como qualquer chamada).
 *
 * @param {SimulacaoDoBot} simulacao
 * @param {Date} agora
 * @returns {{ portas: Portas, capturado: { envio: { tipo: string, texto: string } | null } }}
 */
function portasDeTeste(simulacao, agora) {
  const historico = Array.isArray(simulacao.historico) ? simulacao.historico : [];
  const ultima = historico.at(-1);
  const capturado = { envio: /** @type {any} */ (null) };
  const janela = new Date(agora.getTime() + JANELA_DE_SERVICO_MS);
  const nada = async () => {};

  /** @type {Portas} */
  const portas = {
    teste: true,
    lerSituacao: async () =>
      ultima
        ? {
            mensagem: {
              id: CONVERSA_DE_TESTE,
              conversaId: CONVERSA_DE_TESTE,
              direcao: ultima.direcao,
              tipo: ultima.tipo ?? 'texto',
              texto: ultima.texto?.trim() || null,
            },
            conversa: {
              id: CONVERSA_DE_TESTE,
              canalId: CONVERSA_DE_TESTE,
              status: STATUS_DA_CONVERSA.ABERTA,
              modoIa: simulacao.modoIa ?? MODOS_DA_IA.AUTOPILOT,
              leadId: null,
              janelaExpiraEm: janela,
            },
            ultimaSaidaManual: false,
            // Saída no histórico simulado = o bot já falou (aviso de assistente só na primeira).
            ultimaDecisao: historico.some((m) => m.direcao === 'saida')
              ? DECISOES_DO_BOT.RESPONDER
              : null,
            haEntradaMaisNova: false,
          }
        : null,
    // O dono testa antes de ligar o bot: a chave não vale no simulador.
    botLigado: async () => true,
    lerHistorico: async (_tenantId, _conversaId, limite) =>
      limite ? historico.slice(-limite) : historico,
    tomarRodada: async () => ({ id: CONVERSA_DE_TESTE, tentativas: 1 }),
    liberarRodada: async () => true,
    registrarDecisao: async () => true,
    concluirEnvio: async () => true,
    falharEnvio: async () => true,
    lerPessoa: async () => simulacao.pessoa ?? null,
    lerCatalogo: async () => simulacao.catalogo ?? [],
    // Sem o dublê, valem os campos marcados no contexto (S1-G03).
    lerCampos: async () => simulacao.camposDaExtracao ?? null,
    // Tags (S1-B09): as do dublê; aplicar fica só no "faria".
    lerTags: async () => simulacao.tags ?? [],
    enviar: async ({ texto, interativa, citando }) => {
      // Resposta dividida (S2-G09): a primeira parte é o envio; as seguintes vão em `partes`.
      if (capturado.envio && !interativa) {
        const anteriores = capturado.envio.partes ?? [capturado.envio.texto];

        capturado.envio = { ...capturado.envio, partes: [...anteriores, texto] };

        return { mensagemId: null };
      }

      capturado.envio = interativa ? paraMensagemDeSaida(interativa) : { tipo: 'texto', texto };

      // Resposta citada (S2-G09): o texto da mensagem que seria citada.
      if (citando) {
        capturado.envio = { ...capturado.envio, citando };
      }

      return { mensagemId: null };
    },
    transbordar: nada,
    guardarRascunho: nada,
    pausado: async () => false,
    conferirLoop: async () => null,
    avisarSemIA: async (pedido) => {
      capturado.envio = pedeAvisoSemIA(pedido)
        ? { tipo: 'texto', texto: textoDoPlanoB(pedido.complemento) }
        : null;
    },
    obsoletarRascunhos: nada,
    transbordoAntesDaIA,
    textosAutomaticos: (pedido) => aplicarTextosAutomaticos({ ...pedido, teste: true }),
    // A conversa simulada não tem áudio pendente; se tivesse, responde na hora.
    adiar: async () => false,
    // Ferramentas (C13): as liberadas de verdade, mas só "o que faria"; nada grava nem executa.
    ferramentasDisponiveis: ferramentasParaOModelo,
    processarFerramentas: (pedido) => processarPedidosDaRodada({ ...pedido, teste: true }),
    // Rotinas (S2-A02): as ativas de verdade, sem rotina em andamento; nada é gravado.
    rotinasDaRodada: (tenantId) => rotinasDaRodada(tenantId, null),
    registrarRotina: nada,
    // O simulador mostra a resposta de verdade, mesmo com o modo observação ligado.
    observando: async () => false,
    // O teto de desconto de verdade (S2-A10): o que o dono acabou de definir vale no teste.
    lerTetoDeDesconto,
    // Os níveis de verdade (S3-A07): o dono vê no teste o "Bloqueado" passar para a equipe.
    lerAutonomias: lerAutonomiasDoTenant,
    // As políticas de verdade (S2-AJ05): o simulador mostra o efeito antes de publicar.
    lerPoliticas: lerPoliticasDoTenant,
    // Laço de leitura (S2-B05): a consulta roda de verdade (só lê) e nada é gravado. A conversa
    // simulada não tem pessoa: sem agenda do cliente.
    leiturasDoLaco,
    executarLeitura: (pedido) => executarLeitura({ ...pedido, teste: true }),
    lerAgendaDoCliente: async () => null,
    // Os arquivos de verdade: o dono vê no simulador o que o bot enxerga (nada é enviado).
    lerArquivosEnviaveis,
    // Orçamento (S2-D04): sem porta. O simulador não lê o CRM (nem a lista do catálogo pelo C3)
    // e a conversa simulada não tem pessoa: prompt, trava e precedência sem orçamento.
    // Comportamento do bot (S2-G09): o de verdade (o dono vê o efeito); a conversa simulada não
    // tem mensagens do bot contadas e as partes saem sem esperar.
    lerComportamento: lerComportamentoDoBot,
    mensagensDoBot: async () => ({ curta: 0, longa: 0, dia: 0 }),
  };

  return { portas, capturado };
}

/**
 * @typedef {object} Portas
 * @property {boolean} teste
 * @property {(tenantId: string, mensagemId: string) => Promise<SituacaoDaRodada | null>} lerSituacao
 * @property {(tenantId: string, canalId: string) => Promise<boolean>} botLigado
 * @property {(tenantId: string, conversaId: string, limite?: number) =>
 *   Promise<MensagemDoHistorico[]>} lerHistorico  `limite`: as mais recentes (padrão da rodada)
 * @property {(tenantId: string, pedido: { conversaId: string, mensagemId: string }) =>
 *   Promise<{ id: string, tentativas: number } | null>} tomarRodada
 * @property {(tenantId: string, posse: { rodadaId: string, tentativas: number }) =>
 *   Promise<boolean>} liberarRodada
 * @property {(tenantId: string, decisao: any) => Promise<boolean | string>} registrarDecisao
 *   `true` gravou; senão nada é entregue (posse perdida ou a conversa saiu do bot)
 * @property {(tenantId: string, rodada: any) => Promise<unknown>} [registrarLacuna]  registra a
 *   pergunta que a base de conhecimento não cobriu (S2-C06); porta ausente (simulador): nada
 * @property {(tenantId: string, pedido: { rodadaId: string, respostaMensagemId: string }) =>
 *   Promise<boolean>} concluirEnvio
 * @property {(tenantId: string, pedido: { rodadaId: string, motivo: string }) =>
 *   Promise<boolean>} falharEnvio
 * @property {(tenantId: string, leadId: string | null) => Promise<PessoaDaRodada>} lerPessoa
 * @property {(tenantId: string) => Promise<ItemDoCatalogoDaRodada[]>} lerCatalogo
 * @property {(tenantId: string) =>
 *   Promise<import('../vendas/extracao.js').CampoDaExtracao[] | null>} lerCampos
 * @property {(tenantId: string) => Promise<import('../vendas/tags.js').TagDoBot[]>} lerTags
 *   as tags que o BOT pode aplicar (S1-B09)
 * @property {(pedido: { tenantId: string, conversaId: string, texto: string,
 *   interativa?: import('#modules/nucleo/atendimento/rotinas/interativas.js').Interativa }) =>
 *   Promise<{ mensagemId: string | null }>} enviar
 * @property {(pedido: { tenantId: string, conversaId: string, rodadaId: string, motivo: string,
 *   termo?: string | null })
 *   => Promise<void>} transbordar
 * @property {(pedido: { tenantId: string, conversaId: string, rodadaId: string }) =>
 *   Promise<void>} guardarRascunho
 * @property {(tenantId: string, conversaId: string) => Promise<boolean>} pausado  anti-loop (S1-C11)
 * @property {(pedido: { tenantId: string, conversaId: string, mensagemId: string,
 *   texto: string | null }) => Promise<string | null>} conferirLoop  anti-loop (S1-C11)
 * @property {(pedido: any) => Promise<unknown>} avisarSemIA  plano B (S1-C12)
 * @property {(pedido: any) => Promise<any>} textosAutomaticos  S1-C09 e S1-D06
 * @property {(tenantId: string, situacao: SituacaoDaRodada) => Promise<void>} obsoletarRascunhos
 * @property {(tenantId: string, texto: string | null) => Promise<any>} transbordoAntesDaIA
 * @property {(pedido: { tenantId: string, mensagemId: string, adiamento: number }) =>
 *   Promise<boolean>} adiar  põe a rodada de novo na fila, à espera da transcrição (R-27)
 * @property {(tenantId: string) => Promise<any[]>} [ferramentasDisponiveis]  as ferramentas
 *   liberadas para o modelo (C13); sem nenhuma, o prompt não muda
 * @property {(pedido: any) => Promise<any[]>} [processarFerramentas]  os pedidos de ferramenta
 *   da rodada gravada (C13): recusa, sugestão (modo sombra) ou execução, auditados
 * @property {(tenantId: string, conversaId: string | null) =>
 *   Promise<import('#modules/nucleo/atendimento/rotinas/services/rotina-da-rodada.service.js').RotinasDaRodada>}
 *   [rotinasDaRodada]  as rotinas ativas e a em andamento (S2-A02); sem nenhuma, o prompt não muda
 * @property {(registro: any) => Promise<void>} [registrarRotina]  a auditoria da rotina usada na
 *   rodada gravada (S2-A02)
 * @property {(tenantId: string) => Promise<boolean>} [observando]  modo observação do tenant
 *   (S2-A08, SOM-09): o bot pensa e registra, mas não responde nem age
 * @property {(tenantId: string) =>
 *   Promise<import('../vendas/preco.js').TetoDoTexto | null>} [lerTetoDeDesconto]  o teto de
 *   desconto do tenant (S2-A10); porta ausente: sem a checagem do teto no texto
 * @property {(tenantId: string) => Promise<Map<string, string>>} [lerAutonomias]  os níveis das
 *   ações e dos assuntos do tenant (S3-A07); porta ausente ou erro: nenhuma escolha (como antes)
 * @property {(tenantId: string) => Promise<unknown>} [lerPoliticas]  as políticas do bot
 *   (S2-AJ05) para a linha do prompt; porta ausente ou erro: sem política, prompt como antes
 * @property {(tenantId: string, ferramentas: any[], daRotina?: Record<string, string> | null) =>
 *   Promise<string[]>} [leiturasDoLaco]  as leituras liberadas em "Faz sozinho" (S2-B05); porta
 *   ausente: sem laço, a rodada como antes
 * @property {(pedido: any) => Promise<any>} [executarLeitura]  uma leitura do laço (S2-B05)
 * @property {(tenantId: string, conversa: { conversaId: string, pessoaId: string | null }) =>
 *   Promise<string | null>} [lerAgendaDoCliente]  o bloco "Agendamentos do cliente" (S2-B05)
 * @property {(tenantId: string, pedido: { pessoaId: string | null, ferramentas: string[] }) =>
 *   Promise<import('#modules/nucleo/atendimento/ferramentas/services/orcamento-da-rodada.service.js').OrcamentoDaRodada>}
 *   [lerOrcamentoDaRodada]  o orçamento vigente da pessoa e a lista curta do catálogo (S2-D04);
 *   porta ausente ou erro: sem orçamento (prompt, trava e precedência como antes)
 * @property {(tenantId: string) => Promise<string | null>} [lerArquivosEnviaveis]  o bloco "Arquivos
 *   que você pode enviar" (S2-D01); porta ausente ou erro: sem o bloco
 * @property {(tenantId: string) =>
 *   Promise<import('../comportamento/configuracao.js').ComportamentoDoBot>} [lerComportamento]
 *   o comportamento do bot no tenant (S2-G09); porta ausente: tudo desligado
 * @property {(tenantId: string, pedido: { conversaId: string, mensagemId: string }) =>
 *   Promise<string | null>} [idExternoParaCitar]  o id da Meta da mensagem citada (S2-G09)
 * @property {(tenantId: string, conversaId: string) =>
 *   Promise<{ curta: number, longa: number, dia: number }>} [mensagensDoBot]  mensagens do bot
 *   nas janelas do anti-loop, para a resposta dividida (S2-G09); porta ausente: não divide
 * @property {(ms: number) => Promise<void>} [esperar]  o intervalo entre as partes (S2-G09)
 */

/**
 * As leituras do laço (S2-B05) pela porta. Porta ausente (dublê antigo), modo observação ou erro:
 * nenhuma, e a rodada segue como antes (uma chamada à IA).
 *
 * @param {Portas} portas
 * @param {string} tenantId
 * @param {any[]} ferramentas
 * @param {boolean} observando
 */
async function leiturasPelaPorta(portas, tenantId, ferramentas, observando) {
  if (observando || typeof portas.leiturasDoLaco !== 'function') {
    return [];
  }

  try {
    return await portas.leiturasDoLaco(tenantId, ferramentas);
  } catch {
    return [];
  }
}

/**
 * O orçamento da rodada (S2-D04) pela porta: o vigente da pessoa da conversa (fonte da trava e da
 * precedência) e, com `montar_orcamento` oferecida, a lista curta do catálogo. Porta ausente ou
 * erro: sem orçamento, e a rodada fica como antes.
 *
 * @param {Portas} portas
 * @param {string} tenantId
 * @param {{ leadId?: string | null }} conversa
 * @param {any[]} ferramentas
 */
async function orcamentoPelaPorta(portas, tenantId, conversa, ferramentas) {
  if (typeof portas.lerOrcamentoDaRodada !== 'function') {
    return SEM_ORCAMENTO;
  }

  try {
    return await portas.lerOrcamentoDaRodada(tenantId, {
      pessoaId: conversa.leadId ?? null,
      ferramentas: ferramentas.map((ferramenta) => ferramenta.nome),
    });
  } catch {
    return SEM_ORCAMENTO;
  }
}

/**
 * Os arquivos enviáveis (S2-D01) pela porta, só quando a ferramenta `enviar_arquivo` foi oferecida.
 * Porta ausente ou erro: sem o bloco (a ferramenta então não tem o que escolher).
 *
 * @param {Portas} portas
 * @param {string} tenantId
 * @param {any[]} ferramentas
 */
async function arquivosPelaPorta(portas, tenantId, ferramentas) {
  const nomes = ferramentas.map((ferramenta) => ferramenta.nome);

  if (typeof portas.lerArquivosEnviaveis !== 'function' || !precisaDosArquivosEnviaveis(nomes)) {
    return null;
  }

  try {
    return await portas.lerArquivosEnviaveis(tenantId);
  } catch (erro) {
    console.warn(
      `${PREFIXO_DO_LOG} arquivos enviáveis não lidos (tenant ${tenantId}): ${codigoDoErro(erro)}`,
    );

    return null;
  }
}

/**
 * Os agendamentos do cliente (S2-B05) pela porta, só quando uma ferramenta que mexe em reserva
 * foi oferecida. Porta ausente ou erro: sem o bloco.
 *
 * @param {Portas} portas
 * @param {string} tenantId
 * @param {{ id: string, leadId: string | null }} conversa
 * @param {any[]} ferramentas
 */
async function agendaPelaPorta(portas, tenantId, conversa, ferramentas) {
  const nomes = ferramentas.map((ferramenta) => ferramenta.nome);

  if (typeof portas.lerAgendaDoCliente !== 'function' || !precisaDaAgendaDoCliente(nomes)) {
    return null;
  }

  try {
    return await portas.lerAgendaDoCliente(tenantId, {
      conversaId: conversa.id,
      pessoaId: conversa.leadId ?? null,
    });
  } catch (erro) {
    console.warn(
      `${PREFIXO_DO_LOG} agenda do cliente não lida (tenant ${tenantId}): ${codigoDoErro(erro)}`,
    );

    return null;
  }
}

/**
 * As políticas do bot (S2-AJ05) pela porta. Porta ausente (dublê antigo) ou erro na leitura:
 * `null`, e o prompt sai como antes (a política só acrescenta).
 *
 * @param {Portas} portas
 * @param {string} tenantId
 */
async function politicasPelaPorta(portas, tenantId) {
  if (typeof portas.lerPoliticas !== 'function') {
    return null;
  }

  try {
    return await portas.lerPoliticas(tenantId);
  } catch (erro) {
    console.warn(
      `${PREFIXO_DO_LOG} políticas não lidas (tenant ${tenantId}): ${codigoDoErro(erro)}`,
    );

    return null;
  }
}

/**
 * As rotinas da rodada (S2-A02) pela porta; porta ausente (dublê antigo) ou erro: nenhuma, e o
 * bot segue como antes.
 *
 * @param {Portas} portas
 * @param {string} tenantId
 * @param {string} conversaId
 */
async function rotinasPelaPorta(portas, tenantId, conversaId) {
  try {
    return typeof portas.rotinasDaRodada === 'function'
      ? await portas.rotinasDaRodada(tenantId, conversaId)
      : SEM_ROTINAS;
  } catch {
    return SEM_ROTINAS;
  }
}

/**
 * O modo observação do tenant (S2-A08). Erro na leitura: desligado (o bot segue como antes do
 * modo existir), com aviso no log.
 *
 * @param {string} tenantId
 */
async function observacaoDoTenant(tenantId) {
  try {
    return await modoObservacaoLigado(tenantId);
  } catch (erro) {
    console.warn(
      `${PREFIXO_DO_LOG} modo observação não lido (tenant ${tenantId}): ${codigoDoErro(erro)}`,
    );

    return false;
  }
}

/**
 * Os níveis das ações e dos assuntos (S3-A07) pela porta. Porta ausente (dublê antigo) ou erro:
 * nenhuma escolha, e os assuntos valem como antes do S3-A07. As ferramentas não dependem disto:
 * o executor lê os níveis de novo e recusa a ação em "Bloqueado" sozinho.
 *
 * @param {Portas} portas
 * @param {string} tenantId
 * @returns {Promise<Map<string, string>>}
 */
async function autonomiasPelaPorta(portas, tenantId) {
  if (typeof portas.lerAutonomias !== 'function') {
    return new Map();
  }

  try {
    return await portas.lerAutonomias(tenantId);
  } catch (erro) {
    console.warn(
      `${PREFIXO_DO_LOG} níveis das ações não lidos (tenant ${tenantId}): ${codigoDoErro(erro)}`,
    );

    return new Map();
  }
}

/**
 * A rodada que passa para a equipe pela ação em "Bloqueado" (S3-A07): nada sai ao cliente e nada
 * executa. O nome da ação vai no `termo` do transbordo e em `fontes.acaoBloqueada` (auditoria).
 *
 * @param {Record<string, any>} base
 * @param {{ acoes: string[], origem: string }} bloqueio
 */
function transbordoPorBloqueio(base, { acoes, origem }) {
  return {
    ...base,
    decisao: DECISOES_DO_BOT.TRANSBORDAR,
    motivo: MOTIVOS_DA_RODADA.ACAO_BLOQUEADA,
    termo: acoes[0] ?? null,
    resposta: null,
    avisarCliente: false,
    fontes: { ...(base.fontes ?? {}), acaoBloqueada: { acoes, origem } },
  };
}

/**
 * O que a resposta do modelo faria em "Bloqueado" (S3-A07): um pedido de ferramenta (a ação ou um
 * assunto dela) ou o texto que sai (preço ou desconto). Sem nada: `null`. Função pura.
 *
 * @param {Map<string, string>} autonomias
 * @param {{ textoDoModelo: string, resposta: string | null, comFerramentas: boolean }} rodada
 */
function bloqueioNaResposta(autonomias, { textoDoModelo, resposta, comFerramentas: pede }) {
  if (pede) {
    const { pedidos, excedentes } = lerPedidosDeFerramenta(textoDoModelo);
    const acoes = acoesBloqueadasNosPedidos({
      autonomias,
      pedidos: [...pedidos, ...excedentes],
      obter: obterFerramenta,
    });

    if (acoes.length > 0) {
      return { acoes, origem: ORIGENS_DO_BLOQUEIO.FERRAMENTA };
    }
  }

  const acoes = assuntosNaResposta(autonomias, resposta);

  return acoes.length > 0 ? { acoes, origem: ORIGENS_DO_BLOQUEIO.RESPOSTA } : null;
}

/**
 * O teto de desconto (S2-A10) pela porta. Porta ausente (dublê antigo): `undefined`, sem a
 * checagem. Erro na leitura: `null` = sem teto, e nenhum desconto sai (só restringe).
 *
 * @param {Portas} portas
 * @param {string} tenantId
 */
async function tetoPelaPorta(portas, tenantId) {
  if (typeof portas.lerTetoDeDesconto !== 'function') {
    return undefined;
  }

  try {
    return await portas.lerTetoDeDesconto(tenantId);
  } catch {
    return null;
  }
}

/**
 * As ferramentas da rodada (C13) pela porta; porta ausente (dublê antigo) ou erro: nenhuma, e o
 * bot segue como antes do C13.
 *
 * @param {Portas} portas
 * @param {string} tenantId
 */
async function ferramentasDaRodada(portas, tenantId) {
  try {
    return typeof portas.ferramentasDisponiveis === 'function'
      ? await portas.ferramentasDisponiveis(tenantId)
      : [];
  } catch {
    return [];
  }
}

/**
 * Erro que vale tentar de novo (rede ou 5xx da IA, banco fora). Falha definitiva da IA
 * (`transitorio: false`) e erro de configuração (`AppError`, 503 sem `IA_*`) não melhoram.
 *
 * @param {unknown} erro
 */
function ehTransitorio(erro) {
  if (erro instanceof AppError) {
    return false;
  }

  const { transitorio } = /** @type {{ transitorio?: unknown }} */ (erro ?? {});

  return typeof transitorio === 'boolean' ? transitorio : true;
}

/**
 * As tags pela porta; porta ausente (dublê antigo) ou com erro: nenhuma. Tag é enriquecimento:
 * a rodada nunca falha por ela.
 *
 * @param {Portas} portas
 * @param {string} tenantId
 */
async function lerTagsComSeguranca(portas, tenantId) {
  try {
    return typeof portas.lerTags === 'function' ? await portas.lerTags(tenantId) : [];
  } catch {
    return [];
  }
}

/**
 * As mensagens mais recentes (até `MEMORIA_LIDA`) para o estado do lead (S2-AJ01); porta com
 * erro: vazio, e o bloco sai só com o que o CRM tem. Nunca derruba a rodada.
 *
 * @param {Portas} portas
 * @param {string} tenantId
 * @param {string} conversaId
 */
async function lerMemoriaDaConversa(portas, tenantId, conversaId) {
  try {
    return await portas.lerHistorico(tenantId, conversaId, LIMITES_DO_ESTADO.MEMORIA_LIDA);
  } catch {
    return [];
  }
}

/**
 * O que o cliente escreveu, sem o texto do PDF que ele mandou: a porta separa pela origem gravada. Sem
 * a separação (simulador), o texto inteiro passa pelas regras.
 *
 * @param {SituacaoDaRodada['mensagem']} mensagem
 */
const textoQueOClienteEscreveu = ({ texto, textoDoCliente }) =>
  textoDoCliente === undefined ? texto : textoDoCliente;

/**
 * Monta o contexto, chama a IA e valida a decisão. Barrada pelo teto ou flag (`semIA`),
 * falha definitiva ou JSON inválido viram transbordo; falha transitória lança.
 *
 * @param {Portas} portas
 * @param {{ tenantId: string, situacao: SituacaoDaRodada, agora: Date,
 *   rodada?: { rodadaId: string, tentativas: number }, observando?: boolean,
 *   citar?: boolean }} pedido
 *   `rodada` e `observando`: para o laço de leitura (S2-B05); `citar`: a resposta citada está
 *   ligada (S2-G09), então a rodada devolve a mensagem do cliente a citar (`citavel`)
 */
async function consultarIA(
  portas,
  { tenantId, situacao, agora, rodada, observando = false, citar = false },
) {
  const { conversa, mensagem } = situacao;
  // As regras por palavra olham o que o cliente escreveu, não o texto do PDF que ele mandou (S3-F04).
  const textoDoCliente = textoQueOClienteEscreveu(mensagem);
  const loop = await portas.conferirLoop({
    tenantId,
    conversaId: conversa.id,
    mensagemId: mensagem.id,
    texto: mensagem.texto,
  });

  if (loop) {
    const nulos = { contextoVersao: null, modelo: null, custoCentavos: null, resposta: null };

    return { ...nulos, decisao: DECISOES_DO_BOT.TRANSBORDAR, motivo: loop };
  }

  // "Bloqueado" (S3-A07, SOM-04): o cliente pede preço ou desconto com o assunto bloqueado. Passa
  // para a equipe antes da IA (custo zero, determinístico); o falso positivo só chama uma pessoa.
  const autonomias = await autonomiasPelaPorta(portas, tenantId);
  const pedidosBloqueados = assuntosPedidosPeloCliente(autonomias, textoDoCliente);

  if (pedidosBloqueados.length > 0) {
    return transbordoPorBloqueio(
      { contextoVersao: null, modelo: null, custoCentavos: null },
      { acoes: pedidosBloqueados, origem: ORIGENS_DO_BLOQUEIO.CLIENTE },
    );
  }

  const contexto = await obterContextoDoNegocio(tenantId);
  // Rotinas (S2-A02) em paralelo com o resto; nunca rejeita (erro = sem rotina).
  const lendoRotinas = rotinasPelaPorta(portas, tenantId, conversa.id);
  // Teto de desconto (S2-A10) em paralelo; nunca rejeita.
  const lendoTeto = tetoPelaPorta(portas, tenantId);
  // Base de conhecimento (S2-C03, C11 v2) em paralelo; nunca rejeita. Sem documento ativo ou
  // pergunta trivial: sem bloco e sem fonte, a rodada idêntica à de antes.
  const lendoConhecimento = conhecimentoDaRodada({
    tenantId,
    texto: textoDoCliente,
    comTrechos: true,
  });
  const [historico, pessoa, catalogo, liberados, tagsDoCrm, ferramentas, memoria, politicas] =
    await Promise.all([
      portas.lerHistorico(tenantId, conversa.id),
      portas.lerPessoa(tenantId, conversa.leadId),
      portas.lerCatalogo(tenantId),
      portas.lerCampos(tenantId),
      // Tags (S1-B09): só com pessoa ligada (no teste, a pessoa do dublê).
      conversa.leadId || portas.teste ? lerTagsComSeguranca(portas, tenantId) : [],
      // Ferramentas (C13): só as liberadas ao tenant; sem nenhuma, nada muda no prompt.
      ferramentasDaRodada(portas, tenantId),
      // Estado do lead (S2-AJ01): o que saiu da janela, só com pessoa ligada.
      conversa.leadId || portas.teste ? lerMemoriaDaConversa(portas, tenantId, conversa.id) : [],
      // Políticas do bot (S2-AJ05): uma linha curta no prompt quando ligadas; falha = sem linha.
      politicasPelaPorta(portas, tenantId),
    ]);
  // Extração (C04) só do que o dono marcou na configuração (G03).
  const campos = camposMarcadosPeloDono(liberados, contexto.campos);
  // Arquivada ou anonimizada: o bot lê e não grava (S1-B11), então nem propõe tag.
  const tags = pessoaAceitaTags(pessoa) ? tagsDoCrm : [];

  // O pedido final (base, regras do C07, entrada do C02/C03 e vendas do C04/C10) passa todo
  // pela blindagem do C11: pessoa mascarada, cliente delimitado e regras de segurança no fim.
  const permitidos = protecao.documentosDaBase(contexto);
  const pessoaMascarada = protecao.mascararPessoa(pessoa);
  // Bloco fixo com o estado do lead (S2-AJ01) e a janela enxuta; sem pessoa, tudo como antes.
  const estado = montarEstadoDoLead({
    pessoa: pessoaMascarada,
    campos,
    historico: memoria,
    janelaPadrao: LIMITES_DA_RODADA.HISTORICO,
  });
  const rotinas = await lendoRotinas;
  // Orçamento da conversa (S2-D04), o ponto único: o vigente vai à precedência e à trava como
  // fonte do nível do catálogo, à auditoria (id, número e total) e, com as ferramentas do
  // orçamento oferecidas, ao prompt. Sem orçamento, nada muda.
  const orcamento = await orcamentoPelaPorta(portas, tenantId, conversa, ferramentas);
  // Precedência entre fontes (S2-AJ08), o ponto único antes da IA: compara em código os fatos da
  // regra do dono, do catálogo, da rotina em andamento e dos trechos achados; o trecho que diverge
  // de fonte superior sai do prompt, e cada tipo com divergência ganha uma linha. Autoridades que
  // divergem sobre valor, prazo ou "incluso" do que o cliente perguntou: transbordo sem chamar a
  // IA. Sem divergência, tudo como antes (mesmo prompt, nada a mais na auditoria).
  const precedencia = precedenciaDaRodada({
    contexto,
    catalogo,
    rotina: rotinas.atual,
    orcamento: orcamento.precedencia,
    conhecimento: await lendoConhecimento,
    textoDoCliente,
  });
  const { conhecimento } = precedencia;

  if (precedencia.transbordar) {
    return {
      contextoVersao: contexto.versao,
      modelo: null,
      custoCentavos: null,
      decisao: DECISOES_DO_BOT.TRANSBORDAR,
      motivo: MOTIVO_DIVERGENCIA_DE_FONTES,
      resposta: null,
      avisarCliente: false,
      fontes: {
        ...montarFontes({ contexto, pessoa, catalogo, historico }),
        ...(conhecimento.fontes ? { conhecimento: conhecimento.fontes } : {}),
        ...(orcamento.fonte ? { orcamento: orcamento.fonte } : {}),
        precedencia: precedencia.auditoria,
      },
    };
  }

  // Laço de leitura (S2-B05): as consultas liberadas em "Faz sozinho" voltam ao modelo na rodada.
  // Agenda do cliente: só com ferramenta que mexe em reserva. Sem elas, nada é lido.
  const [noLaco, agendaDoCliente, arquivosEnviaveis] = await Promise.all([
    leiturasPelaPorta(portas, tenantId, ferramentas, observando),
    agendaPelaPorta(portas, tenantId, conversa, ferramentas),
    arquivosPelaPorta(portas, tenantId, ferramentas),
  ]);
  // Com rotina carregada, só as leituras que ela deixa em "Faz sozinho" (nunca amplia).
  const lacoDaVez = (carregada) => {
    const daRotina = carregada ? autonomiasDaRotina(carregada) : null;
    const daVez = ferramentasDaRotina(ferramentas, carregada).map((ferramenta) => ferramenta.nome);

    return noLaco.filter(
      (nome) => daVez.includes(nome) && (!daRotina || daRotina[nome] === 'autonomo'),
    );
  };
  // O pedido sem ferramentas e rotinas; cada chamada à IA acrescenta as da rotina carregada.
  // Trechos da base de conhecimento (S2-C03) como dado delimitado; sem trecho, nada muda.
  const semFerramentas = comPrecedencia(
    comConhecimento(
      comEstadoDoLead(
        comPedidoDeVendas(
          montarMensagensParaIA({
            contexto,
            humano: haHumanoNoHorario(contexto.horario, agora),
            pessoa: pessoaMascarada,
            catalogo,
            historico: historico.slice(-estado.janela),
            politicas,
          }),
          { campos, pessoa: pessoaMascarada, tags },
        ),
        estado.bloco,
      ),
      conhecimento.bloco,
    ),
    precedencia.linhas,
  );
  // Rotina carregada (S2-A02): só as ferramentas dela (interseção) e o detalhe dela no prompt.
  const mensagensCom = (carregada) => {
    const daVez = ferramentasDaRotina(ferramentas, carregada);
    const nomes = daVez.map((ferramenta) => ferramenta.nome);
    const comAgenda = comBlocosDoOrcamento(
      comArquivosEnviaveis(
        comAgendaDoCliente(
          comFerramentas(semFerramentas, daVez, { noLaco: lacoDaVez(carregada) }),
          precisaDaAgendaDoCliente(nomes) ? agendaDoCliente : null,
        ),
        precisaDosArquivosEnviaveis(nomes) ? arquivosEnviaveis : null,
      ),
      blocosDoOrcamento(orcamento, nomes),
    );

    return protecao.blindarMensagens(
      comRotinas(comAgenda, { rotinas: rotinas.rotinas, carregada, ferramentas: nomes }),
      { permitidos },
    );
  };

  const base = { contextoVersao: contexto.versao, modelo: null, custoCentavos: null };

  // Lista curta das rotinas em toda rodada; o detalhe só da carregada (uma segunda chamada quando
  // o modelo entra numa rotina nova). Sem rotina ativa: uma chamada, como antes.
  const pedirAIA = (mensagens) =>
    gerarRespostaIA({
      tenantId,
      conversaId: portas.teste ? null : conversa.id,
      mensagens,
      maxTokens: LIMITES_DA_RODADA.MAX_TOKENS,
    });
  const { resposta: primeira, rotina: consulta } = await consultarComRotinas({
    preparo: rotinas,
    pedir: (carregada) => pedirAIA(mensagensCom(carregada)),
  });
  const oferecidas = ferramentasDaRotina(ferramentas, consulta.carregada);
  // Laço de leitura (S2-B05, extensão do C13): no máximo uma ida e volta a mais, só quando o
  // modelo pediu uma leitura do laço; o resultado volta como dado delimitado.
  /** @type {any[]} */
  const leituras = [];
  const lido = await lacoDaRodada({
    resposta: primeira,
    elegiveis: lacoDaVez(consulta.carregada),
    mensagens: mensagensCom(consulta.carregada),
    executar: async (pedido) => {
      const leitura = await portas.executarLeitura({
        tenantId,
        conversa: { id: conversa.id, modoIa: conversa.modoIa, pessoaId: conversa.leadId ?? null },
        rodadaId: portas.teste ? null : (rodada?.rodadaId ?? null),
        tentativa: rodada?.tentativas ?? 1,
        pedido,
      });

      // O resultado também é fonte da trava comercial (S2-AJ09).
      leituras.push(leitura);

      return leitura;
    },
    pedir: pedirAIA,
  });
  // O teto que vale para o texto (S3-A07): só com "Dar desconto" em "Faz sozinho" (ou sem escolha).
  const tetoDoTexto = tetoParaOTexto(await lendoTeto, autonomias);
  // Trava de afirmações comerciais (S2-AJ09): valor, prazo, data de entrega, "incluso" ou conta
  // sem fonte no texto que sairia regenera UMA vez; se repetir, transborda. Sem violação, nada
  // muda (nenhuma chamada a mais); no modo observação, só registra.
  const travada = await travarAfirmacoes({
    resposta: lido.resposta,
    mensagens: mensagensCom(consulta.carregada),
    pedir: pedirAIA,
    observando,
    rodada: {
      contexto,
      catalogo,
      historico,
      campos,
      pessoa,
      tags,
      tetoDeDesconto: tetoDoTexto,
      primeiraResposta: ehPrimeiraResposta(situacao, historico),
      documentos: conhecimento.bloco ? [conhecimento.bloco] : [],
      agendaDoCliente,
      orcamento: orcamento.trava,
      leituras,
      textoDaPrimeira: primeira?.texto,
    },
  });
  const { resposta } = travada;

  if (resposta.semIA) {
    return { ...base, decisao: DECISOES_DO_BOT.TRANSBORDAR, motivo: MOTIVOS_DA_RODADA.SEM_IA };
  }

  // `fontes`: auditoria (S1-D09), ids e títulos do que o modelo recebeu, nunca o prompt. O laço
  // de leitura (S2-B05) entra com as leituras, os códigos e as chamadas a mais.
  const fontes = {
    ...montarFontes({ contexto, pessoa, catalogo, historico }),
    ...(lido.laco ? { lacoDeLeitura: lido.laco } : {}),
    // Base de conhecimento (S2-C03): quais trechos (ids e pontuação), nunca o texto.
    ...(conhecimento.fontes ? { conhecimento: conhecimento.fontes } : {}),
    // Precedência entre fontes (S2-AJ08): só com divergência (fontes, vencedora, motivo, tipo).
    ...(precedencia.auditoria ? { precedencia: precedencia.auditoria } : {}),
    // Trava comercial (S2-AJ09): o que violou (forma canônica) e como terminou.
    ...(travada.auditoria ? { travaComercial: travada.auditoria } : {}),
    // Orçamento da conversa (S2-D04): id, número e total; nunca texto.
    ...(orcamento.fonte ? { orcamento: orcamento.fonte } : {}),
  };
  const comUso = {
    ...base,
    modelo: resposta.modelo,
    custoCentavos: resposta.custoCentavos,
    fontes,
    // Os pedidos de ferramenta (C13) só contam se o modelo recebeu ferramentas; com rotina
    // carregada, só as dela, com a autonomia limitada pela rotina (S2-A02).
    ...(oferecidas.length > 0
      ? {
          pedidoDeFerramentas: {
            oferecidas: oferecidas.map((ferramenta) => ferramenta.nome),
            texto: resposta.texto,
            ...(consulta.carregada ? { daRotina: autonomiasDaRotina(consulta.carregada) } : {}),
            ...(lido.jaLidas.length > 0 ? { jaLidas: lido.jaLidas } : {}),
          },
        }
      : {}),
  };
  const validada = interpretarDecisao(resposta.texto);

  if (!validada) {
    return {
      ...comUso,
      decisao: DECISOES_DO_BOT.TRANSBORDAR,
      motivo: MOTIVOS_DA_RODADA.RESPOSTA_INVALIDA,
      resposta: null,
      rotina: rotinaNaRodada(consulta, DECISOES_DO_BOT.TRANSBORDAR),
    };
  }

  // "Bloqueado" (S3-A07): o pedido de ferramenta ou o texto que sairia toca uma ação bloqueada.
  // Vale antes de tudo: o texto não sai, nada executa (o executor recusa e audita) e a conversa
  // passa para a equipe. Sem nada bloqueado, a rodada segue igual.
  const bloqueio = bloqueioNaResposta(autonomias, {
    textoDoModelo: resposta.texto,
    resposta: validada.resposta,
    comFerramentas: oferecidas.length > 0,
  });

  if (bloqueio) {
    return {
      ...transbordoPorBloqueio(comUso, bloqueio),
      rotina: rotinaNaRodada(consulta, DECISOES_DO_BOT.TRANSBORDAR),
    };
  }

  // Status do pedido (S3-D05): pedido e não respondido pelo texto do dono, o bot não improvisa.
  // O cliente recebe o aviso fixo de que a equipe vai verificar e a conversa passa para ela.
  if (
    !observando &&
    statusSemResposta({
      leituras,
      textoDoModelo: resposta.texto,
      oferecidas: oferecidas.map((ferramenta) => ferramenta.nome),
    })
  ) {
    return {
      ...comUso,
      ...aplicarRegrasDeSaida(
        {
          decisao: DECISOES_DO_BOT.TRANSBORDAR,
          resposta: null,
          motivoDoModelo: SINAIS_DO_MODELO.SEM_INFORMACAO,
        },
        { contexto, catalogo, primeiraResposta: ehPrimeiraResposta(situacao, historico) },
      ),
      rotina: rotinaNaRodada(consulta, DECISOES_DO_BOT.TRANSBORDAR),
    };
  }

  const intencao = lerIntencao(resposta.texto);
  // Preço (C10) confere o texto do modelo, antes do aviso de assistente virtual (C07); preço
  // fora do catálogo transborda sem mensagem ao cliente e dispensa as regras de saída.
  const conferida = conferirVendas(validada, {
    texto: resposta.texto,
    contexto,
    catalogo,
    historico,
    campos,
    pessoa,
    tags,
    tetoDeDesconto: tetoDoTexto,
  });
  const primeiraResposta = ehPrimeiraResposta(situacao, historico);
  const pelasRegras = () =>
    aplicarRegrasDeSaida(validada, { contexto, catalogo, primeiraResposta });
  // Desconto acima do teto (S2-A10) que também é promessa proibida (SEG-04): vale o transbordo
  // da regra (com o aviso fixo); senão, o silencioso do preço. Nos dois, o texto não sai.
  const pelaPromessa = conferida.soDescontoAcimaDoTeto ? pelasRegras() : null;
  // A trava comercial (S2-AJ09) que transbordou vale por último: o texto não sai.
  const comRegras = comTravaComercial(
    travada,
    conferida.motivo === MOTIVO_PRECO_FORA_DO_CATALOGO
      ? pelaPromessa?.decisao === DECISOES_DO_BOT.TRANSBORDAR
        ? pelaPromessa
        : {
            decisao: conferida.decisao,
            resposta: null,
            motivo: conferida.motivo,
            avisarCliente: false,
          }
      : pelasRegras(),
  );

  // Saída da rotina (AJ07): terminar "passando para a equipe" vira transbordo; o progresso da
  // rodada (passo avançado ou dado novo extraído) conta para o limite sem progresso.
  const rotina = rotinaNaRodada(consulta, comRegras.decisao, { vendas: conferida.vendas });
  const comSaida = aplicarSaidaDaRotina(comRegras, consulta, rotina);

  // Botões ou lista da rotina (S2-A12): o modelo só escolhe qual (`"interativa": "I1"`); o texto
  // e as opções são do dono e saem no lugar da resposta (nada a mascarar: não vêm do modelo).
  const interativa = interativaDaRodada({
    textoDoModelo: resposta.texto,
    carregada: consulta.carregada,
    situacaoDaRotina: rotina?.situacao,
    transbordou: comSaida.decisao === DECISOES_DO_BOT.TRANSBORDAR,
    primeiraResposta,
  });

  // Mascaramento (C11) por último: vale para o texto final (aviso do C07 incluído).
  const mascarada = interativa
    ? interativa.corpo
    : protecao.mascararResposta(comSaida.resposta, permitidos);

  const vendas = {
    ...conferida.vendas,
    dados: protecao.semValoresMascarados(conferida.vendas.dados),
  };

  // A rotina da rodada também vai para as fontes da auditoria (S1-D09): id, título, versão e
  // situação, e a seleção do S2-A03 (oferecidas, indicadas, descartadas, escolhida e o porquê).
  const fontesComRotina = fontesDaRotina(comUso.fontes, consulta, rotina);
  // A mensagem com opções fica na rodada: o rascunho do modo sombra a manda como foi decidida,
  // mesmo que a rotina seja editada antes de o humano aprovar.
  const fontesFinais = interativa ? { ...fontesComRotina, interativa } : fontesComRotina;

  return {
    ...comUso,
    ...comSaida,
    fontes: fontesFinais,
    resposta: mascarada,
    interativa,
    vendas,
    intencao,
    // Pergunta sem resposta (S2-C06): o modelo disse que a base não cobre (`"sem_conteudo": true`).
    semConteudo: lerSemConteudo(resposta.texto),
    rotina,
    // Resposta citada (S2-G09): a pergunta mais recente da rajada, se o cliente mandou várias.
    citavel: citar ? citavelDoHistorico(historico) : null,
  };
}

/**
 * A mensagem do cliente que a resposta cita (S2-G09), ou `null`. O texto só serve ao simulador.
 *
 * @param {MensagemDoHistorico[]} historico
 */
function citavelDoHistorico(historico) {
  const mensagem = mensagemParaCitar(/** @type {any[]} */ (historico));

  return mensagem ? { mensagemId: mensagem.id ?? null, texto: mensagem.texto } : null;
}

/**
 * Os pedidos de ferramenta da rodada já gravada (C13). Sem pedido (o modelo não recebeu
 * ferramentas) ou sem a porta: nada. No modo sombra viram sugestões; nunca lança.
 *
 * @param {Portas} portas
 * @param {{ tenantId: string, conversa: any, rodadaId: string,
 *   pedido: { oferecidas: string[], texto: string, daRotina?: Record<string, string>,
 *     jaLidas?: string[] } | undefined, observacao?: boolean }} rodada  `observacao`: modo
 *   observação (S2-A08); `jaLidas`: leituras que já rodaram no laço (S2-B05)
 */
async function processarFerramentasDaRodada(
  portas,
  { tenantId, conversa, rodadaId, pedido, observacao = false },
) {
  if (!pedido || typeof portas.processarFerramentas !== 'function') {
    return [];
  }

  try {
    return await portas.processarFerramentas({
      tenantId,
      conversa: { id: conversa.id, modoIa: conversa.modoIa, pessoaId: conversa.leadId ?? null },
      rodadaId: portas.teste ? null : rodadaId,
      texto: pedido.texto,
      oferecidas: pedido.oferecidas,
      ...(pedido.daRotina ? { daRotina: pedido.daRotina } : {}),
      ...(pedido.jaLidas ? { jaLidas: pedido.jaLidas } : {}),
      // Modo observação (S2-A08): os pedidos viram `observada`; nada executa.
      ...(observacao ? { observacao: true } : {}),
    });
  } catch (erro) {
    console.warn(
      `${PREFIXO_DO_LOG} ferramentas da rodada não processadas: rodada ${rodadaId} (tenant ${tenantId}): ${codigoDoErro(erro)}`,
    );

    return [];
  }
}

/**
 * @param {string} motivo
 * @param {Record<string, string>} ids
 * @returns {ResultadoDaRodada}
 */
function ignorar(motivo, ids) {
  const partes = Object.entries(ids)
    .map(([chave, valor]) => `${chave} ${valor}`)
    .join(', ');

  console.info(`${PREFIXO_DO_LOG} bot não respondeu (${motivo}): ${partes}`);

  return { resultado: 'ignorada', motivo };
}

/**
 * Entrega a decisão já gravada no autopilot: envia pelo envio normal (que confere a janela
 * de novo e põe na fila). Recusa do envio marca a rodada `falhou`; nunca relança, para o job
 * não repetir o envio.
 *
 * @param {Portas} portas
 * @param {{ tenantId: string, conversaId: string, rodadaId: string, texto: string,
 *   interativa?: import('#modules/nucleo/atendimento/rotinas/interativas.js').Interativa,
 *   respondendoA?: string | null, citando?: string | null }} pedido
 * @returns {Promise<{ resultado: 'concluida' | 'falhou' | 'enviando',
 *   respostaMensagemId: string | null, motivo?: string }>}
 */
async function enviarResposta(
  portas,
  { tenantId, conversaId, rodadaId, texto, interativa, respondendoA = null, citando = null },
) {
  try {
    const { mensagemId } = await portas.enviar({
      tenantId,
      conversaId,
      texto,
      interativa,
      // Resposta citada (S2-G09): o id da Meta (real) ou o texto (simulador).
      ...(respondendoA ? { respondendoA } : {}),
      ...(citando ? { citando } : {}),
    });

    if (mensagemId) {
      await portas.concluirEnvio(tenantId, { rodadaId, respostaMensagemId: mensagemId });
    }

    return { resultado: 'concluida', respostaMensagemId: mensagemId };
  } catch (erro) {
    const details = erro instanceof AppError ? /** @type {any} */ (erro.details) : null;
    const motivo = typeof details?.codigo === 'string' ? details.codigo : codigoDoErro(erro);

    console.warn(
      `${PREFIXO_DO_LOG} resposta do bot não enviada: rodada ${rodadaId} (tenant ${tenantId}): ${motivo}`,
    );

    try {
      await portas.falharEnvio(tenantId, { rodadaId, motivo });

      return { resultado: 'falhou', respostaMensagemId: null, motivo };
    } catch {
      // A rodada fica `enviando`: nunca reenvia.
      return { resultado: 'enviando', respostaMensagemId: null, motivo };
    }
  }
}

/**
 * Pergunta sem resposta (S2-C06): a rodada gravada que a base não cobriu entra na lista do dono.
 * Porta ausente (simulador e dublês) ou erro: nada, a rodada segue.
 *
 * @param {Portas} portas
 * @param {{ tenantId: string, rodadaId: string, texto: string | null, decidida: any }} pedido
 */
async function registrarLacunaDaRodada(portas, { tenantId, rodadaId, texto, decidida }) {
  if (portas.teste || typeof portas.registrarLacuna !== 'function') {
    return;
  }

  await portas.registrarLacuna(tenantId, {
    rodadaId,
    texto,
    decisao: decidida.decisao,
    motivo: decidida.motivo,
    fontes: decidida.fontes,
    semConteudo: decidida.semConteudo === true,
  });
}

/**
 * Modo observação (S2-A08, SOM-09): grava a rodada com o que o bot faria (decisão, motivo e
 * resposta, `entrega: observacao`), a rotina usada e os pedidos de ferramenta como `observada`.
 * Não envia, não transborda, não guarda rascunho, não grava dados no CRM nem a intenção.
 *
 * @param {Portas} portas
 * @param {{ tenantId: string, conversa: any, rodada: { rodadaId: string, tentativas: number },
 *   decidida: any, ids: Record<string, string>, texto: string | null }} pedido
 * @returns {Promise<ResultadoDaRodada>}
 */
async function registrarObservacao(portas, { tenantId, conversa, rodada, decidida, ids, texto }) {
  const gravou = await portas.registrarDecisao(tenantId, {
    ...rodada,
    estado: ESTADOS_DA_RODADA.CONCLUIDA,
    modoIa: conversa.modoIa,
    decisao: decidida.decisao,
    motivo: decidida.motivo,
    entrega: ENTREGAS_DA_RODADA.OBSERVACAO,
    resposta: decidida.resposta ?? null,
    contextoVersao: decidida.contextoVersao,
    modelo: decidida.modelo,
    custoCentavos: decidida.custoCentavos,
    fontes: decidida.fontes,
  });

  if (gravou !== true) {
    return ignorar(gravou || MOTIVOS_PARA_IGNORAR.RODADA_JA_FEITA, ids);
  }

  await registrarLacunaDaRodada(portas, { tenantId, rodadaId: rodada.rodadaId, texto, decidida });

  if (decidida.rotina && typeof portas.registrarRotina === 'function') {
    await portas.registrarRotina({
      tenantId,
      conversaId: conversa.id,
      rodadaId: rodada.rodadaId,
      rotina: decidida.rotina,
      custoCentavos: decidida.custoCentavos,
    });
  }

  await processarFerramentasDaRodada(portas, {
    tenantId,
    conversa,
    rodadaId: rodada.rodadaId,
    pedido: decidida.pedidoDeFerramentas,
    observacao: true,
  });

  console.info(
    `${PREFIXO_DO_LOG} modo observação: rodada ${rodada.rodadaId} registrada sem efeito (tenant ${tenantId})`,
  );

  return {
    resultado: 'concluida',
    motivo: decidida.motivo,
    rodadaId: rodada.rodadaId,
    decisao: decidida.decisao,
    entrega: ENTREGAS_DA_RODADA.OBSERVACAO,
  };
}

/**
 * Responde uma mensagem recebida: uma rodada, registrada e auditável.
 *
 * - Real (o job da fila `atendimento-bot`): `pedido = { tenantId, mensagemId }`, com
 *   `adiamento` quando o job foi adiado à espera da transcrição (R-27).
 * - Modo teste (simulador): `opcoes.teste` com a conversa simulada; `mensagemId` não é usado.
 *   Devolve a decisão, o texto e o que teria sido enviado; não chama o envio nem o CRM e não
 *   grava rodada.
 *
 * @param {{ tenantId: string, mensagemId?: string, adiamento?: number }} pedido
 * @param {{ tentativaFinal?: boolean, agora?: Date, teste?: SimulacaoDoBot }} [opcoes]
 * @returns {Promise<ResultadoDaRodada>}
 */
export async function responderMensagem(pedido, opcoes = {}) {
  const { tentativaFinal = false, agora = new Date(), teste } = opcoes;
  const { tenantId } = pedido ?? {};

  if (!uuidSchema.safeParse(tenantId).success) {
    throw erroDeValidacao('tenantId', 'Tenant inválido.');
  }

  if (!teste && !uuidSchema.safeParse(pedido.mensagemId).success) {
    throw erroDeValidacao('mensagemId', 'Mensagem inválida.');
  }

  const { portas, capturado } = teste
    ? portasDeTeste(teste, agora)
    : { portas: portasReais(), capturado: null };
  const mensagemId = teste ? CONVERSA_DE_TESTE : /** @type {string} */ (pedido.mensagemId);
  const ids = { tenant: tenantId, mensagem: mensagemId };

  const situacao = await portas.lerSituacao(tenantId, mensagemId);

  if (!situacao) {
    return ignorar(MOTIVOS_PARA_IGNORAR.MENSAGEM_AUSENTE, ids);
  }

  await portas.obsoletarRascunhos(tenantId, situacao);

  // Quem responde (S2-AJ04): a ordem de precedência única decide se o bot cala, e por quê.
  const quem = await quemRespondeARodada(portas, { tenantId, situacao, agora });
  const motivo = motivoDaRodadaIgnorada(situacao, quem);
  const esperaAudio = motivo === MOTIVOS_PARA_IGNORAR.AGUARDANDO_TRANSCRICAO;

  if (motivo && !esperaAudio) {
    return ignorar(motivo, ids);
  }

  const { conversa } = situacao;
  // Modo observação (S2-A08, SOM-09): o bot pensa a resposta e registra o que faria, mas nada
  // sai e nada é feito. Vale com o bot desligado (é o jeito de avaliar antes de ligar).
  const observando = quem.observa;

  if (
    esperaAudio &&
    (await adiarPelaTranscricao(portas, { tenantId, mensagemId, adiamento: pedido.adiamento }))
  ) {
    return ignorar(MOTIVOS_PARA_IGNORAR.AGUARDANDO_TRANSCRICAO, ids);
  }

  const posse = await portas.tomarRodada(tenantId, { conversaId: conversa.id, mensagemId });

  if (!posse) {
    return ignorar(MOTIVOS_PARA_IGNORAR.RODADA_JA_FEITA, ids);
  }

  const rodada = { rodadaId: posse.id, tentativas: posse.tentativas };
  // Comportamento do bot (S2-G09), lido uma vez; nunca lança (erro = tudo desligado).
  const comportamento =
    typeof portas.lerComportamento === 'function'
      ? await portas.lerComportamento(tenantId)
      : PADRAO_DO_COMPORTAMENTO;
  const textoDoCliente = textoQueOClienteEscreveu(situacao.mensagem);
  let decidida;

  try {
    // Ordem: palavra de risco, pedido de humano e assunto do dono (S1-D04); depois a irritação do
    // cliente (S2-G09, ENT-09, só com o dono ligando); só então a IA.
    decidida =
      (await portas.transbordoAntesDaIA(tenantId, textoDoCliente)) ??
      transbordoPorIrritacao({
        ligado: comportamento.irritacaoVaiParaHumano,
        texto: textoDoCliente,
      }) ??
      (await consultarIA(portas, {
        tenantId,
        situacao,
        agora,
        rodada,
        observando,
        citar: comportamento.responderCitando,
      }));
  } catch (erro) {
    if (ehTransitorio(erro) && !tentativaFinal) {
      await portas.liberarRodada(tenantId, rodada);

      throw erro;
    }

    console.warn(
      `${PREFIXO_DO_LOG} bot sem resposta da IA: rodada ${rodada.rodadaId} (tenant ${tenantId}): ${codigoDoErro(erro)}`,
    );

    decidida = {
      decisao: DECISOES_DO_BOT.TRANSBORDAR,
      motivo: MOTIVOS_DA_RODADA.IA_FALHOU,
      resposta: null,
      contextoVersao: null,
      modelo: null,
      custoCentavos: null,
    };
  }

  // Boas-vindas, fora do horário e retorno do transbordo (S1-C09, S1-D06). Na observação, só o
  // texto que sairia (`teste`): nada é reservado.
  decidida = await portas.textosAutomaticos({
    tenantId,
    situacao,
    rodadaId: rodada.rodadaId,
    decidida,
    agora,
    ...(observando ? { teste: true } : {}),
  });

  if (observando) {
    return registrarObservacao(portas, {
      tenantId,
      conversa,
      rodada,
      decidida,
      ids,
      texto: textoDoCliente,
    });
  }

  const resposta = decidida.resposta ?? null;
  const transbordar = decidida.decisao === DECISOES_DO_BOT.TRANSBORDAR;
  const sombra = conversa.modoIa === MODOS_DA_IA.SHADOW;
  // Transbordo com aviso fixo ao cliente (S1-C07): só no autopilot sai antes do humano.
  const avisaAoTransbordar = transbordar && !sombra && decidida.avisarCliente === true;
  const entrega = transbordar
    ? avisaAoTransbordar
      ? ENTREGAS_DA_RODADA.ENVIO
      : ENTREGAS_DA_RODADA.NENHUMA
    : sombra
      ? ENTREGAS_DA_RODADA.RASCUNHO
      : ENTREGAS_DA_RODADA.ENVIO;
  const vaiEnviar = entrega === ENTREGAS_DA_RODADA.ENVIO;
  // Botões ou lista só valem se a resposta ainda é o texto do dono (um texto automático a trocou).
  const interativa = decidida.interativa?.corpo === resposta ? decidida.interativa : undefined;
  // Resposta citada e dividida (S2-G09): só na resposta que sai agora como texto (autopilot, sem
  // transbordo). O plano vai à auditoria antes do envio.
  const plano =
    vaiEnviar && !transbordar && resposta && !interativa
      ? await planejarEntrega(portas, {
          tenantId,
          conversaId: conversa.id,
          resposta,
          comportamento,
          citavel: decidida.citavel ?? null,
        })
      : null;
  const fontes = plano?.fontes ? { ...(decidida.fontes ?? {}), ...plano.fontes } : decidida.fontes;

  const gravou = await portas.registrarDecisao(tenantId, {
    ...rodada,
    estado: vaiEnviar ? ESTADOS_DA_RODADA.ENVIANDO : ESTADOS_DA_RODADA.CONCLUIDA,
    modoIa: conversa.modoIa,
    decisao: decidida.decisao,
    motivo: decidida.motivo,
    entrega,
    resposta,
    contextoVersao: decidida.contextoVersao,
    modelo: decidida.modelo,
    custoCentavos: decidida.custoCentavos,
    fontes,
  });

  // Outra execução retomou a rodada (posse vencida): ela decide e entrega. Ou a conversa saiu
  // do bot enquanto a IA pensava (humano, transbordo, pausa, modo, resolvida): nada sai.
  if (gravou !== true) {
    return ignorar(gravou || MOTIVOS_PARA_IGNORAR.RODADA_JA_FEITA, ids);
  }

  if (!portas.teste) {
    await registrarIntencao(tenantId, { conversaId: conversa.id, intencao: decidida.intencao });
  }

  await registrarLacunaDaRodada(portas, {
    tenantId,
    rodadaId: rodada.rodadaId,
    texto: textoDoCliente,
    decidida,
  });

  // Qual rotina a rodada usou e como saiu (S2-A02, AJ07), com o custo da rodada (C6).
  if (decidida.rotina && typeof portas.registrarRotina === 'function') {
    await portas.registrarRotina({
      tenantId,
      conversaId: conversa.id,
      rodadaId: rodada.rodadaId,
      rotina: decidida.rotina,
      custoCentavos: decidida.custoCentavos,
    });
  }

  const vendas = await aplicarVendas({
    teste: portas.teste,
    tenantId,
    conversaId: conversa.id,
    leadId: conversa.leadId,
    rodadaId: rodada.rodadaId,
    vendas: decidida.vendas,
    agora,
  });
  const ferramentas = await processarFerramentasDaRodada(portas, {
    tenantId,
    conversa,
    rodadaId: rodada.rodadaId,
    pedido: decidida.pedidoDeFerramentas,
  });
  const aindaEstaAiSimulado =
    portas.teste && !transbordar
      ? aindaEstaAiNoTeste(comportamento, decidida.rotina, textoDoAindaEstaAi(comportamento))
      : null;
  const base = {
    rodadaId: rodada.rodadaId,
    decisao: decidida.decisao,
    entrega,
    // Modo teste: `fontes` da rodada (não gravada) vira o "por que respondeu" do simulador (AJ06).
    ...(portas.teste ? { resposta, vendas, fontes: fontes ?? null } : {}),
    // S2-G09 no simulador: os sinais da irritação e o "ainda está aí?" que sairia depois.
    ...(portas.teste && decidida.fontes?.irritacao ? { irritacao: decidida.fontes.irritacao } : {}),
    ...(aindaEstaAiSimulado ? { aindaEstaAi: aindaEstaAiSimulado } : {}),
    ...(portas.teste && ferramentas.length > 0 ? { ferramentas } : {}),
    ...(portas.teste && decidida.rotina
      ? { rotina: { titulo: decidida.rotina.titulo, situacao: decidida.rotina.situacao } }
      : {}),
  };
  const comTeste = (resultado) =>
    portas.teste ? { ...resultado, envioSimulado: capturado?.envio ?? null } : resultado;

  if (transbordar) {
    const { motivo: motivoDaRodada } = decidida;
    const { janelaExpiraEm, modoIa } = conversa;

    await portas.avisarSemIA({
      tenantId,
      conversaId: conversa.id,
      ...rodada,
      motivo: motivoDaRodada,
      modoIa,
      janelaExpiraEm,
      agora,
      complemento: decidida.complemento,
    });

    await portas.transbordar({
      tenantId,
      conversaId: conversa.id,
      rodadaId: rodada.rodadaId,
      motivo: decidida.motivo,
      termo: decidida.termo ?? null,
    });

    if (!vaiEnviar) {
      return comTeste({ resultado: 'concluida', motivo: decidida.motivo, ...base });
    }
  } else if (!vaiEnviar) {
    await portas.guardarRascunho({ tenantId, conversaId: conversa.id, rodadaId: rodada.rodadaId });

    return comTeste({ resultado: 'concluida', motivo: decidida.motivo, ...base });
  }

  const envio = await enviarResposta(portas, {
    tenantId,
    conversaId: conversa.id,
    rodadaId: rodada.rodadaId,
    texto: /** @type {string} */ (plano ? plano.partes[0] : resposta),
    interativa,
    respondendoA: plano?.respondendoA ?? null,
    citando: plano?.citandoNoTeste ?? null,
  });

  // Resposta dividida (S2-G09): as partes seguintes, com o intervalo natural, depois da primeira.
  if (envio.resultado === 'concluida' && plano && plano.partes.length > 1) {
    await enviarPartesSeguintes(portas, {
      tenantId,
      conversaId: conversa.id,
      rodadaId: rodada.rodadaId,
      partes: plano.partes,
    });
  }

  return comTeste({ motivo: decidida.motivo, ...base, ...envio });
}
