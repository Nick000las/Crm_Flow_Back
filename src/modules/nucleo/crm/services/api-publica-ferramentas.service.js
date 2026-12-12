/**
 * @file Funções da API pública do CRM que as ferramentas do bot usam (C3 v3, S2-A04 a S2-A06):
 * mover etapa, criar tarefa, atribuir responsável e abrir card de serviço. Nada de regra nova de
 * CRM aqui: cada função confere a ação (C2, `exigir`) e chama o service de sempre, com o papel e
 * o usuário do ator, então campos obrigatórios, eventos e histórico (autoria do BOT) vêm de graça.
 * @layer service
 */
import { erroDeConflito, erroDeValidacao, erroNaoEncontrado } from '#core/errors/app-error.js';
import { garantirFeature } from '#core/tenant/feature-flags.js';

import {
  buscarOportunidadeAbertaNoPipeline,
  comTravaDaSegundaVenda,
} from '../adapters/crm-destino-oportunidade.repository.js';
import {
  buscarOportunidade,
  buscarOportunidadesDaPessoa,
} from '../adapters/crm-oportunidades.repository.js';
import { buscarStatusDoPipeline } from '../adapters/crm-options.repository.js';
import { buscarPipelines } from '../adapters/crm-pipelines.repository.js';
import { buscarLeadPorId } from '../adapters/leads.repository.js';
import { listarUsuariosAtivosComPapel } from '../adapters/usuarios.repository.js';
import {
  ACOES_CRM,
  ALVOS_DO_RESPONSAVEL,
  CATEGORIAS_STATUS,
  CRM_FEATURES,
  MENSAGENS_DESTINO_OPORTUNIDADE,
  MOTIVOS_DAS_FERRAMENTAS,
  PAPEIS_QUE_RECEBEM_RESPONSAVEL,
  PROPRIEDADE_PARAR_BOT_DA_ETAPA,
  TAREFA_DO_BOT,
  TIPO_DO_FUNIL_DE_SERVICO,
  TIPOS_LISTA,
} from '../constants.js';
import { idDaPessoaSchema } from '../schemas/api-publica.schema.js';
import {
  abrirCardDeServicoSchema,
  aprovacaoSchema,
  atribuirResponsavelSchema,
  criarTarefaSchema,
  moverEtapaSchema,
} from '../schemas/api-publica-ferramentas.schema.js';
import { exigir } from './acoes.service.js';
import {
  garantirPessoaGravavelPeloBot,
  moverOportunidade,
  resumoDaOportunidade,
  validar,
  validarAtor,
} from './api-publica.service.js';
import { etapaParaOBotNaConfiguracao } from './api-publica-gatilhos.service.js';
import { registrarTarefaUmaVez } from './atividades.service.js';
import { etapaDeEntradaDoFunil } from './entrada-funil.service.js';
import { obterSchemaCampos } from './field-schema.service.js';
import { atualizarLeadExistente } from './leads.service.js';
import {
  criarOportunidade as criarOportunidadeDoLead,
  editarOportunidade,
} from './oportunidades.service.js';
import {
  garantirOportunidadeVisivel,
  garantirPessoaVisivel,
  pipelinesOcultos,
} from './visibilidade-pipeline.service.js';

/**
 * Pessoa na lixeira, oculta, anonimizada ou arquivada: as mesmas recusas de toda escrita do BOT
 * (`garantirPessoaGravavelPeloBot`, S1-B11). Ganhar, perder e a etapa que para o bot só andam
 * com uma pessoa aprovando (decisão 7): o BOT nunca se cala sozinho nem fecha negócio sozinho.
 *
 * @typedef {import('#core/types/module.js').Ator} Ator
 * @typedef {{ key: string, label: string, categoria: string }} EtapaResumida
 */

const PRIMEIRA = 0;

/**
 * @param {import('#core/errors/app-error.js').AppError} erro
 * @param {string} motivo
 * @param {Record<string, unknown>} [extra]
 */
