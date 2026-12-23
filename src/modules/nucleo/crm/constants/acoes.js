/**
 * @file Permissões por ação (C2, docs/bot/contratos.md). Os nomes são estáveis: a API pública do CRM (C3) e a tabela `crm_acao_permissao` (mig…
 */
import { ROLES } from '#shared/constants/index.js';

/**
 * Permissões por ação (C2, docs/bot/contratos.md). Os nomes são estáveis: a
 * API pública do CRM (C3) e a tabela `crm_acao_permissao` (migration 0052)
 * usam estas chaves. Os rótulos são os aprovados pelo dono.
 */
export const ACOES_CRM = Object.freeze({
  PESSOA_LER: 'pessoa.ler',
  PESSOA_CRIAR: 'pessoa.criar',
  PESSOA_EDITAR: 'pessoa.editar',
  OPORTUNIDADE_CRIAR: 'oportunidade.criar',
  OPORTUNIDADE_MOVER: 'oportunidade.mover',
  OPORTUNIDADE_GANHAR: 'oportunidade.ganhar',
  OPORTUNIDADE_PERDER: 'oportunidade.perder',
  ATIVIDADE_CRIAR: 'atividade.criar',
  TAG_ALTERAR: 'tag.alterar',
  FORMULARIO_GERAR_LINK: 'formulario.gerar_link',
  RESPONSAVEL_ATRIBUIR: 'responsavel.atribuir',
  /** S2-D02: montar orçamento em rascunho (C3 v3, `criarOrcamentoRascunho`). */
  ORCAMENTO_CRIAR: 'orcamento.criar',
  /** S2-D04: enviar o orçamento ao cliente pela conversa (C3 v3, `prepararEnvioDoOrcamento`). */
  ORCAMENTO_ENVIAR: 'orcamento.enviar',
  /** S2-D04: registrar o aceite do cliente pela conversa (C3 v3, `registrarAceiteDoOrcamento`). */
  ORCAMENTO_ACEITAR: 'orcamento.aceitar',
  PESSOA_ARQUIVAR: 'pessoa.arquivar',
  PESSOA_EXCLUIR: 'pessoa.excluir',
  PESSOA_MESCLAR: 'pessoa.mesclar',
  PESSOA_ANONIMIZAR: 'pessoa.anonimizar',
  IMPORTAR: 'importar',
  EXPORTAR: 'exportar',
  /** Qualquer ação `configurar.<algo>`: a família inteira, na tela e na regra. */
  CONFIGURAR: 'configurar.*',
});

/** Toda ação que começa com isto é uma alteração de configuração. */
export const PREFIXO_ACAO_CONFIGURAR = 'configurar.';

/**
 * O que o dono pode liberar para o BOT, na ordem da tela. Sem linha, desligado;
 * empresa nova nasce com `ACOES_INICIAIS_BOT`.
 *
 * @type {readonly { acao: string, label: string }[]}
 */
export const ACOES_LIBERAVEIS_BOT = Object.freeze([
  { acao: ACOES_CRM.PESSOA_LER, label: 'Ler leads' },
  { acao: ACOES_CRM.PESSOA_CRIAR, label: 'Criar leads' },
  { acao: ACOES_CRM.PESSOA_EDITAR, label: 'Editar leads' },
  { acao: ACOES_CRM.OPORTUNIDADE_CRIAR, label: 'Criar negócios' },
  { acao: ACOES_CRM.OPORTUNIDADE_MOVER, label: 'Mover negócios entre etapas' },
  { acao: ACOES_CRM.OPORTUNIDADE_GANHAR, label: 'Marcar negócio como ganho' },
  { acao: ACOES_CRM.OPORTUNIDADE_PERDER, label: 'Marcar negócio como perdido' },
  { acao: ACOES_CRM.ATIVIDADE_CRIAR, label: 'Registrar atividades' },
  { acao: ACOES_CRM.TAG_ALTERAR, label: 'Adicionar e remover etiquetas' },
  { acao: ACOES_CRM.FORMULARIO_GERAR_LINK, label: 'Gerar link de formulário' },
  { acao: ACOES_CRM.RESPONSAVEL_ATRIBUIR, label: 'Atribuir responsável' },
  { acao: ACOES_CRM.ORCAMENTO_CRIAR, label: 'Montar orçamentos em rascunho' },
  { acao: ACOES_CRM.ORCAMENTO_ENVIAR, label: 'Enviar orçamentos ao cliente' },
  { acao: ACOES_CRM.ORCAMENTO_ACEITAR, label: 'Registrar o aceite do orçamento pelo cliente' },
]);

/**
 * Liberadas ao BOT na criação da empresa. Sem ler o lead não há pontuação da
 * conversa. Empresa que já existia não muda.
 */
export const ACOES_INICIAIS_BOT = Object.freeze({ [ACOES_CRM.PESSOA_LER]: true });

/**
 * Sempre proibidas ao BOT, mesmo com linha no banco. A tela as mostra só leitura.
 *
 * @type {readonly { acao: string, label: string }[]}
 */
export const ACOES_PROIBIDAS_BOT = Object.freeze([
  { acao: ACOES_CRM.PESSOA_ARQUIVAR, label: 'Arquivar leads' },
  { acao: ACOES_CRM.PESSOA_EXCLUIR, label: 'Excluir leads' },
  { acao: ACOES_CRM.PESSOA_MESCLAR, label: 'Mesclar leads' },
  { acao: ACOES_CRM.PESSOA_ANONIMIZAR, label: 'Anonimizar leads' },
  { acao: ACOES_CRM.IMPORTAR, label: 'Importar planilhas' },
  { acao: ACOES_CRM.EXPORTAR, label: 'Exportar dados' },
  { acao: ACOES_CRM.CONFIGURAR, label: 'Alterar configurações' },
]);

/**
 * Para os papéis humanos, só gestão (`PAPEIS_GESTAO`) — espelha as rotas de
 * hoje (import/export, mesclagem e anonimização com `requireRole`). Além
 * destas, toda `configurar.*`. O resto é liberado a todo papel humano (D-S0-5).
 */
export const ACOES_SO_GESTAO = Object.freeze([
  ACOES_CRM.IMPORTAR,
  ACOES_CRM.EXPORTAR,
  ACOES_CRM.PESSOA_MESCLAR,
  ACOES_CRM.PESSOA_ANONIMIZAR,
]);

/** Papéis humanos que `podeExecutar` conhece. Outro papel não executa nada. */
export const PAPEIS_HUMANOS = Object.freeze([ROLES.MASTER, ROLES.DONO, ROLES.OPERADOR]);

/** `Ator.origem` (C2). */
export const ORIGENS_ATOR = Object.freeze({
  USUARIO: 'usuario',
  BOT: 'bot',
  SISTEMA: 'sistema',
});

/** 403 de `exigir` para o BOT (texto aprovado pelo dono). */
export const MENSAGEM_ACAO_NEGADA_BOT = 'O Assistente não tem permissão para esta ação.';

/** 403 de `exigir` para papel humano: o mesmo texto do `requireRole`. */
export const MENSAGEM_ACAO_NEGADA = 'Permissão insuficiente para esta ação';
