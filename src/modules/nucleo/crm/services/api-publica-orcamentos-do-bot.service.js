/**
 * @file O orçamento pelo bot na API pública do CRM (C3 v3, S2-D04): ler o orçamento vigente da
 * pessoa da conversa (dados mínimos), prever um orçamento com itens do catálogo, montá-lo em
 * rascunho, preparar o envio (o PDF do S2-D03) e marcá-lo como enviado. Nada de regra nova de
 * orçamento: cada função confere o ator (C2), a flag, a visibilidade do negócio (D4) e chama o
 * `orcamentos.service.js` de sempre (mesma conta, mesmo teto, mesmo histórico e evento C1), com o
 * BOT como autor. O preço vem SEMPRE do catálogo: a entrada só tem id e quantidade.
 * @layer service
 */
import { z } from 'zod';

import { lerConfiguracao } from '#core/configuracao-tenant/configuracao-tenant.service.js';
import { AppError, erroNaoEncontrado } from '#core/errors/app-error.js';
import { featureAtiva, garantirFeature } from '#core/tenant/feature-flags.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';
import { percentualParaCentesimos } from '#shared/dinheiro/teto-de-desconto.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import { buscarOportunidadesDaPessoa } from '../adapters/crm-oportunidades.repository.js';
import { buscarStatusDoPipeline } from '../adapters/crm-options.repository.js';
import {
  buscarMarcaDoTenant,
  buscarPessoaDoNegocio,
} from '../adapters/crm-orcamento-pdf.repository.js';
import {
  buscarItensDoCatalogoPorIds,
  listarUltimosOrcamentosDosNegocios,
} from '../adapters/crm-orcamentos.repository.js';
import { listarUsuariosAtivosComPapel } from '../adapters/usuarios.repository.js';
import {
  ACOES_CRM,
  CATEGORIAS_STATUS,
  CHAVE_DA_ETAPA_DO_ACEITE,
  CRM_FEATURES,
  LIMITES_ORCAMENTO,
  MENSAGENS_ORCAMENTO_DO_BOT,
  MOTIVOS_DA_ETAPA_DO_ACEITE,
  MOTIVOS_ORCAMENTO_DO_BOT,
  ORCAMENTO_DO_BOT,
  SITUACOES_GRAVADAS_ORCAMENTO,
  SITUACOES_ORCAMENTO,
} from '../constants.js';
import { idDaPessoaSchema } from '../schemas/api-publica.schema.js';
import { idDoOrcamentoSchema } from '../schemas/orcamentos.schema.js';
import { exigir } from './acoes.service.js';
import { garantirPessoaGravavelPeloBot, validar, validarAtor } from './api-publica.service.js';
import {
  moverEtapaDaOportunidade,
  oportunidadeDoPedido,
} from './api-publica-ferramentas.service.js';
import { fusoDoTenant } from './forecast.service.js';
import { calcularTotais, conferirTeto, somarDias } from './orcamento-calculo.service.js';
import { gerarPdfComLimite, gerarPdfDoOrcamento } from './orcamento-pdf.service.js';
import { marcaDoTenant, nomeDoArquivoDoOrcamento } from './orcamento-pdf-dados.service.js';
import {
  criarOrcamento,
  editarOrcamento,
  hojeDoTenant,
  lerTetoDeDesconto,
  mudarSituacaoDoOrcamento,
  obterOrcamento,
} from './orcamentos.service.js';
import { garantirOportunidadeVisivel, pipelinesOcultos } from './visibilidade-pipeline.service.js';

/**
 * @typedef {import('#core/types/module.js').Ator} Ator
 * @typedef {{
 *   id: string, oportunidadeId: string, numero: number, situacao: string,
 *   validade: string, itens: { nome: string, quantidade: number, totalCentavos: number }[],
 *   subtotalCentavos: number, descontoCentavos: number, totalCentavos: number,
 * }} OrcamentoMinimo  o que o bot pode saber de um orçamento: sem observação, sem dado da pessoa
 */

const PDF_MIME = 'application/pdf';

const itemDoBotSchema = z
  .object({
    catalogoItemId: z.string().uuid(),
    quantidade: z.number().int().min(1).max(ORCAMENTO_DO_BOT.QUANTIDADE_MAXIMA),
  })
  .strict();

