/**
 * @file SERVICE: permissão por campo (M13).
 */
import { AppError, erroDeValidacao } from '#core/errors/app-error.js';
import { featureAtiva, garantirFeature } from '#core/tenant/feature-flags.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import { substituirPermissoesDoPapel } from '../adapters/crm-field-permissions.repository.js';
import {
  ACESSOS_CAMPO,
  CAMADA,
  CHAVES_CONTATO,
  CHAVES_SEM_RESTRICAO,
  CRM_FEATURES,
  PAPEIS_COM_LISTA_DE_PERMITIDOS,
  PAPEIS_COM_PERMISSAO,
  PAPEIS_GESTAO,
  TIPOS_REGRA,
} from '../constants.js';
import { invalidarSchemaCampos, obterSchemaCampos } from './field-schema.service.js';

/**
 * SERVICE: permissão por campo (M13). Aplicada no back por um "schema do
 * papel": o schema de campos do tenant SEM os campos ocultos pro papel e
 * com `acesso` em cada campo. Leitura, filtro, histórico e layout já tiram
 * do lead o que não está no schema (como fazem com campo desligado) — o
 * oculto some por esse mesmo caminho. A escrita confere à parte
 * (`garantirEscritaPermitida`): campo "só ver" ou oculto no payload → 403.
 *
 * DONO e MASTER ignoram (veem e editam tudo); sem a flag `crm.permissoes`,
 * ninguém é restringido, exceto pelo campo sensível (FM1): sem linha, ele é
 * oculto para o papel, com ou sem a flag. Com a flag, o dono pode liberá-lo.
 * Import, export e mesclagem já são só de gestão.
 *
 * BOT (C2) é lista de permitidos: sem linha, todo campo é oculto, inclusive o
 * Nome, e nem o "Nome sempre editável" nem a regra do contato valem para ele.
 * As linhas do BOT só valem com a flag `crm.assistente` (com ou sem
 * `crm.permissoes`); sem ela, o BOT não vê nenhum campo. Papel desconhecido
 * segue o mesmo caminho, sem linha nenhuma: não vê nada.
 *
 * @typedef {import('./field-schema.service.js').SchemaCampos} SchemaCampos
 * @typedef {{ acesso: string, label: string, camada: number }} Restricao
 * @typedef {SchemaCampos & { restritos?: Map<string, Restricao> }} SchemaDoPapel
 *   `restritos`: por `chave`, os campos que o papel não edita (só ver ou oculto)
 */

const MENSAGEM_SEM_PERMISSAO = 'Você não tem permissão para alterar este campo';

/** A flag que põe cada papel na matriz de permissões. */
const FLAG_DO_PAPEL = Object.freeze({
  ...Object.fromEntries(PAPEIS_COM_PERMISSAO.map((papel) => [papel, CRM_FEATURES.PERMISSOES])),
  ...Object.fromEntries(
    PAPEIS_COM_LISTA_DE_PERMITIDOS.map((papel) => [papel, CRM_FEATURES.ASSISTENTE]),
  ),
});

/** @param {string | undefined} papel  sem papel (job, chamada interna) ou gestão: vê tudo */
const veTudo = (papel) => !papel || PAPEIS_GESTAO.includes(/** @type {any} */ (papel));

/** @param {string} papel */
const temListaDePermitidos = (papel) => PAPEIS_COM_LISTA_DE_PERMITIDOS.includes(papel);

/**
 * Acesso de um campo sem linha de permissão: sensível nasce oculto (FM1). Para
 * o BOT, todo campo nasce oculto.
 *
 * @param {{ chave: string, sensivel?: boolean }} campo
 * @param {string} [papel]
 */
export function acessoPadrao(campo, papel) {
  if (papel && temListaDePermitidos(papel)) {
    return ACESSOS_CAMPO.OCULTO;
  }

  if (CHAVES_SEM_RESTRICAO.includes(campo.chave)) {
    return ACESSOS_CAMPO.EDITAR;
  }

  return campo.sensivel ? ACESSOS_CAMPO.OCULTO : ACESSOS_CAMPO.EDITAR;
}