function comMotivo(erro, motivo, extra = {}) {
  erro.details = { motivo, ...extra };

  return erro;
}

/** @param {string} texto */
const normalizar = (texto) => texto.normalize('NFD').replace(/\p{M}/gu, '').trim().toLowerCase();

/**
 * A pessoa da equipe (DONO ou OPERADOR, ativa, deste tenant): quem pode receber um responsável.
 * O BOT e o MASTER nunca. É o mesmo conjunto de candidatos da distribuição automática (M12).
 *
 * @param {string} tenantId
 * @param {string} usuarioId
 * @returns {Promise<{ id: string, nome: string, role: string } | null>}
 */
async function pessoaDaEquipe(tenantId, usuarioId) {
  const usuarios = await listarUsuariosAtivosComPapel(tenantId);

  return (
    usuarios.find(
      (usuario) =>
        usuario.id === usuarioId &&
        PAPEIS_QUE_RECEBEM_RESPONSAVEL.includes(/** @type {any} */ (usuario.role)),
    ) ?? null
  );
}

/**
 * @param {string} tenantId
 * @param {string} usuarioId
 */
async function responsavelQueRecebe(tenantId, usuarioId) {
  const responsavel = await pessoaDaEquipe(tenantId, usuarioId);

  if (!responsavel) {
    throw comMotivo(
      erroDeValidacao('responsavelId', 'Escolha uma pessoa ativa da equipe desta conta'),
      MOTIVOS_DAS_FERRAMENTAS.RESPONSAVEL_INVALIDO,
    );
  }

  return responsavel;
}

// ---------------------------------------------------------------------------
// Oportunidade da conversa
// ---------------------------------------------------------------------------

/**
 * A oportunidade pedida (do tenant, visível ao ator, e da pessoa quando ela vem) ou, sem id, a
 * única aberta da pessoa. Nunca confia no id: outro tenant ou outra pessoa é 404.
 *
 * @param {Ator} ator
 * @param {{ oportunidadeId?: string | null, pessoaId?: string }} alvo
 * @returns {Promise<Record<string, any>>}
 */
export async function oportunidadeDoPedido({ tenantId, papel }, { oportunidadeId, pessoaId }) {
  if (oportunidadeId) {
    await garantirOportunidadeVisivel(tenantId, oportunidadeId, papel);

    const deal = await buscarOportunidade(tenantId, oportunidadeId);

    if (!deal || (pessoaId && deal.lead_id !== pessoaId)) {
      throw erroNaoEncontrado('Oportunidade não encontrada');
    }

    return deal;
  }

  if (!pessoaId) {
    throw erroNaoEncontrado('Oportunidade não encontrada');
  }

  await garantirPessoaVisivel(tenantId, pessoaId, papel);

  const ocultos = await pipelinesOcultos(tenantId, papel);
  const abertas = (await buscarOportunidadesDaPessoa(tenantId, pessoaId)).filter(
    (deal) =>
      deal.status_category === CATEGORIAS_STATUS.ABERTO &&
      !deal.archived_at &&
      !ocultos.includes(deal.pipeline_id),
  );

  if (abertas.length === PRIMEIRA) {
    throw comMotivo(
      erroDeConflito('oportunidade', 'A pessoa não tem negócio em aberto'),
      MOTIVOS_DAS_FERRAMENTAS.SEM_OPORTUNIDADE_ABERTA,
    );
  }

  if (abertas.length > 1) {
    throw comMotivo(
      erroDeConflito('oportunidade', 'A pessoa tem mais de um negócio em aberto: diga qual'),
      MOTIVOS_DAS_FERRAMENTAS.OPORTUNIDADE_AMBIGUA,
      { candidatas: abertas.length },
    );
  }

  return abertas[PRIMEIRA];
}

/**
 * A etapa pelo `key` ou pelo nome, só entre as ativas do funil da própria oportunidade.
 *
 * @param {{ key: string, label: string, category: string, ativo: boolean }[]} opcoes
 * @param {string} pedida
 */
