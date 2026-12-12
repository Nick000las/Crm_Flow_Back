/**
 * @file Regras puras dos gatilhos de etapa (S2-A09, C15 v0): o esquema da chave na configuração
 * por tenant (S2-A18), a limpeza do que vale (etapa e rotina que ainda existem), a leitura de um
 * evento do CRM como "entrou na etapa" e a rotina preferida de uma pessoa. Sem banco e sem rede.
 */
import { z } from 'zod';

import {
  CHAVE_DOS_GATILHOS_DE_ETAPA,
  EVENTO_DE_CRIACAO,
  LIMITES_DOS_GATILHOS,
  MENSAGENS_DOS_GATILHOS,
} from './constants.js';

/**
 * @typedef {{ pipelineId: string, etapa: string, pararBot: boolean, rotinaId: string | null }} Gatilho
 * @typedef {{ chave: string, nome: string, categoria: string }} EtapaDoFunil
 * @typedef {{ id: string, nome: string, tipo: string, etapas: EtapaDoFunil[] }} FunilComEtapas
 * @typedef {{ id: string, titulo: string }} RotinaAtiva
 */

const itemSchema = z
  .object({
    pipelineId: z.string({ required_error: 'Informe o funil' }).uuid('Funil inválido'),
    etapa: z
      .string({ required_error: 'Informe a etapa' })
      .trim()
      .min(1, 'Informe a etapa')
      .max(LIMITES_DOS_GATILHOS.CHAVE_DA_ETAPA, 'Etapa inválida'),
    pararBot: z.boolean({ invalid_type_error: 'Escolha se o bot para ao entrar' }).default(false),
    rotinaId: z.string().uuid('Rotina inválida').nullable().default(null),
  })
  .strict();

/** Uma etapa por (funil, etapa), até o limite. Item sem efeito (nada marcado) sai na limpeza. */
export const gatilhosSchema = z
  .object({
    etapas: z
      .array(itemSchema)
      .max(LIMITES_DOS_GATILHOS.ETAPAS, MENSAGENS_DOS_GATILHOS.MUITAS)
      .default([])
      .refine(
        (itens) => new Set(itens.map(chaveDoItem)).size === itens.length,
        MENSAGENS_DOS_GATILHOS.REPETIDA,
      )
      .transform((itens) => itens.filter(temEfeito)),
  })
  .strict();

/** @type {import('#core/configuracao-tenant/registro.js').ChaveDeConfiguracao} */
export const CONFIGURACAO_DOS_GATILHOS = {
  id: CHAVE_DOS_GATILHOS_DE_ETAPA,
  descricao:
    'Gatilhos de etapa do funil (C15 v0): parar o bot quando uma pessoa move o card para a etapa e a rotina preferida do bot na etapa.',
  esquema: gatilhosSchema,
  versaoEsquema: 1,
  padroes: { generico: { etapas: [] } },
};

/** @param {{ pipelineId: string, etapa: string }} item */
export function chaveDoItem(item) {
  return `${item.pipelineId}:${item.etapa}`;
}

/** @param {{ pararBot?: boolean, rotinaId?: string | null }} item */
function temEfeito(item) {
  return item.pararBot === true || Boolean(item.rotinaId);
}

/**
 * Os itens válidos de um valor lido (gravado pela rota, pela rota genérica do S2-A18 ou
 * restaurado). Valor fora do esquema: nenhum.
 *
 * @param {unknown} valor
 * @returns {Gatilho[]}
 */
export function itensDoValor(valor) {
  const lido = gatilhosSchema.safeParse(valor ?? { etapas: [] });

  return lido.success ? /** @type {Gatilho[]} */ (lido.data.etapas) : [];
}

/**
 * O que vale hoje: só etapas ativas de funis ativos; rotina fora das ativas do tenant vira "sem
 * rotina" (marcada `rotinaIndisponivel`). Devolve também quantos itens apontam para etapa que não
 * existe mais (a tela avisa).
 *
 * @param {Gatilho[]} itens
 * @param {{ funis: FunilComEtapas[], rotinas: RotinaAtiva[] }} existentes
 */
export function gatilhosQueValem(itens, { funis, rotinas }) {
  const etapas = new Map(
    funis.flatMap((funil) =>
      funil.etapas.map((etapa) => [
        chaveDoItem({ pipelineId: funil.id, etapa: etapa.chave }),
        etapa,
      ]),
    ),
  );
  const ativas = new Set(rotinas.map((rotina) => rotina.id));
  /** @type {Map<string, Gatilho & { rotinaIndisponivel: boolean, nome: string }>} */
  const validos = new Map();
  let ignorados = 0;

  for (const item of itens) {
    const etapa = etapas.get(chaveDoItem(item));

    if (!etapa) {
      ignorados += 1;
      continue;
    }

    const rotinaOk = !item.rotinaId || ativas.has(item.rotinaId);

    validos.set(chaveDoItem(item), {
      ...item,
      nome: etapa.nome,
      rotinaId: rotinaOk ? item.rotinaId : null,
      rotinaIndisponivel: !rotinaOk,
    });
  }

  return { validos, ignorados };
}

/**
 * A tela: cada funil ativo com as etapas ativas e o que está marcado nelas.
 *
 * @param {Gatilho[]} itens
 * @param {{ funis: FunilComEtapas[], rotinas: RotinaAtiva[] }} existentes
 */
