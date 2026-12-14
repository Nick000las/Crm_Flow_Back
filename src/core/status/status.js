/**
 * @file Página de status da plataforma (M4 da sprint de negócio): a checagem de cada minuto,
 * o que a página pública mostra (estado, incidentes, manutenções, histórico de 90 dias, feed),
 * a publicação pelo MASTER e a inscrição para aviso.
 */
import { clearTimeout, setTimeout } from 'node:timers';

import { cacheDel, lerComCache } from '#core/cache/cache.js';
import { PROPOSITO_LINK } from '#core/email/constants.js';
import { lerLink, linksConfigurados } from '#core/email/links.js';
import { AppError, erroDeValidacao, erroNaoEncontrado } from '#core/errors/app-error.js';
import { FUSO_HORARIO_PADRAO, HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';
import { diaCivilNoFuso } from '#shared/validators/index.js';

import { enfileirarConfirmacao } from './avisos.js';
import {
  classificarDisponibilidade,
  classificarTaxa,
  disponibilidadeDoDia,
  estadoDaManutencao,
  estadoGeral,
  estadoPublicado,
  medicaoAtrasada,
} from './calculo.js';
import { CHECAGENS, tipoDoComponente } from './checagens.js';
import {
  COMPONENTES,
  DETALHE_FALHA,
  ESTADO_COMPONENTE,
  ESTADO_INCIDENTE,
  ESTADO_MANUTENCAO,
  LIMIARES,
  LIMITES_TEXTO_STATUS,
  TEMPOS_STATUS,
  TIPO_CHECAGEM,
  TIPO_INCIDENTE,
} from './constants.js';
import { publicarNosDestinos } from './destinos.js';
import {
  agregarHistorico,
  atualizarIncidenteNoBanco,
  buscarIncidente,
  cancelarInscricaoNoBanco,
  confirmarInscricaoNoBanco,
  falhasAnteriores,
  inserirChecagens,
  inserirIncidente,
  inserirInscricao,
  listarAtualizacoes,
  listarIncidentesAbertos,
  listarIncidentesRecentes,
  purgarChecagensAntigas,
  ultimasChecagens,
} from './status.repository.js';

/**
 * Decisões do dono (11/12): checagem automática a cada minuto pelos
 * limiares de `LIMIARES`; incidente aberto pelo MASTER sobrepõe o
 * automático; disponibilidade = minutos operacionais por dia, em 90 dias;
 * a inscrição pede confirmação e o aviso sai por e-mail (M6, `avisos.js`).
 *
 * A checagem grava o estado já com a sobreposição (o que a página mostrou
 * naquele minuto): o histórico conta o que o cliente viu.
 *
 * @typedef {import('./status.repository.js').LinhaIncidente} LinhaIncidente
 */

const CHAVE_PUBLICO = 'status:publico';
const MAX_DETALHE = 120;
const ABERTOS_MAX = 50;

/** @param {Date} agora */
const truncarMinuto = (agora) =>
  new Date(Math.floor(agora.getTime() / TEMPOS_STATUS.MS_POR_MINUTO) * TEMPOS_STATUS.MS_POR_MINUTO);

/** @param {LinhaIncidente} linha */
const paraCalculo = (linha) => ({
  tipo: linha.tipo,
  impacto: linha.impacto,
  estado: linha.estado,
  componentes: linha.componentes,
  inicioPrevisto: linha.inicio_previsto,
  fimPrevisto: linha.fim_previsto,
});

/**
 * Estado do incidente para quem lê: a manutenção anda pelo relógio.
 *
 * @param {LinhaIncidente} linha
 * @param {Date} agora
 */
function estadoEfetivoDoIncidente(linha, agora) {
  return linha.tipo === TIPO_INCIDENTE.MANUTENCAO
    ? estadoDaManutencao(
        {
          estado: linha.estado,
          inicioPrevisto: /** @type {Date} */ (linha.inicio_previsto),
          fimPrevisto: /** @type {Date} */ (linha.fim_previsto),
        },
        agora,
      )
    : linha.estado;
}

/**
 * @param {LinhaIncidente} linha
 * @param {import('./status.repository.js').LinhaAtualizacao[]} atualizacoes
 * @param {Date} agora
 */
function formatarIncidente(linha, atualizacoes, agora) {
  return {
    id: linha.id,
    tipo: linha.tipo,
    titulo: linha.titulo,
    impacto: linha.impacto,
    estado: estadoEfetivoDoIncidente(linha, agora),
    componentes: linha.componentes,
    inicioPrevisto: linha.inicio_previsto?.toISOString() ?? null,
    fimPrevisto: linha.fim_previsto?.toISOString() ?? null,
    criadoEm: linha.criado_em.toISOString(),
    resolvidoEm: linha.resolvido_em?.toISOString() ?? null,
    atualizacoes: atualizacoes
      .filter((item) => item.incidente_id === linha.id)
      .map((item) => ({
        estado: item.estado,
        mensagem: item.mensagem,
        criadoEm: item.criado_em.toISOString(),
      })),
  };
}

/**
 * Incidentes abertos que ainda valem agora (a manutenção que passou do
 * fim previsto sai sozinha).
 *
 * @param {Date} agora
 */
async function incidentesVigentes(agora) {
  const abertos = await listarIncidentesAbertos(ABERTOS_MAX, agora);

  return abertos.filter(
    (linha) => estadoEfetivoDoIncidente(linha, agora) !== ESTADO_MANUTENCAO.CONCLUIDA,
  );
}

/**
 * Roda uma checagem sem deixar o erro escapar: a que lança conta como falha.
 *
 * @param {string} componente
 * @param {Function} checar
 * @param {Date} agora
 * @param {number} timeoutMs
 */
async function rodarChecagem(componente, checar, agora, timeoutMs) {
  let timer;

  try {
    return await Promise.race([
      checar(agora),
      new Promise((_resolve, rejeitar) => {
        timer = setTimeout(
() => rejeitar(new Error('timeout')), timeoutMs);
      }),
    ]);
  } catch (erro) {
    const motivo = /** @type {Error} */ (erro)?.message ?? 'erro';

    return tipoDoComponente(componente) === TIPO_CHECAGEM.TAXA_DE_ERRO
      ? { sucessos: 0, erros: 0, falhaDaLeitura: motivo }
      : { ok: false, latenciaMs: null, detalhe: motivo };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Checagem do minuto (job do `crm.worker`): mede cada componente, aplica os
 * limiares e a sobreposição dos incidentes, grava (uma linha por componente
 * e minuto) e entrega aos destinos.
 *
 * @param {{ agora?: Date, checagens?: Record<string, Function>, timeoutMs?: number }} [opcoes]
 */
export async function executarChecagens({
  agora = new Date(),
  checagens = CHECAGENS,
  timeoutMs = TEMPOS_STATUS.CHECAGEM_TIMEOUT_MS,
} = {}) {
  const minuto = truncarMinuto(agora);
  const [anteriores, incidentes] = await Promise.all([
    falhasAnteriores(minuto, LIMIARES.FALHAS_SEGUIDAS_PARA_FORA - 1),
    incidentesVigentes(agora).then((linhas) => linhas.map(paraCalculo)),
  ]);

  const medidas = await Promise.all(
    COMPONENTES.map(async ({ chave, tipo }) => {
      const resultado = await rodarChecagem(chave, checagens[chave], agora, timeoutMs);

      // Sem como concluir (ex.: Redis fora para o batimento): o minuto fica
      // sem linha, em vez de acusar o componente por engano.
      if (resultado.inconclusivo) {
        return null;
      }

      let automatico;
      let detalhe = null;
      let latenciaMs = null;

      if (tipo === TIPO_CHECAGEM.TAXA_DE_ERRO) {
        automatico = classificarTaxa(resultado);
        detalhe = `erros=${resultado.erros}/${resultado.sucessos + resultado.erros}`;
      } else {
        automatico = classificarDisponibilidade({
          ok: resultado.ok,
          latenciaMs: resultado.latenciaMs,
          falhasAnteriores: anteriores[chave] ?? 0,
        });

        latenciaMs = resultado.latenciaMs;
        detalhe = resultado.ok ? null : `${DETALHE_FALHA}:${resultado.detalhe ?? 'erro'}`;
      }

      return {
        componente: chave,
        minuto,
        estado: estadoPublicado(chave, automatico, incidentes, agora),
        latenciaMs,
        detalhe: detalhe?.slice(0, MAX_DETALHE) ?? null,
      };
    }),
  );
  const linhas = medidas.filter((linha) => linha !== null);

  const gravadas = await inserirChecagens(linhas);

  await cacheDel(CHAVE_PUBLICO);

  if (gravadas > 0) {
    await publicarNosDestinos(
      linhas.map((linha) => ({
        tipo: 'checagem',
        componente: linha.componente,
        estado: linha.estado,
        minuto: linha.minuto.toISOString(),
        latenciaMs: linha.latenciaMs,
        detalhe: linha.detalhe,
      })),
    );
  }

  return {
    gravadas,
    estados: Object.fromEntries(linhas.map((linha) => [linha.componente, linha.estado])),
  };
}

/**
 * O que a página pública mostra agora: o estado de cada componente (a
 * última checagem, com a sobreposição dos incidentes vigentes), o geral, os
 * incidentes abertos e as manutenções programadas ou em andamento.
 *
 * @param {Date} [agora]
 */
export function statusPublico(agora = new Date()) {
  return lerComCache(CHAVE_PUBLICO, TEMPOS_STATUS.CACHE_PUBLICO_SEGUNDOS, async () => {
    const [ultimas, vigentes] = await Promise.all([ultimasChecagens(), incidentesVigentes(agora)]);
    const atualizacoes = await listarAtualizacoes(vigentes.map((linha) => linha.id));
    const paraCalcular = vigentes.map(paraCalculo);
    const componentes = COMPONENTES.map(({ chave, nome }) => {
      const ultima = ultimas.find((linha) => linha.componente === chave);
      const automatico = ultima?.estado ?? ESTADO_COMPONENTE.OPERACIONAL;

      return {
        chave,
        nome,
        estado: estadoPublicado(chave, automatico, paraCalcular, agora),
        checadoEm: ultima?.minuto.toISOString() ?? null,
        medicaoAtrasada: medicaoAtrasada(ultima?.minuto, agora),
      };
    });
    const formatados = vigentes.map((linha) => formatarIncidente(linha, atualizacoes, agora));

    return {
      geral: estadoGeral(componentes.map((item) => item.estado)),
      componentes,
      incidentes: formatados.filter((item) => item.tipo === TIPO_INCIDENTE.INCIDENTE),
      manutencoes: formatados.filter((item) => item.tipo === TIPO_INCIDENTE.MANUTENCAO),
      atualizadoEm: agora.toISOString(),
    };
  });
}

/**
 * Os últimos 90 dias civis (fuso da plataforma), do mais antigo ao mais
 * recente.
 *
 * @param {Date} agora
 */
function ultimosDias(agora) {
  return Array.from({ length: TEMPOS_STATUS.HISTORICO_DIAS }, (_, indice) =>
    diaCivilNoFuso(
      new Date(agora.getTime() - (TEMPOS_STATUS.HISTORICO_DIAS - 1 - indice) * TEMPOS_STATUS.MS_POR_DIA),
      FUSO_HORARIO_PADRAO,
    ),
  );
}


/**
 * Histórico de 90 dias: por componente, a disponibilidade de cada dia
 * (`null` sem medição) e a do período; mais os incidentes do período.
 *
 * @param {Date} [agora]
 */
export async function historicoPublico(agora = new Date()) {
  const dias = ultimosDias(agora);
  const desde = new Date(agora.getTime() - (TEMPOS_STATUS.HISTORICO_DIAS + 1) * TEMPOS_STATUS.MS_POR_DIA);
  const [agregado, recentes] = await Promise.all([
    agregarHistorico(desde, FUSO_HORARIO_PADRAO),
    listarIncidentesRecentes(TEMPOS_STATUS.HISTORICO_DIAS, LIMITES_TEXTO_STATUS.INCIDENTES_NO_HISTORICO),
  ]);
  const atualizacoes = await listarAtualizacoes(recentes.map((linha) => linha.id));

  const componentes = COMPONENTES.map(({ chave, nome }) => {
    const doComponente = agregado.filter((linha) => linha.componente === chave);
    const porDia = dias.map((dia) => {
      const linha = doComponente.find((item) => item.dia === dia);

      return {
        dia,
        disponibilidade: linha ? disponibilidadeDoDia(linha) : null,
        piorEstado: linha?.pior ?? null,
      };
    });
    const total = doComponente
      .filter((linha) => dias.includes(linha.dia))
      .reduce(
        (soma, linha) => ({
          medidos: soma.medidos + linha.medidos,
          operacionais: soma.operacionais + linha.operacionais,
          manutencao: soma.manutencao + linha.manutencao,
        }),
        { medidos: 0, operacionais: 0, manutencao: 0 },
      );

    return { chave, nome, disponibilidade: disponibilidadeDoDia(total), dias: porDia };
  });

  return {
    componentes,
    incidentes: recentes.map((linha) => formatarIncidente(linha, atualizacoes, agora)),
  };
}

/** @param {string} id */
async function exigirIncidente(id) {
  const linha = await buscarIncidente(id);

  if (!linha) {
    throw erroNaoEncontrado('Incidente não encontrado');
  }

  return linha;
}

/**
 * Um incidente com a linha do tempo inteira.
 *
 * @param {string} id
 */
export async function incidentePublico(id) {
  const linha = await exigirIncidente(id);

  return formatarIncidente(linha, await listarAtualizacoes([id]), new Date());
}

/** Lista do MASTER: os do período de histórico, abertos ou não. */
export async function listarIncidentesParaMaster() {
  const agora = new Date();
  const linhas = await listarIncidentesRecentes(
    TEMPOS_STATUS.HISTORICO_DIAS,
    LIMITES_TEXTO_STATUS.INCIDENTES_NO_HISTORICO,
  );
  const atualizacoes = await listarAtualizacoes(linhas.map((linha) => linha.id));

  return linhas.map((linha) => formatarIncidente(linha, atualizacoes, agora));
}

const ESTADOS_DO_TIPO = Object.freeze({
  [TIPO_INCIDENTE.INCIDENTE]: Object.values(ESTADO_INCIDENTE),
  [TIPO_INCIDENTE.MANUTENCAO]: Object.values(ESTADO_MANUTENCAO),
});

/** @param {string[]} componentes */
function exigirComponentes(componentes) {
  const conhecidos = COMPONENTES.map((item) => item.chave);
  const desconhecidos = componentes.filter((chave) => !conhecidos.includes(chave));

  if (componentes.length === 0 || desconhecidos.length > 0) {
    throw erroDeValidacao(
      'componentes',
      `Componentes válidos: ${conhecidos.join(', ')}`,
    );
  }
}

/** @param {LinhaIncidente} linha @param {'criado' | 'atualizado'} acao */
async function avisarMudanca(linha, acao) {
  await cacheDel(CHAVE_PUBLICO);

  await publicarNosDestinos([
    {
      tipo: 'incidente',
      acao,
      incidente: formatarIncidente(linha, await listarAtualizacoes([linha.id]), new Date()),
    },
  ]);
}

/**
 * O MASTER publica um incidente (nasce `investigando`) ou uma manutenção
 * programada (nasce `agendada`, com a janela).
 *
 * @param {{
 *   tipo: string, titulo: string, impacto: string, componentes: string[], mensagem: string,
 *   inicioPrevisto?: Date, fimPrevisto?: Date, autorId: string,
 * }} dados
 */
export async function criarIncidente(dados) {
  exigirComponentes(dados.componentes);

  const manutencao = dados.tipo === TIPO_INCIDENTE.MANUTENCAO;

  if (manutencao && !(dados.inicioPrevisto && dados.fimPrevisto && dados.fimPrevisto > dados.inicioPrevisto)) {
    throw erroDeValidacao('fimPrevisto', 'A manutenção precisa de início e fim, com o fim depois do início');
  }

  if (manutencao !== (dados.impacto === ESTADO_COMPONENTE.MANUTENCAO)) {
    throw erroDeValidacao('impacto', 'O impacto "manutencao" é só da manutenção programada');
  }

  const id = await inserirIncidente({
    ...dados,
    estado: manutencao ? ESTADO_MANUTENCAO.AGENDADA : ESTADO_INCIDENTE.INVESTIGANDO,
    inicioPrevisto: manutencao ? /** @type {Date} */ (dados.inicioPrevisto) : null,
    fimPrevisto: manutencao ? /** @type {Date} */ (dados.fimPrevisto) : null,
  });
  const linha = await exigirIncidente(id);

  await avisarMudanca(linha, 'criado');

  return formatarIncidente(linha, await listarAtualizacoes([id]), new Date());
}

/**
 * Nova etapa da linha do tempo. O estado precisa ser do tipo (incidente ou
 * manutenção); o impacto do incidente pode mudar junto.
 *
 * @param {string} id
 * @param {{ estado: string, mensagem: string, impacto?: string, autorId: string }} mudanca
 */
export async function atualizarIncidente(id, mudanca) {
  const atual = await exigirIncidente(id);

  if (!ESTADOS_DO_TIPO[atual.tipo].includes(mudanca.estado)) {
    throw erroDeValidacao('estado', `Estados válidos: ${ESTADOS_DO_TIPO[atual.tipo].join(', ')}`);
  }

  if (
    mudanca.impacto !== undefined &&
    (atual.tipo === TIPO_INCIDENTE.MANUTENCAO || mudanca.impacto === ESTADO_COMPONENTE.MANUTENCAO)
  ) {
    throw erroDeValidacao('impacto', 'Só o impacto do incidente muda, e não para "manutencao"');
  }

  await atualizarIncidenteNoBanco(id, mudanca);

  const linha = await exigirIncidente(id);

  await avisarMudanca(linha, 'atualizado');

  return formatarIncidente(linha, await listarAtualizacoes([id]), new Date());
}

/**
 * Inscrição para aviso (M6: confirmação dupla). Mesma resposta para e-mail
 * novo ou já inscrito (não revela quem está na lista); quem ainda não
 * confirmou recebe o link de confirmação, no máximo um por dia. Sem a chave
 * dos links no servidor, 503: não há como confirmar nem descadastrar.
 *
 * @param {string} email
 * @param {Date} [agora]
 */
export async function inscrever(email, agora = new Date()) {
  if (!linksConfigurados()) {
    throw new AppError({
      statusCode: HTTP_STATUS.SERVICE_UNAVAILABLE,
      code: ERROR_CODES.EMAIL_UNAVAILABLE,
      message: 'A inscrição por e-mail não está disponível neste servidor',
    });
  }

  const enderecado = email.trim().toLowerCase();
  const inscricao = await inserirInscricao(enderecado);

  if (!inscricao.confirmado_em) {
    await enfileirarConfirmacao({ id: inscricao.id, email: enderecado }, agora);
  }
}

/**
 * @param {string} token  do link de confirmação
 * @returns {Promise<boolean>} se a inscrição está ativa e confirmada (falso: link
 *   inválido, vencido ou de inscrição cancelada)
 */
export async function confirmarInscricao(token) {
  const id = lerLink(PROPOSITO_LINK.STATUS_CONFIRMAR, token);

  return id ? (await confirmarInscricaoNoBanco(id)) > 0 : false;
}

/**
 * @param {string} token  do link de descadastro (rodapé de cada aviso)
 * @returns {Promise<boolean>} se havia inscrição ativa com este token
 */
export async function cancelarInscricao(token) {
  const id = lerLink(PROPOSITO_LINK.STATUS_DESCADASTRO, token);

  return id ? (await cancelarInscricaoNoBanco(id)) > 0 : false;
}

/** @param {string} texto */
const xml = (texto) =>
  texto
    // Caracteres de controle não são válidos em XML 1.0: quebrariam o feed.
    // eslint-disable-next-line no-control-regex -- remover os controles é o objetivo
    .replaceAll(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uD800-\uDFFF\uFFFE\uFFFF]/gu, '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');

/**
 * Feed Atom dos incidentes e manutenções recentes (padrão das páginas de
 * status, para leitor de feed e integrações).
 *
 * @param {{ titulo: string, link: string }} canal
 */
export async function feedAtom({ titulo, link }) {
  const agora = new Date();
  const linhas = (
    await listarIncidentesRecentes(TEMPOS_STATUS.HISTORICO_DIAS, LIMITES_TEXTO_STATUS.FEED_ITENS)
  );
  const atualizacoes = await listarAtualizacoes(linhas.map((linha) => linha.id));
  const itens = linhas.map((linha) => formatarIncidente(linha, atualizacoes, agora));
  const atualizadoEm = itens
    .flatMap((item) => item.atualizacoes.map((atualizacao) => atualizacao.criadoEm))
    .sort()
    .at(-1) ?? agora.toISOString();

  const entradas = itens.map((item) => {
    const ultima = item.atualizacoes.at(-1);

    return [
      '  <entry>',
      `    <id>urn:uuid:${item.id}</id>`,
      `    <title>${xml(item.titulo)}</title>`,
      `    <updated>${ultima?.criadoEm ?? item.criadoEm}</updated>`,
      `    <published>${item.criadoEm}</published>`,
      `    <category term="${xml(item.tipo)}"/>`,
      `    <summary>${xml(`${item.estado}: ${ultima?.mensagem ?? ''}`)}</summary>`,
      '  </entry>',
    ].join('\n');
  });

  return [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<feed xmlns="http://www.w3.org/2005/Atom">',
    `  <id>${xml(link)}</id>`,
    `  <title>${xml(titulo)}</title>`,
    `  <link href="${xml(link)}"/>`,
    `  <updated>${atualizadoEm}</updated>`,
    ...entradas,
    '</feed>',
  ].join('\n');
}

/**
 * Limpeza de hora em hora (`crm.worker`): checagens além da retenção.
 */
export function purgarChecagens() {
  return purgarChecagensAntigas(TEMPOS_STATUS.RETENCAO_CHECAGENS_DIAS);
}
