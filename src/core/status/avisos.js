/**
 * @file Avisos da página de status por e-mail (M6 da sprint de negócio, decisões do dono em
 * 12/12): confirmação dupla da inscrição; só quem confirmou recebe; avisam o incidente
 * aberto, cada atualização e o resolvido, e a manutenção agendada e iniciada. A mudança
 * automática de componente não avisa. Tudo passa pela fila dos e-mails da plataforma, com
 * uma chave por evento e inscrito: o aviso repetido não duplica.
 */
import { PROPOSITO_LINK } from '#core/email/constants.js';
import { enfileirarEmails } from '#core/email/fila.js';
import { contarEmails } from '#core/email/fila.repository.js';
import { assinarLink, linkDoFront, linksConfigurados } from '#core/email/links.js';
import { diaCivilNoFuso } from '#shared/validators/index.js';

import {
  AVISOS_STATUS,
  ESTADO_MANUTENCAO,
  LIMITES_INSCRICAO,
  TEMPOS_STATUS,
  TIPO_INCIDENTE,
} from './constants.js';
import { registrarDestino } from './destinos.js';
import { listarInscritosConfirmados, listarManutencoesIniciadas } from './status.repository.js';

/**
 * @typedef {{
 *   id: string, tipo: string, titulo: string, estado: string, componentes: string[],
 *   inicioPrevisto: string | null, fimPrevisto: string | null,
 *   atualizacoes: { estado: string, mensagem: string }[],
 * }} IncidenteDoAviso
 */

const ROTULO_DO_ESTADO = Object.freeze({
  investigando: 'Investigando',
  identificado: 'Causa identificada',
  monitorando: 'Monitorando',
  resolvido: 'Resolvido',
  agendada: 'Agendada',
  em_andamento: 'Em andamento',
  concluida: 'Concluída',
});

/** @param {string | null} iso */
const horarioDeBrasilia = (iso) =>
  iso
    ? `${new Intl.DateTimeFormat('pt-BR', {
        timeZone: AVISOS_STATUS.FUSO,
        dateStyle: 'short',
        timeStyle: 'short',
      }).format(new Date(iso))} (horário de Brasília)`
    : '';

/**
 * Assunto do aviso: o que aconteceu, pelo tipo e pelo estado.
 *
 * @param {IncidenteDoAviso} incidente
 * @param {'criado' | 'atualizado' | 'iniciada'} acao
 */
function assuntoDoAviso(incidente, acao) {
  const manutencao = incidente.tipo === TIPO_INCIDENTE.MANUTENCAO;
  let oQue = 'Atualização';

  if (acao === 'iniciada') {
    oQue = 'Manutenção iniciada';
  } else if (acao === 'criado') {
    oQue = manutencao ? 'Manutenção agendada' : 'Incidente';
  } else if (incidente.estado === ESTADO_MANUTENCAO.CONCLUIDA) {
    oQue = 'Manutenção concluída';
  } else if (incidente.estado === 'resolvido') {
    oQue = 'Resolvido';
  }

  return `${AVISOS_STATUS.PREFIXO_ASSUNTO} ${oQue}: ${incidente.titulo}`.slice(0, AVISOS_STATUS.ASSUNTO_MAX);
}

/** @param {IncidenteDoAviso} incidente */
function textoDoAviso(incidente) {
  const ultima = incidente.atualizacoes.at(-1);
  const linhas = [
    ultima?.mensagem,
    `Situação: ${ROTULO_DO_ESTADO[incidente.estado] ?? incidente.estado}`,
    `Afeta: ${incidente.componentes.join(', ')}`,
  ];

  if (incidente.tipo === TIPO_INCIDENTE.MANUTENCAO) {
    linhas.push(
      `Janela: de ${horarioDeBrasilia(incidente.inicioPrevisto)} a ${horarioDeBrasilia(incidente.fimPrevisto)}`,
    );
  }

  return linhas.filter(Boolean).join('\n');
}

/**
 * Um e-mail por inscrito confirmado, cada um com o próprio descadastro.
 * Sem a chave dos links, nada sai (não há como descadastrar).
 *
 * @param {IncidenteDoAviso} incidente
 * @param {'criado' | 'atualizado' | 'iniciada'} acao
 * @param {string} marco  parte da chave: a contagem de atualizações, ou `iniciada`
 */
async function avisarInscritos(incidente, acao, marco) {
  if (!linksConfigurados()) {
    console.warn('[status] aviso por e-mail sem EMAIL_TOKEN_KEY: nada enfileirado');

    return 0;
  }

  const inscritos = await listarInscritosConfirmados();
  const assunto = assuntoDoAviso(incidente, acao);
  const texto = textoDoAviso(incidente);
  const botao = {
    url: linkDoFront(`${AVISOS_STATUS.CAMINHO_INCIDENTE}/${incidente.id}`),
    rotulo: 'Ver na página de status',
  };

  return enfileirarEmails(
    inscritos.map((inscrito) => ({
      chave: `status:${incidente.id}:${marco}:${inscrito.id}`,
      para: inscrito.email,
      assunto,
      texto,
      botao,
      rodape: 'Você recebe este aviso porque se inscreveu na página de status da Matiz.',
      descadastroUrl: linkDoFront(
        AVISOS_STATUS.CAMINHO_DESCADASTRO,
        assinarLink(PROPOSITO_LINK.STATUS_DESCADASTRO, inscrito.id),
      ),
    })),
  );
}

