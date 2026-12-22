/**
 * @file Liberação das ferramentas do bot por tenant (S2-A01, C13) e a tela de autonomia do dono
 * (S2-A08, S2-A10): o catálogo com a autonomia que o dono escolheu ("Nunca faz", "Pede minha
 * aprovação", "Faz sozinho"), o teto de cada ação explicado, o histórico de quem mudou, o modo
 * observação e o teto de desconto. Sem escolha, a ferramenta fica desligada (default-deny, como
 * as ações do BOT no C2). S3-A07 (SOM-04): o nível "Bloqueado" (transborda) e os assuntos com
 * nível próprio, "Informar preço" e "Dar desconto", que sem escolha valem como antes.
 * @layer service
 */
import {
  lerConfiguracao,
  obterConfiguracao,
  salvarConfiguracao,
} from '#core/configuracao-tenant/configuracao-tenant.service.js';
import { erroDeValidacao, erroNaoEncontrado } from '#core/errors/app-error.js';

import {
  gravarAutonomiaDoTenant,
  lerAutonomiasDoTenant,
  listarHistoricoDeAutonomia,
} from '../adapters/ferramentas.repository.js';
import { DEFINICOES_DOS_ASSUNTOS, obterAssunto } from '../assuntos.js';
import { listarFerramentas, obterFerramenta } from '../catalogo.js';
import { CHAVES_DO_MOTOR, CONFIGURACOES_DO_MOTOR } from '../configuracoes.js';
import { AUTONOMIAS, ORDEM_DAS_AUTONOMIAS, PREFIXO_DO_LOG } from '../constants.js';
import { menorAutonomia } from '../definicao.js';
import {
  BLOQUEIOS_DA_ACAO,
  LIMITES_DO_TETO,
  NIVEL_PADRAO,
  textosDaAcao,
  TIPOS_DO_ITEM,
} from '../textos-do-dono.js';
import { tetoDefinido } from '../valores.js';

/** Texto padrão quando a ferramenta tem `confirmacaoObrigatoria` e nenhum texto próprio. */
const CASOS_QUE_PEDEM_APROVACAO =
  'Alguns pedidos desta ação sempre pedem sua aprovação, mesmo em "Faz sozinho".';

export const MENSAGENS_DA_AUTONOMIA = Object.freeze({
  ACIMA_DO_TETO:
    'Esta ferramenta sempre pede aprovação. Escolha "Pede minha aprovação" ou "Nunca faz"',
  SEM_TETO_DE_DESCONTO: 'Defina um teto de desconto para liberar esta ação',
  NIVEL_DO_ASSUNTO: 'Este nível não está disponível para este assunto',
  ASSUNTO_SEM_TETO: 'Defina um teto de desconto para o bot dar desconto sozinho',
});

/** Os níveis de uma ferramenta, do mais livre ao mais restrito (o teto é dito à parte). */
const NIVEIS_DA_FERRAMENTA = Object.freeze([...ORDEM_DAS_AUTONOMIAS].reverse());

/**
 * @typedef {{ tenantId: string, usuarioId: string, papel: string, origem: 'usuario' }} AtorDoDono
 */

/**
 * Por que o teto da ação é `sombra` (ou `null` se chega a "Faz sozinho").
 *
 * @param {{ reversivel: boolean, autonomiaMaxima: string }} ferramenta
 */
function limiteDoTeto(ferramenta) {
  if (!ferramenta.reversivel) {
    return LIMITES_DO_TETO.IRREVERSIVEL;
  }

  return ferramenta.autonomiaMaxima === AUTONOMIAS.AUTONOMO
    ? null
    : LIMITES_DO_TETO.SEMPRE_PEDE_APROVACAO;
}

/**
 * O modo observação do tenant: `true` = o bot não responde nem age, só registra o que faria.
 *
 * @param {string} tenantId
 */
export async function modoObservacaoLigado(tenantId) {
  const valor = /** @type {{ ligado?: boolean }} */ (
    await lerConfiguracao(tenantId, CHAVES_DO_MOTOR.MODO_OBSERVACAO)
  );

  return valor?.ligado === true;
}

/**
 * Valor, data e autor de uma chave da configuração por tenant. Se a leitura falha (ex.: processo
 * sem os módulos registrados), a tela mostra o padrão de fábrica em vez de quebrar a lista das
 * ações; gravar continua exigindo a chave.
 *
 * @param {string} tenantId
 * @param {string} chave
 */
async function lerChave(tenantId, chave) {
  try {
    const { valor, atualizadoEm, atualizadoPor } = await obterConfiguracao(tenantId, chave);

    return { valor: /** @type {any} */ (valor), atualizadoEm, atualizadoPor };
  } catch (erro) {
    console.warn(
      `${PREFIXO_DO_LOG} configuração ${chave} não lida (tenant ${tenantId}): ${/** @type {Error} */ (erro)?.name ?? 'erro'}`,
    );

    const padrao = CONFIGURACOES_DO_MOTOR.find((item) => item.id === chave)?.padroes.generico;

    return { valor: /** @type {any} */ (padrao), atualizadoEm: null, atualizadoPor: null };
  }
}