export function visaoDosGatilhos(itens, existentes) {
  const { validos, ignorados } = gatilhosQueValem(itens, existentes);

  return {
    funis: existentes.funis.map((funil) => ({
      id: funil.id,
      nome: funil.nome,
      tipo: funil.tipo,
      etapas: funil.etapas.map((etapa) => {
        const chave = chaveDoItem({ pipelineId: funil.id, etapa: etapa.chave });
        const gatilho = validos.get(chave);

        return {
          chave: etapa.chave,
          nome: etapa.nome,
          categoria: etapa.categoria,
          pararBot: gatilho?.pararBot === true,
          rotinaId: gatilho?.rotinaId ?? null,
          rotinaIndisponivel: gatilho?.rotinaIndisponivel === true,
        };
      }),
    })),
    rotinas: existentes.rotinas.map((rotina) => ({ id: rotina.id, titulo: rotina.titulo })),
    ignorados,
  };
}

/**
 * Os erros de campo do PUT (`etapas.<i>.etapa`, `.pipelineId`, `.rotinaId`): etapa ou funil que
 * não existe (ativo) e rotina que não está entre as ativas do tenant. Vazio = pode gravar.
 *
 * @param {Gatilho[]} itens
 * @param {{ funis: FunilComEtapas[], rotinas: RotinaAtiva[] }} existentes
 * @returns {Record<string, string[]>}
 */
export function errosDosGatilhos(itens, { funis, rotinas }) {
  const funisPorId = new Map(funis.map((funil) => [funil.id, funil]));
  const ativas = new Set(rotinas.map((rotina) => rotina.id));
  /** @type {Record<string, string[]>} */
  const erros = {};

  itens.forEach((item, indice) => {
    // Item sem nada marcado não é gravado: não precisa existir.
    if (!temEfeito(item)) {
      return;
    }

    const funil = funisPorId.get(item.pipelineId);

    if (!funil) {
      erros[`etapas.${indice}.pipelineId`] = [MENSAGENS_DOS_GATILHOS.FUNIL_INEXISTENTE];
    } else if (!funil.etapas.some((etapa) => etapa.chave === item.etapa)) {
      erros[`etapas.${indice}.etapa`] = [MENSAGENS_DOS_GATILHOS.ETAPA_INEXISTENTE];
    }

    if (item.rotinaId && !ativas.has(item.rotinaId)) {
      erros[`etapas.${indice}.rotinaId`] = [MENSAGENS_DOS_GATILHOS.ROTINA_INVALIDA];
    }
  });

  return erros;
}

/**
 * Um evento do CRM (C1, `EventoCRM`) é a entrada de um negócio numa etapa? Criado (nasce na
 * etapa), mudou de etapa ou trocou de funil. Devolve onde entrou e quem fez (`autorId` nulo =
 * sistema), ou `null` (mesma etapa, evento de outro tipo ou sem os ids).
 *
 * @param {{ tipo: string, entidade: { tipo: string, id: string }, chaves: Record<string, unknown> }} evento
 * @returns {{ oportunidadeId: string, pessoaId: string, pipelineId: string, etapa: string,
 *   autorId: string | null } | null}
 */
export function entradaNaEtapa(evento) {
  const { chaves = {} } = evento ?? {};
  const texto = (valor) => (typeof valor === 'string' && valor.length > 0 ? valor : null);
  const pessoaId = texto(chaves.leadId);
  const pipelineId = texto(chaves.pipelineId);
  const etapa = texto(chaves.status);

  if (evento?.entidade?.tipo !== 'deal' || !pessoaId || !pipelineId || !etapa) {
    return null;
  }

  const trocouDeFunil =
    texto(chaves.pipelineAnteriorId) !== null && chaves.pipelineAnteriorId !== pipelineId;
  const mudouDeEtapa = texto(chaves.statusAnterior) !== null && chaves.statusAnterior !== etapa;

  if (evento.tipo !== EVENTO_DE_CRIACAO && !trocouDeFunil && !mudouDeEtapa) {
    return null;
  }

  return {
    oportunidadeId: evento.entidade.id,
    pessoaId,
    pipelineId,
    etapa,
    autorId: texto(chaves.autorId),
  };
}

/**
 * A rotina preferida da pessoa: a das etapas dos negócios abertos dela. Mais de uma rotina
 * diferente entre os negócios: nenhuma (o código não escolhe por ela; o modelo segue sem
 * sugestão).
 *
 * @param {{ pipelineId: string, etapa: string }[]} abertas
 * @param {Map<string, { rotinaId: string | null }>} validos
 * @returns {string | null}
 */
export function rotinaPreferida(abertas, validos) {
  const rotinas = new Set(
    abertas.map((aberta) => validos.get(chaveDoItem(aberta))?.rotinaId).filter(Boolean),
  );

  return rotinas.size === 1 ? /** @type {string} */ ([...rotinas][0]) : null;
}

/**
 * O nome da etapa cabe em `transbordos.termo` (até 60), sem quebra de linha.
 *
 * @param {string | null | undefined} nome
 */
export function termoDaEtapa(nome) {
  const limpo = (nome ?? '').replace(/\s+/gu, ' ').trim();

  return limpo ? limpo.slice(0, LIMITES_DOS_GATILHOS.TERMO) : null;
}
