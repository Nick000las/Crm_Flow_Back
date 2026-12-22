/**
 * @file Executor das ferramentas do bot (S2-A01, C13): decide o que acontece com cada pedido do
 * modelo. Valida a entrada, confere módulo, flag, liberação do tenant e a ação do BOT (C2),
 * calcula a autonomia (no modo sombra vira sugestão), executa sob o BOT do tenant com timeout e
 * grava cada passo na auditoria append-only, com o evento do C1 quando executa.
 * @layer service
 */
import { clearTimeout, setTimeout } from 'node:timers';

import { obterApiPublica } from '#core/registry/modules.js';
import { featureAtiva } from '#core/tenant/feature-flags.js';
import { moduloAtivo } from '#core/tenant/module-access.js';
import { buscarUsuarioBot } from '#core/tenant/usuario-bot.js';
import { DEPENDENCIAS_DO_CRM, MODOS_DA_IA } from '#modules/nucleo/atendimento/constants.js';
import { eventoFerramentaExecutada } from '#modules/nucleo/atendimento/eventos/payloads.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';

import {
  lerAutonomiasDoTenant,
  registrarChamada,
  registrarPasso,
} from '../adapters/ferramentas.repository.js';
import { assuntosDoPedido, limiteDosAssuntos } from '../assuntos.js';
import { haFerramentas, listarFerramentas, obterFerramenta } from '../catalogo.js';
import {
  AUTONOMIAS,
  CODIGOS_DA_FERRAMENTA,
  LIMITES_DAS_FERRAMENTAS,
  PASSOS_DA_CHAMADA,
  PREFIXO_DO_LOG,
} from '../constants.js';
import { menorAutonomia } from '../definicao.js';
import { codigoDoErroDeFerramenta, ErroDeFerramenta } from '../erros.js';
import { lerPedidosDeFerramenta } from '../pedidos.js';
import { bytesDoJson, nomeParaAuditoria, sanearParaAuditoria } from '../saneamento.js';
import { conferirRetencaoDoPedido } from './retencao.service.js';
import { conferirValoresDoPedido } from './valores.service.js';

/**
 * Regras (C13):
 *
 * - Ordem das checagens: ferramenta existe → tamanho e schema da entrada (`strict`) → módulo
 *   contratado → flag → liberada pelo tenant (sem linha = `desligado`) → BOT do tenant existe →
 *   ação do C2 → valores em dinheiro (S2-A10: moeda, centavos, desconto até o teto do tenant).
 *   A primeira que falha recusa com o código dela; nada executa. Os valores são conferidos de
 *   novo logo antes de executar (o teto pode ter baixado entre a sugestão e a aprovação).
 * - Roteiro de retenção (S3-F05): o primeiro `cancelar_agendamento` de uma reserva na conversa é
 *   recusado com `retencao_oferecida`, antes de virar sugestão; o seguinte passa.
 * - Modo observação (S2-A08, SOM-09): as mesmas checagens, e a chamada é gravada como
 *   `observada` com a autonomia que valeria. Nada executa nem pode ser aprovado.
 * - "Bloqueado" (S3-A07, SOM-04): a ferramenta (ou um assunto que o pedido toca, ex.: o desconto
 *   do orçamento) em `bloqueado` é recusada com `acao_bloqueada` e a chamada fica com a autonomia
 *   `bloqueado`; o transbordo da conversa é decidido pelo orquestrador, antes de a resposta sair.
 *   Assunto em `desligado` recusa com `ferramenta_nao_liberada`; em `sombra`, o pedido pede
 *   aprovação. O assunto só restringe.
 * - Autonomia efetiva = a do tenant, limitada pelo teto da ferramenta (`reversivel: false` =
 *   `sombra`) e pelo modo da conversa: fora do `autopilot`, tudo é `sombra`. No piloto (modo
 *   sombra, sem autopilot) nenhuma ferramenta executa sem uma pessoa aprovar.
 * - `sombra`: grava a chamada como `sugerida` e para. Só `aprovarChamada` executa.
 * - `autonomo`: executa na hora, como o BOT do tenant (o tenant vem da rodada, nunca do modelo),
 *   com timeout; a saída passa pelo schema da ferramenta e pelo limite de bytes.
 * - Idempotência: a chave é `rodada:<rodadaId>:<ordem>`; a mesma rodada não gera duas chamadas
 *   nem executa duas vezes. A ferramenta recebe o id da chamada como `chaveIdempotencia`.
 * - Nada lança para o orquestrador: cada pedido devolve a situação. Log só com ids e códigos.
 * - Modo teste (simulador): faz as checagens e devolve o que faria; não grava nem executa.
 *
 * @typedef {ReturnType<typeof obterFerramenta> & {}} Ferramenta
 * @typedef {{ tenantId: string, usuarioId: string, papel: 'BOT', origem: 'bot' }} AtorDoBot
 * @typedef {{ id: string, modoIa: string | null, pessoaId: string | null }} ConversaDaChamada
 * @typedef {{
 *   nome: string, situacao: string, codigo?: string | null, chamadaId?: string | null,
 * }} ResultadoDoPedido
 */