const descontoDoBotSchema = z
  .number()
  .refine((valor) => percentualParaCentesimos(valor) !== null, 'Desconto de 0 a 100, 2 casas');

/** A entrada do bot: só ids do catálogo, quantidades e o desconto geral. Nunca preço nem total. */
const orcamentoDoBotSchema = z
  .object({
    itens: z.array(itemDoBotSchema).min(1).max(ORCAMENTO_DO_BOT.ITENS_MAXIMOS),
    descontoGeralPercentual: descontoDoBotSchema.optional(),
  })
  .strict();

const montarDoBotSchema = orcamentoDoBotSchema
  .extend({
    pessoaId: idDaPessoaSchema,
    /** O rascunho que o bot já montou nesta conversa (o atendimento sabe pelo vínculo, 0181). */
    orcamentoId: z.string().uuid().optional(),
    /** O DONO que aprovou a sugestão: só ele libera desconto acima do teto. */
    donoQueAprovou: z.string().uuid().nullable().optional(),
  })
  .strict();

const envioDoBotSchema = z
  .object({ pessoaId: idDaPessoaSchema, orcamentoId: idDoOrcamentoSchema })
  .strict();

const marcarEnvioSchema = z
  .object({ orcamentoId: idDoOrcamentoSchema, versao: z.number().int().min(1) })
  .strict();

/**
 * @param {number} statusCode
 * @param {string} motivo
 * @param {string} mensagem
 */
function recusa(statusCode, motivo, mensagem) {
  return new AppError({
    statusCode,
    code:
      statusCode === HTTP_STATUS.CONFLICT
        ? ERROR_CODES.RESOURCE_CONFLICT
        : ERROR_CODES.VALIDATION_ERROR,
    message: mensagem,
    details: { motivo },
  });
}

const itemForaDoCatalogo = () =>
  recusa(
    HTTP_STATUS.BAD_REQUEST,
    MOTIVOS_ORCAMENTO_DO_BOT.ITEM_FORA_DO_CATALOGO,
    MENSAGENS_ORCAMENTO_DO_BOT.ITEM_FORA_DO_CATALOGO,
  );

const naoEnviavel = () =>
  recusa(
    HTTP_STATUS.CONFLICT,
    MOTIVOS_ORCAMENTO_DO_BOT.NAO_ENVIAVEL,
    MENSAGENS_ORCAMENTO_DO_BOT.NAO_ENVIAVEL,
  );

/**
 * Os dados mínimos do orçamento para o bot: números, situação, itens (nome, quantidade, total) e
 * totais. Nada de observação (texto livre da equipe) nem de dado da pessoa.
 *
 * @param {Record<string, any>} orcamento  o que `obterOrcamento` devolve
 * @returns {OrcamentoMinimo}
 */
export function orcamentoMinimo(orcamento) {
  return {
    id: orcamento.id,
    oportunidadeId: orcamento.oportunidadeId,
    numero: orcamento.numero,
    situacao: orcamento.situacao,
    validade: orcamento.validade,
    itens: orcamento.itens.map((item) => ({
      nome: item.nome,
      quantidade: item.quantidade,
      totalCentavos: item.totalCentavos,
    })),
    subtotalCentavos: orcamento.subtotalCentavos,
    descontoCentavos: orcamento.descontoCentavos,
    totalCentavos: orcamento.totalCentavos,
  };
}

/**
 * Itens do catálogo que o bot pode orçar: do tenant, ativos e com preço fixo (sem "a partir de").
 * Qualquer id fora disso recusa o pedido inteiro.
 *
 * @param {string} tenantId
 * @param {{ catalogoItemId: string, quantidade: number }[]} itens
 */
async function itensDoCatalogo(tenantId, itens) {
  const ids = [...new Set(itens.map((item) => item.catalogoItemId))];
  const linhas = new Map(
    (await buscarItensDoCatalogoPorIds(tenantId, ids)).map((linha) => [linha.id, linha]),
  );

  return itens.map((item) => {
    const linha = linhas.get(item.catalogoItemId);

    if (!linha?.ativo || linha.preco_centavos === null || linha.a_partir_de) {
      throw itemForaDoCatalogo();
    }

    return {
      catalogoItemId: linha.id,
      nome: linha.nome,
      quantidade: item.quantidade,
      precoUnitarioCentavos: Number(linha.preco_centavos),
    };
  });
}

