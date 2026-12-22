/**
 * @file Os avisos da lista de espera (S3-B02, AG-05): quando uma reserva é cancelada ou remarcada,
 * o horário liberado vira uma vaga; a rodada (worker da agenda) pede à agenda os interessados
 * compatíveis na ordem de entrada e avisa um lote por vez, esperando a janela de resposta antes do
 * próximo. Nada é reservado: quem quiser responde na conversa e o bot (ou a equipe) agenda.
 *
 * Regras que valem aqui: a vaga e o aviso são as travas (o mesmo evento não cria duas vagas;
 * ninguém é avisado duas vezes da mesma vaga; uma pessoa espera a resposta de uma vaga por vez,
 * mesmo com duas instâncias do worker); vaga ocupada, sem interessados ou em cima da hora encerra;
 * envio só dentro do horário de atendimento do tenant; opt-out, pessoa arquivada ou anonimizada e
 * contato bloqueado não recebem; fora da janela de 24 h só com o template aprovado do dono (sem
 * ele, o aviso fica `nao_enviado: janela_fechada` e a vez passa ao próximo); o relógio e o
 * provedor de envio são injetáveis.
 */
import { AppError } from '#core/errors/app-error.js';
import { obterApiPublica } from '#core/registry/modules.js';
import { lerFusoDoTenant } from '#modules/nucleo/atendimento/conhecimento/adapters/horario.repository.js';
import { haHumanoDisponivel } from '#modules/nucleo/atendimento/conhecimento/horario.js';
import { TIPOS_DE_ENVIO } from '#modules/nucleo/atendimento/constants.js';
import { janelaEstaAberta } from '#modules/nucleo/atendimento/envio/janela.js';
import { pessoaComContatoBloqueado } from '#modules/nucleo/atendimento/envio/services/envio-automatico.service.js';
import { janelaDaConversaGravada } from '#modules/nucleo/atendimento/envio/services/janela.service.js';
import { provedorPadrao } from '#modules/nucleo/atendimento/lembretes/provedor.js';
import {
  atorDoSistema,
  horarioDoTenant,
  motivoDeNaoReceber,
  nomeDaPessoa,
  tenantAtivo,
} from '#modules/nucleo/atendimento/lembretes/services/lembretes.service.js';
import { TIPOS_DE_ENVIO_AUTOMATICO } from '#modules/nucleo/atendimento/qualidade/constants.js';
import { envioAutomaticoPausado } from '#modules/nucleo/atendimento/qualidade/services/qualidade.service.js';
import { FUSO_HORARIO_PADRAO, HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import {
  buscarConversaDaPessoa,
  encerrarVaga,
  inserirAviso,
  inserirVaga,
  liberarPendentesVencidos,
  listarVagasNaHora,
  pegarVaga,
  pessoaJaAvisadaDaVaga,
  registrarResultadoDoAviso,
  soltarVaga,
  tenantsComVagaNaHora,
} from '../adapters/lista-de-espera.repository.js';
import {
  DEPENDENCIAS_DA_AGENDA,
  ESTADOS_DO_AVISO as E,
  FORMAS_DO_AVISO,
  LIMITES_DA_LISTA_DE_ESPERA as L,
  MOTIVOS_DA_VAGA,
  MOTIVOS_DO_AVISO as M,
  PREFIXO_DO_LOG,
} from '../constants.js';
import { mensagemDoAviso, textoDoAviso } from '../regras.js';
import { carregarConfiguracaoDaListaDeEspera } from './configuracao.service.js';

const MS_POR_MINUTO = 60_000;

/**
 * @typedef {import('#modules/nucleo/atendimento/lembretes/provedor.js').ProvedorDeLembretes} Provedor
 * @typedef {{ agora?: Date, provedor?: Provedor }} Opcoes
 * @typedef {{ entradaId: string, pessoaId: string, servicoNome: string | null,
 *   recursoNome: string, inicio: string, data: string, hora: string }} Interessado
 * @typedef {{ estado: string, motivo?: string | null, forma?: string | null,
 *   conversaId?: string | null, mensagemId?: string | null, responderAte?: Date | null,
 *   enviadoEm?: Date | null }} Resultado
 */

/** @returns {Record<string, (...args: any[]) => Promise<any>>} */
const apiDaAgenda = () => /** @type {any} */ (obterApiPublica(DEPENDENCIAS_DA_AGENDA.MODULO));

/** Código do erro para o log, nunca a mensagem. @param {unknown} erro */
function codigoDoErro(erro) {
  const { name, code } = /** @type {{ name?: unknown, code?: unknown }} */ (erro ?? {});

  return [name, code].filter((parte) => typeof parte === 'string' && parte).join('/') || 'erro';
}

/**
 * O horário liberado vira vaga (evento C1 `agenda.reserva_cancelada` ou `_remarcada`). Horário que
 * já começou não conta. O mesmo evento de novo não cria outra vaga.
 *
 * @param {string} tenantId
 * @param {{ reservaId: string, recursoId: string, servicoId?: string | null,
 *   pessoaId?: string | null, inicio: string | Date, fim: string | Date }} liberado
 * @param {Opcoes} [opcoes]
 * @returns {Promise<{ vagaId: string | null }>}
 */
export async function registrarVagaLiberada(tenantId, liberado, opcoes = {}) {
  const agora = opcoes.agora ?? new Date();
  const inicio = new Date(liberado.inicio);
  const fim = new Date(liberado.fim);

  if (
    !liberado.reservaId ||
    !liberado.recursoId ||
    Number.isNaN(inicio.getTime()) ||
    Number.isNaN(fim.getTime()) ||
    fim <= inicio ||
    inicio <= agora
  ) {
    return { vagaId: null };
  }

  const vaga = await inserirVaga(tenantId, {
    reservaId: liberado.reservaId,
    recursoId: liberado.recursoId,
    servicoId: liberado.servicoId ?? null,
    pessoaId: liberado.pessoaId ?? null,
    inicio,
    fim,
    agora,
  });

  return { vagaId: vaga?.id ?? null };
}

/**
 * Resultado de um erro do envio: a janela que fechou não envia; recusa do canal (4xx) é final; o
 * resto é falha (a vez passa ao próximo, sem repetir o aviso).
 *
 * @param {unknown} erro
 * @returns {Resultado}
 */
function resultadoDoErro(erro) {
  if (erro instanceof AppError && erro.code === ERROR_CODES.JANELA_FECHADA) {
    return { estado: E.NAO_ENVIADO, motivo: M.JANELA_FECHADA };
  }

  if (
    erro instanceof AppError &&
    erro.statusCode >= HTTP_STATUS.BAD_REQUEST &&
    erro.statusCode < HTTP_STATUS.INTERNAL_SERVER_ERROR
  ) {
    return { estado: E.NAO_ENVIADO, motivo: M.REJEITADO_PELO_CANAL };
  }

  console.warn(`${PREFIXO_DO_LOG} aviso não saiu: ${codigoDoErro(erro)}`);

  return { estado: E.FALHOU, motivo: M.ENVIO_FALHOU };
}

/**
 * Decide e envia um aviso cuja trava já é nossa. Nunca lança por regra de negócio: devolve o que
 * gravar.
 *
 * @param {{
 *   tenantId: string, interessado: Interessado,
 *   configuracao: import('../regras.js').ConfiguracaoDaListaDeEspera, agora: Date,
 *   provedor: Provedor,
 * }} pedido
 * @returns {Promise<Resultado>}
 */
async function decidirEEnviar({ tenantId, interessado, configuracao, agora, provedor }) {
  const { pessoaId } = interessado;
  const impedimento = await motivoDeNaoReceber(tenantId, pessoaId);

  if (impedimento) {
    return { estado: E.NAO_ENVIADO, motivo: impedimento };
  }

  if (await pessoaComContatoBloqueado(tenantId, pessoaId)) {
    return { estado: E.NAO_ENVIADO, motivo: M.CONTATO_BLOQUEADO };
  }

  const conversa = await buscarConversaDaPessoa(tenantId, pessoaId);

  if (!conversa) {
    return { estado: E.NAO_ENVIADO, motivo: M.SEM_CONVERSA };
  }

  const base = { conversaId: conversa.id };
  const janelaAberta = janelaEstaAberta(janelaDaConversaGravada(conversa.janelaExpiraEm), agora);

  if (!janelaAberta && !configuracao.template) {
    return { estado: E.NAO_ENVIADO, motivo: M.JANELA_FECHADA, ...base };
  }

  // S3-D04: número em vermelho não manda o template fora da janela (como a janela fechada).
  const pausado = await envioAutomaticoPausado(tenantId, {
    conversaId: conversa.id,
    tipo: TIPOS_DE_ENVIO_AUTOMATICO.LEMBRETE,
    janelaAberta,
  });

  if (pausado) {
    return { estado: E.NAO_ENVIADO, motivo: M.NUMERO_PAUSADO, ...base };
  }

  const ator = await atorDoSistema(tenantId, configuracao.configuradoPorId);
  const contexto = {
    nome: await nomeDaPessoa(tenantId, pessoaId, ator),
    servico: interessado.servicoNome,
    profissional: interessado.recursoNome,
    data: interessado.data,
    hora: interessado.hora,
  };
  const texto = textoDoAviso(contexto);

  try {
    const mensagem = janelaAberta
      ? { tipo: 'texto', texto }
      : mensagemDoAviso(/** @type {any} */ (configuracao.template), contexto);
    const resultado = await provedor.enviar(
      /** @type {any} */ ({
        tenantId,
        conversaId: conversa.id,
        mensagem,
        tipoEnvio: TIPOS_DE_ENVIO.AUTOMACAO,
        usuarioId: null,
        ...(janelaAberta ? {} : { textoRenderizado: texto }),
      }),
    );
    const saiu = !(/** @type {any} */ (resultado).foraDaFila) && resultado.envioEstado !== E.FALHOU;

    if (!saiu) {
      return { estado: E.FALHOU, motivo: M.ENVIO_FALHOU, ...base };
    }

    return {
      estado: E.ENVIADO,
      forma: janelaAberta ? FORMAS_DO_AVISO.TEXTO : FORMAS_DO_AVISO.TEMPLATE,
      mensagemId: resultado.mensagemId ?? null,
      enviadoEm: agora,
      responderAte: new Date(agora.getTime() + configuracao.janelaRespostaMinutos * MS_POR_MINUTO),
      ...base,
    };
  } catch (erro) {
    return { ...resultadoDoErro(erro), ...base };
  }
}

/**
 * Avisa o próximo lote de uma vaga já pega. Devolve o que fazer com a vaga.
 *
 * @param {{
 *   tenantId: string, vaga: import('../adapters/lista-de-espera.repository.js').VagaRow,
 *   configuracao: import('../regras.js').ConfiguracaoDaListaDeEspera, agora: Date,
 *   provedor: Provedor,
 * }} pedido
 * @returns {Promise<{ encerrar?: string, proximaRodadaEm?: Date, rodadas?: number,
 *   enviados: number }>}
 */
async function avisarOProximoLote({ tenantId, vaga, configuracao, agora, provedor }) {
  const { livre, itens } = await apiDaAgenda().interessadosNaVaga(
    tenantId,
    {
      recursoId: vaga.recurso_id,
      servicoId: vaga.servico_id,
      inicio: vaga.inicio,
      fim: vaga.fim,
      excluirPessoaId: vaga.pessoa_id,
      limite: L.INTERESSADOS_LIDOS,
    },
    { agora },
  );

  if (!livre && itens.length === 0) {
    return { encerrar: MOTIVOS_DA_VAGA.PREENCHIDA, enviados: 0 };
  }

  const rodada = vaga.rodadas + 1;
  let enviados = 0;
  let adiados = 0;

  for (const interessado of /** @type {Interessado[]} */ (itens)) {
    if (enviados >= configuracao.lote) {
      break;
    }

    const aviso = await inserirAviso(tenantId, {
      vagaId: vaga.id,
      entradaId: interessado.entradaId,
      pessoaId: interessado.pessoaId,
      rodada,
    });

    if (!aviso) {
      // Já avisada desta vaga: segue. Esperando a resposta de outra vaga: volta a ver depois.
      const jaAvisada = await pessoaJaAvisadaDaVaga(tenantId, {
        vagaId: vaga.id,
        pessoaId: interessado.pessoaId,
      });

      adiados += jaAvisada ? 0 : 1;
      continue;
    }

    /** @type {Resultado} */
    let resultado;

    try {
      resultado = await decidirEEnviar({ tenantId, interessado, configuracao, agora, provedor });
    } catch (erro) {
      console.warn(`${PREFIXO_DO_LOG} aviso ${aviso.id} falhou: ${codigoDoErro(erro)}`);
      resultado = { estado: E.FALHOU, motivo: M.ENVIO_FALHOU };
    }

    await registrarResultadoDoAviso(tenantId, aviso.id, resultado);

    if (resultado.estado === E.ENVIADO) {
      enviados += 1;

      await apiDaAgenda().registrarAvisoDaListaDeEspera(tenantId, {
        entradaId: interessado.entradaId,
        em: agora,
      });
    }
  }

  if (enviados > 0) {
    return {
      enviados,
      rodadas: rodada,
      proximaRodadaEm: new Date(
        agora.getTime() + configuracao.janelaRespostaMinutos * MS_POR_MINUTO,
      ),
    };
  }

  if (adiados > 0) {
    return { enviados, proximaRodadaEm: new Date(agora.getTime() + L.ESPERA_MS) };
  }

  return { encerrar: MOTIVOS_DA_VAGA.SEM_INTERESSADOS, enviados };
}

/**
 * Agora está dentro do horário de atendimento do tenant (ou do padrão, 08:00 às 20:00)?
 *
 * @param {string} tenantId
 * @param {Date} agora
 */
async function abertoNoTenant(tenantId, agora) {
  const fuso = (await lerFusoDoTenant(tenantId)) ?? FUSO_HORARIO_PADRAO;
  const atendimento = await horarioDoTenant(tenantId, fuso, agora);

  return haHumanoDisponivel(atendimento, agora).disponivel;
}

/**
 * Uma rodada de uma vaga: pega a posse, decide e solta (ou encerra). Quem não consegue a posse não
 * faz nada.
 *
 * @param {string} tenantId
 * @param {string} vagaId
 * @param {Opcoes & { horario?: () => Promise<boolean> }} [opcoes]
 * @returns {Promise<{ tentou: boolean, enviados: number, encerrada?: string }>}
 */
export async function processarVaga(tenantId, vagaId, opcoes = {}) {
  const agora = opcoes.agora ?? new Date();
  const provedor = opcoes.provedor ?? provedorPadrao;

  // Quem passou da janela de resposta (ou ficou preso em `tentando`) volta a poder ser avisado.
  await liberarPendentesVencidos(tenantId, {
    agora,
    tentandoAntesDe: new Date(agora.getTime() - L.POSSE_MS),
  });

  const vaga = await pegarVaga(tenantId, vagaId, {
    agora,
    posseAte: new Date(agora.getTime() + L.POSSE_MS),
  });

  if (!vaga) {
    return { tentou: false, enviados: 0 };
  }

  const encerrar = async (/** @type {string} */ motivo) => {
    await encerrarVaga(tenantId, vaga.id, { motivo, em: agora });

    return { tentou: true, enviados: 0, encerrada: motivo };
  };
  const esperar = async (/** @type {number} */ ms) => {
    await soltarVaga(tenantId, vaga.id, { proximaRodadaEm: new Date(agora.getTime() + ms) });

    return { tentou: true, enviados: 0 };
  };

  try {
    const configuracao = await carregarConfiguracaoDaListaDeEspera(tenantId);

    if (!configuracao.avisosAtivos || !(await tenantAtivo(tenantId))) {
      return await encerrar(MOTIVOS_DA_VAGA.DESLIGADO);
    }

    if (
      new Date(vaga.inicio).getTime() - agora.getTime() <
      L.MARGEM_ANTES_DA_VAGA_MIN * MS_POR_MINUTO
    ) {
      return await encerrar(MOTIVOS_DA_VAGA.PASSOU);
    }

    const aberto = await (opcoes.horario ?? (() => abertoNoTenant(tenantId, agora)))();

    if (!aberto) {
      return await esperar(L.ESPERA_MS);
    }

    const decisao = await avisarOProximoLote({ tenantId, vaga, configuracao, agora, provedor });

    if (decisao.encerrar) {
      await encerrarVaga(tenantId, vaga.id, { motivo: decisao.encerrar, em: agora });

      return { tentou: true, enviados: decisao.enviados, encerrada: decisao.encerrar };
    }

    await soltarVaga(tenantId, vaga.id, {
      proximaRodadaEm: /** @type {Date} */ (decisao.proximaRodadaEm),
      rodadas: decisao.rodadas ?? null,
    });

    return { tentou: true, enviados: decisao.enviados };
  } catch (erro) {
    console.warn(`${PREFIXO_DO_LOG} vaga ${vaga.id} (tenant ${tenantId}): ${codigoDoErro(erro)}`);

    return esperar(L.ESPERA_MS);
  }
}

/**
 * Uma rodada de um tenant: libera quem já passou da janela de resposta e trata as vagas na hora,
 * só dentro do horário de atendimento (nunca de madrugada).
 *
 * @param {string} tenantId
 * @param {Opcoes} [opcoes]
 * @returns {Promise<{ vagas: number, enviados: number }>}
 */
export async function processarListaDeEsperaDoTenant(tenantId, opcoes = {}) {
  const agora = opcoes.agora ?? new Date();
  const vagas = await listarVagasNaHora(tenantId, { agora, limite: L.VAGAS_POR_RODADA });
  /** @type {Promise<boolean> | null} */
  let abertoMemo = null;
  const horario = () => (abertoMemo ??= abertoNoTenant(tenantId, agora));
  let enviados = 0;

  for (const { id } of vagas) {
    const resultado = await processarVaga(tenantId, id, { ...opcoes, agora, horario });

    enviados += resultado.enviados;
  }

  return { vagas: vagas.length, enviados };
}

/**
 * A rodada do job (o worker chama a cada minuto): os tenants com vaga na hora. Erro de um tenant
 * não para os outros.
 *
 * @param {Opcoes} [opcoes]
 * @returns {Promise<{ tenants: number, vagas: number, enviados: number, falhas: number }>}
 */
export async function executarRodadaDaListaDeEspera(opcoes = {}) {
  const agora = opcoes.agora ?? new Date();
  const tenants = await tenantsComVagaNaHora(agora);
  const total = { tenants: tenants.length, vagas: 0, enviados: 0, falhas: 0 };

  for (const tenantId of tenants) {
    try {
      const { vagas, enviados } = await processarListaDeEsperaDoTenant(tenantId, {
        ...opcoes,
        agora,
      });

      total.vagas += vagas;
      total.enviados += enviados;
    } catch (erro) {
      total.falhas += 1;
      console.error(`${PREFIXO_DO_LOG} rodada falhou (tenant ${tenantId}): ${codigoDoErro(erro)}`);
    }
  }

  return total;
}