/**
 * O schema como o papel o enxerga (puro). DONO, MASTER ou sem papel: o
 * schema intacto. OPERADOR: as restrições gravadas. BOT ou papel
 * desconhecido: só o que tem linha `view`/`edit` (lista de permitidos).
 *
 * - `campos`/`definicoes`: sem os ocultos; cada campo com `acesso`.
 * - `regras` (M8): só as que o papel consegue cumprir — alvo editável e
 *   condição sobre campo que ele vê. A obrigatoriedade não vale pra quem
 *   não pode preencher (decisão do usuário).
 *
 * @param {SchemaCampos} schema
 * @param {string | undefined} papel
 * @returns {SchemaDoPapel}
 */
export function schemaDoPapel(schema, papel) {
  if (!papel || veTudo(papel)) {
    return schema;
  }

  const listaDePermitidos = !PAPEIS_COM_PERMISSAO.includes(papel);

  const acessoPorId = new Map(
    (schema.permissoes ?? [])
      .filter((linha) => linha.role === papel)
      .map((linha) => [linha.field_id, linha.access]),
  );
  /** @param {{ id?: string | null, chave: string, sensivel?: boolean }} campo */
  const acessoDe = (campo) => {
    if (listaDePermitidos) {
      return acessoPorId.get(campo.id ?? '') ?? ACESSOS_CAMPO.OCULTO;
    }

    return CHAVES_SEM_RESTRICAO.includes(campo.chave)
      ? ACESSOS_CAMPO.EDITAR
      : (acessoPorId.get(campo.id ?? '') ?? acessoPadrao(campo));
  };

  /** @type {Map<string, Restricao>} */
  const restritos = new Map();

  for (const campo of schema.campos) {
    const acesso = acessoDe(campo);

    if (acesso !== ACESSOS_CAMPO.EDITAR) {
      restritos.set(campo.chave, { acesso, label: campo.label, camada: campo.camada });
    }
  }

  const oculto = (chave) => restritos.get(chave)?.acesso === ACESSOS_CAMPO.OCULTO;

  return {
    ...schema,
    campos: schema.campos
      .filter((campo) => !oculto(campo.chave))
      .map((campo) => ({ ...campo, acesso: acessoDe(campo) })),
    definicoes: schema.definicoes.filter((definicao) => !oculto(definicao.chave)),
    regras: (schema.regras ?? []).filter((regra) => {
      if (restritos.has(regra.alvo.chave)) {
        return false;
      }

      return (
        regra.kind !== TIPOS_REGRA.CONDICIONAL ||
        !oculto(/** @type {any} */ (regra.condicao).campo.chave)
      );
    }),
    restritos,
  };
}

/**
 * Schema de campos já recortado pro papel de quem chamou. Sem `papel`
 * (worker, job, chamada interna): o schema inteiro.
 *
 * @param {string} tenantId
 * @param {string | undefined} papel
 * @returns {Promise<SchemaDoPapel>}
 */
export async function obterSchemaDoPapel(tenantId, papel) {
  const schema = await obterSchemaCampos(tenantId);

  if (!papel || veTudo(papel)) {
    return schema;
  }

  if (!PAPEIS_COM_PERMISSAO.includes(papel)) {
    // BOT: as linhas valem só com `crm.assistente`. Sem ela (ou papel
    // desconhecido), nenhuma linha vale e tudo fica oculto.
    const valem =
      temListaDePermitidos(papel) && (await featureAtiva(tenantId, FLAG_DO_PAPEL[papel]));

    return schemaDoPapel(valem ? schema : { ...schema, permissoes: [] }, papel);
  }

  if (!(await featureAtiva(tenantId, CRM_FEATURES.PERMISSOES))) {
    // Sem a flag, as linhas não valem; o padrão do sensível, sim.
    const temSensivel = schema.campos.some((campo) => campo.sensivel);

    return temSensivel ? schemaDoPapel({ ...schema, permissoes: [] }, papel) : schema;
  }

  return schemaDoPapel(schema, papel);
}

