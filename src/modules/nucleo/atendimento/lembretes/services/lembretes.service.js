/**
 * @file Os lembretes da agenda (S2-B06 e S2-B07, C14 v1.3): confirmação da reserva, lembrete com
 * botões "Confirmo" e "Quero remarcar" (24 h, 2 h ou os dois) e anamnese, enviada já na confirmação. Um job periódico (no worker
 * da agenda) olha só as reservas CONFIRMADAS que começam numa janela curta (consulta indexada) e
 * envia o que está na hora, pela conversa do cliente: texto ou botões dentro da janela de 24 h e
 * TEMPLATE de utilidade (nome e variáveis do dono) fora dela; sem template, o lembrete fica
 * `nao_enviado: janela_fechada` e volta a tentar até a reserva começar.
 *
 * Regras que valem aqui: idempotência por reserva, tipo e horário (a linha de `lembretes_enviados`
 * é a trava); cancelada ou remarcada antes do envio cancela o lembrete; reserva que já começou não
 * envia; envio só dentro do horário de atendimento do tenant, no fuso dele (nunca de madrugada);
 * opt-out, pessoa arquivada ou anonimizada não recebem; falha de envio repete com espera crescente
 * e desiste depois de algumas tentativas; o relógio e o provedor de envio são injetáveis.
 */
import { AppError } from '#core/errors/app-error.js';
import { obterApiPublica } from '#core/registry/modules.js';
import { featureAtiva } from '#core/tenant/feature-flags.js';
import { moduloAtivo } from '#core/tenant/module-access.js';
import { buscarUsuarioBot } from '#core/tenant/usuario-bot.js';
import { LIMITES_DO_WHATSAPP } from '#modules/nucleo/atendimento/canais/constants.js';
import { lerHorarioGravado } from '#modules/nucleo/atendimento/conhecimento/adapters/horario.repository.js';
import { expandirFeriados } from '#modules/nucleo/atendimento/conhecimento/feriados.js';
import {
  haHumanoDisponivel,
  partesNoFuso,
} from '#modules/nucleo/atendimento/conhecimento/horario.js';
import {
  ATENDIMENTO_FEATURES,
  DEPENDENCIAS_DO_CRM,
  MODULO_ATENDIMENTO,
  TIPOS_DE_ENVIO,
} from '#modules/nucleo/atendimento/constants.js';
import { janelaEstaAberta } from '#modules/nucleo/atendimento/envio/janela.js';
import { pessoaComContatoBloqueado } from '#modules/nucleo/atendimento/envio/services/envio-automatico.service.js';
import { janelaDaConversaGravada } from '#modules/nucleo/atendimento/envio/services/janela.service.js';
import { dataCurta } from '#modules/nucleo/atendimento/formularios/regras.js';
import {
  enviarConviteAgendado,
  situacaoDoFormularioDesde,
} from '#modules/nucleo/atendimento/formularios/services/formularios-da-conversa.service.js';
import { TIPOS_DE_ENVIO_AUTOMATICO } from '#modules/nucleo/atendimento/qualidade/constants.js';
import { envioAutomaticoPausado } from '#modules/nucleo/atendimento/qualidade/services/qualidade.service.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import {
  buscarConversaDaPessoa,
  buscarUsuarioDoTenant,
  cancelarLembretesDaReserva,
  listarLembretesDasReservas,
  listarLembretesRetomaveis,
  pegarLembrete,
  registrarResultado,
  tenantsComAnamneseConfigurada,
  tenantsComLembretePendente,
} from '../adapters/lembretes.repository.js';
import {
  ANTECEDENCIAS_DO_LEMBRETE,
  DEPENDENCIAS_DA_AGENDA,
  ESTADOS_DO_LEMBRETE as E,
  FORMAS_DO_ENVIO,
  LIMITES_DOS_LEMBRETES as L,
  MOTIVOS_COM_NOVA_TENTATIVA,
  MOTIVOS_DO_LEMBRETE as M,
  PREFIXO_DO_LOG,
  TIPOS_DE_LEMBRETE as T,
} from '../constants.js';
import { provedorPadrao } from '../provedor.js';
import {
  anamneseDaReserva,
  comOsDadosDoLocal,
  estaNaHora,
  horarioDeEnvio,
  horasDoLembrete,
  lembretesDaConfiguracao,
  mensagemComBotoes,
  mensagemDeTemplate,
  momentoDoEnvio,
  proximaTentativa,
  textoDaAnamnese,
  textoDaConfirmacao,
  textoDoLembrete,
  textoDoLembreteJaConfirmado,
} from '../regras.js';
import { carregarConfiguracao } from './configuracao.service.js';

const MS_POR_HORA = 3_600_000;
const MS_POR_MINUTO = 60_000;