function etapaDoFunil(opcoes, pedida) {
  const ativas = opcoes.filter((opcao) => opcao.ativo);
  const exata = ativas.filter((opcao) => opcao.key === pedida.trim());
  const alvo = normalizar(pedida);
  const achadas = exata.length
    ? exata
    : ativas.filter((opcao) => normalizar(opcao.key) === alvo || normalizar(opcao.label) === alvo);

  if (achadas.length === PRIMEIRA) {
    throw comMotivo(
      erroDeValidacao('etapa', 'Esta etapa não existe no funil deste negócio'),
      MOTIVOS_DAS_FERRAMENTAS.ETAPA_INEXISTENTE,
    );
  }

  if (achadas.length > 1) {
    throw comMotivo(
      erroDeValidacao('etapa', 'Há mais de uma etapa com este nome: use a chave da etapa'),
      MOTIVOS_DAS_FERRAMENTAS.ETAPA_AMBIGUA,
    );
  }

  return achadas[PRIMEIRA];
}

/**
 * O motivo da perda é obrigatório e é uma opção ativa da lista "Motivo de perda" do tenant: vale
 * a chave ou o nome. Devolve a chave. Fora da lista é 400 com as opções na mensagem.
 *
 * @param {string} tenantId
 * @param {string | null | undefined} pedido
 */
async function motivoDaPerda(tenantId, pedido) {
  if (!pedido) {
    throw erroDeValidacao('motivoPerda', 'Informe o motivo da perda');
  }

  const { listas } = await obterSchemaCampos(tenantId);
  const opcoes = (listas[TIPOS_LISTA.MOTIVO_PERDA] ?? []).filter((opcao) => opcao.ativo);
  const alvo = normalizar(pedido);
  const achada =
    opcoes.find((opcao) => opcao.key === pedido.trim()) ??
    opcoes.find((opcao) => normalizar(opcao.key) === alvo || normalizar(opcao.label) === alvo);

  if (!achada) {
    throw erroDeValidacao(
      'motivoPerda',
      `Motivo da perda inválido. Use um destes: ${opcoes.map((opcao) => opcao.label).join(', ')}`,
    );
  }

  return achada.key;
}

/** @param {{ key: string, label: string, category: string }} opcao @returns {EtapaResumida} */
const resumoDaEtapa = (opcao) => ({
  key: opcao.key,
  label: opcao.label,
  categoria: opcao.category,
});

/**
 * A etapa traz a marca "para o bot ao entrar" na própria leitura? (Dublês de teste a usam; em
 * produção a marca vem da configuração do C15 v0, `etapaParaOBot`.)
 *
 * @param {Record<string, any>} opcao
 */
export const etapaPedeParadaDoBot = (opcao) => opcao?.[PROPRIEDADE_PARAR_BOT_DA_ETAPA] === true;

/**
 * S2-A09: a etapa de destino para o bot ao entrar, pela marca na leitura ou pela configuração do
 * C15 v0 (`etapaParaOBotNaConfiguracao`). Erro ao ler a configuração sobe: o motor trata como
 * "precisa de uma pessoa" (lado seguro).
 *
 * @param {string} tenantId
 * @param {string} pipelineId
 * @param {Record<string, any>} destino
 */
async function etapaParaOBot(tenantId, pipelineId, destino) {
  return (
    etapaPedeParadaDoBot(destino) ||
    (await etapaParaOBotNaConfiguracao(tenantId, pipelineId, destino.key))
  );
}

/**
 * Lê o movimento sem gravar nada: a oportunidade, a etapa de destino (só no funil dela), o que
 * mudaria e se precisa de uma pessoa confirmando. O motivo da perda é obrigatório se o destino
 * é Perdido. Não exige ação: quem escreve é `moverEtapaDaOportunidade`.
 *
 * @param {Ator} ator
 * @param {{ oportunidadeId?: string, pessoaId?: string, etapa: string, motivoPerda?: string | null }} entrada
 */