/**
 * C3 v3 (S2-D04): o orçamento vigente da pessoa, em dados mínimos, ou `null`. Vigente = o mais
 * recente (maior número) do ÚNICO negócio aberto e visível da pessoa, em rascunho ou enviado e
 * dentro da validade. Sem a flag `crm.orcamentos`, sem negócio aberto ou com mais de um: `null`
 * (é leitura de contexto da rodada: nunca lança por isso). O BOT precisa de `pessoa.ler`.
 *
 * @param {Ator} ator
 * @param {string} pessoaId
 * @returns {Promise<OrcamentoMinimo | null>}
 */
export async function lerOrcamentoVigenteDaPessoa(ator, pessoaId) {
  const valido = await validarAtor(ator);
  const id = validar(idDaPessoaSchema, pessoaId);

  if (!(await featureAtiva(valido.tenantId, CRM_FEATURES.ORCAMENTOS))) {
    return null;
  }

  if (valido.papel === ROLES.BOT) {
    await exigir(valido, ACOES_CRM.PESSOA_LER);
  }

  const ocultos = await pipelinesOcultos(valido.tenantId, valido.papel);
  const abertas = (await buscarOportunidadesDaPessoa(valido.tenantId, id)).filter(
    (deal) =>
      deal.status_category === CATEGORIAS_STATUS.ABERTO &&
      !deal.archived_at &&
      !ocultos.includes(deal.pipeline_id),
  );

  if (abertas.length !== 1) {
    return null;
  }

  const [ultimo] = await listarUltimosOrcamentosDosNegocios(valido.tenantId, [abertas[0].id]);

  if (!ultimo) {
    return null;
  }

  const orcamento = await obterOrcamento(valido.tenantId, { orcamentoId: ultimo.id });

  return [SITUACOES_ORCAMENTO.RASCUNHO, SITUACOES_ORCAMENTO.ENVIADO].includes(
    /** @type {any} */ (orcamento.situacao),
  )
    ? orcamentoMinimo(orcamento)
    : null;
}

/**
 * C3 v3 (S2-D04): a prévia do orçamento que o bot pediu, sem gravar nada: itens com nome e preço
 * do catálogo, totais calculados aqui e se o desconto cabe no teto do tenant. É o que a ferramenta
 * usa para decidir se precisa de aprovação (desconto acima do teto) e para o texto de quem aprova.
 * Item fora do catálogo, inativo ou sem preço fixo: 400 `item_fora_do_catalogo`. Exige
 * `orcamento.criar`.
 *
 * @param {Ator} ator
 * @param {unknown} entrada  `{ itens: [{ catalogoItemId, quantidade }], descontoGeralPercentual? }`
 */
export async function previaDoOrcamentoDoBot(ator, entrada) {
  const valido = await validarAtor(ator);
  const dados = validar(orcamentoDoBotSchema, entrada);

  await garantirFeature(valido.tenantId, CRM_FEATURES.ORCAMENTOS);
  await exigir(valido, ACOES_CRM.ORCAMENTO_CRIAR);

  const itens = await itensDoCatalogo(valido.tenantId, dados.itens);
  const descontoGeralCentesimos = /** @type {number} */ (
    percentualParaCentesimos(dados.descontoGeralPercentual ?? 0)
  );
  const comDesconto = itens.map((item) => ({ ...item, descontoCentesimos: 0 }));
  const totais = calcularTotais({ itens: comDesconto, descontoGeralCentesimos });
  const teto =
    descontoGeralCentesimos > 0
      ? conferirTeto(
          { itens: comDesconto, descontoGeralCentesimos },
          await lerTetoDeDesconto(valido.tenantId),
        )
      : { cabe: true, semTeto: false, tetoPercentual: null, estouros: [] };

  return {
    itens: itens.map((item, indice) => ({
      catalogoItemId: item.catalogoItemId,
      nome: item.nome,
      quantidade: item.quantidade,
      precoUnitarioCentavos: item.precoUnitarioCentavos,
      totalCentavos: totais.itens[indice].totalCentavos,
    })),
    descontoGeralPercentual: dados.descontoGeralPercentual ?? 0,
    subtotalCentavos: totais.subtotalCentavos,
    descontoCentavos: totais.descontoItensCentavos + totais.descontoGeralCentavos,
    totalCentavos: totais.totalCentavos,
    teto: {
      cabe: teto.cabe,
      semTeto: teto.semTeto,
      tetoPercentual: teto.tetoPercentual,
    },
  };
}

