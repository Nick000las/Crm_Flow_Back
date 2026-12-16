/**
 * @file Valida a entrada das rotas dos testes do bot (S2-A16): o caso (título, conversa de
 * entrada, o que se espera), a execução (com o aviso de custo confirmado) e a publicação. As
 * mensagens dizem o que fazer.
 */
import { z } from 'zod';

import { DIRECOES_DA_MENSAGEM } from '#modules/nucleo/atendimento/constants.js';
import { NOME_DA_FERRAMENTA } from '#modules/nucleo/atendimento/ferramentas/constants.js';
import { uuidSchema } from '#shared/validators/index.js';

import { AVALIACOES, LIMITES_DOS_TESTES as L, ORIGENS_DA_AVALIACAO } from '../constants.js';
import { normalizarNumeroDeTeste } from '../whatsapp-de-teste.js';

const titulo = z
  .string({ required_error: 'Dê um título ao caso', invalid_type_error: 'Dê um título ao caso' })
  .trim()
  .min(L.TITULO_MINIMO, `Dê um título com pelo menos ${L.TITULO_MINIMO} letras`)
  .max(L.TITULO, `Use um título com até ${L.TITULO} caracteres`);

const mensagem = z
  .object({
    direcao: z.enum([DIRECOES_DA_MENSAGEM.ENTRADA, DIRECOES_DA_MENSAGEM.SAIDA]),
    texto: z.string().trim().min(1, 'Escreva a mensagem').max(L.TEXTO_DA_EMPRESA),
  })
  .strict()
  .refine(
    (item) =>
      item.direcao !== DIRECOES_DA_MENSAGEM.ENTRADA || item.texto.length <= L.TEXTO_DO_CLIENTE,
    {
      path: ['texto'],
      message: `A mensagem do cliente tem no máximo ${L.TEXTO_DO_CLIENTE} caracteres`,
    },
  );

const mensagens = z
  .array(mensagem, { required_error: 'Escreva a mensagem do cliente' })
  .min(1, 'Escreva ao menos a mensagem do cliente')
  .max(L.TURNOS_POR_CASO, `Use no máximo ${L.TURNOS_POR_CASO} mensagens por caso`)
  .refine((lista) => lista.at(-1)?.direcao === DIRECOES_DA_MENSAGEM.ENTRADA, {
    message: 'A última mensagem do caso precisa ser do cliente',
  });

const frases = z
  .array(
    z
      .string()
      .trim()
      .min(1, 'Escreva a frase ou apague a linha')
      .max(L.TAMANHO_DA_FRASE, `Use frases com até ${L.TAMANHO_DA_FRASE} caracteres`),
  )
  .max(L.FRASES, `Use no máximo ${L.FRASES} frases`)
  .default([]);

const ferramentas = z
  .array(z.string().regex(NOME_DA_FERRAMENTA, 'Ferramenta inválida'))
  .max(L.FERRAMENTAS, `Use no máximo ${L.FERRAMENTAS} ferramentas`)
  .default([]);

const esperado = z
  .object({
    contem: frases,
    naoContem: frases,
    ferramentasDeve: ferramentas,
    ferramentasNaoDeve: ferramentas,
    transbordar: z.boolean().nullish().default(null),
  })
  .strict()
  .transform((valor) => ({ ...valor, transbordar: valor.transbordar ?? null }))
  .refine(
    (valor) =>
      valor.contem.length +
        valor.naoContem.length +
        valor.ferramentasDeve.length +
        valor.ferramentasNaoDeve.length >
        0 || valor.transbordar !== null,
    { message: 'Diga o que a resposta deve ou não conter, ou o que o bot deve fazer' },
  );

export const casoSchema = z
  .object({ titulo, mensagens, esperado, ativo: z.boolean().default(true) })
  .strict();

export const editarCasoSchema = casoSchema.extend({ versao: z.number().int().min(1) }).strict();

export const casoParamSchema = z.object({ id: uuidSchema }).strict();

export const ativoSchema = z.object({ ativo: z.boolean() }).strict();

/** `confirmaCusto` precisa ser `true`: o dono viu a estimativa antes de gastar IA. */
export const executarSchema = z
  .object({
    confirmaCusto: z.literal(true, {
      errorMap: () => ({ message: 'Confirme o custo estimado para rodar os casos' }),
    }),
    tipo: z.enum(['manual', 'publicacao']).default('manual'),
  })
  .strict();