async function lerMovimento(ator, entrada) {
  const dados = validar(moverEtapaSchema, entrada);
  const deal = await oportunidadeDoPedido(ator, dados);
  const opcoes = await buscarStatusDoPipeline(ator.tenantId, deal.pipeline_id);
  const destino = etapaDoFunil(opcoes, dados.etapa);
  const atual = opcoes.find((opcao) => opcao.key === deal.status);
  const mudou = destino.key !== deal.status;
  const fecha = [CATEGORIAS_STATUS.GANHO, CATEGORIAS_STATUS.PERDIDO].includes(destino.category);
  const paraOBot = await etapaParaOBot(ator.tenantId, deal.pipeline_id, destino);

  const motivoPerda =
    mudou && destino.category === CATEGORIAS_STATUS.PERDIDO
      ? await motivoDaPerda(ator.tenantId, dados.motivoPerda)
      : null;

  return {
    deal,
    motivoPerda,
    mudou,
    de: atual
      ? resumoDaEtapa(atual)
      : { key: deal.status, label: deal.status, categoria: deal.status_category },
    para: resumoDaEtapa(destino),
    pararBotAoEntrar: paraOBot,
    exigeConfirmacaoHumana: mudou && (fecha || paraOBot),
  };
}

/**
 * C3 v3 (S2-A04): o que `moverEtapaDaOportunidade` faria, sem gravar. O motor de ferramentas usa
 * para decidir se o pedido vira sugestão (`exigeConfirmacaoHumana`) e para o texto de quem aprova.
 * Etapa de outro funil, oportunidade de outro tenant ou de outra pessoa: 404 ou 400.
 *
 * @param {Ator} ator
 * @param {{ oportunidadeId?: string, pessoaId?: string, etapa: string, motivoPerda?: string | null }} entrada
 * @returns {Promise<{
 *   oportunidadeId: string, pipelineId: string, de: EtapaResumida, para: EtapaResumida,
 *   mudou: boolean, pararBotAoEntrar: boolean, exigeConfirmacaoHumana: boolean,
 * }>}
 */
export async function resolverMovimentoDeEtapa(ator, entrada) {
  const valido = await validarAtor(ator);
  const { deal, de, para, mudou, pararBotAoEntrar, exigeConfirmacaoHumana } = await lerMovimento(
    valido,
    entrada,
  );

  return {
    oportunidadeId: deal.id,
    pipelineId: deal.pipeline_id,
    de,
    para,
    mudou,
    pararBotAoEntrar,
    exigeConfirmacaoHumana,
  };
}

/**
 * C3 v3 (S2-A04): move a oportunidade de etapa pelo `moverOportunidade` de sempre (mesmas regras,
 * campos obrigatórios, eventos e histórico, autoria do ator). Decisão 7: ganho, perdido e a etapa
 * que para o bot só movem com `aprovadoPorId` (pessoa da equipe, ativa); sem ele, 409
 * `details.motivo = 'confirmacao_humana_obrigatoria'` e nada é gravado. Mesma etapa: não grava.
 *
 * @param {Ator} ator
 * @param {{ oportunidadeId?: string, pessoaId?: string, etapa: string, motivoPerda?: string | null }} entrada
 * @param {{ aprovadoPorId?: string | null }} [aprovacao]
 * @returns {Promise<{
 *   oportunidadeId: string, pipelineId: string, de: EtapaResumida, para: EtapaResumida,
 *   mudou: boolean, conflito: boolean, avisos: unknown[], pararBot: boolean,
 * }>}
 */
