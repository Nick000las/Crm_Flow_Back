/**
 * @file Corpo do PUT e da prévia da pontuação (S2-E06): a estrutura geral e a versão lida (trava
 * otimista do S2-A18). Cada peso e cada faixa são conferidos pelo esquema da chave, com os
 * caminhos dos campos na resposta.
 */
import { z } from 'zod';

export const salvarPontuacaoBodySchema = z
  .object({
    ativo: z.boolean({ invalid_type_error: 'Escolha ligar ou desligar' }).optional(),
    pesos: z.unknown(),
    faixas: z.unknown(),
    versaoAtual: z.number().int().min(0).optional(),
  })
  .strict();

export const previaDaPontuacaoBodySchema = z
  .object({
    ativo: z.boolean().optional(),
    pesos: z.unknown(),
    faixas: z.unknown(),
  })
  .strict();
