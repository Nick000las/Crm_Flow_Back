/**
 * @file S1-B06 (CRM-02): separa, campo a campo, o que o Assistente pode gravar do que
 * fica para o atendente, e traduz o erro da gravação em recusa por campo. Não grava:
 * quem grava é `gravarCamposPeloBot` (api-publica.service.js).
 * @layer service
 */
import { AppError } from '#core/errors/app-error.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import {
  ALVO_DA_CRIACAO,
  CAMADA,
  CHAVES_FORA_DA_EXTRACAO,
  LISTA_CAMPOS_DUPLICIDADE,
  MENSAGENS_CAMPOS_DO_BOT,
  MOTIVOS_CAMPO_DO_BOT,
} from '../constants.js';
import { patchDaPessoaSchema } from '../schemas/api-publica.schema.js';
import { garantirEscritaPermitida } from './permissoes.service.js';
import { valorAusente, valorValidoParaTipo } from './tipos-campo.service.js';

/**
 * @typedef {import('./permissoes.service.js').SchemaDoPapel} SchemaDoPapel
 * @typedef {{ nativos: Record<string, unknown>, customFields: Record<string, unknown> }} CamposParaGravar
 * @typedef {{ chave: string, rotulo: string, valor: unknown, motivo: string }} Pendencia
 *   vai para o atendente, com o valor que o Assistente extraiu
 * @typedef {{ chave: string, motivo: string, mensagem: string }} Recusa
 * @typedef {{ statusCode: number, code: string, message: string, fields: Record<string, string[]> }} Negacao
 *   o 403 do contrato (C2/C3), o mesmo de `garantirEscritaPermitida`
 * @typedef {{ liberados: CamposParaGravar, pendencias: Pendencia[], recusados: Recusa[] }} Triagem
 */

const SHAPE_DO_PATCH = patchDaPessoaSchema.shape;

/** @param {string} chave @param {string} motivo @param {string} mensagem @returns {Recusa} */
const recusa = (chave, motivo, mensagem) => ({ chave, motivo, mensagem });

/**
 * O valor de um campo liberado, já no formato da gravação, ou a mensagem do
 * erro. Nativo: o schema do PUT de pessoa (o mesmo de `atualizarCamposPessoa`).
 * Personalizado: a regra do tipo (`valorValidoParaTipo`, a mesma da ficha).
 *
 * @param {{ chave: string, camada: number, tipo?: string, opcoes?: unknown }} campo
 * @param {unknown} valor
 * @returns {{ ok: true, valor: unknown } | { ok: false, mensagem: string }}
 */
function valorDoCampo(campo, valor) {
  if (campo.camada === CAMADA.CAMADA_3) {
    return valorValidoParaTipo(/** @type {string} */ (campo.tipo), valor, campo.opcoes)
      ? { ok: true, valor }
      : { ok: false, mensagem: MENSAGENS_CAMPOS_DO_BOT.VALOR_INVALIDO };
  }

  const resultado = SHAPE_DO_PATCH[campo.chave].safeParse(valor);

  return resultado.success
    ? { ok: true, valor: resultado.data }
    : {
        ok: false,
        mensagem: resultado.error.issues[0]?.message ?? MENSAGENS_CAMPOS_DO_BOT.VALOR_INVALIDO,
      };
}

/**
 * Nativo que o PUT de pessoa não aceita (calculado pelo back) ou chave com função
 * própria: fora da extração.
 *
 * @param {{ chave: string, camada: number }} campo
 */
export const foraDaExtracao = (campo) =>
  CHAVES_FORA_DA_EXTRACAO.includes(campo.chave) ||
  (campo.camada !== CAMADA.CAMADA_3 && !Object.hasOwn(SHAPE_DO_PATCH, campo.chave));

/**
 * A regra única de "o bot grava este campo sem virar pendência": editável pelo papel (fora de
 * `restritos`) e dentro da extração. Base de `camposColetaveisDoBot` (G03) e de
 * `listarCamposDaExtracao` (C04).
 *
 * @param {SchemaDoPapel} schema
 * @param {{ chave: string, camada: number }} campo
 */
