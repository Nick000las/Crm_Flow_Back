/**
 * @file Schemas Zod da API pública interna do CRM.
 */
import { z } from 'zod';

import { LIST_LIMITS, ROLES, TEXT_LIMITS } from '#shared/constants/index.js';

import {
  BUSCA_PARA_VINCULO,
  CAMPOS_EXTRAIDOS_MAXIMO,
  CANAIS_DO_ATENDIMENTO,
  CHAVES_FORA_DA_EDICAO_PELA_API,
  FORMATO_DO_CODIGO_DE_ORIGEM,
  LIMITE_DO_DETALHE_DA_ORIGEM,
  LIMITES_CATALOGO,
  MENSAGENS_API_PUBLICA,
  MENSAGENS_CAMPOS_DO_BOT,
  ORIGENS_ATOR,
  ORIGENS_DA_ATIVIDADE,
  RESUMO_DA_CONVERSA,
} from '../constants.js';
import { criarAtividadeBodySchema } from './atividades.schema.js';
import { atualizarLeadBodySchema } from './leads.schema.js';
import { valorLivre } from './limites.schema.js';
import { criarOportunidadeBodySchema, mudarStatusBodySchema } from './oportunidades.schema.js';

/**
 * Entradas da API pública do CRM (C3, docs/bot/contratos.md). Quem chama é
 * outro módulo, não o HTTP: o service converte o erro do Zod no mesmo 400
 * `VALIDATION_ERROR` das rotas. O tenant nunca vem daqui: vem do `ator`.
 */

const uuid = (mensagem) => z.string({ required_error: mensagem }).uuid(mensagem);

/** `Ator` (C2): quem executa. */
export const atorSchema = z.object({
  tenantId: uuid('Ator sem tenant'),
  usuarioId: uuid('Ator sem usuário'),
  papel: z.enum(/** @type {[string, ...string[]]} */ (Object.values(ROLES))),
  origem: z.enum(/** @type {[string, ...string[]]} */ (Object.values(ORIGENS_ATOR))),
});

export const idDaPessoaSchema = uuid('Id de pessoa inválido');
export const idDoTenantSchema = uuid('Id de tenant inválido');
export const idDaOportunidadeSchema = uuid('Id de negócio inválido');
export const idDoFormularioSchema = uuid('Id de formulário inválido');

const telefone = z
  .string({
    required_error: MENSAGENS_API_PUBLICA.TELEFONE_OBRIGATORIO,
    invalid_type_error: MENSAGENS_API_PUBLICA.TELEFONE_INVALIDO,
  })
  .trim()
  .min(TEXT_LIMITS.NON_EMPTY_MIN_LENGTH, MENSAGENS_API_PUBLICA.TELEFONE_OBRIGATORIO)
  .max(TEXT_LIMITS.TELEFONE, MENSAGENS_API_PUBLICA.TELEFONE_INVALIDO);

const canal = z.enum(/** @type {[string, ...string[]]} */ ([...CANAIS_DO_ATENDIMENTO]), {
  errorMap: () => ({ message: `Use um destes canais: ${CANAIS_DO_ATENDIMENTO.join(', ')}` }),
});

export const identificarPessoaSchema = z.object({ telefone });

// Na Sprint 0, só telefone: `handle` é aceito e ainda não identifica ninguém.
/**
 * S2-E05: origem da primeira mensagem (link `wa.me` com código, ou anúncio). Entrada do atendimento
 * já validada lá; aqui é a segunda trava, porque vai para o banco. O código tem o formato do
 * marcador `[origem:codigo]`; o detalhe vem da Meta (título do anúncio) e só é texto curto.
 */
export const origemDaPessoaSchema = z.object({
  codigo: z.string().regex(FORMATO_DO_CODIGO_DE_ORIGEM, 'Código de origem inválido'),
  detalhe: z
    .string()
    .trim()
    .max(LIMITE_DO_DETALHE_DA_ORIGEM)
    .nullish()
    .transform((texto) => texto || null),
});

export const identificarOuCriarPessoaSchema = z.object({
  canal,
  telefone,
  handle: z.string().max(TEXT_LIMITS.NOME, 'Identificador do contato longo demais').optional(),
  origem: origemDaPessoaSchema.optional(),
  nome: z
    .string({ invalid_type_error: 'Informe um nome válido' })
    .trim()
    .min(TEXT_LIMITS.NON_EMPTY_MIN_LENGTH, 'Informe um nome válido')
    .max(TEXT_LIMITS.TEXTO_CURTO, 'Nome longo demais')
    .optional(),
});

/** S3-B01: a pessoa do link público de autoagendamento (só telefone e nome, sem canal). */
export const identificarOuCriarPessoaPeloAgendamentoSchema = z
  .object({
    telefone,
    nome: z
      .string({ invalid_type_error: 'Informe um nome válido' })
      .trim()
      .min(TEXT_LIMITS.NON_EMPTY_MIN_LENGTH, 'Informe um nome válido')
      .max(TEXT_LIMITS.TEXTO_CURTO, 'Nome longo demais'),
  })
  .strict();

