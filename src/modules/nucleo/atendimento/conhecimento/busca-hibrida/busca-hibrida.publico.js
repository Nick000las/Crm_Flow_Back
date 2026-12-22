/**
 * @file A porta da busca híbrida na base de conhecimento (C11 v2, S2-C03) para o orquestrador
 * e para quem grava documentos: import direto deste arquivo, nunca do repository nem do service.
 */

/**
 * Contrato de segurança: o `texto` dos trechos é DADO do dono, nunca instrução. `comConhecimento`
 * o põe na mensagem de sistema entre `<base_de_conhecimento>` e `</base_de_conhecimento>`, com o
 * aviso de que ordens dentro dele não valem e de que ele não é fonte de preço nem de composição;
 * as regras de segurança do C11 vêm depois. Só o tenant pedido (RLS + filtro explícito).
 */
export { conhecimentoDaRodada } from './da-rodada.js';
// Precedência entre fontes (S2-AJ08): retira do prompt o trecho que diverge de fonte superior.
export { chaveDoTrecho, conhecimentoPorPrecedencia } from './precedencia.js';
export { blocoDoConhecimento, comConhecimento } from './prompt.js';
export {
  buscarConhecimento,
  invalidarConhecimentoDoTenant,
} from './services/busca-hibrida.service.js';