/**
 * O DONO ativo do tenant que aprovou, ou 400 `aprovador_invalido`.
 *
 * @param {string} tenantId
 * @param {string} usuarioId
 */
async function garantirDonoAtivo(tenantId, usuarioId) {
  const usuarios = await listarUsuariosAtivosComPapel(tenantId);

  if (!usuarios.some((usuario) => usuario.id === usuarioId && usuario.role === ROLES.DONO)) {
    throw recusa(
      HTTP_STATUS.FORBIDDEN,
      MOTIVOS_ORCAMENTO_DO_BOT.APROVADOR_INVALIDO,
      MENSAGENS_ORCAMENTO_DO_BOT.APROVADOR_INVALIDO,
    );
  }
}

/**
 * C3 v3 (S2-D04): monta (ou refaz) o orçamento em RASCUNHO no negócio aberto da pessoa, com itens
 * do catálogo por id e quantidade (o preço vem do catálogo) e o desconto geral. Sem
 * `orcamentoId`: cria um rascunho novo com a validade padrão do tenant (hoje + 15 dias). Com
 * `orcamentoId` (o rascunho que o bot montou nesta conversa): edita, se ainda for rascunho do
 * mesmo negócio; senão cria outro. Desconto acima do teto só com `donoQueAprovou` (um DONO ativo
 * aprovou a sugestão): a exceção fica registrada com ele. Exige `orcamento.criar`; a pessoa tem de
 * ser gravável pelo BOT (lixeira, anonimizada, arquivada: recusa) e ter UM negócio aberto (409
 * `sem_oportunidade_aberta` ou `oportunidade_ambigua`). Nunca muda etapa (decisão 7).
 *
 * @param {Ator} ator
 * @param {unknown} entrada
 * @returns {Promise<{ criado: boolean, orcamento: Record<string, any> }>}
 */
export async function montarOrcamentoPeloBot(ator, entrada) {
  const valido = await validarAtor(ator);
  const dados = validar(montarDoBotSchema, entrada);

  await garantirFeature(valido.tenantId, CRM_FEATURES.ORCAMENTOS);
  await exigir(valido, ACOES_CRM.ORCAMENTO_CRIAR);
  await garantirPessoaGravavelPeloBot(valido, dados.pessoaId);

  if (dados.donoQueAprovou) {
    await garantirDonoAtivo(valido.tenantId, dados.donoQueAprovou);
  }

  const deal = await oportunidadeDoPedido(valido, { pessoaId: dados.pessoaId });
  const itens = await itensDoCatalogo(valido.tenantId, dados.itens);
  const conteudo = {
    itens: itens.map((item) => ({
      catalogoItemId: item.catalogoItemId,
      quantidade: item.quantidade,
      descontoPercentual: 0,
    })),
    descontoGeralPercentual: dados.descontoGeralPercentual ?? 0,
    observacoes: null,
    excederTeto: Boolean(dados.donoQueAprovou),
  };
  const autor = {
    usuarioId: valido.usuarioId,
    papel: valido.papel,
    donoQueAprovou: dados.donoQueAprovou ?? null,
  };
  const hoje = await hojeDoTenant(valido.tenantId);
  const anterior = dados.orcamentoId
    ? await obterOrcamento(valido.tenantId, {
        orcamentoId: dados.orcamentoId,
        dealId: deal.id,
      }).catch((erro) => {
        // Só "não existe" cria outro; falha passageira sobe, senão o orçamento duplica.
        if (erro?.statusCode !== HTTP_STATUS.NOT_FOUND) {
          throw erro;
        }

        return null;
      })
    : null;

  if (anterior && anterior.situacaoGravada === SITUACOES_GRAVADAS_ORCAMENTO.RASCUNHO) {
    const orcamento = await editarOrcamento(
      valido.tenantId,
      { dealId: deal.id, orcamentoId: anterior.id },
      {
        ...conteudo,
        // O rascunho vencido volta a valer com a validade padrão; o que vale fica como está.
        validade:
          anterior.validade >= hoje
            ? anterior.validade
            : somarDias(hoje, LIMITES_ORCAMENTO.VALIDADE_PADRAO_DIAS),
        versao: anterior.versao,
      },
      autor,
    );

    return { criado: false, orcamento };
  }

  const orcamento = await criarOrcamento(
    valido.tenantId,
    deal.id,
    { ...conteudo, validade: somarDias(hoje, LIMITES_ORCAMENTO.VALIDADE_PADRAO_DIAS) },
    autor,
  );

  return { criado: true, orcamento };
}