/**
 * S3-A07: o assunto como item da tela. Sem escolha, vale o comportamento de antes: "Faz sozinho"
 * (o desconto só até o teto); sem teto, nenhum desconto sai sozinho, então a tela mostra "Pede
 * minha aprovação", que é o que acontece (`padrao: true` diz que o dono ainda não escolheu).
 *
 * @param {(typeof DEFINICOES_DOS_ASSUNTOS)[number]} assunto
 * @param {Map<string, string>} autonomias
 * @param {boolean} comTeto
 */
function itemDoAssunto(assunto, autonomias, comTeto) {
  const textos = textosDaAcao({ nome: assunto.nome, descricao: assunto.nome });
  const escolhida = autonomias.get(assunto.nome);
  const valida = typeof escolhida === 'string' && assunto.niveis.includes(escolhida);
  const semTeto = assunto.exigeTeto && !comTeto;
  const padrao = semTeto ? AUTONOMIAS.SOMBRA : AUTONOMIAS.AUTONOMO;

  return {
    nome: assunto.nome,
    descricao: textos.explicacao,
    modulo: null,
    feature: null,
    acaoC2: null,
    reversivel: true,
    autonomiaPadrao: AUTONOMIAS.AUTONOMO,
    autonomiaMaxima: AUTONOMIAS.AUTONOMO,
    autonomia: valida ? escolhida : padrao,
    titulo: textos.titulo,
    explicacao: textos.explicacao,
    limite: null,
    casosQuePedemAprovacao: textos.casosQuePedemAprovacao,
    concedeDesconto: false,
    bloqueio: null,
    tipo: TIPOS_DO_ITEM.ASSUNTO,
    niveis: NIVEIS_DA_FERRAMENTA.filter((nivel) => assunto.niveis.includes(nivel)),
    padrao: !valida,
    semTetoParaFazerSozinho: semTeto,
  };
}

/**
 * PUT de um assunto (S3-A07): só os níveis que ele aceita; "Faz sozinho" no desconto exige teto.
 *
 * @param {string} tenantId
 * @param {(typeof DEFINICOES_DOS_ASSUNTOS)[number]} assunto
 * @param {{ autonomia: string, usuarioId: string }} escolha
 */
async function definirNivelDoAssunto(tenantId, assunto, { autonomia, usuarioId }) {
  if (!assunto.niveis.includes(autonomia)) {
    throw erroDeValidacao('autonomia', MENSAGENS_DA_AUTONOMIA.NIVEL_DO_ASSUNTO);
  }

  if (
    assunto.exigeTeto &&
    autonomia === AUTONOMIAS.AUTONOMO &&
    !tetoDefinido(
      /** @type {any} */ (await lerConfiguracao(tenantId, CHAVES_DO_MOTOR.TETO_DE_DESCONTO)),
    )
  ) {
    throw erroDeValidacao('autonomia', MENSAGENS_DA_AUTONOMIA.ASSUNTO_SEM_TETO);
  }

  await gravarAutonomiaDoTenant(tenantId, {
    ferramenta: assunto.nome,
    autonomia,
    usuarioId,
    padrao: null,
  });

  return listarConfiguracaoDeFerramentas(tenantId);
}

/**
 * GET: as ferramentas registradas com a autonomia do tenant (já limitada pelo teto), o porquê do
 * teto, o modo observação e o teto de desconto.
 *
 * @param {string} tenantId
 */
export async function listarConfiguracaoDeFerramentas(tenantId) {
  const [autonomias, observacao, teto] = await Promise.all([
    lerAutonomiasDoTenant(tenantId),
    lerChave(tenantId, CHAVES_DO_MOTOR.MODO_OBSERVACAO),
    lerChave(tenantId, CHAVES_DO_MOTOR.TETO_DE_DESCONTO),
  ]);
  const comTeto = tetoDefinido(teto.valor);

  return {
    itens: [
      ...listarFerramentas().map((ferramenta) => {
        const textos = textosDaAcao(ferramenta);
        const temConfirmacao = typeof ferramenta.confirmacaoObrigatoria === 'function';

        return {
          nome: ferramenta.nome,
          descricao: ferramenta.descricao,
          modulo: ferramenta.modulo,
          feature: ferramenta.feature,
          acaoC2: ferramenta.acaoC2,
          reversivel: ferramenta.reversivel,
          autonomiaPadrao: ferramenta.autonomiaPadrao,
          autonomiaMaxima: ferramenta.autonomiaMaxima,
          autonomia: menorAutonomia(
            autonomias.get(ferramenta.nome) ?? AUTONOMIAS.DESLIGADO,
            ferramenta.autonomiaMaxima,
          ),
          titulo: textos.titulo,
          explicacao: textos.explicacao,
          limite: limiteDoTeto(ferramenta),
          casosQuePedemAprovacao:
            textos.casosQuePedemAprovacao ?? (temConfirmacao ? CASOS_QUE_PEDEM_APROVACAO : null),
          concedeDesconto: ferramenta.concedeDesconto,
          bloqueio:
            ferramenta.concedeDesconto && !comTeto ? BLOQUEIOS_DA_ACAO.SEM_TETO_DE_DESCONTO : null,
          tipo: TIPOS_DO_ITEM.FERRAMENTA,
          niveis: NIVEIS_DA_FERRAMENTA,
        };
      }),
      // S3-A07: os assuntos com nível próprio, depois das ações.
      ...DEFINICOES_DOS_ASSUNTOS.map((assunto) => itemDoAssunto(assunto, autonomias, comTeto)),
    ],
    observacao: {
      ligado: observacao.valor?.ligado === true,
      atualizadoEm: observacao.atualizadoEm,
      atualizadoPor: observacao.atualizadoPor,
    },
    tetoDeDesconto: {
      percentualMaximo: teto.valor?.percentualMaximo ?? null,
      porProduto: teto.valor?.porProduto ?? [],
      atualizadoEm: teto.atualizadoEm,
      atualizadoPor: teto.atualizadoPor,
    },
  };
}