export const coletavelPeloBot = (schema, campo) =>
  !schema.restritos?.has(campo.chave) && !foraDaExtracao(campo);

/**
 * CFG-05 (S1-G03): os campos que a extração gravaria para este papel, pela mesma
 * regra de `triarCamposDoBot`: sem restrição (o BOT só vê ou não vê fica fora) e
 * dentro da extração. Só metadado, nunca valor.
 *
 * @param {SchemaDoPapel} schema  o schema do papel BOT (`obterSchemaDoPapel`)
 * @returns {{ chave: string, rotulo: string, tipo: string, sensivel: boolean, opcoes: string[] | null }[]}
 */
export function camposColetaveisDoBot(schema) {
  return schema.campos
    .filter((campo) => coletavelPeloBot(schema, campo))
    .map((campo) => ({
      chave: campo.chave,
      rotulo: campo.label,
      tipo: /** @type {string} */ (campo.tipo),
      sensivel: Boolean(campo.sensivel),
      opcoes: Array.isArray(campo.opcoes) && campo.opcoes.length > 0 ? [...campo.opcoes] : null,
    }));
}

/**
 * Campo a campo, na ordem: permissão (lista de permitidos do BOT, C2), existência,
 * chave fora da extração, valor vazio e tipo. Campo que o BOT só vê ou não vê é
 * pendência (o atendente decide); os outros problemas são recusas.
 *
 * @param {SchemaDoPapel} schema  o schema do papel BOT (`obterSchemaDoPapel`)
 * @param {Record<string, unknown>} campos
 * @returns {Triagem}
 */
export function triarCamposDoBot(schema, campos) {
  const campoPorChave = new Map(schema.campos.map((campo) => [campo.chave, campo]));
  /** @type {Triagem} */
  const triagem = { liberados: { nativos: {}, customFields: {} }, pendencias: [], recusados: [] };

  for (const [chave, valor] of Object.entries(campos)) {
    const restricao = schema.restritos?.get(chave);

    if (restricao) {
      triagem.pendencias.push({
        chave,
        rotulo: restricao.label,
        valor,
        motivo: MOTIVOS_CAMPO_DO_BOT.CAMPO_NAO_LIBERADO,
      });

      continue;
    }

    const campo = campoPorChave.get(chave);

    if (!campo) {
      triagem.recusados.push(
        recusa(
          chave,
          MOTIVOS_CAMPO_DO_BOT.CAMPO_INEXISTENTE,
          MENSAGENS_CAMPOS_DO_BOT.CAMPO_INEXISTENTE,
        ),
      );

      continue;
    }

    if (foraDaExtracao(campo)) {
      triagem.recusados.push(
        recusa(
          chave,
          MOTIVOS_CAMPO_DO_BOT.CAMPO_FORA_DA_EXTRACAO,
          MENSAGENS_CAMPOS_DO_BOT.CAMPO_FORA_DA_EXTRACAO,
        ),
      );

      continue;
    }

    if (valorAusente(valor)) {
      triagem.recusados.push(
        recusa(chave, MOTIVOS_CAMPO_DO_BOT.VALOR_INVALIDO, MENSAGENS_CAMPOS_DO_BOT.VALOR_VAZIO),
      );

      continue;
    }

    const conferido = valorDoCampo(campo, valor);

    if (!conferido.ok) {
      triagem.recusados.push(
        recusa(chave, MOTIVOS_CAMPO_DO_BOT.VALOR_INVALIDO, conferido.mensagem),
      );

      continue;
    }

    const destino =
      campo.camada === CAMADA.CAMADA_3 ? triagem.liberados.customFields : triagem.liberados.nativos;

    destino[chave] = conferido.valor;
  }

  return triagem;
}

/**
 * O 403 do contrato para os campos sem permissão, montado pelo mesmo
 * `garantirEscritaPermitida` das rotas e de `atualizarCamposPessoa` (mensagem
 * e `fields` iguais). Sem pendência de permissão: `null`.
 *
 * @param {SchemaDoPapel} schema
 * @param {Pendencia[]} pendencias
 * @returns {Negacao | null}
 */
