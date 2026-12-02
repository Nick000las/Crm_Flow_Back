/**
 * @file Serviço de anonimização de dados do titular no módulo de atendimento.
 */
import { excluirPorIds } from '#core/armazenamento/armazenamento.js';

import {
  anonimizarDadosDoTitular,
  listarArquivosDoTitular,
} from '../adapters/anonimizacao.repository.js';

/**
 * Gancho `anonimizarTitular` do Atendimento (C4, B8): o CRM anonimizou a
 * pessoa e o job do core (`#core/anonimizacao`) chama isto até dar certo.
 *
 * 1. A mídia das mensagens da pessoa sai pelo armazenamento do core (C5,
 *    `excluirPorIds`), fora da transação do banco: o provedor não participa
 *    dela. Se o provedor falha, o arquivo fica `excluido` com exclusão
 *    pendente e o worker do atendimento tenta de novo; a leitura já não abre.
 * 2. Numa transação, as mensagens perdem conteúdo, transcrição e arquivo, as
 *    conversas abertas ou pausadas viram `resolvida` e os contatos perdem
 *    nome, telefone e o `wa_id` (`adapters/anonimizacao.repository.js`).
 *
 * A mídia sai antes: se a transação falhar, a próxima tentativa acha os
 * mesmos arquivos (já excluídos, sem efeito) e refaz o resto. Idempotente: a
 * segunda chamada devolve tudo zerado, sem erro. Roda mesmo com o módulo
 * desligado no tenant. Só contagens na resposta; nada de dado pessoal.
 *
 * @type {import('#core/types/module.js').AnonimizarTitular}
 */
export async function anonimizarTitular({ tenantId, pessoaId }) {
  const arquivos = await listarArquivosDoTitular(tenantId, pessoaId);

  if (arquivos.length > 0) {
    await excluirPorIds({ tenantId, ids: arquivos });
  }

  const { conversas, conversasResolvidas, mensagens, midias, contatos } =
    await anonimizarDadosDoTitular(tenantId, pessoaId);

  return { afetados: { conversas, conversasResolvidas, mensagens, midias, contatos } };
}