/** Situação do simulador: executaria sozinha (nada roda no teste). */
export const SITUACAO_EXECUTARIA = 'executaria';

const C = CODIGOS_DA_FERRAMENTA;

/** A API do CRM, se o módulo está registrado (C3). */
function apiDoCrm() {
  try {
    return obterApiPublica(DEPENDENCIAS_DO_CRM.MODULO);
  } catch {
    return null;
  }
}

/**
 * O BOT do tenant (C2), ou `null`.
 *
 * @param {string} tenantId
 * @returns {Promise<AtorDoBot | null>}
 */
async function atorDoBot(tenantId) {
  const usuarioId = await buscarUsuarioBot(tenantId);

  return usuarioId
    ? { tenantId, usuarioId, papel: /** @type {'BOT'} */ (ROLES.BOT), origem: 'bot' }
    : null;
}

/**
 * Valida a entrada pelo schema da ferramenta. Recusa sem ecoar valores: só os caminhos.
 *
 * @param {Ferramenta} ferramenta
 * @param {unknown} entrada
 */
export function validarEntrada(ferramenta, entrada) {
  if (bytesDoJson(entrada) > LIMITES_DAS_FERRAMENTAS.ENTRADA_BYTES) {
    throw new ErroDeFerramenta(C.ENTRADA_GRANDE_DEMAIS);
  }

  const lida = ferramenta.entrada.safeParse(entrada);

  if (!lida.success) {
    const campos = [...new Set(lida.error.issues.map((issue) => issue.path.join('.') || '(raiz)'))];

    throw new ErroDeFerramenta(C.ENTRADA_INVALIDA, { campos });
  }

  return /** @type {Record<string, unknown>} */ (lida.data);
}

/**
 * Autonomia que vale: a do tenant limitada pelo teto da ferramenta e pelo modo da conversa.
 * Função pura.
 *
 * @param {{ doTenant: string, teto: string, modoIa: string | null }} entrada
 */
export function autonomiaEfetiva({ doTenant, teto, modoIa }) {
  const daFerramenta = menorAutonomia(doTenant, teto);

  return modoIa === MODOS_DA_IA.AUTOPILOT
    ? daFerramenta
    : menorAutonomia(daFerramenta, AUTONOMIAS.SOMBRA);
}

/**
 * Ferramenta com `confirmacaoObrigatoria`: se este pedido exige uma pessoa (decisão 7: ganho,
 * perdido, etapa que para o bot), a autonomia cai para `sombra`, qualquer que seja a do tenant.
 * Só restringe: a consulta que falha vale como "exige".
 *
 * @param {Ferramenta} ferramenta
 * @param {string} autonomia
 * @param {import('../definicao.js').ContextoDaConfirmacao} contexto
 */