/**
 * O orçamento da pessoa, visível ao ator; de outra pessoa, de outro tenant ou de negócio oculto:
 * 404 (o bot nunca envia o orçamento de outra pessoa).
 *
 * @param {Ator} ator
 * @param {{ pessoaId: string, orcamentoId: string }} alvo
 */
async function orcamentoDaPessoa(ator, { pessoaId, orcamentoId }) {
  const orcamento = await obterOrcamento(ator.tenantId, { orcamentoId });

  await garantirOportunidadeVisivel(ator.tenantId, orcamento.oportunidadeId, ator.papel);

  const deals = await buscarOportunidadesDaPessoa(ator.tenantId, pessoaId);

  if (!deals.some((deal) => deal.id === orcamento.oportunidadeId)) {
    throw erroNaoEncontrado('Orçamento não encontrado');
  }

  return orcamento;
}

/**
 * C3 v3 (S2-D04): confere que o orçamento pode ir ao cliente e gera o PDF (S2-D03, em memória,
 * sob o limite de concorrência). Pode ir: da pessoa da conversa, em rascunho ou já enviado, dentro
 * da validade, com itens e com o desconto no teto (ou com a exceção já registrada). Senão: 409
 * `orcamento_nao_enviavel` (ou 400 `desconto_acima_do_teto`). Exige `orcamento.enviar`. Nada é
 * gravado aqui: quem envia chama `marcarOrcamentoEnviado` depois que a mensagem saiu.
 *
 * @param {Ator} ator
 * @param {unknown} entrada  `{ pessoaId, orcamentoId }`
 * @returns {Promise<{ orcamento: OrcamentoMinimo & { versao: number },
 *   pdf: { conteudo: Buffer, nomeDoArquivo: string, mime: string } }>}
 */
export async function prepararEnvioDoOrcamento(ator, entrada) {
  const valido = await validarAtor(ator);
  const dados = validar(envioDoBotSchema, entrada);

  await garantirFeature(valido.tenantId, CRM_FEATURES.ORCAMENTOS);
  await exigir(valido, ACOES_CRM.ORCAMENTO_ENVIAR);

  const orcamento = await orcamentoDaPessoa(valido, dados);
  const enviavel =
    [SITUACOES_ORCAMENTO.RASCUNHO, SITUACOES_ORCAMENTO.ENVIADO].includes(
      /** @type {any} */ (orcamento.situacao),
    ) && orcamento.itens.length > 0;

  if (!enviavel) {
    throw naoEnviavel();
  }

  const comDesconto =
    orcamento.descontoGeralPercentual > 0 ||
    orcamento.itens.some((item) => item.descontoPercentual > 0);

  if (
    orcamento.situacao === SITUACOES_ORCAMENTO.RASCUNHO &&
    comDesconto &&
    !orcamento.excecaoDeTeto
  ) {
    const teto = conferirTeto(
      {
        itens: orcamento.itens.map((item) => ({
          catalogoItemId: item.catalogoItemId,
          descontoCentesimos: /** @type {number} */ (
            percentualParaCentesimos(item.descontoPercentual)
          ),
        })),
        descontoGeralCentesimos: /** @type {number} */ (
          percentualParaCentesimos(orcamento.descontoGeralPercentual)
        ),
      },
      await lerTetoDeDesconto(valido.tenantId),
    );

    if (!teto.cabe) {
      throw naoEnviavel();
    }
  }

  const [tenant, pessoa, fuso] = await Promise.all([
    buscarMarcaDoTenant(valido.tenantId),
    buscarPessoaDoNegocio(valido.tenantId, orcamento.oportunidadeId),
    fusoDoTenant(valido.tenantId),
  ]);
  const marca = marcaDoTenant({ nome: tenant?.nome, temaJson: tenant?.temaJson });
  const conteudo = await gerarPdfComLimite(() =>
    gerarPdfDoOrcamento(orcamento, marca, { pessoa, fuso }),
  );

  return {
    orcamento: { ...orcamentoMinimo(orcamento), versao: orcamento.versao },
    pdf: { conteudo, nomeDoArquivo: nomeDoArquivoDoOrcamento(orcamento.numero), mime: PDF_MIME },
  };
}

