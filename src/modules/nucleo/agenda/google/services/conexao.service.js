/**
 * @file SERVICE: a conexão de cada usuário com o Google Calendar (S2-B04): iniciar (URL de
 * autorização com `state` assinado e PKCE), concluir no callback (troca o código, cifra e grava
 * os tokens, audita), estado para a tela, desconectar (revoga no Google, apaga, audita), listar
 * calendários, vincular um calendário a um recurso e reprocessar as sincronizações que falharam.
 * Sem credenciais no ambiente, tudo responde "integração não configurada neste ambiente".
 */
import { buscarRecurso } from '#modules/nucleo/agenda/adapters/agenda-recursos.repository.js';
import { erroRecursoNaoEncontrado } from '#modules/nucleo/agenda/services/erros.js';

import {
  apagarConexao,
  apagarVinculo,
  buscarConexaoDoUsuario,
  buscarVinculoDoRecurso,
  gravarConexao,
  gravarVinculo,
  listarVinculosDaConexao,
  reprocessarFalhasDaConexao,
} from '../adapters/google.repository.js';
import {
  AUDITORIA_DO_GOOGLE,
  CAMINHO_DE_RETORNO_NO_FRONT,
  ESTADOS_DA_CONEXAO,
  LIMITES_DO_GOOGLE,
  MENSAGEM_NAO_CONFIGURADO,
  MOTIVOS_DO_RETORNO,
} from '../constants.js';
import { ehErroDoGoogle, tokenInvalido } from '../erro-do-google.js';
import { configuracaoDoGoogle, obterProvedorDoGoogle } from '../provedor.js';
import { comTokenDeAcesso } from './acesso.service.js';
import {
  erroCalendarioInvalido,
  erroGoogleForaDoAr,
  erroNaoConfigurado,
  erroReautorizar,
  erroSemConexao,
  erroSemPermissaoNoRecurso,
} from './erros.js';
import {
  assinarEstado,
  cifrarToken,
  decifrarToken,
  lerEstado,
  urlDeAutorizacao,
} from './segredos.js';

const MS_POR_SEGUNDO = 1000;
/** Papéis que vinculam o calendário de qualquer recurso (os outros, só o do próprio profissional). */
const PAPEIS_DE_GESTAO = Object.freeze(['DONO', 'MASTER']);

/**
 * @typedef {{ tenantId: string, userId: string, role: string }} Quem
 */

/** A integração está configurada neste ambiente? */
export const integracaoConfigurada = () => configuracaoDoGoogle() !== null;

function exigirConfiguracao() {
  const config = configuracaoDoGoogle();

  if (!config) {
    throw erroNaoConfigurado();
  }

  return config;
}

/**
 * Erro do Google numa ação pedida pela tela → resposta que ensina (nunca 500).
 *
 * @param {unknown} erro
 */
function erroDaTela(erro) {
  if (tokenInvalido(erro)) {
    return erroReautorizar();
  }

  if (ehErroDoGoogle(erro)) {
    return erroGoogleForaDoAr();
  }

  return erro;
}

/**
 * Começa a conexão: a URL do Google para onde o front manda o navegador.
 *
 * @param {Quem} quem
 * @param {{ agora?: Date }} [opcoes]
 * @returns {{ url: string }}
 */
export function iniciarConexao({ tenantId, userId }, opcoes = {}) {
  const config = exigirConfiguracao();
  const { estado, verificador } = assinarEstado({ tenantId, usuarioId: userId }, opcoes);

  return { url: urlDeAutorizacao(config, { estado, verificador }) };
}

/**
 * A conta (id do calendário principal) para a tela mostrar "conectado como". Falha não impede.
 *
 * @param {string} accessToken
 */
async function contaDoUsuario(accessToken) {
  try {
    const calendarios = await obterProvedorDoGoogle().listarCalendarios({ accessToken });
    const principal = calendarios.find((calendario) => calendario.principal);

    return principal ? principal.id.slice(0, LIMITES_DO_GOOGLE.CONTA_MAXIMA) : null;
  } catch {
    return null;
  }
}

/**
 * O callback do Google: confere o `state` (assinatura, validade, tenant e usuário), troca o
 * código por tokens (com o verificador do PKCE), cifra e grava. Nunca lança: devolve o motivo
 * para o redirecionamento ao front.
 *
 * @param {{ codigo?: string, estado?: string, erro?: string }} retorno
 * @param {{ agora?: Date }} [opcoes]
 * @returns {Promise<{ ok: true } | { ok: false, motivo: string }>}
 */