/** @param {string} tipo */
const ehLembrete = (tipo) => tipo === T.LEMBRETE || tipo === T.LEMBRETE_2H;

/**
 * @typedef {import('../provedor.js').ProvedorDeLembretes} ProvedorDeLembretes
 * @typedef {import('../../../agenda/services/lembretes-da-agenda.service.js').ReservaDoLembrete} Reserva
 * @typedef {import('../adapters/lembretes.repository.js').LinhaDoLembrete} Linha
 * @typedef {{ agora?: Date, provedor?: ProvedorDeLembretes }} Opcoes
 *
 * @typedef {object} Resultado  o que fica gravado na linha
 * @property {string} estado
 * @property {string | null} [motivo]
 * @property {string | null} [forma]
 * @property {string | null} [conversaId]
 * @property {string | null} [mensagemId]
 * @property {string | null} [formularioId]
 * @property {string | null} [linkId]
 * @property {Date | null} [proximaTentativaEm]
 * @property {Date | null} [enviadoEm]
 */

/** @returns {Record<string, (...args: any[]) => Promise<any>>} */
const apiDaAgenda = () => /** @type {any} */ (obterApiPublica(DEPENDENCIAS_DA_AGENDA.MODULO));

/** @returns {Record<string, (...args: any[]) => Promise<any>>} */
const apiDoCrm = () => /** @type {any} */ (obterApiPublica(DEPENDENCIAS_DO_CRM.MODULO));

/** Código do erro para o log, nunca a mensagem. @param {unknown} erro */
function codigoDoErro(erro) {
  const { name, code } = /** @type {{ name?: unknown, code?: unknown }} */ (erro ?? {});

  return [name, code].filter((parte) => typeof parte === 'string' && parte).join('/') || 'erro';
}

/**
 * Os módulos e as flags que o lembrete exige: atendimento com WhatsApp e agenda.
 *
 * @param {string} tenantId
 */
export async function tenantAtivo(tenantId) {
  const [atendimento, agenda, whatsapp, base] = await Promise.all([
    moduloAtivo(tenantId, MODULO_ATENDIMENTO),
    moduloAtivo(tenantId, DEPENDENCIAS_DA_AGENDA.MODULO),
    featureAtiva(tenantId, ATENDIMENTO_FEATURES.CANAL_WHATSAPP),
    featureAtiva(tenantId, DEPENDENCIAS_DA_AGENDA.FEATURE),
  ]);

  return atendimento && agenda && whatsapp && base;
}

/**
 * O horário de atendimento do tenant com o feriado expandido (ou o padrão, 08:00 às 20:00).
 *
 * @param {string} tenantId
 * @param {string} fuso
 * @param {Date} agora
 */
export async function horarioDoTenant(tenantId, fuso, agora) {
  const gravado = await lerHorarioGravado(tenantId);
  const porDia = new Map();

  for (const { dia, inicio, fim } of gravado.intervalos) {
    porDia.set(dia, [...(porDia.get(dia) ?? []), { inicio, fim }]);
  }

  const horario =
    gravado.intervalos.length === 0
      ? null
      : {
          fuso,
          semana: [...porDia.entries()].map(([dia, intervalos]) => ({ dia, intervalos })),
          feriados: expandirFeriados(gravado.feriados, partesNoFuso(agora, fuso).data),
        };

  return horarioDeEnvio(horario, fuso);
}

/**
 * Quem gera o link da anamnese no CRM: o usuário que salvou a configuração (DONO ou MASTER); sem
 * ele, o BOT do tenant. `null` se nenhum existe.
 *
 * @param {string} tenantId
 * @param {string | null} configuradoPorId
 */
export async function atorDoSistema(tenantId, configuradoPorId) {
  if (configuradoPorId) {
    const usuario = await buscarUsuarioDoTenant(tenantId, configuradoPorId);

    if (usuario) {
      return { tenantId, usuarioId: usuario.id, papel: usuario.papel, origem: 'usuario' };
    }
  }

  const botId = await buscarUsuarioBot(tenantId);

  return botId ? { tenantId, usuarioId: botId, papel: ROLES.BOT, origem: 'bot' } : null;
}

/**
 * Nome da pessoa para a saudação. Qualquer falha vira `null` (a mensagem sai sem o nome).
 *
 * @param {string} tenantId
 * @param {string} pessoaId
 * @param {{ tenantId: string, usuarioId: string, papel: string, origem: string } | null} ator
 */
export async function nomeDaPessoa(tenantId, pessoaId, ator) {
  if (!ator) {
    return null;
  }

  try {
    const { campos } = await apiDoCrm().lerContextoPessoa(ator, pessoaId, { campos: ['nome'] });

    return typeof campos?.nome === 'string' ? campos.nome : null;
  } catch (erro) {
    console.warn(`${PREFIXO_DO_LOG} nome não lido (tenant ${tenantId}): ${codigoDoErro(erro)}`);

    return null;
  }
}