export const publicarSchema = z
  .object({
    execucaoId: uuidSchema,
    // S2-AJ11: não há "publicar com reprovado": o campo saiu e o `.strict()` recusa quem o mandar.
    /** S2-AJ10: "li os avisos" da conferência da configuração. */
    confirmarAvisos: z.boolean().default(false),
    observacao: z
      .string()
      .trim()
      .max(L.OBSERVACAO, `Use até ${L.OBSERVACAO} caracteres na observação`)
      .nullish()
      .transform((valor) => valor || null),
  })
  .strict();

export const execucaoParamSchema = z.object({ id: uuidSchema }).strict();

/** Id de um caso de ouro (o código, não o banco): `ouro-1`, `ouro-2`... */
const REFERENCIA_DE_OURO = /^ouro-\d+$/;

export const casoDeOuroParamSchema = z
  .object({ id: z.string().regex(REFERENCIA_DE_OURO, 'Caso de ouro não encontrado') })
  .strict();

/** Desligar um caso de ouro pede `confirmaDesligar: true` (o dono vê o porquê antes). */
export const desligarOuroSchema = z
  .object({ ativo: z.boolean(), confirmaDesligar: z.boolean().default(false) })
  .strict();

/**
 * A avaliação 👍/👎 (S2-A17). Origem `caso` leva a execução e a referência do caso; origem
 * `simulador` não leva nenhum dos dois. O comentário é opcional e cabe em 200 caracteres.
 */
export const avaliacaoSchema = z
  .object({
    origem: z.enum([
      ORIGENS_DA_AVALIACAO.SIMULADOR,
      ORIGENS_DA_AVALIACAO.CASO,
      ORIGENS_DA_AVALIACAO.WHATSAPP,
    ]),
    avaliacao: z.enum([AVALIACOES.BOA, AVALIACOES.RUIM]),
    comentario: z
      .string()
      .max(
        L.COMENTARIO_DA_AVALIACAO,
        `Use até ${L.COMENTARIO_DA_AVALIACAO} caracteres no comentário`,
      )
      .nullish()
      .transform((valor) => valor ?? null),
    trechoDaResposta: z
      .string()
      .trim()
      .min(1, 'A resposta está vazia')
      .max(
        L.TRECHO_DA_RESPOSTA,
        `A resposta avaliada tem no máximo ${L.TRECHO_DA_RESPOSTA} caracteres`,
      ),
    casoReferencia: z
      .union([uuidSchema, z.string().regex(REFERENCIA_DE_OURO)])
      .nullish()
      .transform((valor) => valor ?? null),
    execucaoId: uuidSchema.nullish().transform((valor) => valor ?? null),
    /** Só na origem `whatsapp`: a mensagem do bot avaliada (opcional; a tela mostra a nota). */
    mensagemId: uuidSchema.nullish().transform((valor) => valor ?? null),
  })
  .strict()
  .refine(
    (valor) =>
      valor.origem === ORIGENS_DA_AVALIACAO.CASO
        ? valor.casoReferencia !== null && valor.execucaoId !== null
        : valor.casoReferencia === null && valor.execucaoId === null,
    {
      message:
        'Avalie um resultado dos casos com a execução e o caso, ou a resposta do Simulador ou do WhatsApp de teste',
    },
  )
  .refine((valor) => valor.mensagemId === null || valor.origem === ORIGENS_DA_AVALIACAO.WHATSAPP, {
    message: 'A mensagem avaliada só vale para a resposta do WhatsApp de teste',
  });

/** O número de teste: só dígitos com DDI 55 (12 ou 13 dígitos), ou sem DDI (o back põe o 55). */
export const numeroDeTesteSchema = z
  .object({
    numero: z
      .string({
        required_error: 'Informe o número do seu WhatsApp',
        invalid_type_error: 'Informe o número do seu WhatsApp',
      })
      .trim()
      .transform((valor, ctx) => {
        const numero = normalizarNumeroDeTeste(valor);

        if (!numero) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: 'Informe o número com DDD, por exemplo 11 91234-5678',
          });

          return z.NEVER;
        }

        return numero;
      }),
  })
  .strict();
