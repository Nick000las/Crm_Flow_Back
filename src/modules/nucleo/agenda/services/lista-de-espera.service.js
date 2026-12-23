/**
 * @file SERVICE: a lista de espera da agenda (S3-B02, AG-05; C14 v1.5, aditivo). Quem não achou
 * horário entra na lista com o serviço, o profissional ou a unidade e o período que aceita; quando
 * uma reserva libera um horário, o atendimento pede aqui os interessados compatíveis, na ordem de
 * entrada, e avisa (nada é reservado sozinho). A equipe vê e remove as entradas. A entrada expira
 * e é dada como atendida quando a pessoa agenda algo que ela pedia. Nada aqui envia mensagem.
 */
import { AppError } from '#core/errors/app-error.js';
import { obterApiPublica } from '#core/registry/modules.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import {
  buscarAtivaIgual,
  buscarEntrada,
  buscarEntradaPorChave,
  contarAtivasDaPessoa,
  contarAviso,
  encerrarEntrada,
  expirarVencidas,
  inserirEntrada,
  listarAtendidasPelaReserva,
  listarCompativeis,
  listarEntradas,
  listarPessoasDasEntradas,
} from '../adapters/agenda-lista-de-espera.repository.js';
import { buscarRecurso } from '../adapters/agenda-recursos.repository.js';
import { buscarReserva } from '../adapters/agenda-reservas.repository.js';
import {
  buscarServico,
  listarRecursosDosServicos,
} from '../adapters/agenda-servicos.repository.js';
import { ESTADOS_DA_RESERVA, LIMITES_AGENDA, TEMPO, TIPOS_RECURSO } from '../constants.js';
import {
  ESTADOS_DA_ESPERA,
  INICIO_DOS_PERIODOS,
  LIMITES_DA_ESPERA as L,
  MOTIVOS_DA_ESPERA,
  ORIGENS_DA_ESPERA,
  PERIODOS_DA_ESPERA,
} from '../constants/lista-de-espera.js';
import { consultarDisponibilidade, fusoDoTenant, idOuNulo } from './disponibilidade.service.js';
import {
  erroCampoInvalido,
  erroRecursoInativo,
  erroServicoInativo,
  erroServicoNaoAtendido,
} from './erros.js';
import { chaveDoDia, chaveDoDiaLocal, diaSeguinte, instanteLocal, partesLocais } from './fuso.js';
import { nomesDasPessoas } from './quadro.service.js';

/** @returns {any} */
const apiDoCrm = () => obterApiPublica('crm');

const DIA = /^(\d{4})-(\d{2})-(\d{2})$/u;
const CASAS = 2;

/**
 * @typedef {import('../adapters/agenda-lista-de-espera.repository.js').EntradaRow} EntradaRow
 *
 * @typedef {object} EntradaDaEspera
 * @property {string} id
 * @property {string} pessoaId
 * @property {string | null} conversaId
 * @property {string | null} servicoId
 * @property {string | null} servicoNome
 * @property {string | null} recursoId
 * @property {string | null} recursoNome
 * @property {string | null} unidadeId
 * @property {string | null} unidadeNome
 * @property {string} dataDe
 * @property {string} dataAte
 * @property {string} periodo
 * @property {string} estado
 * @property {string} origem
 * @property {string} expiraEm
 * @property {number} avisos
 * @property {string | null} ultimoAvisoEm
 * @property {string | null} encerradaEm
 * @property {string | null} reservaId
 * @property {string} criadaEm
 */

/** @param {Date | null | undefined} data */
const iso = (data) => (data ? new Date(data).toISOString() : null);

/**
 * @param {EntradaRow} linha
 * @returns {EntradaDaEspera}
 */
export function formatarEntrada(linha) {
  return {
    id: linha.id,
    pessoaId: linha.pessoa_id,
    conversaId: linha.conversa_id,
    servicoId: linha.servico_id,
    servicoNome: linha.servico_nome ?? null,
    recursoId: linha.recurso_id,
    recursoNome: linha.recurso_nome ?? null,
    unidadeId: linha.unidade_id,
    unidadeNome: linha.unidade_nome ?? null,
    dataDe: linha.data_de,
    dataAte: linha.data_ate,
    periodo: linha.periodo,
    estado: linha.estado,
    origem: linha.origem,
    expiraEm: /** @type {string} */ (iso(linha.expira_em)),
    avisos: linha.avisos,
    ultimoAvisoEm: iso(linha.ultimo_aviso_em),
    encerradaEm: iso(linha.encerrada_em),
    reservaId: linha.reserva_id,
    criadaEm: /** @type {string} */ (iso(linha.created_at)),
  };
}