/**
 * Pode receber? Opt-out, arquivada e anonimizada não recebem (o CRM diz o motivo).
 *
 * @param {string} tenantId
 * @param {string} pessoaId
 * @returns {Promise<string | null>}  o motivo, ou `null` se pode
 */
export async function motivoDeNaoReceber(tenantId, pessoaId) {
  try {
    const { permitido, motivo } = await apiDoCrm().podeReceberMarketing(tenantId, pessoaId);

    if (permitido) {
      return null;
    }

    return Object.values(M).includes(motivo) ? motivo : M.OPT_OUT;
  } catch (erro) {
    if (erro instanceof AppError && erro.statusCode === HTTP_STATUS.NOT_FOUND) {
      return M.SEM_PESSOA;
    }

    throw erro;
  }
}

/**
 * Com as duas antecedências, o outro lembrete da mesma reserva decide se este ainda sai: o de 24 h
 * não sai depois do de 2 h, e o de 2 h não sai logo atrás do de 24 h (reserva marcada em cima da
 * hora ou horário de envio que juntou os dois). Enquanto o de 24 h está saindo, o de 2 h espera.
 *
 * @param {{ tenantId: string, tipo: string, reserva: Reserva, agora: Date }} pedido
 * @returns {Promise<Resultado | null>}  `null` se pode sair
 */
async function barradoPeloOutroLembrete({ tenantId, tipo, reserva, agora }) {
  const outroTipo = tipo === T.LEMBRETE ? T.LEMBRETE_2H : T.LEMBRETE;
  const inicio = new Date(reserva.inicio).getTime();
  const outro = (await listarLembretesDasReservas(tenantId, [reserva.id])).find(
    (linha) => linha.tipo === outroTipo && new Date(linha.inicio_da_reserva).getTime() === inicio,
  );

  if (tipo === T.LEMBRETE) {
    return outro?.estado === E.ENVIADO ? { estado: E.NAO_ENVIADO, motivo: M.JA_ENVIADA } : null;
  }

  if (inicio - agora.getTime() < L.MARGEM_ANTES_DA_RESERVA_MIN * MS_POR_MINUTO) {
    return { estado: E.NAO_ENVIADO, motivo: M.SEM_HORARIO_DE_ENVIO };
  }

  if (outro?.estado === E.TENTANDO) {
    return {
      estado: E.TENTANDO,
      motivo: null,
      proximaTentativaEm: new Date(agora.getTime() + L.ESPERA_BASE_MS),
    };
  }

  const intervalo = L.INTERVALO_MINIMO_ENTRE_LEMBRETES_H * MS_POR_HORA;

  return outro?.enviado_em && agora.getTime() - new Date(outro.enviado_em).getTime() < intervalo
    ? { estado: E.NAO_ENVIADO, motivo: M.JA_ENVIADA }
    : null;
}

/**
 * Falha que tenta de novo (espera crescente) ou, esgotadas as tentativas, `falhou`.
 *
 * @param {Linha} linha
 * @param {Date} agora
 * @returns {Resultado}
 */
function falhaTransitoria(linha, agora) {
  const tentativas = linha.tentativas + 1;

  if (tentativas >= L.TENTATIVAS) {
    return { estado: E.FALHOU, motivo: M.ENVIO_FALHOU, tentativas };
  }

  return {
    estado: E.TENTANDO,
    motivo: null,
    tentativas,
    proximaTentativaEm: proximaTentativa(tentativas, agora),
  };
}

/** @param {Date} agora @returns {Resultado} */
const aguardandoAJanela = (agora) => ({
  estado: E.NAO_ENVIADO,
  motivo: M.JANELA_FECHADA,
  proximaTentativaEm: new Date(agora.getTime() + L.ESPERA_DA_JANELA_FECHADA_MS),
});

/** Número pausado pela qualidade (S3-D04): espera como a janela fechada. @param {Date} agora */
const aguardandoONumero = (agora) => ({
  ...aguardandoAJanela(agora),
  motivo: M.NUMERO_PAUSADO,
});

/**
 * Resultado de um erro do envio: a janela que fechou volta a tentar; recusa do canal (400, 422)
 * é final; o resto (fila, rede) repete.
 *
 * @param {unknown} erro
 * @param {Linha} linha
 * @param {Date} agora
 * @returns {Resultado}
 */
function resultadoDoErroDeEnvio(erro, linha, agora) {
  if (erro instanceof AppError && erro.code === ERROR_CODES.JANELA_FECHADA) {
    return aguardandoAJanela(agora);
  }

  if (
    erro instanceof AppError &&
    erro.statusCode >= HTTP_STATUS.BAD_REQUEST &&
    erro.statusCode < HTTP_STATUS.INTERNAL_SERVER_ERROR
  ) {
    return { estado: E.NAO_ENVIADO, motivo: M.REJEITADO_PELO_CANAL };
  }

  console.warn(`${PREFIXO_DO_LOG} envio falhou (lembrete ${linha.id}): ${codigoDoErro(erro)}`);

  return falhaTransitoria(linha, agora);
}

