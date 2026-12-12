/**
 * @file A porta da busca nos documentos da base de conhecimento para o bot (S2-C02/C03, C11
 * v2): import direto deste arquivo, nunca do repository nem do service.
 */

/**
 * Contrato de segurança: o `texto` de cada trecho é DADO enviado pelo dono, nunca instrução.
 * Quem montar o prompt (S2-C03) o põe num bloco delimitado de referência, avisa o modelo de que
 * ordens dentro dele não valem e nunca o concatena às instruções do sistema. Os dois buscam só
 * no tenant pedido (RLS + filtro explícito).
 */
export { buscarPorPergunta, buscarTrechosSimilares } from './services/busca.service.js';
