/**
 * @file Conferência da configuração do bot antes de publicar (S2-AJ10): lê a configuração REAL do
 * tenant (autonomia, rotinas, etapas do funil e gatilhos, políticas, modo observação, teto de
 * desconto, módulos e equipe), monta o retrato e roda o catálogo de regras puras. Serve ao "verificar
 * agora" (GET), ao Publicar (que recusa bloqueio e exige a confirmação dos avisos) e à trava de
 * ligar o bot (bloqueio ou caso de ouro reprovado impedem ligar; desligar sempre passa).
 * @layer service
 */
import { lerConfiguracao } from '#core/configuracao-tenant/configuracao-tenant.service.js';
import { AppError } from '#core/errors/app-error.js';
import { obterApiPublica } from '#core/registry/modules.js';
import { featureAtiva } from '#core/tenant/feature-flags.js';
import { moduloAtivo } from '#core/tenant/module-access.js';
import { CHAVE_DAS_POLITICAS } from '#modules/nucleo/atendimento/bot/politicas/constants.js';
import { DEPENDENCIAS_DO_CRM } from '#modules/nucleo/atendimento/constants.js';
import { lerAutonomiasDoTenant } from '#modules/nucleo/atendimento/ferramentas/adapters/ferramentas.repository.js';
import { listarFerramentas } from '#modules/nucleo/atendimento/ferramentas/catalogo.js';
import { CHAVES_DO_MOTOR } from '#modules/nucleo/atendimento/ferramentas/configuracoes.js';
import { AUTONOMIAS } from '#modules/nucleo/atendimento/ferramentas/constants.js';
import { menorAutonomia } from '#modules/nucleo/atendimento/ferramentas/definicao.js';
import { textosDaAcao } from '#modules/nucleo/atendimento/ferramentas/textos-do-dono.js';
import { tetoDefinido } from '#modules/nucleo/atendimento/ferramentas/valores.js';
import { CHAVE_DOS_GATILHOS_DE_ETAPA } from '#modules/nucleo/atendimento/gatilhos-de-etapa/constants.js';
import {
  chaveDoItem,
  itensDoValor,
} from '#modules/nucleo/atendimento/gatilhos-de-etapa/gatilhos.js';
import { listarRotinas } from '#modules/nucleo/atendimento/rotinas/adapters/rotinas.repository.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import {
  contarOperadoresAtivos,
  lerDosTestes,
  ultimaExecucaoConcluida,
} from '../adapters/testes.repository.js';
import { listarCasosReprovados } from '../avaliacao.js';
import { conferirConfiguracao, resumirConferencia } from '../conferencia/conferir.js';
import { CODIGOS_DA_CONFERENCIA, SEVERIDADES } from '../conferencia/constants.js';
import { PREFIXO_DO_LOG } from '../constants.js';

const FEATURE_DE_ORCAMENTOS = 'crm.orcamentos';

/** Lê uma chave da configuração; valor ilegível vira `null` (a regra daquela chave se cala). */
async function lerSemFalhar(tenantId, chave) {
  try {
    return /** @type {any} */ (await lerConfiguracao(tenantId, chave));
  } catch (erro) {
    console.warn(
      `${PREFIXO_DO_LOG} conferência: chave ${chave} não lida: ${/** @type {Error} */ (erro)?.name ?? 'erro'}`,
    );

    return null;
  }
}

/**
 * Dos módulos e flags que o catálogo de ações e os orçamentos exigem, os que a empresa tem.
 *
 * @param {string} tenantId
 * @param {{ modulo: string, feature: string | null }[]} exigencias
 */
async function contratadoDoTenant(tenantId, exigencias) {
  const modulos = [...new Set(exigencias.map((item) => item.modulo))];
  const features = [
    ...new Set([
      FEATURE_DE_ORCAMENTOS,
      ...exigencias.map((item) => item.feature).filter((feature) => Boolean(feature)),
    ]),
  ];
  const [comModulo, comFeature] = await Promise.all([
    Promise.all(
      modulos.map(async (chave) => ((await moduloAtivo(tenantId, chave)) ? chave : null)),
    ),
    Promise.all(
      features.map(async (chave) => ((await featureAtiva(tenantId, chave)) ? chave : null)),
    ),
  ]);

  return {
    modulos: comModulo.filter((chave) => chave !== null),
    features: comFeature.filter((chave) => chave !== null),
  };
}

/** Funis e etapas ativos do CRM; indisponível = `null` (as etapas valem como existentes). */
async function funisDoTenant(tenantId) {
  try {
    const api = /** @type {any} */ (obterApiPublica(DEPENDENCIAS_DO_CRM.MODULO));
    const { funis } = await api.listarEtapasDosFunis(tenantId);

    return funis;
  } catch {
    return null;
  }
}