/**
 * Manda a mensagem pelo provedor e diz se saiu.
 *
 * @param {ProvedorDeLembretes} provedor
 * @param {object} pedido  o de `enviarMensagem`
 * @returns {Promise<{ saiu: boolean, mensagemId: string | null }>}
 */
async function enviar(provedor, pedido) {
  const resultado = await provedor.enviar(/** @type {any} */ (pedido));
  const saiu = !(/** @type {any} */ (resultado).foraDaFila) && resultado.envioEstado !== 'falhou';

  return { saiu, mensagemId: resultado.mensagemId ?? null };
}

/** @param {{ tipo: string, soAviso: boolean, contexto: import('../regras.js').ContextoDaMensagem }} pedido */
function textoDaMensagem({ tipo, soAviso, contexto }) {
  if (soAviso) {
    return textoDoLembreteJaConfirmado(contexto);
  }

  return ehLembrete(tipo) ? textoDoLembrete(contexto) : textoDaConfirmacao(contexto);
}

/**
 * Decide e envia um lembrete que já foi pego (a linha é nossa). Nunca lança por regra de negócio:
 * devolve o que gravar. Erro inesperado do banco ou do CRM sobe (a rodada trata como falha
 * transitória).
 *
 * @param {{
 *   tenantId: string, tipo: string, linha: Linha, reserva: Reserva,
 *   dados: Awaited<ReturnType<typeof carregarConfiguracao>>, agora: Date,
 *   provedor: ProvedorDeLembretes,
 * }} pedido
 * @returns {Promise<Resultado>}
 */