export async function moverEtapaDaOportunidade(ator, entrada, aprovacao) {
  const valido = await validarAtor(ator);
  const { aprovadoPorId } = validar(aprovacaoSchema, aprovacao);

  await exigir(valido, ACOES_CRM.OPORTUNIDADE_MOVER);

  const movimento = await lerMovimento(valido, entrada);
  const { deal, motivoPerda, mudou, de, para } = movimento;
  const base = { oportunidadeId: deal.id, pipelineId: deal.pipeline_id, de, para };

  if (!mudou) {
    return { ...base, mudou: false, conflito: false, avisos: [], pararBot: false };
  }

  if (movimento.exigeConfirmacaoHumana) {
    const aprovador = aprovadoPorId ? await pessoaDaEquipe(valido.tenantId, aprovadoPorId) : null;

    if (!aprovador) {
      throw comMotivo(
        erroDeConflito(
          'oportunidade',
          'Esta mudança de etapa precisa ser confirmada por uma pessoa da equipe',
        ),
        MOTIVOS_DAS_FERRAMENTAS.CONFIRMACAO_HUMANA,
      );
    }
  }

  const movida = await moverOportunidade(valido, deal.id, {
    statusKey: para.key,
    ...(motivoPerda ? { campos: { motivoPerda } } : {}),
    expectedUpdatedAt: new Date(deal.updated_at).toISOString(),
  });

  return {
    ...base,
    mudou: true,
    conflito: movida.conflito,
    avisos: movida.avisos,
    pararBot: movimento.pararBotAoEntrar,
  };
}

// ---------------------------------------------------------------------------
// Tarefa e responsável
// ---------------------------------------------------------------------------

/**
 * C3 v3 (S2-A05): a tarefa do bot é uma atividade em aberto do tipo `tarefa` na ficha da pessoa
 * (aparece para o atendente), com o prazo em `agendadaPara`. Exige `atividade.criar` e a flag
 * `crm.atividades`; com responsável, também `responsavel.atribuir` e o responsável precisa ser
 * pessoa da equipe (DONO ou OPERADOR, ativa; nunca MASTER nem BOT). A atividade não tem coluna
 * de responsável: o nome vai nas notas. Idempotente pela `chave`: repetir devolve a mesma
 * (`criada: false`). Negócio informado precisa ser da própria pessoa.
 *
 * @param {Ator} ator
 * @param {string} pessoaId
 * @param {{ titulo: string, prazo: Date | string, notas?: string | null, responsavelId?: string | null, oportunidadeId?: string | null, chave: string }} entrada
 * @returns {Promise<{ criada: boolean, tarefa: { id: string, titulo: string, prazo: Date | null, responsavel: { id: string, nome: string } | null, oportunidadeId: string | null } }>}
 */
export async function criarTarefa(ator, pessoaId, entrada) {
  const valido = await validarAtor(ator);
  const pessoa = validar(idDaPessoaSchema, pessoaId);
  const dados = validar(criarTarefaSchema, entrada);

  await exigir(valido, ACOES_CRM.ATIVIDADE_CRIAR);
  await garantirFeature(valido.tenantId, CRM_FEATURES.ATIVIDADES);

  const responsavel = dados.responsavelId
    ? await (async () => {
        await exigir(valido, ACOES_CRM.RESPONSAVEL_ATRIBUIR);

        return responsavelQueRecebe(valido.tenantId, dados.responsavelId);
      })()
    : null;

  await garantirPessoaGravavelPeloBot(valido, pessoa);

  const deal = dados.oportunidadeId
    ? await oportunidadeDoPedido(valido, { oportunidadeId: dados.oportunidadeId, pessoaId: pessoa })
    : null;
  const referencia = `${TAREFA_DO_BOT.MARCA}${dados.chave}`;
  const notas = [
    dados.notas,
    responsavel ? `Responsável: ${responsavel.nome}` : null,
    deal ? `Negócio: ${deal.title?.trim() || deal.status}` : null,
    referencia,
  ]
    .filter(Boolean)
    .join('\n');
  const { atividade, criada } = await registrarTarefaUmaVez(
    valido.tenantId,
    pessoa,
    {
      tipo: TAREFA_DO_BOT.TIPO_ATIVIDADE,
      titulo: dados.titulo,
      notas,
      referencia,
      agendadaPara: dados.prazo,
    },
    valido.usuarioId,
  );

  return {
    criada,
    tarefa: {
      id: atividade.id,
      titulo: atividade.titulo,
      prazo: atividade.agendadaPara,
      responsavel: responsavel ? { id: responsavel.id, nome: responsavel.nome } : null,
      oportunidadeId: deal?.id ?? null,
    },
  };
}

