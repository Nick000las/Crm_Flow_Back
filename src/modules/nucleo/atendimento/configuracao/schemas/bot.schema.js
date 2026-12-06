/**
 * @file Schemas Zod da chave do bot (CFG-02): corpo de ligar e desligar e id do canal na rota.
 */
import { z } from 'zod';

const MENSAGEM_LIGADO = 'Informe ligado: true ou false';

// `.strict()` recusa campo desconhecido, como nas demais rotas do atendimento.
export const botBodySchema = z
  .object({
    ligado: z.boolean({
      required_error: MENSAGEM_LIGADO,
      invalid_type_error: MENSAGEM_LIGADO,
    }),
  })
  .strict();

export const canalDoBotParamSchema = z
  .object({
    canalId: z.string().uuid('Canal inválido'),
  })
  .strict();