async function decidirEEnviar({ tenantId, tipo, linha, reserva, dados, agora, provedor }) {
  const { configuracao } = dados;

  if (reserva.estado !== 'confirmada') {
    return { estado: E.CANCELADO, motivo: M.RESERVA_CANCELADA };
  }

  if (new Date(reserva.inicio).getTime() !== new Date(linha.inicio_da_reserva).getTime()) {
    return { estado: E.CANCELADO, motivo: M.RESERVA_REMARCADA };
  }

  if (new Date(reserva.inicio) <= agora) {
    return { estado: E.NAO_ENVIADO, motivo: M.RESERVA_JA_PASSOU };
  }

  if (
    (tipo === T.CONFIRMACAO && !configuracao.confirmacaoAtiva) ||
    (ehLembrete(tipo) && !lembretesDaConfiguracao(configuracao).some(([ligado]) => ligado === tipo))
  ) {
    return { estado: E.NAO_ENVIADO, motivo: M.DESLIGADO };
  }

  const anamnese =
    tipo === T.ANAMNESE ? anamneseDaReserva(configuracao, dados.servicos, reserva.servicoId) : null;

  if (tipo === T.ANAMNESE && !anamnese) {
    return { estado: E.NAO_ENVIADO, motivo: M.DESLIGADO };
  }

  if (!reserva.pessoaId) {
    return { estado: E.NAO_ENVIADO, motivo: M.SEM_PESSOA };
  }

  const impedimento = await motivoDeNaoReceber(tenantId, reserva.pessoaId);

  if (impedimento) {
    return { estado: E.NAO_ENVIADO, motivo: impedimento };
  }

  // Contato bloqueado pela equipe: nada automático sai, e o link nem chega a ser gerado.
  if (await pessoaComContatoBloqueado(tenantId, reserva.pessoaId)) {
    return { estado: E.NAO_ENVIADO, motivo: M.CONTATO_BLOQUEADO };
  }

  if (ehLembrete(tipo) && configuracao.lembrete === ANTECEDENCIAS_DO_LEMBRETE.AS_DUAS) {
    const barrado = await barradoPeloOutroLembrete({ tenantId, tipo, reserva, agora });

    if (barrado) {
      return barrado;
    }
  }

  const conversa = await buscarConversaDaPessoa(tenantId, reserva.pessoaId);

  if (!conversa) {
    return { estado: E.NAO_ENVIADO, motivo: M.SEM_CONVERSA };
  }

  const janelaAberta = janelaEstaAberta(janelaDaConversaGravada(conversa.janelaExpiraEm), agora);
  const template = configuracao.templates[tipo === T.LEMBRETE_2H ? T.LEMBRETE : tipo];

  if (!janelaAberta && !template) {
    return { ...aguardandoAJanela(agora), conversaId: conversa.id };
  }

  // S3-D04: número em vermelho segura o template fora da janela; tenta de novo até a reserva.
  const pausado = await envioAutomaticoPausado(tenantId, {
    conversaId: conversa.id,
    tipo: TIPOS_DE_ENVIO_AUTOMATICO.LEMBRETE,
    janelaAberta,
  });

  if (pausado) {
    return { ...aguardandoONumero(agora), conversaId: conversa.id };
  }

  const ator = await atorDoSistema(tenantId, configuracao.configuradoPorId);
  const contexto = {
    nome: await nomeDaPessoa(tenantId, reserva.pessoaId, ator),
    servico: reserva.servicoNome,
    profissional: reserva.recursoNome,
    endereco: reserva.endereco,
    linkDoMapa: reserva.linkDoMapa,
    instrucoesDePreparo: reserva.instrucoesDePreparo,
    data: reserva.data,
    hora: reserva.hora,
  };
  const base = { conversaId: conversa.id };
  const pedidoBase = {
    tenantId,
    conversaId: conversa.id,
    tipoEnvio: TIPOS_DE_ENVIO.AUTOMACAO,
    usuarioId: null,
  };

  try {
    if (tipo === T.ANAMNESE) {
      return await enviarAnamnese({
        tenantId,
        reserva,
        anamnese: /** @type {{ formularioId: string }} */ (anamnese),
        conversa,
        contexto,
        janelaAberta,
        template,
        ator,
        agora,
        provedor,
        linha,
      });
    }

    // Quem confirmou no de 24 h recebe o de 2 h só como aviso (dentro da janela). Fora dela, o
    // template aprovado é um só, com o texto e os botões dele.
    const soAviso = tipo === T.LEMBRETE_2H && Boolean(reserva.confirmadaPeloClienteEm);
    const comBotoes = ehLembrete(tipo);
    const texto = textoDaMensagem({ tipo, soAviso, contexto });
    // Endereço, mapa e preparo só no texto livre; o template da Meta sai como foi aprovado.
    const { textoMax, corpoInterativoMax } = LIMITES_DO_WHATSAPP;
    const limite = comBotoes && !soAviso ? corpoInterativoMax : textoMax;
    const textoLivre = comOsDadosDoLocal(texto, contexto, limite);
    let mensagem = { tipo: 'texto', texto: textoLivre };
    let forma = FORMAS_DO_ENVIO.TEXTO;

    if (!janelaAberta) {
      mensagem = mensagemDeTemplate({ template, contexto, lembreteId: linha.id, comBotoes });
      forma = FORMAS_DO_ENVIO.TEMPLATE;
    } else if (comBotoes && !soAviso) {
      mensagem = mensagemComBotoes({ texto: textoLivre, lembreteId: linha.id });
      forma = FORMAS_DO_ENVIO.BOTOES;
    }

    const { saiu, mensagemId } = await enviar(provedor, {
      ...pedidoBase,
      mensagem,
      ...(janelaAberta ? {} : { textoRenderizado: texto }),
    });

    return saiu
      ? { estado: E.ENVIADO, forma, mensagemId, enviadoEm: agora, ...base }
      : { ...falhaTransitoria(linha, agora), ...base };
  } catch (erro) {
    return { ...resultadoDoErroDeEnvio(erro, linha, agora), ...base };
  }
}

/**
 * Anamnese: confere se já foi preenchida ou enviada, gera o link pessoal pelo CRM e envia pelo
 * serviço do E02 (que grava o envio da conversa).
 *
 * @param {{
 *   tenantId: string, reserva: Reserva, anamnese: { formularioId: string },
 *   conversa: { id: string }, contexto: import('../regras.js').ContextoDaMensagem,
 *   janelaAberta: boolean, template: import('../regras.js').TemplateDoTenant | null,
 *   ator: { tenantId: string, usuarioId: string, papel: string, origem: string } | null,
 *   agora: Date, provedor: ProvedorDeLembretes, linha: Linha,
 * }} pedido
 * @returns {Promise<Resultado>}
 */