/** Aliases de payload booleano que gravam uma coluna de Camada 2 de data. */
const ALIAS_CAMPO_PERMISSAO = Object.freeze({
  optOutMarketing: 'optOutMarketingEm',
  optOutEmail: 'optOutEmailEm',
});

/**
 * Campo que o papel não edita no payload (com valor, inclusive `null`) →
 * 403 com cada campo em `fields`. Chave omitida (`undefined`) passa.
 *
 * @param {SchemaDoPapel} schema
 * @param {Record<string, unknown> & { customFields?: Record<string, unknown> }} input
 */
export function garantirEscritaPermitida(schema, input) {
  const { restritos } = schema;

  if (!restritos || restritos.size === 0) {
    return;
  }

  const bloqueados = [];

  for (const [chave, valor] of Object.entries(input)) {
    if (valor === undefined || chave === 'customFields') {
      continue;
    }

    const chaveDoCampo = ALIAS_CAMPO_PERMISSAO[chave] ?? chave;
    const restricao = restritos.get(chaveDoCampo);

    if (restricao && restricao.camada !== CAMADA.CAMADA_3) {
      bloqueados.push([chave, restricao]);
    }
  }

  for (const [chave, valor] of Object.entries(input.customFields ?? {})) {
    const restricao = restritos.get(chave);

    if (valor !== undefined && restricao?.camada === CAMADA.CAMADA_3) {
      bloqueados.push([chave, restricao]);
    }
  }

  if (bloqueados.length === 0) {
    return;
  }

  throw new AppError({
    statusCode: HTTP_STATUS.FORBIDDEN,
    code: ERROR_CODES.FORBIDDEN,
    message: `Você não tem permissão para alterar: ${bloqueados.map(([, restricao]) => restricao.label).join(', ')}`,
    fields: Object.fromEntries(bloqueados.map(([chave]) => [chave, [MENSAGEM_SEM_PERMISSAO]])),
  });
}

/**
 * A identificação do layout (M4) entra na busca textual — não se o campo
 * estiver oculto pro papel (a busca revelaria o valor).
 *
 * @template {{ chave: string } | null} T
 * @param {T} identificador
 * @param {SchemaDoPapel} schema
 * @returns {T | null}
 */
export function identificadorVisivel(identificador, schema) {
  if (!identificador || !schema.restritos) {
    return identificador;
  }

  return schema.restritos.get(identificador.chave)?.acesso === ACESSOS_CAMPO.OCULTO
    ? null
    : identificador;
}

/**
 * E-mail/telefone ocultos saem da busca textual (mesmo motivo).
 *
 * @param {SchemaDoPapel} schema
 * @returns {{ email: boolean, telefone: boolean }}
 */
export function contatoNaBusca(schema) {
  const visivel = (chave) => schema.restritos?.get(chave)?.acesso !== ACESSOS_CAMPO.OCULTO;

  return { email: visivel('email'), telefone: visivel('telefone') };
}

// ---------------------------------------------------------------------------
// Configuração
// ---------------------------------------------------------------------------

/**
 * Os papéis da matriz neste tenant, cada um só com a flag dele (decisão do
 * dono, 24/11/2026): OPERADOR com `crm.permissoes`, BOT com `crm.assistente`.
 *
 * @param {string} tenantId
 * @returns {Promise<string[]>}
 */
async function papeisDaMatriz(tenantId) {
  const papeis = Object.keys(FLAG_DO_PAPEL);
  const ligados = await Promise.all(
    papeis.map((papel) => featureAtiva(tenantId, FLAG_DO_PAPEL[papel])),
  );

  return papeis.filter((_, indice) => ligados[indice]);
}