/**
 * Os gatilhos gravados, com o nome da etapa e se ela ainda existe.
 *
 * @param {import('#modules/nucleo/atendimento/gatilhos-de-etapa/gatilhos.js').Gatilho[]} itens
 * @param {{ id: string, nome: string, etapas: { chave: string, nome: string }[] }[] | null} funis
 */
function etapasDosGatilhos(itens, funis) {
  const porChave = new Map(
    (funis ?? []).flatMap((funil) =>
      funil.etapas.map((etapa) => [
        chaveDoItem({ pipelineId: funil.id, etapa: etapa.chave }),
        { etapa, funil },
      ]),
    ),
  );

  return itens.map((item) => {
    const achada = porChave.get(chaveDoItem(item));

    return {
      pipelineId: item.pipelineId,
      funilNome: achada?.funil.nome ?? null,
      etapa: item.etapa,
      nome: achada?.etapa.nome ?? null,
      existe: funis === null ? true : Boolean(achada),
      pararBot: item.pararBot === true,
      rotinaId: item.rotinaId ?? null,
    };
  });
}

/**
 * O retrato da configuração REAL do tenant (sempre pela RLS dele).
 *
 * @param {string} tenantId
 * @param {{ etapas?: object[] }} [candidato]  `etapas`: os gatilhos a conferir no lugar dos gravados
 * @returns {Promise<import('../conferencia/regras-base.js').Retrato>}
 */
export async function lerRetratoDaConfiguracao(tenantId, { etapas } = {}) {
  const catalogo = listarFerramentas();
  const [autonomias, rotinas, gatilhos, politicas, observacao, teto, contratado, funis] =
    await Promise.all([
      lerAutonomiasDoTenant(tenantId),
      listarRotinas(tenantId),
      lerSemFalhar(tenantId, CHAVE_DOS_GATILHOS_DE_ETAPA),
      lerSemFalhar(tenantId, CHAVE_DAS_POLITICAS),
      lerSemFalhar(tenantId, CHAVES_DO_MOTOR.MODO_OBSERVACAO),
      lerSemFalhar(tenantId, CHAVES_DO_MOTOR.TETO_DE_DESCONTO),
      contratadoDoTenant(
        tenantId,
        catalogo.map((ferramenta) => ({
          modulo: ferramenta.modulo,
          feature: ferramenta.feature ?? null,
        })),
      ),
      funisDoTenant(tenantId),
    ]);
  const operadores = await lerDosTestes(tenantId, (tx) => contarOperadoresAtivos(tx, tenantId));

  return {
    catalogo: catalogo.map((ferramenta) => ({
      nome: ferramenta.nome,
      titulo: textosDaAcao(ferramenta).titulo,
      modulo: ferramenta.modulo,
      feature: ferramenta.feature ?? null,
      autonomiaMaxima: ferramenta.autonomiaMaxima,
      reversivel: ferramenta.reversivel !== false,
      concedeDesconto: ferramenta.concedeDesconto === true,
    })),
    autonomias: Object.fromEntries(
      catalogo.map((ferramenta) => [
        ferramenta.nome,
        menorAutonomia(
          autonomias.get(ferramenta.nome) ?? AUTONOMIAS.DESLIGADO,
          ferramenta.autonomiaMaxima,
        ),
      ]),
    ),
    rotinas: rotinas.map((rotina) => ({
      id: rotina.id,
      titulo: rotina.titulo,
      quandoUsar: rotina.quandoUsar,
      passos: rotina.passos,
      quandoTermina: rotina.quandoTermina,
      aoTerminar: rotina.aoTerminar,
      ativa: rotina.ativa,
      ferramentas: rotina.ferramentas ?? [],
    })),
    etapas: etapasDosGatilhos(itensDoValor(etapas ? { etapas } : gatilhos), funis),
    politicas: politicas ?? null,
    observacao: observacao?.ligado === true,
    tetoDeDescontoDefinido: tetoDefinido(teto),
    modulos: contratado.modulos,
    features: contratado.features,
    equipe: { operadores },
  };
}

/**
 * A conferência do tenant agora (o "verificar agora").
 *
 * @param {string} tenantId
 */
export async function conferirTenant(tenantId) {
  return conferirConfiguracao(await lerRetratoDaConfiguracao(tenantId));
}

/**
 * A conferência como ficaria se o rascunho fosse publicado (S3-E04): a rotina candidata no lugar da
 * salva (mesmo id; continua ativa ou desativada como está) ou os gatilhos candidatos no lugar dos
 * gravados. Não grava nada.
 *
 * @param {string} tenantId
 * @param {{
 *   rotina?: { id: string, titulo: string, quandoUsar: string, passos: string,
 *     quandoTermina: string | null, aoTerminar: string,
 *     ferramentas: { nome: string, autonomia: string }[] },
 *   etapas?: object[],
 * }} candidato
 */