/**
 * PUT: troca a autonomia de uma ferramenta (ou de um assunto, S3-A07) e grava o histórico. Acima
 * do teto dela: 400. Ação de desconto sem teto de desconto definido só aceita "Nunca faz" ou
 * "Bloqueado": 400 que ensina.
 *
 * @param {string} tenantId
 * @param {string} nome
 * @param {{ autonomia: string, usuarioId: string }} escolha
 */
export async function definirAutonomiaDaFerramenta(tenantId, nome, { autonomia, usuarioId }) {
  const assunto = obterAssunto(nome);

  if (assunto) {
    return definirNivelDoAssunto(tenantId, assunto, { autonomia, usuarioId });
  }

  const ferramenta = obterFerramenta(nome);

  if (!ferramenta) {
    throw erroNaoEncontrado('Ferramenta não encontrada');
  }

  const acimaDoTeto =
    ORDEM_DAS_AUTONOMIAS.indexOf(autonomia) >
    ORDEM_DAS_AUTONOMIAS.indexOf(ferramenta.autonomiaMaxima);

  if (acimaDoTeto) {
    throw erroDeValidacao('autonomia', MENSAGENS_DA_AUTONOMIA.ACIMA_DO_TETO);
  }

  // "Bloqueado" nunca executa: não precisa de teto (S3-A07).
  if (
    ferramenta.concedeDesconto &&
    autonomia !== AUTONOMIAS.DESLIGADO &&
    autonomia !== AUTONOMIAS.BLOQUEADO &&
    !tetoDefinido(
      /** @type {any} */ (await lerConfiguracao(tenantId, CHAVES_DO_MOTOR.TETO_DE_DESCONTO)),
    )
  ) {
    throw erroDeValidacao('autonomia', MENSAGENS_DA_AUTONOMIA.SEM_TETO_DE_DESCONTO);
  }

  await gravarAutonomiaDoTenant(tenantId, { ferramenta: nome, autonomia, usuarioId });

  return listarConfiguracaoDeFerramentas(tenantId);
}

/**
 * GET do histórico: quem mudou o nível de cada ação e quando (append-only).
 *
 * @param {string} tenantId
 * @param {{ limite: number }} consulta
 */
export async function listarHistoricoDaAutonomia(tenantId, { limite }) {
  const linhas = await listarHistoricoDeAutonomia(tenantId, { limite });

  return {
    itens: linhas.map((linha) => ({
      id: linha.id,
      ferramenta: linha.ferramenta,
      // Sem linha antes: a ferramenta valia `desligado`; o assunto, o padrão (S3-A07).
      de: linha.de ?? (obterAssunto(linha.ferramenta) ? NIVEL_PADRAO : AUTONOMIAS.DESLIGADO),
      para: linha.para,
      por: linha.usuarioId ? { id: linha.usuarioId, nome: linha.usuarioNome } : null,
      em: new Date(linha.em).toISOString(),
    })),
  };
}

/**
 * PUT do modo observação (só o dono; versionado pela configuração por tenant).
 *
 * @param {AtorDoDono} ator
 * @param {{ ligado: boolean }} valor
 */
export async function definirModoObservacao(ator, { ligado }) {
  await salvarConfiguracao(ator.tenantId, CHAVES_DO_MOTOR.MODO_OBSERVACAO, { ligado }, ator);

  return listarConfiguracaoDeFerramentas(ator.tenantId);
}

/**
 * PUT do teto de desconto (só o dono; o esquema da chave valida 0 a 100 com até 2 casas).
 *
 * @param {AtorDoDono} ator
 * @param {{ percentualMaximo: number | null, porProduto?: unknown[] }} valor
 */
export async function definirTetoDeDesconto(ator, valor) {
  await salvarConfiguracao(ator.tenantId, CHAVES_DO_MOTOR.TETO_DE_DESCONTO, valor, ator);

  return listarConfiguracaoDeFerramentas(ator.tenantId);
}
