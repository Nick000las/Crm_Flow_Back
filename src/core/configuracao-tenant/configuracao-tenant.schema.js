/**
 * @file Schemas Zod do envelope HTTP da configuração por tenant (`/configuracoes/:chave`). Só o
 * envelope: o formato do `valor` é validado pelo esquema da própria chave, no service.
 */
import { z } from 'zod';

import { CONFIGURACAO_TENANT } from './constants.js';

const VERSAO_MINIMA = 1;

const versaoAtual = z
  .number({ invalid_type_error: 'Informe o número da versão que você abriu para editar' })
  .int('Informe o número da versão que você abriu para editar')
  .min(0, 'Informe o número da versão que você abriu para editar')
  .optional();

export const chaveParamSchema = z.object({
  chave: z
    .string({ required_error: 'Informe a configuração' })
    .max(CONFIGURACAO_TENANT.MAX_CHAVE, 'Configuração não encontrada')
    .regex(CONFIGURACAO_TENANT.PADRAO_CHAVE, 'Configuração não encontrada'),
});

/** `PUT /configuracoes/:chave`. `versaoAtual` (opcional) evita sobrescrever quem salvou antes. */
export const salvarConfiguracaoBodySchema = z
  .object(
    { valor: z.unknown(), versaoAtual },
    { invalid_type_error: 'Envie um objeto com o campo valor' },
  )
  .strict()
  .refine((corpo) => corpo.valor !== undefined, {
    path: ['valor'],
    message: 'Informe o valor da configuração',
  });

/** `POST /configuracoes/:chave/restaurar`. */
export const restaurarVersaoBodySchema = z
  .object(
    {
      versao: z
        .number({
          required_error: 'Escolha a versão do histórico que quer restaurar',
          invalid_type_error: 'Escolha a versão do histórico que quer restaurar',
        })
        .int('Escolha a versão do histórico que quer restaurar')
        .min(VERSAO_MINIMA, 'Escolha a versão do histórico que quer restaurar'),
      versaoAtual,
    },
    { invalid_type_error: 'Envie um objeto com o campo versao' },
  )
  .strict();

/** `GET /configuracoes/:chave/historico?limite=`. */
export const historicoQuerySchema = z.object({
  limite: z.coerce
    .number({ invalid_type_error: 'Informe quantas versões quer ver' })
    .int('Informe quantas versões quer ver')
    .min(1, 'Informe quantas versões quer ver')
    .max(
      CONFIGURACAO_TENANT.HISTORICO_MAXIMO,
      `Veja no máximo ${CONFIGURACAO_TENANT.HISTORICO_MAXIMO} versões por vez`,
    )
    .default(CONFIGURACAO_TENANT.HISTORICO_PADRAO),
});