export const lerContextoSchema = z
  .object({
    campos: z
      .array(z.string().max(TEXT_LIMITS.TEXTO_CURTO, 'Campo inválido'))
      .max(LIST_LIMITS.GRANDE, 'Campos demais')
      .optional(),
  })
  .strict()
  .default({});

/** `listarCatalogo` (S1-B13): busca livre opcional e limite (padrão e máximo 200). */
export const listarCatalogoSchema = z
  .object({
    busca: z
      .string({ invalid_type_error: 'Informe a busca como texto' })
      .trim()
      .max(LIMITES_CATALOGO.BUSCA_MAXIMA, 'Busca muito longa')
      .optional()
      .transform((texto) => texto || undefined),
    limite: z
      .number({ invalid_type_error: 'Informe um limite válido' })
      .int('Informe um limite inteiro')
      .min(TEXT_LIMITS.NON_EMPTY_MIN_LENGTH, 'O limite mínimo é 1')
      .max(LIMITES_CATALOGO.LIMITE_MAXIMO, `O limite máximo é ${LIMITES_CATALOGO.LIMITE_MAXIMO}`)
      .optional(),
  })
  .strict()
  .default({});

/** O patch é o do PUT de pessoa, sem as chaves que têm função própria. */
export const patchDaPessoaSchema = atualizarLeadBodySchema
  .omit({
    expectedUpdatedAt: true,
    ...Object.fromEntries(
      Object.keys(CHAVES_FORA_DA_EDICAO_PELA_API).map((chave) => [chave, true]),
    ),
  })
  .strict();

export const versaoSchema = z
  .object({ expectedUpdatedAt: atualizarLeadBodySchema.shape.expectedUpdatedAt })
  .strict()
  .default({});

export const tagsSchema = z
  .array(
    z
      .string({ invalid_type_error: 'Informe tags válidas' })
      .trim()
      .min(TEXT_LIMITS.NON_EMPTY_MIN_LENGTH, 'Informe tags válidas')
      .max(TEXT_LIMITS.NOME, 'Tag longa demais'),
    { required_error: 'Informe as tags', invalid_type_error: 'Informe as tags numa lista' },
  )
  .min(TEXT_LIMITS.NON_EMPTY_MIN_LENGTH, 'Informe ao menos uma tag')
  .max(LIST_LIMITS.MEDIA, 'Tags demais de uma vez');

/** S1-B09: o bot aplica tags existentes; desconhecida não é erro (vira `ignoradas`). */
export const aplicarTagsSchema = z.object({ tags: tagsSchema }).strict();

export const criarOportunidadeSchema = criarOportunidadeBodySchema
  .pick({ titulo: true, valor: true })
  .extend({
    pipelineId: uuid('Informe o funil'),
    statusKey: criarOportunidadeBodySchema.shape.status,
  })
  .strict();

const acaoDoBot = z
  .string({ required_error: 'Informe a ação', invalid_type_error: 'Informe a ação como texto' })
  .trim()
  .min(TEXT_LIMITS.NON_EMPTY_MIN_LENGTH, 'Informe a ação')
  .max(TEXT_LIMITS.CHAVE, 'Ação inválida');

/** `obterDestinoOportunidade` (S1-B07): a ação do bot. Ação sem destino devolve `null`. */
export const obterDestinoSchema = z.object({ acao: acaoDoBot }).strict();

/** `registrarOportunidadeDaAcao` (S1-B07): a ação e, opcionais, título e valor. */
export const registrarOportunidadeDaAcaoSchema = criarOportunidadeBodySchema
  .pick({ titulo: true, valor: true })
  .extend({ acao: acaoDoBot })
  .strict();

export const moverOportunidadeSchema = z
  .object({
    statusKey: mudarStatusBodySchema.shape.status,
    campos: mudarStatusBodySchema
      .pick({ motivoPerda: true, probabilidadeFechamento: true })
      .strict()
      .optional(),
    expectedUpdatedAt: mudarStatusBodySchema.shape.expectedUpdatedAt,
  })
  .strict();

export const registrarAtividadeSchema = criarAtividadeBodySchema
  .omit({ tipo: true })
  .extend({
    tipoKey: criarAtividadeBodySchema.shape.tipo,
    // Só pela API pública: quem registra em nome da agenda. A rota HTTP não aceita.
    origem: z.enum([ORIGENS_DA_ATIVIDADE.AGENDA]).optional(),
  })
  .strict();

export const gerarLinkSchema = z
  .object({ oportunidadeId: uuid('Id de negócio inválido').optional() })
  .strict()
  .default({});