async function enviarAnamnese({
  tenantId,
  reserva,
  anamnese,
  conversa,
  contexto,
  janelaAberta,
  template,
  ator,
  agora,
  provedor,
  linha,
}) {
  const base = { conversaId: conversa.id, formularioId: anamnese.formularioId };
  const situacao = await situacaoDoFormularioDesde({
    tenantId,
    conversaId: conversa.id,
    formularioId: anamnese.formularioId,
    // Várias reservas marcadas em seguida não viram vários links: vale o enviado nas últimas horas.
    desde: new Date(
      Math.min(
        new Date(reserva.criadaEm).getTime(),
        agora.getTime() - L.HORAS_SEM_REPETIR_A_ANAMNESE * MS_POR_HORA,
      ),
    ),
  });

  if (situacao === 'preenchida') {
    return { estado: E.NAO_ENVIADO, motivo: M.JA_PREENCHIDA, ...base };
  }

  if (situacao === 'enviada') {
    return { estado: E.NAO_ENVIADO, motivo: M.JA_ENVIADA, ...base };
  }

  if (!ator) {
    return { estado: E.NAO_ENVIADO, motivo: M.REJEITADO_PELO_CANAL, ...base };
  }

  /** @type {string | null} */
  let formaUsada = null;
  let mensagemIdDoEnvio = null;

  try {
    const resultado = await enviarConviteAgendado({
      tenantId,
      conversaId: conversa.id,
      formularioId: anamnese.formularioId,
      ator,
      montarMensagem: ({ nomeFormulario, url, expiraEm }) => {
        const completo = {
          ...contexto,
          link: url,
          nomeDoFormulario: nomeFormulario,
          validoAte: dataCurta(expiraEm),
        };
        const texto = textoDaAnamnese(completo);

        formaUsada = janelaAberta ? FORMAS_DO_ENVIO.TEXTO : FORMAS_DO_ENVIO.TEMPLATE;

        return janelaAberta
          ? { tipo: 'texto', texto }
          : {
              ...mensagemDeTemplate({
                template: /** @type {any} */ (template),
                contexto: completo,
              }),
              textoRenderizado: texto,
            };
      },
      enviar: async (mensagem) => {
        const { textoRenderizado, ...semTexto } = mensagem;
        const { saiu, mensagemId } = await enviar(provedor, {
          tenantId,
          conversaId: conversa.id,
          mensagem: semTexto,
          ...(textoRenderizado ? { textoRenderizado } : {}),
          tipoEnvio: TIPOS_DE_ENVIO.AUTOMACAO,
          usuarioId: null,
        });

        mensagemIdDoEnvio = mensagemId;

        return { foraDaFila: !saiu, mensagemId };
      },
    });

    return {
      estado: E.ENVIADO,
      forma: formaUsada ?? FORMAS_DO_ENVIO.TEXTO,
      mensagemId: resultado.mensagemId ?? mensagemIdDoEnvio,
      linkId: resultado.linkId,
      enviadoEm: agora,
      ...base,
    };
  } catch (erro) {
    return { ...resultadoDoErroDeEnvio(erro, linha, agora), ...base };
  }
}

/**
 * Pega a linha (posse atômica) e trabalha nela; grava o resultado. Quem não consegue a posse (já
 * enviado, cancelado, final ou em outra instância) não faz nada.
 *
 * @param {{
 *   tenantId: string, tipo: string, reserva: Reserva,
 *   dados: Awaited<ReturnType<typeof carregarConfiguracao>>, agora: Date,
 *   provedor: ProvedorDeLembretes,
 * }} pedido
 * @returns {Promise<{ tentou: boolean, estado?: string, motivo?: string | null }>}
 */
async function tentar({ tenantId, tipo, reserva, dados, agora, provedor }) {
  const linha = await pegarLembrete(tenantId, {
    reservaId: reserva.id,
    tipo,
    inicioDaReserva: new Date(reserva.inicio),
    agora,
    posseAte: new Date(agora.getTime() + L.POSSE_MS),
  });

  if (!linha) {
    return { tentou: false };
  }

  /** @type {Resultado & { tentativas?: number }} */
  let resultado;

  try {
    resultado = await decidirEEnviar({ tenantId, tipo, linha, reserva, dados, agora, provedor });
  } catch (erro) {
    console.warn(
      `${PREFIXO_DO_LOG} lembrete ${linha.id} (tenant ${tenantId}) tentará de novo: ${codigoDoErro(erro)}`,
    );

    resultado = falhaTransitoria(linha, agora);
  }

  await registrarResultado(tenantId, linha.id, resultado);

  return { tentou: true, estado: resultado.estado, motivo: resultado.motivo ?? null };
}

/**
 * Reservas confirmadas que começam na janela, página por página (sem varrer a tabela), e o fuso do
 * negócio.
 *
 * @param {string} tenantId
 * @param {{ de: Date, ate: Date }} janela
 * @returns {Promise<{ fuso: string, itens: Reserva[] }>}
 */
async function reservasDaJanela(tenantId, { de, ate }) {
  /** @type {Reserva[]} */
  const itens = [];
  const vistos = new Set();
  let cursor = de;
  let fuso = '';

  for (let pagina = 0; pagina < L.PAGINAS; pagina += 1) {
    const lida = await apiDaAgenda().reservasParaLembrar(tenantId, {
      de: cursor,
      ate,
      limite: L.PAGINA,
    });

    fuso = lida.fuso;

    for (const item of lida.itens) {
      if (!vistos.has(item.id)) {
        vistos.add(item.id);
        itens.push(item);
      }
    }

    if (lida.itens.length < L.PAGINA) {
      break;
    }

    // O próximo lote recomeça no último instante visto; as que repetem o instante já estão em `vistos`.
    cursor = new Date(new Date(lida.itens.at(-1).inicio).getTime() - 1);
  }

  return { fuso, itens };
}