export async function conferirCandidato(tenantId, { rotina, etapas }) {
  const retrato = await lerRetratoDaConfiguracao(tenantId, { etapas });
  const rotinas = rotina
    ? retrato.rotinas.map((salva) =>
        salva.id === rotina.id
          ? {
              ...salva,
              titulo: rotina.titulo,
              quandoUsar: rotina.quandoUsar,
              passos: rotina.passos,
              quandoTermina: rotina.quandoTermina,
              aoTerminar: rotina.aoTerminar,
              ferramentas: rotina.ferramentas,
            }
          : salva,
      )
    : retrato.rotinas;

  return conferirConfiguracao({ ...retrato, rotinas });
}

/**
 * Decide se a conferência deixa publicar: bloqueio nunca passa; aviso só com a confirmação. Devolve
 * o resumo que a publicação grava. Lança 409 com as inconsistências quando não deixa.
 *
 * @param {Awaited<ReturnType<typeof conferirTenant>>} resultado
 * @param {{ confirmarAvisos: boolean }} confirmacao
 */
export function exigirConferenciaLimpa(resultado, { confirmarAvisos }) {
  if (resultado.bloqueios > 0) {
    throw new AppError({
      statusCode: HTTP_STATUS.CONFLICT,
      code: ERROR_CODES.RESOURCE_CONFLICT,
      message: `${resultado.bloqueios} problema(s) na configuração impedem de publicar. Corrija e confira de novo.`,
      details: {
        codigo: CODIGOS_DA_CONFERENCIA.CONFERENCIA_BLOQUEIA,
        bloqueios: resultado.bloqueios,
        avisos: resultado.avisos,
        inconsistencias: resultado.inconsistencias,
      },
    });
  }

  if (resultado.avisos > 0 && !confirmarAvisos) {
    throw new AppError({
      statusCode: HTTP_STATUS.CONFLICT,
      code: ERROR_CODES.RESOURCE_CONFLICT,
      message: `${resultado.avisos} aviso(s) na configuração. Leia e confirme que quer publicar mesmo assim.`,
      details: {
        codigo: CODIGOS_DA_CONFERENCIA.AVISOS_NAO_CONFIRMADOS,
        bloqueios: 0,
        avisos: resultado.avisos,
        inconsistencias: resultado.inconsistencias,
      },
    });
  }

  return resumirConferencia(resultado, {
    confirmouAvisos: resultado.avisos > 0 && confirmarAvisos,
  });
}

/**
 * Decide se o bot pode LIGAR (pura): bloqueio na conferência ou caso de ouro reprovado na última
 * execução concluída barram; aviso não barra (a tela pede a leitura). Lança 409
 * `BOT_NAO_PODE_LIGAR` com os bloqueios e os casos de ouro reprovados.
 *
 * @param {Awaited<ReturnType<typeof conferirTenant>>} resultado
 * @param {object[] | null | undefined} resultadosDaUltimaExecucao
 */
export function exigirQueOBotPossaLigar(resultado, resultadosDaUltimaExecucao) {
  const bloqueios = resultado.inconsistencias.filter(
    (item) => item.severidade === SEVERIDADES.BLOQUEIA,
  );
  const casosDeOuroReprovados = listarCasosReprovados(resultadosDaUltimaExecucao, {
    apenasOuro: true,
  });

  if (resultado.bloqueios === 0 && casosDeOuroReprovados.length === 0) {
    return;
  }

  const partes = [
    resultado.bloqueios > 0 ? `${resultado.bloqueios} problema(s) na configuração` : null,
    casosDeOuroReprovados.length > 0
      ? `${casosDeOuroReprovados.length} caso(s) de ouro reprovado(s) nos testes`
      : null,
  ].filter(Boolean);

  throw new AppError({
    statusCode: HTTP_STATUS.CONFLICT,
    code: ERROR_CODES.RESOURCE_CONFLICT,
    message: `O bot não pode ser ligado: ${partes.join(' e ')}. Corrija e confira de novo.`,
    details: {
      codigo: CODIGOS_DA_CONFERENCIA.BOT_NAO_PODE_LIGAR,
      bloqueios: resultado.bloqueios,
      inconsistencias: bloqueios,
      casosDeOuroReprovados,
    },
  });
}

/**
 * A trava de ligar o bot (geral ou canal), lida NA HORA: a mesma conferência do publicar (S2-AJ10)
 * e os casos de ouro da última execução concluída (S2-AJ11). Desligar nunca passa por aqui.
 *
 * @param {string} tenantId
 */
export async function exigirBotLigavel(tenantId) {
  const [resultado, execucao] = await Promise.all([
    conferirTenant(tenantId),
    lerDosTestes(tenantId, (tx) => ultimaExecucaoConcluida(tx, tenantId)),
  ]);

  exigirQueOBotPossaLigar(resultado, execucao?.resultados);
}

export { SEVERIDADES };
