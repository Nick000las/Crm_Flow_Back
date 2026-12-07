/**
 * @file Schemas Zod das rotas de templates (S1-F01): forma e tamanho dos campos. As regras da Meta
 * (variáveis, botões, exemplos) ficam em `../validacao.js` e valem no envio.
 */
import { z } from 'zod';

import {
  CATEGORIAS_DO_TEMPLATE,
  ESTADOS_DO_TEMPLATE,
  IDIOMA_PADRAO,
  LIMITES_DO_TEMPLATE,
  PADRAO_DO_IDIOMA,
  PADRAO_DO_NOME,
  TIPOS_DE_BOTAO,
} from '../constants.js';

/** Folga sobre o limite da Meta: o rascunho aceita texto maior; o envio é que recusa. */
const FOLGA_DO_SCHEMA = LIMITES_DO_TEMPLATE.FOLGA_DO_SCHEMA;

const texto = (mensagem = 'Informe um texto') =>
  z.string({ required_error: mensagem, invalid_type_error: 'Informe um texto' });

/** Opcional que aceita `null` para limpar. */
const textoOuNulo = (maximo) => texto().max(maximo, `Use até ${maximo} caracteres`).nullable();

const nome = texto('Informe o nome do template')
  .trim()
  .min(1, 'Informe o nome do template')
  .max(LIMITES_DO_TEMPLATE.NOME_MAX, `Use até ${LIMITES_DO_TEMPLATE.NOME_MAX} caracteres`)
  .regex(PADRAO_DO_NOME, 'Use só letras minúsculas, números e _');

const idioma = texto().trim().regex(PADRAO_DO_IDIOMA, 'Use um idioma da Meta, como pt_BR');

const categoria = z.enum(Object.values(CATEGORIAS_DO_TEMPLATE), {
  required_error: 'Informe a categoria',
  invalid_type_error: 'Categoria inválida',
  message: 'Categoria inválida',
});

const corpo = texto('Informe o texto da mensagem').min(1, 'Informe o texto da mensagem');

/** Com `campo` (S1-F03), `posicao` e `exemplo` podem faltar: o texto traz `{{campo}}`. */
const variavel = z
  .object({
    posicao: z.number().int().min(1).optional(),
    exemplo: texto().max(LIMITES_DO_TEMPLATE.EXEMPLO_MAX).optional(),
    campo: texto().max(LIMITES_DO_TEMPLATE.CAMPO_MAX).nullish(),
  })
  .strict()
  .refine((dados) => dados.campo || (dados.posicao && dados.exemplo !== undefined), {
    message: 'Informe a posição e o exemplo, ou o campo',
  });

const botao = z
  .object({
    tipo: z.enum(Object.values(TIPOS_DE_BOTAO), { message: 'Tipo de botão inválido' }),
    texto: texto().max(LIMITES_DO_TEMPLATE.BOTAO_TEXTO_MAX * FOLGA_DO_SCHEMA),
    url: texto().max(LIMITES_DO_TEMPLATE.URL_MAX).nullish(),
    telefone: texto().max(LIMITES_DO_TEMPLATE.BOTAO_TEXTO_MAX).nullish(),
    exemplo: texto().max(LIMITES_DO_TEMPLATE.URL_MAX).nullish(),
  })
  .strict();

const corpoComum = {
  cabecalho: textoOuNulo(LIMITES_DO_TEMPLATE.CABECALHO_MAX * FOLGA_DO_SCHEMA).optional(),
  rodape: textoOuNulo(LIMITES_DO_TEMPLATE.RODAPE_MAX * FOLGA_DO_SCHEMA).optional(),
  variaveis: z.array(variavel).max(LIMITES_DO_TEMPLATE.CORPO_MAX),
  botoes: z.array(botao).max(LIMITES_DO_TEMPLATE.BOTOES_MAX * FOLGA_DO_SCHEMA),
};

export const criarTemplateBodySchema = z
  .object({
    canalId: z.string().uuid('Canal inválido'),
    nome,
    idioma: idioma.default(IDIOMA_PADRAO),
    categoria,
    corpo: corpo.max(LIMITES_DO_TEMPLATE.CORPO_MAX * FOLGA_DO_SCHEMA),
    ...corpoComum,
    variaveis: corpoComum.variaveis.default([]),
    botoes: corpoComum.botoes.default([]),
  })
  .strict();

export const atualizarTemplateBodySchema = z
  .object({
    nome: nome.optional(),
    idioma: idioma.optional(),
    categoria: categoria.optional(),
    corpo: corpo.max(LIMITES_DO_TEMPLATE.CORPO_MAX * FOLGA_DO_SCHEMA).optional(),
    ...corpoComum,
    variaveis: corpoComum.variaveis.optional(),
    botoes: corpoComum.botoes.optional(),
  })
  .strict()
  .refine((corpoDaRequisicao) => Object.keys(corpoDaRequisicao).length > 0, {
    message: 'Informe ao menos um campo',
  });

export const templateIdParamSchema = z
  .object({ id: z.string().uuid('Template inválido') })
  .strict();

export const listarTemplatesQuerySchema = z
  .object({
    canalId: z.string().uuid('Canal inválido').optional(),
    estado: z.enum(Object.values(ESTADOS_DO_TEMPLATE), { message: 'Estado inválido' }).optional(),
  })
  .strict();