/** @param {string} motivo @param {string} mensagem */
function conflitoDaEspera(motivo, mensagem) {
  return new AppError({
    statusCode: HTTP_STATUS.CONFLICT,
    code: ERROR_CODES.RESOURCE_CONFLICT,
    message: mensagem,
    details: { motivo },
  });
}

const erroEntradaNaoEncontrada = () =>
  new AppError({
    statusCode: HTTP_STATUS.NOT_FOUND,
    code: ERROR_CODES.RESOURCE_NOT_FOUND,
    message: 'Entrada da lista de espera não encontrada',
  });

/**
 * Um dia `AAAA-MM-DD` que existe no calendário.
 *
 * @param {unknown} valor
 * @param {string} campo
 * @returns {{ ano: number, mes: number, dia: number }}
 */
function umDia(valor, campo) {
  const achado = typeof valor === 'string' ? DIA.exec(valor) : null;
  const [ano, mes, dia] = achado ? achado.slice(1).map(Number) : [];
  const conferido = achado ? new Date(Date.UTC(ano, mes - 1, dia)) : null;

  if (
    !conferido ||
    conferido.getUTCFullYear() !== ano ||
    conferido.getUTCMonth() !== mes - 1 ||
    conferido.getUTCDate() !== dia
  ) {
    throw erroCampoInvalido(campo, 'Informe o dia no formato AAAA-MM-DD');
  }

  return { ano, mes, dia };
}

/** Dias entre duas datas do calendário. */
const diasEntre = (/** @type {{ ano: number, mes: number, dia: number }} */ a, b) =>
  Math.round(
    (Date.UTC(b.ano, b.mes - 1, b.dia) - Date.UTC(a.ano, a.mes - 1, a.dia)) / TEMPO.MS_POR_DIA,
  );

/**
 * A parte do dia de uma hora local.
 *
 * @param {number} hora  0 a 23
 */
export function periodoDaHora(hora) {
  if (hora < INICIO_DOS_PERIODOS.TARDE) {
    return PERIODOS_DA_ESPERA.MANHA;
  }

  return hora < INICIO_DOS_PERIODOS.NOITE ? PERIODOS_DA_ESPERA.TARDE : PERIODOS_DA_ESPERA.NOITE;
}

/**
 * O que a pessoa pediu: serviço, profissional (ou sala) e unidade ativos e coerentes entre si.
 *
 * @param {string} tenantId
 * @param {{ servicoId: string | null, recursoId: string | null, unidadeId: string | null }} alvo
 */
async function conferirAlvo(tenantId, { servicoId, recursoId, unidadeId }) {
  const [servico, recurso, unidade] = await Promise.all([
    servicoId ? buscarServico(tenantId, servicoId) : null,
    recursoId ? buscarRecurso(tenantId, recursoId) : null,
    unidadeId ? buscarRecurso(tenantId, unidadeId) : null,
  ]);

  if (servicoId && (!servico || !servico.ativo)) {
    throw erroServicoInativo();
  }

  if (recursoId && (!recurso || !recurso.ativo || recurso.tipo === TIPOS_RECURSO.UNIDADE)) {
    throw erroRecursoInativo();
  }

  if (unidadeId && (!unidade || !unidade.ativo || unidade.tipo !== TIPOS_RECURSO.UNIDADE)) {
    throw erroCampoInvalido('unidadeId', 'Unidade não encontrada ou inativa');
  }

  if (recurso && unidadeId && recurso.unidade_id !== unidadeId) {
    throw erroCampoInvalido('unidadeId', 'O profissional não atende nessa unidade');
  }

  if (servicoId && recursoId) {
    const vinculos = await listarRecursosDosServicos(tenantId, [servicoId]);

    if (!vinculos.some((vinculo) => vinculo.recurso_id === recursoId)) {
      throw erroServicoNaoAtendido();
    }
  }
}