export async function limitarPorConfirmacao(ferramenta, autonomia, contexto) {
  if (
    autonomia !== AUTONOMIAS.AUTONOMO ||
    typeof ferramenta.confirmacaoObrigatoria !== 'function'
  ) {
    return autonomia;
  }

  try {
    return (await ferramenta.confirmacaoObrigatoria(contexto)) === false
      ? autonomia
      : AUTONOMIAS.SOMBRA;
  } catch {
    return AUTONOMIAS.SOMBRA;
  }
}

/**
 * Confere se a ferramenta pode rodar no tenant agora (módulo, flag, liberação, BOT e C2).
 * Lança `ErroDeFerramenta`; devolve a autonomia do tenant e o ator.
 *
 * @param {string} tenantId
 * @param {Ferramenta} ferramenta
 * @param {{ autonomias?: Map<string, string> }} [cache]
 * @returns {Promise<{ doTenant: string, ator: AtorDoBot, autonomias: Map<string, string> }>}
 */
export async function conferirLiberacao(tenantId, ferramenta, { autonomias } = {}) {
  if (!(await moduloAtivo(tenantId, ferramenta.modulo))) {
    throw new ErroDeFerramenta(C.MODULO_NAO_CONTRATADO);
  }

  if (ferramenta.feature && !(await featureAtiva(tenantId, ferramenta.feature))) {
    throw new ErroDeFerramenta(C.FEATURE_DESLIGADA);
  }

  const mapa = autonomias ?? (await lerAutonomiasDoTenant(tenantId));
  const doTenant = mapa.get(ferramenta.nome) ?? AUTONOMIAS.DESLIGADO;

  if (menorAutonomia(doTenant, ferramenta.autonomiaMaxima) === AUTONOMIAS.DESLIGADO) {
    throw new ErroDeFerramenta(C.NAO_LIBERADA);
  }

  const ator = await atorDoBot(tenantId);

  if (!ator) {
    throw new ErroDeFerramenta(C.SEM_ATOR);
  }

  if (ferramenta.acaoC2) {
    const api = apiDoCrm();
    const pode =
      typeof api?.podeExecutar === 'function'
        ? await api.podeExecutar(ator, ferramenta.acaoC2)
        : false;

    if (pode !== true) {
      throw new ErroDeFerramenta(C.SEM_PERMISSAO);
    }
  }

  return { doTenant, ator, autonomias: mapa };
}

/**
 * S3-A07: a autonomia do pedido pelos assuntos que ele toca (só restringe). Lança `acao_bloqueada`
 * com a ferramenta ou um assunto em "Bloqueado" e `ferramenta_nao_liberada` com assunto em "Nunca
 * faz". Função pura.
 *
 * @param {Ferramenta} ferramenta
 * @param {Record<string, unknown>} entrada
 * @param {string} doTenant
 * @param {Map<string, string>} autonomias
 */
export function autonomiaPelosAssuntos(ferramenta, entrada, doTenant, autonomias) {
  const limite = limiteDosAssuntos(autonomias, assuntosDoPedido(ferramenta, entrada));

  if (doTenant === AUTONOMIAS.BLOQUEADO || limite.bloqueado) {
    throw new ErroDeFerramenta(C.ACAO_BLOQUEADA);
  }

  if (limite.desligado) {
    throw new ErroDeFerramenta(C.NAO_LIBERADA);
  }

  return limite.sombra ? menorAutonomia(doTenant, AUTONOMIAS.SOMBRA) : doTenant;
}

/**
 * As ferramentas que o modelo pode ver nesta rodada: registradas, liberadas pelo tenant e
 * disponíveis (módulo, flag, BOT, C2). Sem ferramenta registrada nem consulta o banco. Erro em
 * qualquer passo: nenhuma (o bot segue como antes).
 *
 * @param {string} tenantId
 * @returns {Promise<Ferramenta[]>}
 */
