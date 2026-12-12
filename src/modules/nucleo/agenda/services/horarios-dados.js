/**
 * @file Carrega e confere o que o cálculo de horários livres precisa (recurso, serviço, vínculo,
 * expediente, bloqueios aplicáveis, regra AG-06 e fuso), com erros tipados. Só leitura.
 */
import { listarBloqueiosAplicaveis } from '../adapters/agenda-bloqueios.repository.js';
import { listarExpediente } from '../adapters/agenda-expediente.repository.js';
import { buscarRecurso } from '../adapters/agenda-recursos.repository.js';
import {
  buscarServico,
  listarRecursosDosServicos,
} from '../adapters/agenda-servicos.repository.js';
import { buscarFusoDoTenant } from '../adapters/agenda-tenant.repository.js';
import { LIMITES_AGENDA, TEMPO } from '../constants.js';
import {
  erroFusoDoTenant,
  erroJanelaGrande,
  erroPeriodoInvalido,
  erroRecursoInativo,
  erroRecursoNaoEncontrado,
  erroServicoInativo,
  erroServicoNaoAtendido,
  erroServicoNaoEncontrado,
} from './erros.js';
import { obterRegraEfetiva } from './regras.service.js';

function validarJanela({ de, ate }) {
  if (ate <= de) {
    throw erroPeriodoInvalido('ate');
  }

  if (ate - de > LIMITES_AGENDA.JANELA_MAXIMA_DIAS * TEMPO.MS_POR_DIA) {
    throw erroJanelaGrande(LIMITES_AGENDA.JANELA_MAXIMA_DIAS);
  }
}

/**
 * Tudo o que `calcularHorariosLivres` pede do banco, ou o erro tipado do que está errado.
 *
 * @param {string} tenantId
 * @param {{ recursoId: string, servicoId: string, de: Date, ate: Date }} pedido
 */
export async function carregarDadosDeHorarios(tenantId, { recursoId, servicoId, de, ate }) {
  validarJanela({ de, ate });

  const recurso = await buscarRecurso(tenantId, recursoId);

  if (!recurso) {
    throw erroRecursoNaoEncontrado();
  }

  if (!recurso.ativo) {
    throw erroRecursoInativo();
  }

  const servico = await buscarServico(tenantId, servicoId);

  if (!servico) {
    throw erroServicoNaoEncontrado();
  }

  if (!servico.ativo) {
    throw erroServicoInativo();
  }

  const vinculos = await listarRecursosDosServicos(tenantId, [servicoId]);

  if (!vinculos.some((vinculo) => vinculo.recurso_id === recursoId)) {
    throw erroServicoNaoAtendido();
  }

  const fuso = await buscarFusoDoTenant(tenantId);

  if (!fuso) {
    throw erroFusoDoTenant();
  }

  // O bloqueio da unidade vale também para quem pertence a ela.
  const recursosDoBloqueio = recurso.unidade_id ? [recursoId, recurso.unidade_id] : [recursoId];
  const [expediente, bloqueios, regra] = await Promise.all([
    listarExpediente(tenantId, recursoId),
    listarBloqueiosAplicaveis(tenantId, recursosDoBloqueio, { de, ate }),
    obterRegraEfetiva(tenantId, recursoId),
  ]);

  return {
    fuso,
    servico: {
      duracaoMinutos: servico.duracao_minutos,
      intervaloMinutos: servico.intervalo_minutos,
    },
    expediente: expediente.map((linha) => ({
      diaSemana: linha.dia_semana,
      inicioMinutos: linha.inicio_minutos,
      fimMinutos: linha.fim_minutos,
    })),
    bloqueios,
    regra: {
      antecedenciaMinimaMinutos: regra.antecedenciaMinimaMinutos,
      antecedenciaMaximaDias: regra.antecedenciaMaximaDias,
      limitePorDia: regra.limitePorDia,
    },
  };
}
