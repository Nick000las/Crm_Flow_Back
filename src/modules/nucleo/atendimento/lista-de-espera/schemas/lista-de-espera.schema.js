/**
 * @file Schema Zod da configuração dos avisos da lista de espera (S3-B02). Mensagens em português,
 * para a tela mostrar.
 */
import { z } from 'zod';

import { LIMITES_DA_LISTA_DE_ESPERA as L, VARIAVEIS_DO_AVISO } from '../constants.js';

const TAMANHO_MAXIMO_DO_NOME = 512;

const inteiro = (campo, minimo, maximo) =>
  z
    .number({ required_error: `Informe ${campo}`, invalid_type_error: `Informe ${campo}` })
    .int(`Use um número inteiro em ${campo}`)
    .min(minimo, `O mínimo de ${campo} é ${minimo}`)
    .max(maximo, `O máximo de ${campo} é ${maximo}`);

/** Template aprovado na Meta: nome e idioma e as variáveis NA ORDEM de {{1}}, {{2}}... */
const template = z
  .object({
    nome: z
      .string({ required_error: 'Informe o nome do template' })
      .trim()
      .min(1, 'Informe o nome do template')
      .max(TAMANHO_MAXIMO_DO_NOME, 'O nome do template é longo demais')
      .regex(/^[a-z0-9_]+$/u, 'Use só letras minúsculas, números e _ no nome do template'),
    idioma: z
      .string({ required_error: 'Informe o idioma do template' })
      .trim()
      .regex(/^[a-z]{2}(_[A-Z]{2})?$/u, 'Use o código do idioma, como pt_BR')
      .default('pt_BR'),
    variaveis: z
      .array(z.enum(/** @type {[string, ...string[]]} */ ([...VARIAVEIS_DO_AVISO])), {
        invalid_type_error: 'Informe as variáveis do template',
      })
      .max(L.VARIAVEIS_POR_TEMPLATE, `No máximo ${L.VARIAVEIS_POR_TEMPLATE} variáveis`),
  })
  .strict()
  .nullable();

export const configuracaoDaListaDeEsperaSchema = z
  .object({
    avisosAtivos: z.boolean({ required_error: 'Informe se os avisos ficam ligados' }),
    lote: inteiro('interessados por vez', L.LOTE_MINIMO, L.LOTE_MAXIMO),
    janelaRespostaMinutos: inteiro(
      'minutos para responder',
      L.JANELA_MINIMA_MIN,
      L.JANELA_MAXIMA_MIN,
    ),
    validadeDias: inteiro('dias na lista', L.VALIDADE_MINIMA_DIAS, L.VALIDADE_MAXIMA_DIAS),
    template: template.default(null),
  })
  .strict();