export async function ferramentasParaOModelo(tenantId) {
  if (!haFerramentas()) {
    return [];
  }

  try {
    const autonomias = await lerAutonomiasDoTenant(tenantId);
    const candidatas = listarFerramentas().filter((ferramenta) => autonomias.has(ferramenta.nome));
    const liberadas = await Promise.all(
      candidatas.map((ferramenta) =>
        conferirLiberacao(tenantId, ferramenta, { autonomias }).then(
          () => ferramenta,
          () => null,
        ),
      ),
    );

    return /** @type {Ferramenta[]} */ (liberadas.filter(Boolean));
  } catch (erro) {
    console.warn(
      `${PREFIXO_DO_LOG} sem ferramentas para o modelo (tenant ${tenantId}): ${codigoDoErroDeFerramenta(erro)}`,
    );

    return [];
  }
}

/**
 * Traduz o erro da ferramenta para um código do motor. 403 da API do módulo dono = C2 negado.
 *
 * @param {unknown} erro
 */
function codigoDaFalha(erro) {
  if (erro instanceof ErroDeFerramenta) {
    return erro.codigo;
  }

  const { statusCode } = /** @type {{ statusCode?: unknown }} */ (erro ?? {});

  return statusCode === HTTP_STATUS.FORBIDDEN ? C.SEM_PERMISSAO : C.FALHA_NA_EXECUCAO;
}

/**
 * Roda o `executar` com timeout. O sinal é abortado no tempo; o efeito pode já ter acontecido
 * (`tempo_esgotado` diz isso a quem audita).
 *
 * @param {Ferramenta} ferramenta
 * @param {Omit<import('../definicao.js').ContextoDaExecucao, 'sinal' | 'registrarCusto'>} contexto
 */
export async function rodarComTimeout(ferramenta, contexto) {
  const controle = new globalThis.AbortController();
  const custo = { centavos: 0 };
  let relogio;

  const tempo = new Promise((_, rejeitar) => {
    relogio = setTimeout(() => {
      controle.abort();
      rejeitar(new ErroDeFerramenta(C.TEMPO_ESGOTADO));
    }, ferramenta.timeoutMs);
  });

  try {
    const saida = await Promise.race([
      Promise.resolve().then(() =>
        ferramenta.executar({
          ...contexto,
          sinal: controle.signal,
          registrarCusto: (centavos) => {
            if (Number.isFinite(centavos) && centavos > 0) {
              custo.centavos += centavos;
            }
          },
        }),
      ),
      tempo,
    ]);

    return { saida, custoCentavos: custo.centavos };
  } finally {
    clearTimeout(relogio);
  }
}

/**
 * Executa uma chamada já registrada e grava o desfecho (`executada` com o evento do C1, ou
 * `falhou`). Nunca lança.
 *
 * @param {{
 *   tenantId: string, chamadaId: string, conversa: ConversaDaChamada, ferramenta: Ferramenta,
 *   entrada: Record<string, unknown>, ator: AtorDoBot, aprovadaPor?: string | null,
 * }} pedido
 * @returns {Promise<{ situacao: string, codigo: string | null, saida: unknown }>}
 */