/**
 * C14 `entrarNaListaDeEspera`: põe a pessoa na lista. Idempotente pela chave e pelo pedido (o
 * mesmo pedido ativo da mesma pessoa devolve a entrada que já existe, `criada: false`). O primeiro
 * dia que já passou vira hoje; período todo no passado é 409 (`periodo_passado`). A pessoa tem no
 * máximo cinco entradas ativas (409 `limite_da_pessoa`). Expira no fim do último dia ou na
 * validade, o que vier antes.
 *
 * @param {string} tenantId
 * @param {{
 *   pessoaId: string, conversaId?: string | null, servicoId?: string | null,
 *   recursoId?: string | null, unidadeId?: string | null, dataDe: string, dataAte?: string | null,
 *   periodo?: string | null, origem: string, criadoPorId?: string | null,
 *   chaveDeIdempotencia: string, validadeDias?: number | null,
 * }} pedido
 * @param {{ agora?: Date }} [opcoes]
 * @returns {Promise<{ entrada: EntradaDaEspera, criada: boolean }>}
 */
export async function entrarNaListaDeEspera(tenantId, pedido, opcoes = {}) {
  const agora = opcoes.agora ?? new Date();
  const pessoaId = idOuNulo(pedido?.pessoaId, 'pessoaId');

  if (!pessoaId) {
    throw erroCampoInvalido('pessoaId', 'Informe a pessoa');
  }

  const chave =
    typeof pedido.chaveDeIdempotencia === 'string' ? pedido.chaveDeIdempotencia.trim() : '';

  if (!chave || chave.length > L.CHAVE_MAXIMA) {
    throw erroCampoInvalido('chaveDeIdempotencia', 'Informe a chave de idempotência');
  }

  const repetida = await buscarEntradaPorChave(tenantId, chave);

  if (repetida) {
    return { entrada: formatarEntrada(repetida), criada: false };
  }

  if (!Object.values(ORIGENS_DA_ESPERA).includes(pedido.origem)) {
    throw erroCampoInvalido('origem', 'Origem inválida');
  }

  const periodo = pedido.periodo ?? PERIODOS_DA_ESPERA.QUALQUER;

  if (!Object.values(PERIODOS_DA_ESPERA).includes(periodo)) {
    throw erroCampoInvalido('periodo', 'Escolha manhã, tarde, noite ou qualquer');
  }

  const alvo = {
    servicoId: idOuNulo(pedido.servicoId, 'servicoId'),
    recursoId: idOuNulo(pedido.recursoId, 'recursoId'),
    unidadeId: idOuNulo(pedido.unidadeId, 'unidadeId'),
  };

  await conferirAlvo(tenantId, alvo);

  const fuso = await fusoDoTenant(tenantId);
  const hoje = partesLocais(agora.getTime(), fuso);
  const pedidoDe = umDia(pedido.dataDe, 'dataDe');
  const ultimo = umDia(pedido.dataAte ?? pedido.dataDe, 'dataAte');

  if (diasEntre(pedidoDe, ultimo) < 0) {
    throw erroCampoInvalido('dataAte', 'O último dia vem depois do primeiro');
  }

  if (diasEntre(pedidoDe, ultimo) > L.DIAS_DO_PERIODO) {
    throw erroCampoInvalido('dataAte', `O período vai até ${L.DIAS_DO_PERIODO} dias`);
  }

  if (diasEntre(hoje, ultimo) < 0) {
    throw conflitoDaEspera(MOTIVOS_DA_ESPERA.PERIODO_PASSADO, 'Esse período já passou');
  }

  const primeiro = diasEntre(hoje, pedidoDe) < 0 ? hoje : pedidoDe;
  const validade = Math.min(
    Math.max(Number(pedido.validadeDias ?? L.VALIDADE_PADRAO_DIAS) || 1, 1),
    L.VALIDADE_MAXIMA_DIAS,
  );
  const fimDoPeriodo = instanteLocal(diaSeguinte(ultimo), 0, fuso) ?? agora.getTime();
  const expiraEm = new Date(Math.min(fimDoPeriodo, agora.getTime() + validade * TEMPO.MS_POR_DIA));
  const dados = {
    pessoaId,
    ...alvo,
    dataDe: chaveDoDia(primeiro),
    dataAte: chaveDoDia(ultimo),
    periodo,
  };
  const igual = await buscarAtivaIgual(tenantId, dados);

  if (igual) {
    return { entrada: formatarEntrada(igual), criada: false };
  }

  if ((await contarAtivasDaPessoa(tenantId, pessoaId)) >= L.ATIVAS_POR_PESSOA) {
    throw conflitoDaEspera(
      MOTIVOS_DA_ESPERA.LIMITE_DA_PESSOA,
      `A pessoa já está em ${L.ATIVAS_POR_PESSOA} listas de espera`,
    );
  }

  const inserida = await inserirEntrada(tenantId, {
    ...dados,
    conversaId: idOuNulo(pedido.conversaId, 'conversaId'),
    origem: pedido.origem,
    expiraEm,
    chave,
    criadoPorId: idOuNulo(pedido.criadoPorId, 'criadoPorId'),
  });
  // Corrida com o mesmo pedido ou a mesma chave: vale a que entrou primeiro.
  const linha = inserida
    ? await buscarEntrada(tenantId, inserida.id)
    : ((await buscarEntradaPorChave(tenantId, chave)) ?? (await buscarAtivaIgual(tenantId, dados)));

  if (!linha) {
    throw erroEntradaNaoEncontrada();
  }

  return { entrada: formatarEntrada(linha), criada: Boolean(inserida) };
}