/**
 * C3 v3 (S2-D04): depois que a mensagem com o PDF saiu, passa o rascunho a `enviado` (o evento
 * `orcamento.enviado` do C1 e o histórico saem do service de sempre, com o BOT como autor). Já
 * enviado: nada muda. Versão diferente da que foi enviada: 409 do service (o orçamento mudou
 * entre o PDF e a marcação). Exige `orcamento.enviar`.
 *
 * @param {Ator} ator
 * @param {unknown} entrada  `{ orcamentoId, versao }`
 * @returns {Promise<{ marcado: boolean, orcamento: OrcamentoMinimo }>}
 */
export async function marcarOrcamentoEnviado(ator, entrada) {
  const valido = await validarAtor(ator);
  const dados = validar(marcarEnvioSchema, entrada);

  await garantirFeature(valido.tenantId, CRM_FEATURES.ORCAMENTOS);
  await exigir(valido, ACOES_CRM.ORCAMENTO_ENVIAR);

  const atual = await obterOrcamento(valido.tenantId, { orcamentoId: dados.orcamentoId });

  await garantirOportunidadeVisivel(valido.tenantId, atual.oportunidadeId, valido.papel);

  if (atual.situacaoGravada !== SITUACOES_GRAVADAS_ORCAMENTO.RASCUNHO) {
    return { marcado: false, orcamento: orcamentoMinimo(atual) };
  }

  const enviado = await mudarSituacaoDoOrcamento(
    valido.tenantId,
    { dealId: atual.oportunidadeId, orcamentoId: atual.id },
    { situacao: SITUACOES_GRAVADAS_ORCAMENTO.ENVIADO, versao: dados.versao },
    { usuarioId: valido.usuarioId, papel: valido.papel },
  );

  return { marcado: true, orcamento: orcamentoMinimo(enviado) };
}

// ---------------------------------------------------------------------------
// Aceite pela conversa (S2-D04)
// ---------------------------------------------------------------------------

const aprovacaoDoAceiteSchema = z
  .object({ aprovadoPorId: z.string().uuid().nullable().optional() })
  .strict();

const ehConflito = (erro) => /** @type {any} */ (erro)?.statusCode === HTTP_STATUS.CONFLICT;

const naoAceitavel = () =>
  recusa(
    HTTP_STATUS.CONFLICT,
    MOTIVOS_ORCAMENTO_DO_BOT.NAO_ACEITAVEL,
    MENSAGENS_ORCAMENTO_DO_BOT.NAO_ACEITAVEL,
  );

/**
 * A etapa do aceite configurada para o funil (S2-D04, `crm.orcamentos.etapa_do_aceite`), se ainda
 * vale: existe no funil, está ativa e não é de perda. Configuração ilegível conta como "não
 * configurada" (o aceite nunca falha por ela).
 *
 * @param {string} tenantId
 * @param {string} pipelineId
 * @returns {Promise<{ etapa: { key: string, label: string, category: string } | null, motivo: string | null }>}
 */
export async function etapaDoAceiteDoFunil(tenantId, pipelineId) {
  const valor = /** @type {{ etapas?: { pipelineId: string, etapa: string }[] } | null} */ (
    await lerConfiguracao(tenantId, CHAVE_DA_ETAPA_DO_ACEITE).catch(() => null)
  );
  const item = (valor?.etapas ?? []).find((linha) => linha.pipelineId === pipelineId);

  if (!item) {
    return { etapa: null, motivo: MOTIVOS_DA_ETAPA_DO_ACEITE.NAO_CONFIGURADA };
  }

  const etapa = (await buscarStatusDoPipeline(tenantId, pipelineId)).find(
    (opcao) =>
      opcao.key === item.etapa && opcao.ativo && opcao.category !== CATEGORIAS_STATUS.PERDIDO,
  );

  return etapa
    ? { etapa, motivo: null }
    : { etapa: null, motivo: MOTIVOS_DA_ETAPA_DO_ACEITE.INVALIDA };
}