export async function concluirConexao({ codigo, estado, erro }, opcoes = {}) {
  const config = configuracaoDoGoogle();

  if (!config) {
    return { ok: false, motivo: MOTIVOS_DO_RETORNO.NAO_CONFIGURADO };
  }

  const lido = lerEstado(estado, opcoes);

  if (!lido.ok) {
    return lido;
  }

  if (erro || !codigo) {
    return { ok: false, motivo: MOTIVOS_DO_RETORNO.NEGADO };
  }

  const agora = opcoes.agora ?? new Date();

  try {
    const tokens = await obterProvedorDoGoogle().trocarCodigo({
      config,
      codigo,
      verificador: lido.verificador,
    });
    const access = cifrarToken(tokens.accessToken);
    const gravada = await gravarConexao(lido.tenantId, {
      usuarioId: lido.usuarioId,
      contaGoogle: await contaDoUsuario(tokens.accessToken),
      refreshCifrado: tokens.refreshToken ? cifrarToken(tokens.refreshToken).cifrado : null,
      accessCifrado: access.cifrado,
      accessExpiraEm: new Date(agora.getTime() + tokens.expiraEmSegundos * MS_POR_SEGUNDO),
      chaveVersao: access.versao,
      escopos: tokens.escopos,
      acaoDeAuditoria: AUDITORIA_DO_GOOGLE.CONECTADO,
      entidadeDeAuditoria: AUDITORIA_DO_GOOGLE.ENTIDADE,
    });

    return gravada ? { ok: true } : { ok: false, motivo: MOTIVOS_DO_RETORNO.FALHA_GOOGLE };
  } catch (falha) {
    if (!ehErroDoGoogle(falha)) {
      throw falha;
    }

    return { ok: false, motivo: MOTIVOS_DO_RETORNO.FALHA_GOOGLE };
  }
}

/**
 * Para onde o callback devolve o navegador: `${FRONTEND_URL}/configuracoes?google=...`. Sem
 * `FRONTEND_URL`, `null` (o callback responde o resultado em JSON).
 *
 * @param {{ ok: true } | { ok: false, motivo: string }} resultado
 * @param {NodeJS.ProcessEnv} [ambiente]
 * @returns {string | null}
 */
export function enderecoDeRetorno(resultado, ambiente = process.env) {
  const base = ambiente.FRONTEND_URL;

  if (!base) {
    return null;
  }

  const url = new URL(CAMINHO_DE_RETORNO_NO_FRONT, base);

  url.searchParams.set('google', resultado.ok ? 'conectado' : 'erro');

  if (!resultado.ok) {
    url.searchParams.set('motivo', resultado.motivo);
  }

  return url.toString();
}

/** @param {Date | null} data */
const iso = (data) => (data ? new Date(data).toISOString() : null);

/**
 * @param {Awaited<ReturnType<typeof listarVinculosDaConexao>>[number]} linha
 */
function formatarVinculo(linha) {
  return {
    id: linha.id,
    recursoId: linha.recurso_id,
    recursoNome: linha.recurso_nome,
    calendarioId: linha.calendario_id,
    calendarioNome: linha.calendario_nome,
    leitura: linha.leitura_estado,
    lidoEm: iso(linha.ocupado_lido_em),
    sincronizacao: { pendentes: Number(linha.pendentes), falhas: Number(linha.falhas) },
  };
}

/**
 * O estado da integração para a tela do usuário. Nunca devolve token.
 *
 * @param {Quem} quem
 */
export async function estadoDaIntegracao({ tenantId, userId }) {
  if (!integracaoConfigurada()) {
    return { configurado: false, mensagem: MENSAGEM_NAO_CONFIGURADO, conexao: null, vinculos: [] };
  }

  const conexao = await buscarConexaoDoUsuario(tenantId, userId);

  if (!conexao) {
    return { configurado: true, mensagem: null, conexao: null, vinculos: [] };
  }

  const vinculos = await listarVinculosDaConexao(tenantId, conexao.id);

  return {
    configurado: true,
    mensagem: null,
    conexao: {
      estado: conexao.estado,
      contaGoogle: conexao.conta_google,
      conectadaEm: iso(conexao.conectada_em),
      ultimoErro: conexao.ultimo_erro_codigo,
    },
    vinculos: vinculos.map(formatarVinculo),
  };
}

/**
 * Desconecta: revoga o token no Google (melhor esforço: falha do Google não impede apagar aqui),
 * apaga a conexão (os vínculos e o cache vão junto) e audita.
 *
 * @param {Quem} quem
 * @returns {Promise<{ desconectado: boolean, revogadoNoGoogle: boolean }>}
 */