/**
 * GET /crm/configuracoes/permissoes: cada campo ativo com o acesso por
 * papel configurável (sem linha = `edit`, ou `hidden` se o campo é sensível;
 * para o BOT, sem linha = `hidden`). Cada coluna só aparece com a flag do
 * papel: com só `crm.assistente`, só a do BOT. `podeRestringir` vale para os
 * papéis humanos: para o BOT, todo campo é configurável.
 *
 * @param {string} tenantId
 */
export async function obterPermissoes(tenantId) {
  const [{ campos, permissoes = [] }, papeis] = await Promise.all([
    obterSchemaCampos(tenantId),
    papeisDaMatriz(tenantId),
  ]);
  const acesso = new Map(
    permissoes.map((linha) => [`${linha.role}:${linha.field_id}`, linha.access]),
  );

  return {
    papeis,
    campos: campos
      .filter((campo) => campo.id)
      .map((campo) => ({
        id: campo.id,
        chave: campo.chave,
        label: campo.label,
        camada: campo.camada,
        sensivel: campo.sensivel ?? false,
        podeRestringir: !CHAVES_SEM_RESTRICAO.includes(campo.chave),
        acessos: Object.fromEntries(
          papeis.map((papel) => [
            papel,
            acesso.get(`${papel}:${campo.id}`) ?? acessoPadrao(campo, papel),
          ]),
        ),
      })),
  };
}

/**
 * PUT: por papel, o mapa inteiro `{ [campoId]: acesso }` (campo ausente =
 * o padrão do campo). Grava só o que difere do padrão: liberar um campo
 * sensível grava `edit`; para o BOT, grava o que for `view` ou `edit`. Papel
 * que não veio no body fica como está. Papel com a flag desligada → 403
 * `FEATURE_NOT_ENABLED` (o mesmo de `exigirFeature`), antes de gravar.
 *
 * @param {string} tenantId
 * @param {Record<string, Record<string, string>>} porPapel
 */
export async function salvarPermissoes(tenantId, porPapel) {
  for (const papel of Object.keys(porPapel)) {
    await garantirFeature(tenantId, FLAG_DO_PAPEL[papel]);
  }

  const { campos } = await obterSchemaCampos(tenantId);
  const campoPorId = new Map(campos.filter((campo) => campo.id).map((campo) => [campo.id, campo]));

  const paraGravar = Object.entries(porPapel).map(([papel, acessos]) => {
    const listaDePermitidos = temListaDePermitidos(papel);
    const restricoes = [];

    for (const [campoId, acesso] of Object.entries(acessos)) {
      const campo = campoPorId.get(campoId);

      if (!campo) {
        throw erroDeValidacao(`${papel}.${campoId}`, 'Escolha um campo ativo');
      }

      if (acesso === acessoPadrao(campo, papel)) {
        continue;
      }

      if (!listaDePermitidos && CHAVES_SEM_RESTRICAO.includes(campo.chave)) {
        throw erroDeValidacao(`${papel}.${campoId}`, `"${campo.label}" é sempre editável`);
      }

      restricoes.push({ campoId, acesso, chave: campo.chave });
    }

    const contatoTravado =
      !listaDePermitidos &&
      CHAVES_CONTATO.every((chave) => restricoes.some((restricao) => restricao.chave === chave));

    if (contatoTravado) {
      throw erroDeValidacao(
        papel,
        'Deixe e-mail ou telefone editável: sem um dos dois, não dá pra criar lead',
      );
    }

    return { papel, restricoes: restricoes.map(({ campoId, acesso }) => ({ campoId, acesso })) };
  });

  for (const { papel, restricoes } of paraGravar) {
    await substituirPermissoesDoPapel(tenantId, papel, restricoes);
  }

  await invalidarSchemaCampos(tenantId);

  return obterPermissoes(tenantId);
}