export async function executarChamada(pedido) {
  const { tenantId, chamadaId, conversa, ferramenta, entrada, ator, aprovadaPor = null } = pedido;
  const inicio = Date.now();

  try {
    // Trava de valores (S2-A10) no último passo antes do efeito: nenhum desconto passa do teto.
    await conferirValoresDoPedido(tenantId, ferramenta, entrada);

    const { saida, custoCentavos } = await rodarComTimeout(ferramenta, {
      tenantId,
      conversaId: conversa.id,
      pessoaId: conversa.pessoaId,
      ator,
      entrada,
      chaveIdempotencia: chamadaId,
      aprovadaPor,
    });
    const lida = ferramenta.saida.safeParse(saida);

    if (!lida.success || bytesDoJson(lida.data) > LIMITES_DAS_FERRAMENTAS.SAIDA_BYTES) {
      throw new ErroDeFerramenta(C.SAIDA_INVALIDA);
    }

    const evento = eventoFerramentaExecutada({
      conversaId: conversa.id,
      chamadaId,
      ferramenta: ferramenta.nome,
      aprovadaPor,
    });

    await registrarPasso(
      tenantId,
      chamadaId,
      {
        tipo: PASSOS_DA_CHAMADA.EXECUTADA,
        saida: sanearParaAuditoria(lida.data),
        custoCentavos,
        duracaoMs: Date.now() - inicio,
      },
      [evento],
    );

    return { situacao: PASSOS_DA_CHAMADA.EXECUTADA, codigo: null, saida: lida.data };
  } catch (erro) {
    const codigo = codigoDaFalha(erro);

    console.warn(
      `${PREFIXO_DO_LOG} ferramenta ${ferramenta.nome} falhou: chamada ${chamadaId} (tenant ${tenantId}): ${codigo}`,
    );

    try {
      await registrarPasso(tenantId, chamadaId, {
        tipo: PASSOS_DA_CHAMADA.FALHOU,
        codigo,
        duracaoMs: Date.now() - inicio,
      });
    } catch {
      // O desfecho não gravou: a chamada fica na situação anterior, nunca reexecuta sozinha.
    }

    return { situacao: PASSOS_DA_CHAMADA.FALHOU, codigo, saida: null };
  }
}

/**
 * Um pedido do modelo. Recusa (e audita) o que não passa; no modo sombra vira sugestão; no
 * `autonomo`, executa uma vez.
 *
 * @param {{
 *   tenantId: string, conversa: ConversaDaChamada, rodadaId: string | null,
 *   pedido: import('../pedidos.js').PedidoDeFerramenta, teste?: boolean,
 *   recusa?: string | null, tetoDaRotina?: string | null, observacao?: boolean,
 *   oferecidas?: readonly string[],
 * }} entrada  `tetoDaRotina`: a autonomia que a rotina em andamento dá à ferramenta (S2-A02);
 *   só restringe. `observacao` (S2-A08): grava como `observada`, nunca executa.
 *   `oferecidas`: o que o modelo recebeu na rodada (S3-F05: sem remarcar, não há retenção)
 * @returns {Promise<ResultadoDoPedido>}
 */
