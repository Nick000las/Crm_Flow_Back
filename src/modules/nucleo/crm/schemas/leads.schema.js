/**
 * @file Na edição, `null` limpa o campo e omitir mantém o valor (ver
 * `leads.repository.js#atualizarLead`) — por isso as Camadas 1/2 aceitam `null` lá, mas não na
 * criação.
 */
import { z } from 'zod';

import { E164_PHONE, LIST_LIMITS, TEXT_LIMITS } from '#shared/constants/index.js';

import { LISTA_BASES_LEGAIS } from '../constants.js';
import { mapaDeValores } from './limites.schema.js';

// Menor E.164 válido ("+" e 8 dígitos); a regra fina é de `normalizarTelefone`.
const TELEFONE_MIN_CARACTERES = E164_PHONE.MIN_DIGITS;

// Camada 1 (docs/produto/crm-pessoas-e-campos.md) — sempre ativa, mesmo nível
// de nome/telefone. `email`/`telefone` são cada um opcional isoladamente
// (regra "pelo menos um dos dois" é validada no service, contra o objeto
// completo — não dá pra expressar "A ou B obrigatório" por campo isolado).
/** @param {string} mensagem */
export const opcaoDeLista = (mensagem) =>
  z
    .string({ invalid_type_error: mensagem })
    .trim()
    .min(TEXT_LIMITS.NON_EMPTY_MIN_LENGTH, mensagem)
    .max(TEXT_LIMITS.TEXTO_CURTO, 'Valor longo demais')
    .optional();

const camposCamada1 = {
  email: z
    .string({ invalid_type_error: 'Informe um e-mail válido' })
    .trim()
    .email('Informe um e-mail válido')
    .max(TEXT_LIMITS.EMAIL, 'E-mail longo demais')
    .optional(),
  telefone: z
    .string({ invalid_type_error: 'Informe um telefone válido' })
    .min(TELEFONE_MIN_CARACTERES, 'Informe um telefone válido')
    .max(TEXT_LIMITS.CHAVE, 'Telefone longo demais')
    .optional(),
  // Listas configuráveis (M3): a opção válida depende do tenant, então só a
  // forma é checada aqui; `leads.service.js` confere contra `crm_option`.
  fonteLead: opcaoDeLista('Origem do lead inválida'),
  status: opcaoDeLista('Etapa inválida'),
  tags: z
    .array(
      z
        .string({ invalid_type_error: 'Tag inválida' })
        .trim()
        .min(TEXT_LIMITS.NON_EMPTY_MIN_LENGTH, 'Tag vazia')
        .max(TEXT_LIMITS.NOME, 'Tag longa demais'),
    )
    .max(LIST_LIMITS.GRANDE, 'Tags demais')
    .optional(),
  ultimaInteracaoEm: z.coerce.date({ invalid_type_error: 'Informe uma data válida' }).optional(),
  // M10: omitido (ou vazio) → a primeira palavra do nome; `null` na edição
  // volta ao derivado. Ver primeiro-nome.service.js.
  primeiroNome: z
    .string({ invalid_type_error: 'Informe um primeiro nome válido' })
    .trim()
    .max(TEXT_LIMITS.TEXTO_CURTO, 'Primeiro nome longo demais')
    .optional(),
};

// Camada 2 — nativa, mas só visível/obrigatória se o tenant ligar (ver
// configuração em `crm_field`, via field-schema.service.js). O `service`
// valida a obrigatoriedade dinâmica; aqui é só forma/tipo de cada campo.
/** @param {number} maximo @param {string} mensagem */
const texto = (maximo, mensagem) =>
  z.string({ invalid_type_error: 'Informe um valor válido' }).max(maximo, mensagem).optional();