/**
 * A tela da equipe: as entradas (as ativas por padrão), as mais novas primeiro, com o nome da
 * pessoa pelo CRM (campo oculto ao papel sai sem nome). Entrada de pessoa oculta ao papel (funil
 * oculto, D4) ou na lixeira não aparece nem conta no total.
 *
 * @param {string} tenantId
 * @param {{ estado?: string | null, pagina?: number, porPagina?: number }} filtro
 * @param {{ usuarioId: string, papel: string }} autor
 * @param {{ agora?: Date }} [opcoes]
 */
export async function listarListaDeEspera(tenantId, filtro, autor, opcoes = {}) {
  await expirarVencidas(tenantId, opcoes.agora ?? new Date());

  const porPagina = filtro.porPagina ?? L.POR_PAGINA_PADRAO;
  const pagina = filtro.pagina ?? 1;
  const estado = filtro.estado ?? null;
  const visiveis = await apiDoCrm().pessoasVisiveisParaOPapel(
    tenantId,
    await listarPessoasDasEntradas(tenantId, estado),
    autor.papel,
  );
  const { itens, total } = await listarEntradas(tenantId, {
    estado,
    pessoaIds: [...visiveis],
    limite: porPagina,
    deslocamento: (pagina - 1) * porPagina,
  });
  const nomes = await nomesDasPessoas(
    tenantId,
    autor,
    itens.map((linha) => linha.pessoa_id),
  );

  return {
    fuso: await fusoDoTenant(tenantId),
    itens: itens.map((linha) => ({
      ...formatarEntrada(linha),
      pessoaNome: nomes.get(linha.pessoa_id) ?? null,
    })),
    total,
    pagina,
    porPagina,
  };
}

/**
 * Tira a entrada da lista (equipe). Já encerrada: `mudou: false`. Outro tenant,
 * inexistente ou de pessoa oculta ao papel (D4): o mesmo 404.
 *
 * @param {string} tenantId
 * @param {{ entradaId: string, removidaPorId?: string | null, papel: string }} pedido
 * @param {{ agora?: Date }} [opcoes]
 * @returns {Promise<{ entrada: EntradaDaEspera, mudou: boolean }>}
 */
export async function removerDaListaDeEspera(tenantId, pedido, opcoes = {}) {
  const entradaId = idOuNulo(pedido?.entradaId, 'entradaId');
  const atual = entradaId ? await buscarEntrada(tenantId, entradaId) : null;

  if (
    !atual ||
    !(await apiDoCrm().pessoaVisivelParaOPapel(tenantId, atual.pessoa_id, pedido.papel))
  ) {
    throw erroEntradaNaoEncontrada();
  }

  const mudou = await encerrarEntrada(tenantId, atual.id, {
    estado: ESTADOS_DA_ESPERA.REMOVIDA,
    em: opcoes.agora ?? new Date(),
    porId: idOuNulo(pedido.removidaPorId, 'removidaPorId'),
  });

  return {
    entrada: formatarEntrada(/** @type {EntradaRow} */ (await buscarEntrada(tenantId, atual.id))),
    mudou: Boolean(mudou),
  };
}