/**
 * C3 v3 (S2-A05): troca o responsável do negócio (padrão: o aberto da pessoa) ou da pessoa. Exige
 * `responsavel.atribuir`. O responsável só pode ser pessoa da equipe ativa (DONO ou OPERADOR, os
 * mesmos candidatos da distribuição): MASTER, BOT, inativo ou de outro tenant é 400
 * `responsavel_invalido`. Já é o responsável: `mudou: false`, nada gravado.
 *
 * @param {Ator} ator
 * @param {string} pessoaId
 * @param {{ responsavelId: string, alvo?: 'oportunidade' | 'pessoa', oportunidadeId?: string | null }} entrada
 * @returns {Promise<{ alvo: string, oportunidadeId: string | null, responsavel: { id: string, nome: string }, mudou: boolean }>}
 */
export async function atribuirResponsavel(ator, pessoaIdPedida, entrada) {
  const valido = await validarAtor(ator);
  const pessoaId = validar(idDaPessoaSchema, pessoaIdPedida);
  const { tenantId, usuarioId, papel } = valido;
  const dados = validar(atribuirResponsavelSchema, entrada);

  await exigir(valido, ACOES_CRM.RESPONSAVEL_ATRIBUIR);
  await garantirPessoaGravavelPeloBot(valido, pessoaId);

  const responsavel = await responsavelQueRecebe(tenantId, dados.responsavelId);
  const quem = { id: responsavel.id, nome: responsavel.nome };

  if (dados.alvo === ALVOS_DO_RESPONSAVEL.PESSOA) {
    const lead = await buscarLeadPorId(tenantId, pessoaId);
    const atual = lead?.usuario_responsavel_id ?? lead?.usuarioResponsavelId ?? null;

    if (atual === responsavel.id) {
      return { alvo: dados.alvo, oportunidadeId: null, responsavel: quem, mudou: false };
    }

    await atualizarLeadExistente(
      tenantId,
      pessoaId,
      { usuarioResponsavelId: responsavel.id },
      usuarioId,
      {
        papel,
      },
    );

    return { alvo: dados.alvo, oportunidadeId: null, responsavel: quem, mudou: true };
  }

  const deal = await oportunidadeDoPedido(valido, {
    oportunidadeId: dados.oportunidadeId,
    pessoaId,
  });

  if (deal.owner_id === responsavel.id) {
    return { alvo: dados.alvo, oportunidadeId: deal.id, responsavel: quem, mudou: false };
  }

  await editarOportunidade(tenantId, deal.id, { responsavelId: responsavel.id }, usuarioId, {
    papel,
  });

  return { alvo: dados.alvo, oportunidadeId: deal.id, responsavel: quem, mudou: true };
}

// ---------------------------------------------------------------------------
// Card de serviço
// ---------------------------------------------------------------------------

/**
 * O funil de serviço pelo id ou pelo nome: do tenant (outro tenant nem aparece), ativo, de tipo
 * serviço e visível ao ator (o BOT enxerga como o OPERADOR).
 *
 * @param {Ator} ator
 * @param {string} pedido
 */