const camposCamada2 = {
  empresa: texto(TEXT_LIMITS.TEXTO_CURTO, 'Nome de empresa longo demais'),
  cargo: texto(TEXT_LIMITS.TEXTO_CURTO, 'Cargo longo demais'),
  cpf: texto(TEXT_LIMITS.CHAVE, 'CPF longo demais'),
  cnpj: texto(TEXT_LIMITS.CHAVE, 'CNPJ longo demais'),
  cidade: texto(TEXT_LIMITS.TEXTO_CURTO, 'Cidade longa demais'),
  uf: texto(TEXT_LIMITS.CHAVE, 'UF longa demais'),
  cep: texto(TEXT_LIMITS.CHAVE, 'CEP longo demais'),
  endereco: texto(TEXT_LIMITS.TEXTO_LONGO, 'Endereço longo demais'),
  campanhaUtm: texto(TEXT_LIMITS.URL, 'Campanha longa demais'),
  dataConversao: z.coerce.date({ invalid_type_error: 'Informe uma data válida' }).optional(),
  probabilidadeFechamento: z.number({ invalid_type_error: 'Informe um número válido' }).optional(),
  dataPrevistaFechamento: z.coerce
    .date({ invalid_type_error: 'Informe uma data válida' })
    .optional(),
  motivoPerda: opcaoDeLista('Motivo de perda inválido'),
  leadScore: z.number({ invalid_type_error: 'Informe um número válido' }).optional(),
  proximoFollowup: z.coerce.date({ invalid_type_error: 'Informe uma data válida' }).optional(),
  // M15 (LGPD): categorias fixas da lei. Data da base legal, origem do
  // registro e data do opt-out são do back — fora do payload (o Zod descarta).
  baseLegal: z
    .enum(/** @type {[string, ...string[]]} */ ([...LISTA_BASES_LEGAIS]), {
      errorMap: () => ({ message: `Base legal deve ser uma de: ${LISTA_BASES_LEGAIS.join(', ')}` }),
    })
    .optional(),
};

// M15: opt-out de marketing como sim/não; o back carimba a data.
const optOutMarketing = z
  .boolean({ invalid_type_error: 'Informe sim ou não para o opt-out' })
  .optional();

export const usuarioResponsavelIdSchema = z
  .string({ invalid_type_error: 'Informe um responsável válido' })
  .uuid('Informe um responsável válido');

/**
 * Na edição, `null` limpa o campo e omitir mantém o valor (ver
 * `leads.repository.js#atualizarLead`) — por isso as Camadas 1/2 aceitam
 * `null` lá, mas não na criação.
 *
 * @param {Record<string, z.ZodTypeAny>} campos
 */
// M7: o usuário viu o aviso de possível duplicado (409 DUPLICATE_WARNING)
// e confirmou. Não destrava `block`.
const ignorarDuplicados = z
  .boolean({ invalid_type_error: 'Informe se deve ignorar duplicados' })
  .optional();

function aceitandoNull(campos) {
  return Object.fromEntries(
    Object.entries(campos).map(([chave, schema]) => [chave, schema.nullable()]),
  );
}

export const criarLeadBodySchema = z
  .object({
    nome: z
      .string({
        required_error: 'Informe o nome do lead',
        invalid_type_error: 'Informe um nome válido',
      })
      .trim()
      .min(TEXT_LIMITS.NON_EMPTY_MIN_LENGTH, 'Informe o nome do lead')
      .max(TEXT_LIMITS.TEXTO_CURTO, 'Nome longo demais'),
    // Opcional: é o id da opção de status, como a leitura devolve. Sem ele e
    // sem `status`, o lead nasce no primeiro status aberto do pipeline padrão.
    funilEstagioId: z
      .string({ invalid_type_error: 'Informe um estágio de funil válido' })
      .uuid('Informe um estágio de funil válido')
      .optional(),
    valor: z.number({ invalid_type_error: 'Informe um valor válido' }).optional(),
    // Validação de forma só ("é um objeto") — obrigatoriedade/tipo por
    // chave depende dos campos personalizados (`crm_field`), que é dado de
    // banco por tenant, então só o service consegue validar isso de verdade.
    customFields: mapaDeValores().optional(),
    // Omitido → o próprio usuário que está criando (ver leads.service.js).
    usuarioResponsavelId: usuarioResponsavelIdSchema.optional(),
    ignorarDuplicados,
    optOutMarketing,
    ...camposCamada1,
    ...camposCamada2,
  })
  // Primeira linha de defesa por UX (erro 400 claro na borda) — a
  // constraint `chk_leads_email_ou_telefone` no banco é a rede de
  // segurança final, o service repete essa checagem antes do INSERT.
  .refine((dados) => Boolean(dados.email) || Boolean(dados.telefone), {
    message: 'Informe e-mail ou telefone',
    path: ['email'],
  });