/**
 * C14 `expirarListaDeEspera`: encerra as entradas vencidas do tenant. Idempotente.
 *
 * @param {string} tenantId
 * @param {{ agora?: Date }} [opcoes]
 */
export async function expirarListaDeEspera(tenantId, opcoes = {}) {
  return { expiradas: await expirarVencidas(tenantId, opcoes.agora ?? new Date()) };
}

/**
 * O primeiro início livre do serviço (ou da duração) no recurso, dentro de `[inicio, fim)`.
 *
 * @param {string} tenantId
 * @param {{ recursoId: string, servicoId: string | null, duracaoMinutos: number, inicio: Date,
 *   fim: Date, agora: Date }} pedido
 * @returns {Promise<{ inicio: string, data: string, hora: string } | null>}
 */
async function primeiroLivre(
  tenantId,
  { recursoId, servicoId, duracaoMinutos, inicio, fim, agora },
) {
  try {
    const { horarios } = await consultarDisponibilidade(
      tenantId,
      {
        recursoId,
        ...(servicoId ? { servicoId } : { duracaoMinutos }),
        de: inicio,
        ate: fim,
        passoMinutos: L.PASSO_DA_CONFERENCIA_MINUTOS,
        limite: 1,
      },
      { agora },
    );

    return horarios[0] ?? null;
  } catch (erro) {
    // Serviço que deixou de existir, recurso inativo: para esta entrada, a vaga não serve.
    if (erro instanceof AppError && erro.statusCode < HTTP_STATUS.INTERNAL_SERVER_ERROR) {
      return null;
    }

    throw erro;
  }
}

/**
 * C14 `interessadosNaVaga`: o horário `[inicio, fim)` do recurso ficou livre (reserva cancelada ou
 * remarcada). Devolve se ele ainda está livre (para o serviço da reserva que o liberou) e as
 * entradas ativas que o aceitam, na ordem de entrada, cada uma com o primeiro início livre para o
 * serviço dela (que respeita expediente, bloqueio e a regra de antecedência). A dona da reserva
 * que liberou não entra. Expira as vencidas antes de ler.
 *
 * @param {string} tenantId
 * @param {{ recursoId: string, servicoId?: string | null, inicio: Date | string,
 *   fim: Date | string, excluirPessoaId?: string | null, limite?: number }} pedido
 * @param {{ agora?: Date }} [opcoes]
 */
