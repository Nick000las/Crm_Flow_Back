/**
 * @file Valida os parâmetros da leitura da mídia de uma mensagem pelo inbox (S1-E05): os ids da
 * conversa e da mensagem.
 */
import { z } from 'zod';

const uuid = (mensagem) => z.string({ required_error: mensagem }).uuid(mensagem);

/** `:conversaId` e `:mensagemId` de `.../mensagens/:mensagemId/midia`. */
export const midiaDaMensagemParamSchema = z
  .object({
    conversaId: uuid('Id de conversa inválido'),
    mensagemId: uuid('Id de mensagem inválido'),
  })
  .strict();