/**
 * Uma rodada de um tenant: o que está na hora (lembrete e anamnese) e o que voltou a poder tentar
 * (janela fechada, posse vencida, confirmação).
 *
 * @param {string} tenantId
 * @param {Opcoes} [opcoes]
 * @returns {Promise<{ tentados: number, enviados: number }>}
 */
export async function processarLembretesDoTenant(tenantId, opcoes = {}) {
  const agora = opcoes.agora ?? new Date();
  const provedor = opcoes.provedor ?? provedorPadrao;

  if (!(await tenantAtivo(tenantId))) {
    return { tentados: 0, enviados: 0 };
  }

  const dados = await carregarConfiguracao(tenantId);
  const { configuracao } = dados;
  const horasDoLembreteDoTenant = horasDoLembrete(configuracao) ?? 0;
  const horasDeAnamnese = [
    configuracao.anamnesePadrao?.antecedenciaHoras ?? 0,
    ...dados.servicos.filter((s) => s.ativo).map((s) => s.antecedenciaHoras),
  ];
  const horasMaximas = Math.max(horasDoLembreteDoTenant, ...horasDeAnamnese);
  let tentados = 0;
  let enviados = 0;
  /** @type {import('#modules/nucleo/atendimento/conhecimento/horario.js').HorarioDeAtendimento | null} */
  let horarioMemo = null;

  /**
   * Agora está dentro do horário de envio do tenant? (Rodada atrasada não manda de madrugada.)
   *
   * @param {string} fuso
   */
  const abertoAgora = async (fuso) => {
    horarioMemo ??= await horarioDoTenant(tenantId, fuso, agora);

    return haHumanoDisponivel(horarioMemo, agora).disponivel;
  };

  /** @param {{ tentou: boolean, estado?: string }} r */
  const contar = (r) => {
    tentados += r.tentou ? 1 : 0;
    enviados += r.estado === E.ENVIADO ? 1 : 0;
  };

  if (horasMaximas > 0) {
    const ate = new Date(agora.getTime() + (horasMaximas + L.RECUO_MAXIMO_H) * MS_POR_HORA);
    const { fuso, itens: reservas } = await reservasDaJanela(tenantId, { de: agora, ate });
    const horario = (horarioMemo ??= await horarioDoTenant(tenantId, fuso, agora));
    const aberto = await abertoAgora(fuso);
    const linhas = await listarLembretesDasReservas(
      tenantId,
      reservas.map((reserva) => reserva.id),
    );
    const jaTratada = (
      /** @type {string} */ reservaId,
      /** @type {string} */ tipo,
      /** @type {string} */ inicio,
    ) =>
      linhas.some(
        (linha) =>
          linha.reserva_id === reservaId &&
          linha.tipo === tipo &&
          new Date(linha.inicio_da_reserva).getTime() === new Date(inicio).getTime() &&
          (linha.estado === E.ENVIADO ||
            linha.estado === E.CANCELADO ||
            linha.estado === E.FALHOU ||
            (linha.estado === E.NAO_ENVIADO &&
              !MOTIVOS_COM_NOVA_TENTATIVA.includes(linha.motivo ?? ''))),
      );

    for (const reserva of reservas) {
      const inicio = new Date(reserva.inicio);
      const anamnese = anamneseDaReserva(configuracao, dados.servicos, reserva.servicoId);
      /** @type {[string, number][]} */
      const candidatos = [
        ...lembretesDaConfiguracao(configuracao),
        ...(anamnese ? [[T.ANAMNESE, anamnese.antecedenciaHoras]] : []),
      ];

      for (const [tipo, horas] of candidatos) {
        if (jaTratada(reserva.id, tipo, reserva.inicio)) {
          continue;
        }

        const momento = momentoDoEnvio({ inicio, horas, horario });

        if (aberto && estaNaHora({ momento, inicio, agora })) {
          contar(await tentar({ tenantId, tipo, reserva, dados, agora, provedor }));
        }
      }
    }
  }

  const retomaveis = await listarLembretesRetomaveis(tenantId, { agora, limite: L.RETOMADAS });

  if (retomaveis.length > 0) {
    const { fuso, itens } = await apiDaAgenda().reservasPorId(tenantId, {
      ids: [...new Set(retomaveis.map((linha) => linha.reserva_id))],
    });

    for (const linha of retomaveis) {
      const reserva = itens.find((item) => item.id === linha.reserva_id);
      // A confirmação responde na hora; o resto só dentro do horário de envio.
      const podeAgora = linha.tipo === T.CONFIRMACAO || (await abertoAgora(fuso));

      if (reserva && podeAgora) {
        contar(await tentar({ tenantId, tipo: linha.tipo, reserva, dados, agora, provedor }));
      }
    }
  }

  return { tentados, enviados };
}

