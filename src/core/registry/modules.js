/**
 * @file Registro dos módulos em tempo de execução: APIs públicas, ganchos e a validação das
 * chaves contratadas (inclusive as dependências entre módulos, `Module.requer`).
 */
import { AppError } from '#core/errors/app-error.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

/**
 * Registro dos módulos em tempo de execução. O `core` não pode importar
 * `#api/modules.js` (regra de fronteira: core só depende de core/shared) —
 * quem sobe o processo entrega a lista aqui:
 *
 * - servidor HTTP: `buildApp` (`#api/app.js`), depois do `assertModule`;
 * - scripts que provisionam tenant (`scripts/create-tenant.js`);
 * - testes que exercitam o core com os módulos reais.
 *
 * Usar o core sem registrar é erro de programação — falha alto em vez de
 * tratar a lista como vazia (todo `moduleKey` viraria "inválido").
 */

/** @type {readonly import('#core/types/module.js').Module[] | null} */
let registrados = null;

/** @param {import('#core/types/module.js').Module[]} modulos */
export function registrarModulos(modulos) {
  registrados = Object.freeze([...modulos]);
}

/** @returns {readonly import('#core/types/module.js').Module[]} */
export function modulosRegistrados() {
  if (!registrados) {
    throw new Error(
      'Módulos não registrados: chame registrarModulos(MODULES) ao subir o processo.',
    );
  }

  return registrados;
}

/**
 * As `key` dos módulos que o pedido de impersonação traz à parte
 * (`Module.sensivelNaImpersonacao`, `#core/impersonacao`).
 *
 * @returns {string[]}
 */
export function modulosSensiveisNaImpersonacao() {
  return modulosRegistrados()
    .filter((modulo) => modulo.sensivelNaImpersonacao)
    .map((modulo) => modulo.key);
}

/**
 * Os módulos sensíveis que o DONO não concedeu a esta sessão de suporte. Vazio fora dela.
 *
 * @param {import('#core/types/module.js').TenantContext} ctx
 * @returns {string[]}
 */
export function modulosNegadosNaSessao({ impersonacao }) {
  return impersonacao
    ? modulosSensiveisNaImpersonacao().filter((key) => !impersonacao.modulosSensiveis?.includes(key))
    : [];
}

/**
 * Fonte de eventos (`Module.fonteDeEventos`) do módulo dono, pela `key`. O
 * core lê os eventos por ela, sem conhecer as tabelas do módulo.
 *
 * @param {string} chave
 * @returns {import('#core/types/module.js').FonteDeEventos}
 */
export function fonteDeEventos(chave) {
  const fonte = modulosRegistrados().find((modulo) => modulo.key === chave)?.fonteDeEventos;

  if (!fonte) {
    throw new Error(`Módulo "${chave}" não registrado ou sem \`fonteDeEventos\`.`);
  }

  return fonte;
}

/**
 * API pública (`Module.apiPublica`) do módulo dono, pela `key`. É o único
 * jeito de um módulo chamar outro: nenhum importa arquivo do outro.
 *
 * @param {string} chaveDoModulo
 * @returns {import('#core/types/module.js').ApiPublica}
 */
export function obterApiPublica(chaveDoModulo) {
  const api = modulosRegistrados().find((modulo) => modulo.key === chaveDoModulo)?.apiPublica;

  if (!api) {
    throw new Error(`Módulo "${chaveDoModulo}" não registrado ou sem \`apiPublica\`.`);
  }

  return api;
}

/**
 * Gancho `Module.autorizarArquivo` do módulo dono de um arquivo (C5), pela
 * `key`; `null` se o módulo não está registrado ou não tem o gancho (quem
 * chama responde 403).
 *
 * @param {string} chaveDoModulo
 * @returns {import('#core/types/module.js').Module['autorizarArquivo'] | null}
 */
export function autorizadorDeArquivo(chaveDoModulo) {
  const modulo = modulosRegistrados().find((candidato) => candidato.key === chaveDoModulo);

  return typeof modulo?.autorizarArquivo === 'function' ? modulo.autorizarArquivo : null;
}

/**
 * Os módulos com o gancho `Module.anonimizarTitular` (C4), com a `key` de
 * cada um, na ordem do registro. O core grava uma pendência por módulo daqui.
 *
 * @returns {{ chave: string, anonimizar: import('#core/types/module.js').AnonimizarTitular }[]}
 */
export function anonimizadoresDeTitular() {
  return modulosRegistrados()
    .filter((modulo) => typeof modulo.anonimizarTitular === 'function')
    .map((modulo) => ({
      chave: modulo.key,
      anonimizar: /** @type {import('#core/types/module.js').AnonimizarTitular} */ (
        modulo.anonimizarTitular
      ),
    }));
}

/**
 * Todos os módulos que publicam eventos, com a `key` de cada um.
 *
 * @returns {{ chave: string, fonte: import('#core/types/module.js').FonteDeEventos }[]}
 */
export function fontesDeEventos() {
  return modulosRegistrados()
    .filter((modulo) => modulo.fonteDeEventos)
    .map((modulo) => ({
      chave: modulo.key,
      fonte: /** @type {import('#core/types/module.js').FonteDeEventos} */ (modulo.fonteDeEventos),
    }));
}

/**
 * 400 com o campo `modulosContratados` se alguma chave não for de um
 * módulo registrado, ou se um módulo vier sem os que ele exige
 * (`Module.requer`) — usado na criação do tenant e na troca de módulos.
 *
 * @param {string[]} moduleKeys
 */
export function validarModuleKeys(moduleKeys) {
  const chaves = new Set(modulosRegistrados().map((modulo) => modulo.key));

  for (const moduleKey of moduleKeys) {
    if (!moduleKey || typeof moduleKey !== 'string' || !chaves.has(moduleKey)) {
      throw new AppError({
        statusCode: HTTP_STATUS.BAD_REQUEST,
        code: ERROR_CODES.VALIDATION_ERROR,
        message: `Module key inválido: ${moduleKey}`,
        fields: { modulosContratados: [`"${moduleKey}" não é um módulo válido`] },
      });
    }
  }

  const contratados = new Set(moduleKeys);

  for (const moduleKey of contratados) {
    const faltando = requisitosDe(moduleKey).find((chave) => !contratados.has(chave));

    if (faltando) {
      throw new AppError({
        statusCode: HTTP_STATUS.BAD_REQUEST,
        code: ERROR_CODES.VALIDATION_ERROR,
        message: `O módulo "${moduleKey}" exige o módulo "${faltando}"`,
        fields: { modulosContratados: [`"${moduleKey}" exige o módulo "${faltando}"`] },
      });
    }
  }
}

/** @param {string} moduleKey */
function requisitosDe(moduleKey) {
  return modulosRegistrados().find((modulo) => modulo.key === moduleKey)?.requer ?? [];
}

/**
 * Os módulos, entre os `ativos`, que exigem `moduleKey` (`Module.requer`):
 * quem desliga um módulo pergunta antes, para não deixar outro sem base.
 *
 * @param {string} moduleKey
 * @param {string[]} ativos
 * @returns {string[]}
 */
export function dependentesDe(moduleKey, ativos) {
  return ativos.filter((chave) => requisitosDe(chave).includes(moduleKey));
}