const PREFIXO_CONFIRMACAO = 'status-confirmar:';

/** @param {string} incidenteId */
const prefixoDoInicio = (incidenteId) => `status:${incidenteId}:iniciada:`;

/**
 * O aviso "manutenção iniciada" já saiu (pelo job ou pela publicação do
 * MASTER)? A chave é a mesma nos dois caminhos.
 *
 * @param {string} incidenteId
 */
const inicioJaAvisado = async (incidenteId) =>
  (await contarEmails({ prefixoDaChave: prefixoDoInicio(incidenteId) })) > 0;

/**
 * O MASTER publicou: a manutenção que está em andamento e ainda não teve o
 * aviso de início recebe esse aviso (com a chave do job, que então não repete).
 *
 * @param {IncidenteDoAviso} incidente
 * @param {'criado' | 'atualizado'} acao
 */
async function avisarPublicacao(incidente, acao) {
  const comecou =
    incidente.tipo === TIPO_INCIDENTE.MANUTENCAO && incidente.estado === ESTADO_MANUTENCAO.EM_ANDAMENTO;

  if (comecou && !(await inicioJaAvisado(incidente.id))) {
    return avisarInscritos(incidente, 'iniciada', 'iniciada');
  }

  return avisarInscritos(incidente, acao, String(incidente.atualizacoes.length));
}

let registrado = false;

/**
 * Liga o aviso por e-mail como destino da página de status (uma vez por
 * processo: o app de teste é montado várias vezes).
 */
export function registrarAvisosPorEmail() {
  if (registrado) {
    return;
  }

  registrarDestino({
    nome: 'email',
    publicar: async (evento) => {
      if (evento.tipo !== 'incidente') {
        return;
      }

      await avisarPublicacao(/** @type {IncidenteDoAviso} */ (evento.incidente), evento.acao);
    },
  });

  registrado = true;
}

/**
 * A manutenção agendada entrou na janela: avisa uma vez (a chave é do
 * incidente). Roda no worker, junto da fila.
 *
 * @param {Date} [agora]
 * @param {{ incidenteIds?: string[] }} [filtro]  só estas manutenções (o resto do banco fica de fora)
 * @returns {Promise<number>} e-mails enfileirados
 */
export async function avisarManutencoesIniciadas(agora = new Date(), { incidenteIds } = {}) {
  let total = 0;

  for (const linha of await listarManutencoesIniciadas(
    agora,
    AVISOS_STATUS.MANUTENCOES_POR_RODADA,
    incidenteIds,
  )) {
    // Já avisada: não refaz a lista de inscritos a cada rodada da janela.
    if (await inicioJaAvisado(linha.id)) {
      continue;
    }

    total += await avisarInscritos(
      {
        id: linha.id,
        tipo: linha.tipo,
        titulo: linha.titulo,
        estado: ESTADO_MANUTENCAO.EM_ANDAMENTO,
        componentes: linha.componentes,
        inicioPrevisto: linha.inicio_previsto?.toISOString() ?? null,
        fimPrevisto: linha.fim_previsto?.toISOString() ?? null,
        atualizacoes: [{ estado: ESTADO_MANUTENCAO.EM_ANDAMENTO, mensagem: 'A manutenção começou.' }],
      },
      'iniciada',
      'iniciada',
    );
  }

  return total;
}

/**
 * O e-mail de confirmação da inscrição (no máximo um por dia por inscrição:
 * não serve para encher a caixa de um terceiro).
 *
 * @param {{ id: string, email: string }} inscricao
 * @param {Date} agora
 */
export async function enfileirarConfirmacao(inscricao, agora) {
  const umaHoraAtras = new Date(agora.getTime() - TEMPOS_STATUS.MS_POR_HORA);

  if (
    (await contarEmails({ prefixoDaChave: PREFIXO_CONFIRMACAO, desde: umaHoraAtras })) >=
    LIMITES_INSCRICAO.CONFIRMACOES_POR_HORA
  ) {
    console.warn('[status] teto de confirmações por hora atingido: confirmação não enfileirada');

    return 0;
  }

  const token = assinarLink(PROPOSITO_LINK.STATUS_CONFIRMAR, inscricao.id, {
    validadeMs: AVISOS_STATUS.CONFIRMACAO_VALIDADE_MS,
    agora,
  });

  return enfileirarEmails(
    [
      {
        chave: `${PREFIXO_CONFIRMACAO}${inscricao.id}:${diaCivilNoFuso(agora, 'UTC')}`,
        para: inscricao.email,
        assunto: `${AVISOS_STATUS.PREFIXO_ASSUNTO} Confirme sua inscrição`,
        texto:
          'Recebemos um pedido para avisar este e-mail sobre incidentes e manutenções da Matiz. Para começar a receber, confirme pelo botão abaixo. Se não foi você, ignore esta mensagem.',
        botao: { url: linkDoFront(AVISOS_STATUS.CAMINHO_CONFIRMAR, token), rotulo: 'Confirmar inscrição' },
        rodape: 'Sem a confirmação, este e-mail não recebe nenhum aviso. O link vale 7 dias.',
      },
    ],
    { agora },
  );
}