export function negacaoDosCampos(schema, pendencias) {
  const semPermissao = pendencias.filter(
    (pendencia) => pendencia.motivo === MOTIVOS_CAMPO_DO_BOT.CAMPO_NAO_LIBERADO,
  );

  if (semPermissao.length === 0) {
    return null;
  }

  /** @type {Record<string, unknown> & { customFields: Record<string, unknown> }} */
  const entrada = { customFields: {} };

  for (const { chave, valor } of semPermissao) {
    const personalizado = schema.restritos?.get(chave)?.camada === CAMADA.CAMADA_3;

    (personalizado ? entrada.customFields : entrada)[chave] = valor ?? null;
  }

  try {
    garantirEscritaPermitida(schema, entrada);
  } catch (erro) {
    if (erro instanceof AppError) {
      return {
        statusCode: erro.statusCode,
        code: erro.code,
        message: erro.message,
        fields: /** @type {Record<string, string[]>} */ (erro.fields),
      };
    }

    throw erro;
  }

  return null;
}

/** @param {unknown} valor */
const comparavel = (valor) =>
  typeof valor === 'string' ? valor.trim().toLowerCase() : JSON.stringify(valor ?? null);

/**
 * O alvo de autoria de uma chave (`lerAutoresDosCampos`): a própria chave no nativo,
 * `customFields:<id>` no personalizado.
 *
 * @param {SchemaDoPapel} schema
 * @param {CamposParaGravar} campos
 * @param {string} chave
 */
export function alvoDaAutoria(schema, campos, chave) {
  if (!Object.hasOwn(campos.customFields, chave)) {
    return chave;
  }

  const definicao = schema.definicoes?.find((item) => item.chave === chave);

  return `customFields:${definicao?.id ?? chave}`;
}

/**
 * S2-AJ03 (`protegerPreenchidos`): o que a extração pode trocar. Campo vazio grava; igual ao que
 * já está, não grava (nada muda); preenchido com outro valor só é trocado se quem o escreveu por
 * último foi o próprio BOT (o canal ou a extração de antes: o cliente dizer de novo tem confiança
 * maior). Preenchido por pessoa, pelo sistema (autor nulo) ou sem autoria conhecida:
 * `bloqueados` (pendência para o atendente). Função pura.
 *
 * @param {{ campos: CamposParaGravar, atuais: Record<string, unknown>,
 *   autores: Map<string, string | null>, botId: string, alvo: (chave: string) => string }} entrada
 *   `autores`: alvo → quem escreveu por último (`ALVO_DA_CRIACAO` = quem criou a pessoa)
 * @returns {{ bloqueados: string[], iguais: string[] }}
 */
export function camposProtegidos({ campos, atuais, autores, botId, alvo }) {
  const novos = { ...campos.nativos, ...campos.customFields };
  const bloqueados = [];
  const iguais = [];

  for (const [chave, valor] of Object.entries(novos)) {
    const atual = atuais[chave];

    if (valorAusente(atual)) {
      continue;
    }

    if (comparavel(atual) === comparavel(valor)) {
      iguais.push(chave);

      continue;
    }

    const autor = autores.has(alvo(chave))
      ? autores.get(alvo(chave))
      : (autores.get(ALVO_DA_CRIACAO) ?? null);

    if (!autor || autor !== botId) {
      bloqueados.push(chave);
    }
  }

  return { bloqueados, iguais };
}

/**
 * O erro que a conferência dentro da transação lança quando uma pessoa preencheu o campo
 * enquanto o Assistente decidia (S2-AJ03). `recusaDaGravacao` o traduz em pendência.
 *
 * @param {string[]} chaves
 */
export function erroDeCampoPreenchido(chaves) {
  return new AppError({
    statusCode: HTTP_STATUS.CONFLICT,
    code: ERROR_CODES.RESOURCE_CONFLICT,
    message: MENSAGENS_CAMPOS_DO_BOT.CAMPO_PREENCHIDO,
    details: { motivo: MOTIVOS_CAMPO_DO_BOT.CAMPO_PREENCHIDO, campos: chaves },
  });
}