export async function interessadosNaVaga(tenantId, pedido, opcoes = {}) {
  const agora = opcoes.agora ?? new Date();
  const recursoId = idOuNulo(pedido?.recursoId, 'recursoId');
  const servicoId = idOuNulo(pedido?.servicoId, 'servicoId');
  const inicio = new Date(/** @type {any} */ (pedido?.inicio));
  const fim = new Date(/** @type {any} */ (pedido?.fim));

  if (
    !recursoId ||
    Number.isNaN(inicio.getTime()) ||
    Number.isNaN(fim.getTime()) ||
    fim <= inicio
  ) {
    throw erroCampoInvalido('inicio', 'Informe o recurso e o horário da vaga');
  }

  await expirarVencidas(tenantId, agora);

  const [fuso, recurso] = await Promise.all([
    fusoDoTenant(tenantId),
    buscarRecurso(tenantId, recursoId),
  ]);

  if (!recurso || !recurso.ativo) {
    return { fuso, livre: false, itens: [] };
  }

  const duracaoMinutos = Math.min(
    Math.round((fim.getTime() - inicio.getTime()) / TEMPO.MS_POR_MINUTO),
    LIMITES_AGENDA.DURACAO_MAXIMA_MINUTOS,
  );
  const base = { recursoId, duracaoMinutos, inicio, fim, agora };
  const local = partesLocais(inicio.getTime(), fuso);
  const unidadeId = recurso.tipo === TIPOS_RECURSO.UNIDADE ? recurso.id : recurso.unidade_id;
  const candidatas = await listarCompativeis(tenantId, {
    recursoId,
    unidadeId,
    servicoId,
    dia: chaveDoDiaLocal(inicio.getTime(), fuso),
    periodo: periodoDaHora(local.hora),
    excluirPessoaId: idOuNulo(pedido.excluirPessoaId, 'excluirPessoaId'),
    agora,
    limite: Math.min(pedido.limite ?? L.INTERESSADOS_POR_VAGA, L.INTERESSADOS_POR_VAGA),
  });
  /** @type {Map<string, Promise<{ inicio: string, data: string, hora: string } | null>>} */
  const porServico = new Map();
  const livrePara = (/** @type {string | null} */ id) => {
    const chave = id ?? '';

    if (!porServico.has(chave)) {
      porServico.set(chave, primeiroLivre(tenantId, { ...base, servicoId: id }));
    }

    return /** @type {Promise<any>} */ (porServico.get(chave));
  };
  const livre = Boolean(await livrePara(servicoId));
  const itens = [];

  for (const linha of candidatas) {
    const horario = await livrePara(linha.servico_id ?? servicoId);

    if (horario) {
      const partes = partesLocais(new Date(horario.inicio).getTime(), fuso);

      itens.push({
        entradaId: linha.id,
        pessoaId: linha.pessoa_id,
        conversaId: linha.conversa_id,
        servicoId: linha.servico_id ?? servicoId,
        servicoNome: linha.servico_nome ?? null,
        recursoNome: recurso.nome,
        inicio: horario.inicio,
        data: horario.data,
        hora: `${String(partes.hora).padStart(CASAS, '0')}:${String(partes.minuto).padStart(CASAS, '0')}`,
        criadaEm: /** @type {string} */ (iso(linha.created_at)),
      });
    }
  }

  return { fuso, livre, itens };
}

/**
 * C14 `registrarAvisoDaListaDeEspera`: conta um aviso enviado à entrada (a tela mostra).
 *
 * @param {string} tenantId
 * @param {{ entradaId: string, em?: Date | string }} pedido
 */
export async function registrarAvisoDaListaDeEspera(tenantId, pedido) {
  const entradaId = idOuNulo(pedido?.entradaId, 'entradaId');

  if (!entradaId) {
    throw erroCampoInvalido('entradaId', 'Informe a entrada');
  }

  await contarAviso(tenantId, entradaId, new Date(pedido.em ?? Date.now()));
}

/**
 * C14 `concluirEsperaPelaReserva`: a reserva confirmada atende as entradas ativas da mesma pessoa
 * que pediam aquilo (serviço, profissional e unidade compatíveis e o dia no período): elas viram
 * `atendida`, com a reserva. Idempotente; reserva que não está confirmada não muda nada.
 *
 * @param {string} tenantId
 * @param {{ reservaId: string }} pedido
 * @param {{ agora?: Date }} [opcoes]
 * @returns {Promise<{ atendidas: number }>}
 */
export async function concluirEsperaPelaReserva(tenantId, pedido, opcoes = {}) {
  const reservaId = idOuNulo(pedido?.reservaId, 'reservaId');
  const reserva = reservaId ? await buscarReserva(tenantId, reservaId) : null;

  if (!reserva?.pessoa_id || reserva.estado !== ESTADOS_DA_RESERVA.CONFIRMADA) {
    return { atendidas: 0 };
  }

  const [fuso, recurso] = await Promise.all([
    fusoDoTenant(tenantId),
    buscarRecurso(tenantId, reserva.recurso_id),
  ]);
  const unidadeId =
    recurso?.tipo === TIPOS_RECURSO.UNIDADE ? recurso.id : (recurso?.unidade_id ?? null);
  const entradas = await listarAtendidasPelaReserva(tenantId, {
    pessoaId: reserva.pessoa_id,
    recursoId: reserva.recurso_id,
    unidadeId,
    servicoId: reserva.servico_id,
    dia: chaveDoDiaLocal(new Date(reserva.inicio).getTime(), fuso),
  });
  const em = opcoes.agora ?? new Date();
  let atendidas = 0;

  for (const { id } of entradas) {
    const mudou = await encerrarEntrada(tenantId, id, {
      estado: ESTADOS_DA_ESPERA.ATENDIDA,
      em,
      reservaId: reserva.id,
    });

    atendidas += mudou ? 1 : 0;
  }

  return { atendidas };
}