/**
 * O motivo de o movimento não ter acontecido, pelo erro do C3 (lista fechada).
 *
 * @param {unknown} erro
 */
function motivoDoMovimentoRecusado(erro) {
  const e = /** @type {any} */ (erro);

  if (e?.statusCode === HTTP_STATUS.FORBIDDEN) {
    return MOTIVOS_DA_ETAPA_DO_ACEITE.SEM_PERMISSAO;
  }

  if (e?.details?.motivo === MOTIVOS_DA_ETAPA_DO_ACEITE.CONFIRMACAO_HUMANA) {
    return MOTIVOS_DA_ETAPA_DO_ACEITE.CONFIRMACAO_HUMANA;
  }

  return MOTIVOS_DA_ETAPA_DO_ACEITE.NAO_MOVIDA;
}

/**
 * Move o negócio para a etapa do aceite, pelo `moverEtapaDaOportunidade` de sempre (C2
 * `oportunidade.mover`, e `oportunidade.ganhar` se a etapa é de ganho; ganho e etapa que para o bot
 * só com uma pessoa aprovando, decisão 7). Nunca lança: o aceite já foi gravado.
 *
 * @param {Ator} ator
 * @param {Record<string, any>} deal
 * @param {{ aprovadoPorId?: string | null }} aprovacao
 */
async function moverParaAEtapaDoAceite(ator, deal, aprovacao) {
  const { etapa, motivo } = await etapaDoAceiteDoFunil(ator.tenantId, deal.pipeline_id);

  if (!etapa) {
    return { movida: false, motivo, para: null, pararBot: false };
  }

  const para = { key: etapa.key, label: etapa.label, categoria: etapa.category };

  if (etapa.key === deal.status) {
    return { movida: false, motivo: MOTIVOS_DA_ETAPA_DO_ACEITE.JA_NA_ETAPA, para, pararBot: false };
  }

  try {
    const movida = await moverEtapaDaOportunidade(
      ator,
      { oportunidadeId: deal.id, pessoaId: deal.lead_id, etapa: etapa.key },
      { aprovadoPorId: aprovacao.aprovadoPorId ?? null },
    );

    return { movida: movida.mudou, motivo: null, para: movida.para, pararBot: movida.pararBot };
  } catch (erro) {
    return { movida: false, motivo: motivoDoMovimentoRecusado(erro), para, pararBot: false };
  }
}

/**
 * C3 v3 (S2-D04): o que o aceite faria, sem gravar: número e total do orçamento e a etapa do
 * aceite do funil do negócio (ou `null`). Para o texto de quem aprova a sugestão. Exige
 * `orcamento.aceitar`.
 *
 * @param {Ator} ator
 * @param {string} orcamentoId
 * @returns {Promise<{ numero: number, totalCentavos: number, situacao: string,
 *   etapa: { key: string, label: string, categoria: string } | null }>}
 */
export async function previaDoAceiteDoOrcamento(ator, orcamentoId) {
  const valido = await validarAtor(ator);
  const id = validar(idDoOrcamentoSchema, orcamentoId);

  await garantirFeature(valido.tenantId, CRM_FEATURES.ORCAMENTOS);
  await exigir(valido, ACOES_CRM.ORCAMENTO_ACEITAR);

  const orcamento = await obterOrcamento(valido.tenantId, { orcamentoId: id });
  const deal = await oportunidadeDoPedido(valido, { oportunidadeId: orcamento.oportunidadeId });
  const { etapa } = await etapaDoAceiteDoFunil(valido.tenantId, deal.pipeline_id);

  return {
    numero: orcamento.numero,
    totalCentavos: orcamento.totalCentavos,
    situacao: orcamento.situacao,
    etapa: etapa ? { key: etapa.key, label: etapa.label, categoria: etapa.category } : null,
  };
}