/**
 * Os campos preenchidos que viram pendência, com o rótulo e o valor extraído.
 *
 * @param {SchemaDoPapel} schema
 * @param {CamposParaGravar} campos
 * @param {string[]} chaves
 * @returns {Pendencia[]}
 */
export function pendenciasDePreenchidos(schema, campos, chaves) {
  const novos = { ...campos.nativos, ...campos.customFields };

  return chaves.map((chave) => ({
    chave,
    rotulo: schema.campos.find((campo) => campo.chave === chave)?.label ?? chave,
    valor: novos[chave],
    motivo: MOTIVOS_CAMPO_DO_BOT.CAMPO_PREENCHIDO,
  }));
}

/**
 * Chaves de `campos` sem elas. Devolve `null` se não sobrou nada.
 *
 * @param {CamposParaGravar} campos
 * @param {string[]} chaves
 * @returns {CamposParaGravar | null}
 */
export function semAsChaves(campos, chaves) {
  const fora = (/** @type {[string, unknown]} */ [chave]) => !chaves.includes(chave);
  const restante = {
    nativos: Object.fromEntries(Object.entries(campos.nativos).filter(fora)),
    customFields: Object.fromEntries(Object.entries(campos.customFields).filter(fora)),
  };

  return Object.keys(restante.nativos).length + Object.keys(restante.customFields).length > 0
    ? restante
    : null;
}

/**
 * O erro da gravação, quando dá para culpar campos que vieram: 400 com `fields`
 * (tipo, opção de lista, regra do M8, contato) vira recusa; 409 de duplicidade
 * (e-mail, telefone, CNPJ ou CPF de outra pessoa) vira pendência, porque o
 * Assistente nunca passa por cima do aviso. Outro erro: `null` (quem chamou relança).
 *
 * @param {unknown} erro
 * @param {CamposParaGravar} campos
 * @param {SchemaDoPapel} schema
 * @returns {{ pendencias: Pendencia[], recusados: Recusa[] } | null}
 */
export function recusaDaGravacao(erro, campos, schema) {
  if (!(erro instanceof AppError)) {
    return null;
  }

  const details = /** @type {{ motivo?: unknown, campos?: unknown } | undefined} */ (erro.details);

  // S2-AJ03: uma pessoa preencheu enquanto o Assistente decidia (conferido com a pessoa travada).
  if (details?.motivo === MOTIVOS_CAMPO_DO_BOT.CAMPO_PREENCHIDO && Array.isArray(details.campos)) {
    return { pendencias: pendenciasDePreenchidos(schema, campos, details.campos), recusados: [] };
  }

  if (erro.code === ERROR_CODES.DUPLICATE_WARNING || erro.code === ERROR_CODES.DUPLICATE_BLOCKED) {
    const rotulo = (chave) => schema.campos.find((campo) => campo.chave === chave)?.label ?? chave;
    const pendencias = Object.entries(campos.nativos)
      .filter(([chave]) => LISTA_CAMPOS_DUPLICIDADE.includes(chave))
      .map(([chave, valor]) => ({
        chave,
        rotulo: rotulo(chave),
        valor,
        motivo: MOTIVOS_CAMPO_DO_BOT.POSSIVEL_DUPLICIDADE,
      }));

    return pendencias.length > 0 ? { pendencias, recusados: [] } : null;
  }

  if (erro.statusCode !== HTTP_STATUS.BAD_REQUEST || !erro.fields) {
    return null;
  }

  const fields = /** @type {Record<string, string[]>} */ (erro.fields);
  const recusados = [];

  for (const [chave, mensagens] of Object.entries(fields)) {
    // O erro do personalizado vem em `customFields`: culpa todos os personalizados.
    const chaves =
      chave === 'customFields'
        ? Object.keys(campos.customFields)
        : [chave].filter(
            (item) =>
              Object.hasOwn(campos.nativos, item) || Object.hasOwn(campos.customFields, item),
          );

    for (const item of chaves) {
      recusados.push(
        recusa(item, MOTIVOS_CAMPO_DO_BOT.VALOR_INVALIDO, mensagens[0] ?? erro.message),
      );
    }
  }

  return recusados.length > 0 ? { pendencias: [], recusados } : null;
}