// Tudo opcional — edição é parcial. Campo omitido mantém o valor; `null`
// limpa (exceto `nome`, `status` e `funilEstagioId`, que nunca ficam vazios); em
// `customFields`, `{ chave: null }` remove a chave. Regras que dependem do
// lead atual ("sobra e-mail ou telefone", campo obrigatório não pode ser
// limpo) ficam no service.
export const atualizarLeadBodySchema = z.object({
  // P8: com a versão lida, editar uma versão antiga dá 409 com o estado atual.
  expectedUpdatedAt: z
    .string({ invalid_type_error: 'Informe uma versão válida' })
    .datetime({ message: 'Informe uma versão válida', offset: true })
    .optional(),
  nome: z
    .string({ invalid_type_error: 'Informe um nome válido' })
    .trim()
    .min(TEXT_LIMITS.NON_EMPTY_MIN_LENGTH, 'Informe o nome do lead')
    .max(TEXT_LIMITS.TEXTO_CURTO, 'Nome longo demais')
    .optional(),
  funilEstagioId: z
    .string({ invalid_type_error: 'Informe um estágio de funil válido' })
    .uuid('Informe um estágio de funil válido')
    .optional(),
  valor: z.number({ invalid_type_error: 'Informe um valor válido' }).nullable().optional(),
  usuarioResponsavelId: usuarioResponsavelIdSchema.nullable().optional(),
  customFields: mapaDeValores().optional(),
  ignorarDuplicados,
  optOutMarketing,
  ...aceitandoNull(camposCamada1),
  ...aceitandoNull(camposCamada2),
});

// POST /crm/leads/merge (M7) — `escolhas`: por chave da API (inclusive a do
// personalizado), de qual lead vem o valor. Sem escolha: o do principal,
// ou o do secundário se o do principal estiver vazio.
export const mesclarLeadsBodySchema = z
  .object({
    principalId: z
      .string({ required_error: 'Informe o lead que fica' })
      .uuid('Id de lead inválido'),
    secundarioId: z
      .string({ required_error: 'Informe o lead que será descartado' })
      .uuid('Id de lead inválido'),
    escolhas: z
      .record(
        z.string().max(TEXT_LIMITS.TEXTO_CURTO, 'Nome de campo longo demais'),
        z.enum(['principal', 'secundario'], {
          errorMap: () => ({ message: 'Escolha "principal" ou "secundario"' }),
        }),
      )
      .refine((mapa) => Object.keys(mapa).length <= LIST_LIMITS.GRANDE, 'Escolhas demais')
      .optional(),
  })
  .strict();

// POST /crm/leads/duplicados — checagem ao vivo do formulário (não salva).
// `leadId` = o lead em edição (fica de fora dos candidatos).
export const checarDuplicadosBodySchema = z
  .object({
    leadId: z.string().uuid('Id de lead inválido').optional(),
    email: z.string().max(TEXT_LIMITS.EMAIL, 'E-mail longo demais').optional(),
    telefone: z.string().max(TEXT_LIMITS.CHAVE, 'Telefone longo demais').optional(),
    cnpj: z.string().max(TEXT_LIMITS.CHAVE, 'CNPJ longo demais').optional(),
    cpf: z.string().max(TEXT_LIMITS.CHAVE, 'CPF longo demais').optional(),
  })
  .strict();

export const leadIdParamSchema = z.object({
  id: z.string({ required_error: 'Informe o id do lead' }).uuid('Id de lead inválido'),
});