export async function pedirFerramenta({
  tenantId,
  conversa,
  rodadaId,
  pedido,
  teste = false,
  recusa = null,
  tetoDaRotina = null,
  observacao = false,
  oferecidas = [],
}) {
  const ferramenta = obterFerramenta(pedido.nome);
  const nome = ferramenta?.nome ?? nomeParaAuditoria(pedido.nome);
  const chave = `rodada:${rodadaId ?? conversa.id}:${pedido.ordem}`.slice(
    0,
    LIMITES_DAS_FERRAMENTAS.CHAVE_MAXIMA,
  );
  const base = { tenantId, conversaId: conversa.id, rodadaId, ferramenta: nome, chave };

  let avaliado;

  try {
    if (recusa) {
      throw new ErroDeFerramenta(recusa);
    }

    if (!ferramenta) {
      throw new ErroDeFerramenta(C.DESCONHECIDA);
    }

    const entrada = validarEntrada(ferramenta, pedido.entrada);
    const liberacao = await conferirLiberacao(tenantId, ferramenta);
    const { ator } = liberacao;

    // "Bloqueado" e os assuntos (S3-A07) antes dos valores: a auditoria diz `acao_bloqueada`.
    const doTenant = autonomiaPelosAssuntos(
      ferramenta,
      entrada,
      liberacao.doTenant,
      liberacao.autonomias,
    );

    // Valores em dinheiro (S2-A10): recusa antes de virar sugestão; a aprovação não conserta.
    await conferirValoresDoPedido(tenantId, ferramenta, entrada);

    // Retenção (S3-F05): o 1º pedido de cancelamento não chega à aprovação; o bot oferece remarcar.
    if (!observacao) {
      await conferirRetencaoDoPedido({
        tenantId,
        conversa,
        rodadaId,
        ferramenta,
        entrada,
        autonomias: liberacao.autonomias,
        oferecidas,
        gravar: !teste,
      });
    }

    const efetiva = autonomiaEfetiva({
      doTenant,
      teto: ferramenta.autonomiaMaxima,
      modoIa: conversa.modoIa,
    });
    // Rotina em andamento (S2-A02): a autonomia dela só restringe, nunca amplia.
    const autonomiaBase = tetoDaRotina ? menorAutonomia(efetiva, tetoDaRotina) : efetiva;
    const autonomia = await limitarPorConfirmacao(ferramenta, autonomiaBase, {
      tenantId,
      conversaId: conversa.id,
      pessoaId: conversa.pessoaId,
      ator,
      entrada,
    });

    avaliado = { entrada, ator, autonomia };
  } catch (erro) {
    const codigo = codigoDoErroDeFerramenta(erro);
    // A autonomia gravada na chamada recusada: `bloqueado` quando a recusa é o "Bloqueado" (S3-A07).
    const autonomiaDaRecusa =
      codigo === C.ACAO_BLOQUEADA ? AUTONOMIAS.BLOQUEADO : AUTONOMIAS.DESLIGADO;

    if (teste) {
      return { nome, situacao: PASSOS_DA_CHAMADA.RECUSADA, codigo };
    }

    const entradaSegura =
      bytesDoJson(pedido.entrada) <= LIMITES_DAS_FERRAMENTAS.ENTRADA_BYTES
        ? sanearParaAuditoria(pedido.entrada)
        : null;
    const { chamadaId } = await registrarChamada(tenantId, {
      ...base,
      autonomia: autonomiaDaRecusa,
      modoIa: conversa.modoIa,
      entrada: entradaSegura,
      passo: { tipo: PASSOS_DA_CHAMADA.RECUSADA, codigo },
    });

    console.info(
      `${PREFIXO_DO_LOG} ferramenta recusada (${codigo}): chamada ${chamadaId} (tenant ${tenantId})`,
    );

    return { nome, situacao: PASSOS_DA_CHAMADA.RECUSADA, codigo, chamadaId };
  }

  const sombra = avaliado.autonomia !== AUTONOMIAS.AUTONOMO;

  if (observacao && !teste) {
    // Modo observação: só o registro do que faria, com a autonomia que valeria.
    const observada = await registrarChamada(tenantId, {
      ...base,
      autonomia: avaliado.autonomia,
      modoIa: conversa.modoIa,
      entrada: avaliado.entrada,
      passo: { tipo: PASSOS_DA_CHAMADA.OBSERVADA },
    });

    return {
      nome,
      situacao: observada.situacao ?? PASSOS_DA_CHAMADA.OBSERVADA,
      chamadaId: observada.chamadaId,
    };
  }

  if (teste) {
    return { nome, situacao: sombra ? PASSOS_DA_CHAMADA.SUGERIDA : SITUACAO_EXECUTARIA };
  }

  const registrada = await registrarChamada(tenantId, {
    ...base,
    autonomia: avaliado.autonomia,
    modoIa: conversa.modoIa,
    // A entrada validada: é o que executa depois da aprovação (a leitura a mostra saneada).
    entrada: avaliado.entrada,
    passo: sombra ? { tipo: PASSOS_DA_CHAMADA.SUGERIDA } : null,
  });

  if (!registrada.nova || sombra) {
    return {
      nome,
      situacao: registrada.situacao ?? PASSOS_DA_CHAMADA.SUGERIDA,
      chamadaId: registrada.chamadaId,
    };
  }

  const resultado = await executarChamada({
    tenantId,
    chamadaId: registrada.chamadaId,
    conversa,
    ferramenta: /** @type {Ferramenta} */ (ferramenta),
    entrada: avaliado.entrada,
    ator: avaliado.ator,
  });

  return {
    nome,
    situacao: resultado.situacao,
    codigo: resultado.codigo,
    chamadaId: registrada.chamadaId,
  };
}