export const optOutSchema = z.object({ origem: canal }).strict();

/**
 * S1-E06: exatamente um entre `busca` (texto livre) e `ids` (os candidatos da
 * duplicidade). `limite` padrão e máximo vêm de `BUSCA_PARA_VINCULO`.
 */
export const buscarParaVinculoSchema = z
  .object({
    busca: z
      .string({ invalid_type_error: 'Informe a busca como texto' })
      .trim()
      .min(BUSCA_PARA_VINCULO.BUSCA_MIN_LENGTH, 'Informe ao menos 2 caracteres na busca')
      .max(TEXT_LIMITS.BUSCA, 'Busca muito longa')
      .optional(),
    ids: z
      .array(uuid('Id de pessoa inválido'))
      .min(TEXT_LIMITS.NON_EMPTY_MIN_LENGTH, 'Informe ao menos um id')
      .max(BUSCA_PARA_VINCULO.IDS_MAXIMO, `Informe até ${BUSCA_PARA_VINCULO.IDS_MAXIMO} ids`)
      .optional(),
    limite: z
      .number({ invalid_type_error: 'Informe o limite como número' })
      .int()
      .min(BUSCA_PARA_VINCULO.LIMITE_MINIMO)
      .max(BUSCA_PARA_VINCULO.LIMITE_MAXIMO)
      .optional(),
  })
  .strict()
  .refine((valor) => (valor.busca === undefined) !== (valor.ids === undefined), {
    message: 'Informe a busca ou os ids, um dos dois',
  });

/**
 * S1-B06 (CRM-02): os campos extraídos da conversa, `{ chave: valor }`, nativos
 * e personalizados juntos (como `lerContextoPessoa` devolve). Aqui só a forma:
 * a permissão e o tipo de cada campo são conferidos um a um no service.
 */
export const camposExtraidosSchema = z
  .record(z.string().max(TEXT_LIMITS.TEXTO_CURTO, 'Nome de campo longo demais'), valorLivre, {
    required_error: MENSAGENS_CAMPOS_DO_BOT.CAMPOS_OBRIGATORIOS,
    invalid_type_error: MENSAGENS_CAMPOS_DO_BOT.CAMPOS_EM_OBJETO,
  })
  .refine((campos) => Object.keys(campos).length >= TEXT_LIMITS.NON_EMPTY_MIN_LENGTH, {
    message: MENSAGENS_CAMPOS_DO_BOT.CAMPOS_OBRIGATORIOS,
  })
  .refine((campos) => Object.keys(campos).length <= CAMPOS_EXTRAIDOS_MAXIMO, {
    message: `Informe até ${CAMPOS_EXTRAIDOS_MAXIMO} campos por vez`,
  });

/** De onde veio a extração: só para o histórico. */
export const origemDaExtracaoSchema = z
  .object({
    conversaId: uuid('Id de conversa inválido').optional(),
    // S2-AJ03: a rodada do bot que extraiu (vai ao histórico) e a proteção do que uma pessoa
    // preencheu (o campo preenchido só é trocado se o último a escrevê-lo foi o próprio BOT).
    rodadaId: uuid('Id de rodada inválido').optional(),
    protegerPreenchidos: z.boolean().optional(),
  })
  .strict()
  .default({});

/**
 * S1-B10: o resumo da conversa. `periodo` separa os resumos da mesma conversa
 * (ex.: o encerramento de cada ciclo); sem ele, a conversa tem um resumo só.
 */
export const resumoDaConversaSchema = z
  .object({
    conversaId: uuid('Informe a conversa'),
    resumo: z
      .string({ required_error: 'Informe o resumo', invalid_type_error: 'Informe o resumo' })
      .trim()
      .min(TEXT_LIMITS.NON_EMPTY_MIN_LENGTH, 'Informe o resumo')
      .max(
        RESUMO_DA_CONVERSA.RESUMO_MAXIMO,
        `O resumo vai até ${RESUMO_DA_CONVERSA.RESUMO_MAXIMO} caracteres`,
      ),
    periodo: z
      .string({ invalid_type_error: 'Informe o período como texto' })
      .trim()
      .min(TEXT_LIMITS.NON_EMPTY_MIN_LENGTH, 'Informe o período')
      .max(RESUMO_DA_CONVERSA.PERIODO_MAXIMO, 'Período longo demais')
      .regex(/^[\w:.+-]+$/, 'Use só letras, números e : . + - _ no período')
      .optional(),
  })
  .strict();

/** S1-E08: as pessoas da página do inbox (até `IDS_MAXIMO`, o mesmo lote da busca para vínculo). */
export const resumirOportunidadesSchema = z
  .array(uuid('Id de pessoa inválido'))
  .max(BUSCA_PARA_VINCULO.IDS_MAXIMO, `Informe até ${BUSCA_PARA_VINCULO.IDS_MAXIMO} ids`);
