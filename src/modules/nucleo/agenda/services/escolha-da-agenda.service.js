/**
 * @file SERVICE: a escolha do bot na agenda (S3-A05, AG-07, C14 v1.4). Lê o catálogo ativo do
 * tenant (serviços, recursos, unidades e quem atende o quê) e resolve o pedido em
 * `escolha-da-agenda.js`. Só leitura, com RLS.
 */
import { lerCatalogoDaEscolha } from '../adapters/agenda-escolha.repository.js';
import { LIMITES_AGENDA } from '../constants.js';
import { erroCampoInvalido } from './erros.js';
import { LIMITES_DA_ESCOLHA, resolverEscolha } from './escolha-da-agenda.js';

/**
 * Texto do bot → nome limpo ou `null`; texto grande demais é 400 no campo.
 *
 * @param {unknown} valor
 * @param {string} campo
 * @returns {string | null}
 */
function nomeOpcional(valor, campo) {
  if (valor === null || valor === undefined) {
    return null;
  }

  const nome = typeof valor === 'string' ? valor.trim() : '';

  if (nome.length > LIMITES_AGENDA.NOME_MAXIMO) {
    throw erroCampoInvalido(campo, 'Nome grande demais');
  }

  return nome.length > 0 ? nome : null;
}

/**
 * C14 `resolverEscolhaDaAgenda`: o serviço, a unidade e o profissional que o bot vai consultar,
 * pelos nomes que o cliente usou; ou, se algo é ambíguo, não existe ou tem mais de uma opção,
 * o pedido de escolha com até cinco nomes do cadastro. Nunca escolhe sozinho entre duas.
 *
 * @param {string} tenantId
 * @param {{ servico?: string | null, unidade?: string | null, profissional?: string | null,
 *   avulso?: boolean, qualquerProfissional?: boolean }} pedido
 * @returns {Promise<import('./escolha-da-agenda.js').ResultadoDaEscolha>}
 */
export async function resolverEscolhaDaAgenda(tenantId, pedido) {
  const servico = nomeOpcional(pedido.servico, 'servico');
  const unidade = nomeOpcional(pedido.unidade, 'unidade');
  const profissional = nomeOpcional(pedido.profissional, 'profissional');
  const { servicos, recursos } = await lerCatalogoDaEscolha(tenantId, {
    servicosMaximo: LIMITES_DA_ESCOLHA.SERVICOS_LIDOS,
    recursosMaximo: LIMITES_DA_ESCOLHA.RECURSOS_LIDOS,
  });

  return resolverEscolha(
    {
      servicos: servicos.map((linha) => ({
        id: linha.id,
        nome: linha.nome,
        duracaoMinutos: linha.duracao_minutos,
      })),
      recursos: recursos.map((linha) => ({
        id: linha.id,
        tipo: linha.tipo,
        nome: linha.nome,
        unidadeId: linha.unidade_id,
        servicoIds: linha.servico_ids ?? [],
      })),
    },
    {
      servico,
      unidade,
      profissional,
      avulso: pedido.avulso === true,
      qualquerProfissional: pedido.qualquerProfissional === true,
    },
  );
}