export async function desconectar({ tenantId, userId }) {
  const conexao = await buscarConexaoDoUsuario(tenantId, userId);

  if (!conexao) {
    return { desconectado: false, revogadoNoGoogle: false };
  }

  let revogadoNoGoogle = false;

  if (integracaoConfigurada()) {
    try {
      const token = decifrarToken(conexao.refresh_token_cifrado, conexao.chave_versao);

      await obterProvedorDoGoogle().revogar({ token });
      revogadoNoGoogle = true;
    } catch {
      // Sem chave, chave antiga ou Google fora do ar: apaga aqui mesmo assim (o usuário pode
      // revogar em myaccount.google.com/permissions).
      revogadoNoGoogle = false;
    }
  }

  const desconectado = await apagarConexao(tenantId, {
    conexaoId: conexao.id,
    usuarioId: userId,
    acaoDeAuditoria: AUDITORIA_DO_GOOGLE.DESCONECTADO,
    entidadeDeAuditoria: AUDITORIA_DO_GOOGLE.ENTIDADE,
  });

  return { desconectado, revogadoNoGoogle };
}

/**
 * A conexão do usuário, pronta para chamar o Google; senão 503, 409 sem conexão ou reautorizar.
 *
 * @param {Quem} quem
 */
async function conexaoUsavel({ tenantId, userId }) {
  exigirConfiguracao();

  const conexao = await buscarConexaoDoUsuario(tenantId, userId);

  if (!conexao) {
    throw erroSemConexao();
  }

  if (conexao.estado !== ESTADOS_DA_CONEXAO.CONECTADA) {
    throw erroReautorizar();
  }

  return conexao;
}

/**
 * Os calendários da conta em que o usuário pode escrever.
 *
 * @param {Quem} quem
 * @returns {Promise<{ calendarios: { id: string, nome: string, principal: boolean }[] }>}
 */
export async function listarCalendarios(quem) {
  const conexao = await conexaoUsavel(quem);

  try {
    const calendarios = await comTokenDeAcesso(quem.tenantId, conexao, (accessToken) =>
      obterProvedorDoGoogle().listarCalendarios({ accessToken }),
    );

    return { calendarios };
  } catch (erro) {
    throw erroDaTela(erro);
  }
}

/**
 * Quem pode mexer no vínculo do recurso: DONO/MASTER em qualquer um; os outros, só no recurso
 * profissional ligado ao próprio usuário.
 *
 * @param {Quem} quem
 * @param {string} recursoId
 */
async function recursoQuePodeVincular(quem, recursoId) {
  const recurso = await buscarRecurso(quem.tenantId, recursoId);

  if (!recurso) {
    throw erroRecursoNaoEncontrado();
  }

  if (!PAPEIS_DE_GESTAO.includes(quem.role) && recurso.usuario_id !== quem.userId) {
    throw erroSemPermissaoNoRecurso();
  }

  return recurso;
}

/**
 * Vincula um calendário da conta do usuário a um recurso da agenda (troca o anterior).
 *
 * @param {Quem} quem
 * @param {{ recursoId: string, calendarioId: string }} pedido
 */
export async function vincularCalendario(quem, { recursoId, calendarioId }) {
  const recurso = await recursoQuePodeVincular(quem, recursoId);
  const { calendarios } = await listarCalendarios(quem);
  const calendario = calendarios.find((item) => item.id === calendarioId);

  if (!calendario) {
    throw erroCalendarioInvalido();
  }

  const conexao = await conexaoUsavel(quem);

  await gravarVinculo(quem.tenantId, {
    recursoId: recurso.id,
    conexaoId: conexao.id,
    calendarioId: calendario.id,
    calendarioNome: calendario.nome.slice(0, LIMITES_DO_GOOGLE.NOME_DO_CALENDARIO_MAXIMO),
    criadoPorId: quem.userId,
  });

  const vinculos = await listarVinculosDaConexao(quem.tenantId, conexao.id);

  return formatarVinculo(
    /** @type {(typeof vinculos)[number]} */ (
      vinculos.find((vinculo) => vinculo.recurso_id === recurso.id)
    ),
  );
}

/**
 * Tira o vínculo do recurso. Os eventos já criados continuam no Google.
 *
 * @param {Quem} quem
 * @param {{ recursoId: string }} pedido
 */
export async function desvincularCalendario(quem, { recursoId }) {
  const recurso = await recursoQuePodeVincular(quem, recursoId);
  const vinculo = await buscarVinculoDoRecurso(quem.tenantId, recurso.id);

  if (!vinculo) {
    return { desvinculado: false };
  }

  return { desvinculado: (await apagarVinculo(quem.tenantId, recurso.id)) > 0 };
}

/**
 * Volta para a fila as sincronizações que falharam ligadas à conexão do usuário.
 *
 * @param {Quem} quem
 * @param {{ agora?: Date }} [opcoes]
 */
export async function reprocessarSincronizacoes(quem, opcoes = {}) {
  const conexao = await conexaoUsavel(quem);
  const reprocessadas = await reprocessarFalhasDaConexao(
    quem.tenantId,
    conexao.id,
    opcoes.agora ?? new Date(),
  );

  return { reprocessadas };
}
