/**
 * @file Roda `Module.aoPagamentoRecebido(pagamento)` dos módulos quando o MASTER lança o
 * pagamento de um cliente (M7.3): é assim que o financeiro da plataforma recebe o lançamento sem
 * o core nomear módulo.
 */
import { modulosRegistrados } from '#core/registry/modules.js';

/**
 * Best-effort de propósito: o pagamento já foi gravado e quem lançou não deve ver erro por causa
 * de um módulo. O que falhar aqui o job do módulo refaz (idempotente). Nunca lança.
 *
 * @param {import('#core/types/module.js').PagamentoRecebido} pagamento
 * @returns {Promise<void>}
 */
export async function notificarPagamentoRecebido(pagamento) {
  const alvos = modulosRegistrados().filter((modulo) => typeof modulo.aoPagamentoRecebido === 'function');
  const resultados = await Promise.allSettled(alvos.map(async (modulo) => modulo.aoPagamentoRecebido(pagamento)));

  resultados.forEach((resultado, indice) => {
    if (resultado.status === 'rejected') {
      // Só o código: a mensagem do banco pode trazer a linha (nome do cliente).
      const erro = resultado.reason?.code ?? resultado.reason?.name ?? 'erro';

      console.error(`[pagamento] ${alvos[indice].key} não recebeu o pagamento ${pagamento.id}: ${erro}`);
    }
  });
}