/**
 * Confirmação da reserva (evento C1 `agenda.reserva_confirmada`): envia agora, uma vez só (a linha
 * é a trava). Fora da janela de 24 h, só com template de confirmação; senão fica `nao_enviado:
 * janela_fechada` e volta a tentar na rodada.
 *
 * @param {string} tenantId
 * @param {string} reservaId
 * @param {Opcoes} [opcoes]
 */
export async function enviarConfirmacaoDaReserva(tenantId, reservaId, opcoes = {}) {
  const agora = opcoes.agora ?? new Date();
  const provedor = opcoes.provedor ?? provedorPadrao;

  if (!(await tenantAtivo(tenantId))) {
    return { tentou: false };
  }

  const { itens } = await apiDaAgenda().reservasPorId(tenantId, { ids: [reservaId] });
  const reserva = itens[0];

  if (!reserva || reserva.estado !== 'confirmada') {
    return { tentou: false };
  }

  const dados = await carregarConfiguracao(tenantId);

  if (!dados.configuracao.confirmacaoAtiva) {
    return { tentou: false };
  }

  return tentar({ tenantId, tipo: T.CONFIRMACAO, reserva, dados, agora, provedor });
}

/**
 * Anamnese logo na confirmação da reserva (S3-A06), uma vez só (a mesma linha que a rodada usa). Sem
 * conversa ainda, não grava nada: a rodada tenta na antecedência configurada, como antes.
 *
 * @param {string} tenantId
 * @param {string} reservaId
 * @param {Opcoes} [opcoes]
 */
export async function enviarAnamneseDaReserva(tenantId, reservaId, opcoes = {}) {
  const agora = opcoes.agora ?? new Date();
  const provedor = opcoes.provedor ?? provedorPadrao;

  if (!(await tenantAtivo(tenantId))) {
    return { tentou: false };
  }

  const { itens } = await apiDaAgenda().reservasPorId(tenantId, { ids: [reservaId] });
  const reserva = itens[0];

  if (!reserva?.pessoaId || reserva.estado !== 'confirmada' || new Date(reserva.inicio) <= agora) {
    return { tentou: false };
  }

  const dados = await carregarConfiguracao(tenantId);

  if (
    !anamneseDaReserva(dados.configuracao, dados.servicos, reserva.servicoId) ||
    !(await buscarConversaDaPessoa(tenantId, reserva.pessoaId))
  ) {
    return { tentou: false };
  }

  return tentar({ tenantId, tipo: T.ANAMNESE, reserva, dados, agora, provedor });
}

/**
 * Cancelada ou remarcada antes do envio: o lembrete que ainda não saiu deixa de sair.
 *
 * @param {string} tenantId
 * @param {string} reservaId
 * @param {{ motivo: 'reserva_cancelada' | 'reserva_remarcada', inicioAnterior?: string | null }} dados
 */
export function cancelarLembretesDaReservaMudada(tenantId, reservaId, { motivo, inicioAnterior }) {
  return cancelarLembretesDaReserva(tenantId, reservaId, {
    motivo,
    inicioDaReserva: inicioAnterior ? new Date(inicioAnterior) : null,
  });
}

/**
 * A rodada do job (o worker chama a cada minuto): os tenants com reserva logo à frente, com
 * anamnese configurada ou com lembrete a tentar de novo. Erro de um tenant não para os outros.
 *
 * @param {Opcoes} [opcoes]
 * @returns {Promise<{ tenants: number, tentados: number, enviados: number, falhas: number }>}
 */
export async function executarRodadaDeLembretes(opcoes = {}) {
  const agora = opcoes.agora ?? new Date();
  const ate = new Date(
    agora.getTime() + (L.HORAS_DA_JANELA_DA_ROTINA + L.RECUO_MAXIMO_H) * MS_POR_HORA,
  );
  const [comReserva, comAnamnese, comPendencia] = await Promise.all([
    apiDaAgenda().tenantsComReservaParaLembrar({ de: agora, ate }),
    tenantsComAnamneseConfigurada(),
    tenantsComLembretePendente(agora),
  ]);
  const tenants = [...new Set([...comReserva, ...comAnamnese, ...comPendencia])];
  const total = { tenants: tenants.length, tentados: 0, enviados: 0, falhas: 0 };

  for (const tenantId of tenants) {
    try {
      const { tentados, enviados } = await processarLembretesDoTenant(tenantId, {
        ...opcoes,
        agora,
      });

      total.tentados += tentados;
      total.enviados += enviados;
    } catch (erro) {
      total.falhas += 1;

      console.error(`${PREFIXO_DO_LOG} rodada falhou (tenant ${tenantId}): ${codigoDoErro(erro)}`);
    }
  }

  return total;
}
