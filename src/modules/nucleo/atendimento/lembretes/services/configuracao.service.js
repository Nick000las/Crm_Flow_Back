/**
 * @file Configuração dos lembretes da agenda pelo dono (S2-B06 e S2-B07): a janela do lembrete, a
 * confirmação, os templates de utilidade aprovados pela Meta (nome, idioma, variáveis tipadas) e a
 * anamnese antes da consulta (padrão do tenant e por serviço).
 */
import {
  gravarConfiguracao,
  lerConfiguracao,
  lerConfirmacaoPadraoDoTenant,
  listarAnamnesePorServico,
} from '../adapters/lembretes.repository.js';
import {
  ANTECEDENCIAS_DO_LEMBRETE,
  LIMITES_DOS_LEMBRETES as L,
  TIPOS_DE_LEMBRETE,
  VARIAVEIS_POR_TIPO,
} from '../constants.js';
import { configuracaoPadrao } from '../regras.js';
import { TEMPLATES_SUGERIDOS } from '../templates-sugeridos.js';

/** @param {any} linha */
function paraAConfiguracao(linha) {
  if (!linha) {
    return configuracaoPadrao();
  }

  const templates = linha.templates ?? {};
  const doTipo = (tipo) => {
    const template = templates[tipo];

    return template
      ? {
          nome: template.nome,
          idioma: template.idioma,
          variaveis: template.variaveis ?? [],
          comBotoes: template.comBotoes === true,
        }
      : null;
  };

  return {
    lembrete: linha.lembrete_antecedencia,
    confirmacaoAtiva: linha.confirmacao_ativa,
    templates: {
      confirmacao: doTipo(TIPOS_DE_LEMBRETE.CONFIRMACAO),
      lembrete: doTipo(TIPOS_DE_LEMBRETE.LEMBRETE),
      anamnese: doTipo(TIPOS_DE_LEMBRETE.ANAMNESE),
    },
    anamnesePadrao: linha.anamnese_formulario_id
      ? {
          formularioId: linha.anamnese_formulario_id,
          antecedenciaHoras: linha.anamnese_antecedencia_horas,
        }
      : null,
    configuradoPorId: linha.configurado_por_id ?? null,
  };
}

/**
 * A configuração do tenant (sem linha: o padrão do código, com a confirmação conforme o tenant) e a
 * anamnese por serviço.
 *
 * @param {string} tenantId
 */
export async function carregarConfiguracao(tenantId) {
  const [linha, servicos] = await Promise.all([
    lerConfiguracao(tenantId),
    listarAnamnesePorServico(tenantId),
  ]);

  const configuracao = paraAConfiguracao(linha);

  if (!linha) {
    configuracao.confirmacaoAtiva = await lerConfirmacaoPadraoDoTenant(tenantId);
  }

  return { configuracao, servicos, configurada: Boolean(linha) };
}

/**
 * O que a tela precisa: a configuração, o padrão, os limites e os modelos de template para a Meta.
 *
 * @param {string} tenantId
 */
export async function obterConfiguracaoDosLembretes(tenantId) {
  const { configuracao, servicos, configurada } = await carregarConfiguracao(tenantId);

  return {
    configurada,
    configuracao: {
      ...configuracao,
      anamnese: { padrao: configuracao.anamnesePadrao, servicos },
    },
    opcoes: {
      antecedencias: Object.values(ANTECEDENCIAS_DO_LEMBRETE),
      variaveisPorTipo: VARIAVEIS_POR_TIPO,
      horasDaAnamnese: {
        minimo: L.HORAS_MINIMAS_DA_ANAMNESE,
        maximo: L.HORAS_MAXIMAS_DA_ANAMNESE,
      },
    },
    templatesSugeridos: TEMPLATES_SUGERIDOS,
  };
}

/**
 * Grava a configuração inteira (o corpo já passou pelo Zod). Quem salva vira o ator do CRM da
 * anamnese agendada.
 *
 * @param {string} tenantId
 * @param {import('zod').infer<typeof import('../schemas/lembretes.schema.js').configuracaoBodySchema>} corpo
 * @param {string} usuarioId
 */
export async function definirConfiguracaoDosLembretes(tenantId, corpo, usuarioId) {
  await gravarConfiguracao(tenantId, {
    lembrete: corpo.lembrete,
    confirmacaoAtiva: corpo.confirmacaoAtiva,
    templates: corpo.templates,
    anamnesePadrao: corpo.anamnese.padrao,
    servicos: corpo.anamnese.servicos,
    usuarioId,
  });

  return obterConfiguracaoDosLembretes(tenantId);
}