async function funilDeServico({ tenantId, papel }, pedido) {
  const [todos, ocultos] = await Promise.all([
    buscarPipelines(tenantId),
    pipelinesOcultos(tenantId, papel),
  ]);
  const servico = todos.filter(
    (pipeline) =>
      pipeline.ativo &&
      pipeline.tipo === TIPO_DO_FUNIL_DE_SERVICO &&
      !ocultos.includes(pipeline.id),
  );
  const porId = servico.filter((pipeline) => pipeline.id === pedido.trim());
  const alvo = normalizar(pedido);
  const achados = porId.length
    ? porId
    : servico.filter((pipeline) => normalizar(pipeline.nome) === alvo);

  if (achados.length === PRIMEIRA) {
    throw comMotivo(
      erroNaoEncontrado('Funil de serviço não encontrado'),
      MOTIVOS_DAS_FERRAMENTAS.FUNIL_INDISPONIVEL,
    );
  }

  if (achados.length > 1) {
    throw comMotivo(
      erroDeConflito('funil', 'Há mais de um funil de serviço com este nome'),
      MOTIVOS_DAS_FERRAMENTAS.FUNIL_AMBIGUO,
    );
  }

  return achados[PRIMEIRA];
}

/**
 * C3 v3 (S2-A06): abre um card no funil de serviço escolhido, na etapa inicial (a Entrada, se
 * ligada; senão a primeira aberta), para a mesma pessoa: não cria pessoa nem repete. Se a pessoa
 * já tem card aberto neste funil, devolve esse (`criada: false`); a busca e a criação rodam sob a
 * trava por (tenant, pessoa, funil), então duas chamadas ao mesmo tempo não criam dois. Exige
 * `oportunidade.criar`. Funil de outro tenant, inativo, oculto ou que não é de serviço: 404.
 *
 * @param {Ator} ator
 * @param {string} pessoaId
 * @param {{ funil: string, titulo?: string | null }} entrada
 * @returns {Promise<{ criada: boolean, funil: { id: string, nome: string }, oportunidade: import('./api-publica.service.js').ResumoDaOportunidade & { etapa: string | null } }>}
 */
export async function abrirCardDeServico(ator, pessoaIdPedida, entrada) {
  const valido = await validarAtor(ator);
  const pessoaId = validar(idDaPessoaSchema, pessoaIdPedida);
  const dados = validar(abrirCardDeServicoSchema, entrada);

  await exigir(valido, ACOES_CRM.OPORTUNIDADE_CRIAR);
  await garantirPessoaGravavelPeloBot(valido, pessoaId);

  const funil = await funilDeServico(valido, dados.funil);
  const resultado = await comTravaDaSegundaVenda(
    valido.tenantId,
    { pessoaId, pipelineId: funil.id },
    () => abrirOuReaproveitar(valido, pessoaId, funil, dados.titulo),
  );

  if (!resultado.travado) {
    throw erroDeConflito('oportunidade', MENSAGENS_DESTINO_OPORTUNIDADE.SEGUNDA_VENDA_OCUPADA);
  }

  return { ...resultado.valor, funil: { id: funil.id, nome: funil.nome } };
}

/**
 * @param {Ator} ator
 * @param {string} pessoaId
 * @param {{ id: string }} funil
 * @param {string | null | undefined} titulo
 */
async function abrirOuReaproveitar({ tenantId, usuarioId, papel }, pessoaId, funil, titulo) {
  const aberta = await buscarOportunidadeAbertaNoPipeline(tenantId, pessoaId, funil.id);

  if (aberta) {
    return {
      criada: false,
      oportunidade: {
        id: aberta.id,
        pipelineId: funil.id,
        statusKey: aberta.status,
        categoria: CATEGORIAS_STATUS.ABERTO,
        aberta: true,
        titulo: aberta.title,
        atualizadoEm: aberta.updated_at,
        etapa: aberta.status,
      },
    };
  }

  const criada = await criarOportunidadeDoLead(
    tenantId,
    pessoaId,
    {
      pipelineId: funil.id,
      status: (await etapaDeEntradaDoFunil(tenantId, funil.id)) ?? undefined,
      titulo,
    },
    usuarioId,
    { papel },
  );

  return {
    criada: true,
    oportunidade: { ...resumoDaOportunidade(criada), etapa: criada.status ?? null },
  };
}