/**
 * Pedido fora da rotina em andamento (S2-A02): `fora_da_rotina`; sem rotina, `null`.
 *
 * @param {Record<string, string> | null} daRotina
 * @param {unknown} pedido
 */
function recusaDaRotina(daRotina, pedido) {
  const nome = /** @type {any} */ (pedido)?.nome;

  return daRotina && !(typeof nome === 'string' && Object.hasOwn(daRotina, nome))
    ? C.FORA_DA_ROTINA
    : null;
}

/**
 * Os pedidos de ferramenta da resposta do modelo, numa rodada já gravada. Só quando o modelo
 * recebeu ferramentas (`oferecidas`); sem elas, a chave `ferramentas` é ignorada e nada muda.
 * Os pedidos além do limite são recusados com `limite_da_rodada`. Com rotina em andamento
 * (`daRotina`, S2-A02: nome → autonomia da rotina), pedido de ferramenta fora dela é recusado com
 * `fora_da_rotina` e a autonomia de cada uma fica limitada à da rotina. Nunca lança.
 *
 * @param {{
 *   tenantId: string, conversa: ConversaDaChamada, rodadaId: string | null,
 *   texto: string | null, oferecidas: string[], teste?: boolean,
 *   daRotina?: Record<string, string> | null, observacao?: boolean,
 *   jaLidas?: string[],
 * }} rodada  `observacao` (S2-A08): os pedidos viram `observada`; nada executa. `jaLidas`
 *   (S2-B05): as leituras que já rodaram no laço desta rodada; pedidas de novo na resposta final,
 *   são recusadas com `limite_da_rodada` (uma ida e volta por rodada)
 * @returns {Promise<ResultadoDoPedido[]>}
 */
export async function processarPedidosDaRodada({
  tenantId,
  conversa,
  rodadaId,
  texto,
  oferecidas,
  teste = false,
  daRotina = null,
  observacao = false,
  jaLidas = [],
}) {
  if (!Array.isArray(oferecidas) || oferecidas.length === 0) {
    return [];
  }

  const { pedidos, excedentes } = lerPedidosDeFerramenta(texto);
  const resultados = [];

  // Em sequência: uma ferramenta não chama outra e a ordem do modelo é a ordem da execução.
  for (const [pedido, recusa] of [
    ...pedidos.map((item) => [item, null]),
    ...excedentes.map((item) => [item, C.LIMITE_DA_RODADA]),
  ]) {
    try {
      resultados.push(
        await pedirFerramenta({
          tenantId,
          conversa,
          rodadaId,
          pedido: /** @type {any} */ (pedido),
          teste,
          recusa:
            /** @type {string | null} */ (recusa) ??
            (jaLidas.includes(/** @type {any} */ (pedido).nome) ? C.LIMITE_DA_RODADA : null) ??
            recusaDaRotina(daRotina, pedido),
          tetoDaRotina: daRotina ? (daRotina[/** @type {any} */ (pedido).nome] ?? null) : null,
          observacao,
          oferecidas,
        }),
      );
    } catch (erro) {
      console.warn(
        `${PREFIXO_DO_LOG} pedido de ferramenta não auditado: rodada ${rodadaId} (tenant ${tenantId}): ${codigoDoErroDeFerramenta(erro)}`,
      );

      resultados.push({
        nome: nomeParaAuditoria(/** @type {any} */ (pedido).nome),
        situacao: PASSOS_DA_CHAMADA.FALHOU,
        codigo: C.FALHA_NA_EXECUCAO,
      });
    }
  }

  return resultados;
}