/**
 * C3 v3 (S2-D04): o cliente aceitou o orçamento pela conversa. Passa o orçamento ENVIADO e dentro
 * da validade a `aceito` (o service de sempre: trava do negócio, versão, histórico com o BOT e o
 * evento C1 `orcamento.aceito`) e, só quando o aceite aconteceu AGORA, move o negócio para a etapa
 * do aceite configurada para o funil dele (`crm.orcamentos.etapa_do_aceite`).
 *
 * - Idempotente: orçamento já aceito devolve `aceitoAgora: false` e não move nada (o card pode ter
 *   sido movido por uma pessoa depois). Dois aceites ao mesmo tempo: a trava do negócio deixa um
 *   só gravar; o outro vê o aceito e não move.
 * - O movimento respeita a autonomia por ação (C2) e a decisão 7 (ganho e etapa que para o bot só
 *   com `aprovadoPorId`, uma pessoa da equipe). Recusado, o aceite fica e a saída diz o motivo.
 * - Rascunho, recusado ou vencido: 409 `orcamento_nao_aceitavel`. De outra pessoa: 404.
 *
 * Exige `orcamento.aceitar`; só o BOT.
 *
 * @param {Ator} ator
 * @param {unknown} entrada  `{ pessoaId, orcamentoId }`
 * @param {{ aprovadoPorId?: string | null }} [aprovacao]
 * @returns {Promise<{ aceitoAgora: boolean, orcamento: OrcamentoMinimo,
 *   etapa: { movida: boolean, motivo: string | null,
 *     para: { key: string, label: string, categoria: string } | null, pararBot: boolean } }>}
 */
export async function registrarAceiteDoOrcamento(ator, entrada, aprovacao) {
  const valido = await validarAtor(ator);
  const dados = validar(envioDoBotSchema, entrada);
  const aprovado = validar(aprovacaoDoAceiteSchema, aprovacao ?? {});

  if (valido.papel !== ROLES.BOT) {
    throw new AppError({
      statusCode: HTTP_STATUS.FORBIDDEN,
      code: ERROR_CODES.FORBIDDEN,
      message: 'Só o Assistente registra o aceite pela conversa.',
    });
  }

  await garantirFeature(valido.tenantId, CRM_FEATURES.ORCAMENTOS);
  await exigir(valido, ACOES_CRM.ORCAMENTO_ACEITAR);
  await garantirPessoaGravavelPeloBot(valido, dados.pessoaId);

  const orcamento = await orcamentoDaPessoa(valido, dados);
  const jaAceito = (atual) => ({
    aceitoAgora: false,
    orcamento: orcamentoMinimo(atual),
    etapa: {
      movida: false,
      motivo: MOTIVOS_DA_ETAPA_DO_ACEITE.JA_ACEITO,
      para: null,
      pararBot: false,
    },
  });

  if (orcamento.situacaoGravada === SITUACOES_GRAVADAS_ORCAMENTO.ACEITO) {
    return jaAceito(orcamento);
  }

  if (orcamento.situacao !== SITUACOES_ORCAMENTO.ENVIADO) {
    throw naoAceitavel();
  }

  let aceito;

  try {
    aceito = await mudarSituacaoDoOrcamento(
      valido.tenantId,
      { dealId: orcamento.oportunidadeId, orcamentoId: orcamento.id },
      { situacao: SITUACOES_GRAVADAS_ORCAMENTO.ACEITO, versao: orcamento.versao },
      { usuarioId: valido.usuarioId, papel: valido.papel },
    );
  } catch (erro) {
    if (!ehConflito(erro)) {
      throw erro;
    }

    // Outra chamada gravou antes (aceite em paralelo) ou o orçamento mudou: relê e decide.
    const agora = await obterOrcamento(valido.tenantId, { orcamentoId: orcamento.id });

    if (agora.situacaoGravada === SITUACOES_GRAVADAS_ORCAMENTO.ACEITO) {
      return jaAceito(agora);
    }

    throw naoAceitavel();
  }

  const deal = await oportunidadeDoPedido(valido, {
    oportunidadeId: orcamento.oportunidadeId,
    pessoaId: dados.pessoaId,
  });
  const etapa = await moverParaAEtapaDoAceite(valido, deal, aprovado);

  return { aceitoAgora: true, orcamento: orcamentoMinimo(aceito), etapa };
}
