/**
 * @file SERVICE: a leitura da tela da agenda (S2-B03). Camada fina e só de leitura: as reservas
 * por período e recurso e o quadro (recursos, expediente, bloqueios e reservas dos dias). A
 * janela é de no máximo 31 dias, ordenada de forma estável, e a pessoa aparece só pelo nome
 * exibível (o CRM aplica o campo oculto ao papel); telefone e e-mail nunca saem.
 * @layer service
 */
import { obterApiPublica } from '#core/registry/modules.js';

import {
  listarBloqueiosDoPeriodo,
  listarExpedienteDosRecursos,
  listarRecursosDoQuadro,
  listarReservasDoPeriodo as listarReservasNoBanco,
} from '../adapters/agenda-quadro.repository.js';
import { LIMITES_DO_QUADRO, TEMPO } from '../constants.js';
import { fusoDoTenant, instanteDoCampo } from './disponibilidade.service.js';
import { erroJanelaGrande, erroPeriodoInvalido, erroRecursoNaoEncontrado } from './erros.js';
import { minutosParaHora } from './expediente.service.js';
import { chaveDoDia, diaSeguinte, instanteLocal, partesLocais } from './fuso.js';
import { formatarRecurso } from './recursos.service.js';
import { formatarReservaDaPessoa } from './reservas-da-equipe.service.js';

/** @typedef {{ usuarioId: string, papel: string }} Autor */

/** Folga de uma hora na janela, para o dia de 25 horas do fim do horário de verão. */
const FOLGA_DE_FUSO_MS = TEMPO.MS_POR_MINUTO * TEMPO.MINUTOS_POR_HORA;
const MEIA_NOITE = 0;
const UMA_HORA = 60;

/** @returns {any} */
const apiDoCrm = () => obterApiPublica('crm');

/**
 * A meia-noite local do dia; se o fuso a pula (salto de horário de verão), a primeira hora que
 * existe.
 *
 * @param {{ ano: number, mes: number, dia: number }} dia
 * @param {string} fuso
 */
const inicioDoDia = (dia, fuso) =>
  instanteLocal(dia, MEIA_NOITE, fuso) ??
  instanteLocal(dia, UMA_HORA, fuso) ??
  Date.UTC(dia.ano, dia.mes - 1, dia.dia);

/**
 * Os dias do quadro com o instante em que cada um começa e termina no fuso do tenant, para a
 * tela não fazer conta de fuso.
 *
 * @param {string} data  `AAAA-MM-DD`
 * @param {number} dias
 * @param {string} fuso
 * @returns {{ data: string, diaSemana: number, inicio: string, fim: string }[]}
 */
export function diasDoQuadro(data, dias, fuso) {
  const inicioMs = instanteDoCampo(data, fuso, 'data');
  let atual = partesLocais(inicioMs, fuso);
  const lista = [];

  for (let indice = 0; indice < dias; indice += 1) {
    const dia = { ano: atual.ano, mes: atual.mes, dia: atual.dia };
    const proximo = diaSeguinte(dia);

    lista.push({
      data: chaveDoDia(dia),
      diaSemana: new Date(Date.UTC(dia.ano, dia.mes - 1, dia.dia)).getUTCDay(),
      inicio: new Date(inicioDoDia(dia, fuso)).toISOString(),
      fim: new Date(inicioDoDia(proximo, fuso)).toISOString(),
    });

    atual = proximo;
  }

  return lista;
}

/**
 * Resolve e confere a janela `[de, ate)`.
 *
 * @param {string} tenantId
 * @param {{ de: string, ate: string }} pedido
 */
async function janelaDe(tenantId, pedido) {
  const fuso = await fusoDoTenant(tenantId);
  const de = instanteDoCampo(pedido.de, fuso, 'de');
  const ate = instanteDoCampo(pedido.ate, fuso, 'ate');

  if (ate <= de) {
    throw erroPeriodoInvalido('ate');
  }

  if (ate - de > LIMITES_DO_QUADRO.DIAS_MAXIMO * TEMPO.MS_POR_DIA + FOLGA_DE_FUSO_MS) {
    throw erroJanelaGrande(LIMITES_DO_QUADRO.DIAS_MAXIMO);
  }

  return { fuso, de: new Date(de), ate: new Date(ate) };
}

/**
 * Nome exibível por pessoa, pelo CRM (campo oculto ao papel sai sem nome). Melhor esforço: CRM
 * indisponível ou não contratado deixa os nomes em branco, a agenda continua.
 *
 * @param {string} tenantId
 * @param {Autor} autor
 * @param {string[]} pessoaIds
 * @returns {Promise<Map<string, string | null>>}
 */
export async function nomesDasPessoas(tenantId, autor, pessoaIds) {
  const nomes = new Map();
  const unicos = [...new Set(pessoaIds)];

  for (let inicio = 0; inicio < unicos.length; inicio += LIMITES_DO_QUADRO.PESSOAS_POR_CHAMADA) {
    const ids = unicos.slice(inicio, inicio + LIMITES_DO_QUADRO.PESSOAS_POR_CHAMADA);

    try {
      const { itens } = await apiDoCrm().buscarPessoasParaVinculo(
        { tenantId, usuarioId: autor.usuarioId, papel: autor.papel, origem: 'usuario' },
        { ids, limite: ids.length },
      );

      for (const item of itens) {
        nomes.set(item.pessoaId, item.nome ?? null);
      }
    } catch {
      // Sem nomes: a tela mostra "Cliente".
    }
  }

  return nomes;
}

/**
 * As reservas que tocam a janela, de todos os estados, com recurso, serviço e o nome da pessoa.
 *
 * @param {string} tenantId
 * @param {{ de: Date, ate: Date, recursoId?: string }} janela
 * @param {Autor} autor
 * @param {{ agora?: Date }} [opcoes]
 */
async function reservasDaJanela(tenantId, janela, autor, opcoes = {}) {
  const agora = opcoes.agora ?? new Date();
  const linhas = await listarReservasNoBanco(tenantId, {
    de: janela.de,
    ate: janela.ate,
    recursoId: janela.recursoId ?? null,
    limite: LIMITES_DO_QUADRO.RESERVAS_MAXIMO,
  });
  const truncado = linhas.length > LIMITES_DO_QUADRO.RESERVAS_MAXIMO;
  const lidas = truncado ? linhas.slice(0, LIMITES_DO_QUADRO.RESERVAS_MAXIMO) : linhas;
  const nomes = await nomesDasPessoas(
    tenantId,
    autor,
    lidas.map((linha) => linha.pessoa_id).filter(Boolean),
  );

  return {
    truncado,
    itens: lidas.map((linha) => ({
      ...formatarReservaDaPessoa(linha, agora),
      pessoaNome: linha.pessoa_id ? (nomes.get(linha.pessoa_id) ?? null) : null,
    })),
  };
}

/**
 * `GET /agenda/reservas`: reservas por período (`ate` exclusivo, até 31 dias) e recurso.
 *
 * @param {string} tenantId
 * @param {{ de: string, ate: string, recursoId?: string }} pedido
 * @param {Autor} autor
 * @param {{ agora?: Date }} [opcoes]
 */
export async function listarReservasDoPeriodo(tenantId, pedido, autor, opcoes = {}) {
  const { fuso, de, ate } = await janelaDe(tenantId, pedido);
  const { itens, truncado } = await reservasDaJanela(
    tenantId,
    { de, ate, recursoId: pedido.recursoId },
    autor,
    opcoes,
  );

  return { fuso, de: de.toISOString(), ate: ate.toISOString(), itens, truncado };
}

/**
 * Onde cada bloqueio vale para o recurso: ele mesmo, a unidade dele ou a empresa.
 *
 * @param {{ recurso_id: string | null }} bloqueio
 * @param {{ id: string, unidade_id: string | null }} recurso
 * @returns {'recurso' | 'unidade' | 'empresa' | null}
 */
function escopoDoBloqueio(bloqueio, recurso) {
  if (bloqueio.recurso_id === null) {
    return 'empresa';
  }

  if (bloqueio.recurso_id === recurso.id) {
    return 'recurso';
  }

  return bloqueio.recurso_id === recurso.unidade_id ? 'unidade' : null;
}

/**
 * `GET /agenda/quadro`: tudo o que a grade precisa, numa chamada. `recursos` traz o expediente
 * semanal ("HH:MM", 0 = domingo) e os `bloqueios` que valem para cada um (do recurso, da
 * unidade ou da empresa, com `escopo`); `reservas` é a lista da janela (todos os estados).
 *
 * @param {string} tenantId
 * @param {{ data: string, dias: number, recursoId?: string }} pedido
 * @param {Autor} autor
 * @param {{ agora?: Date }} [opcoes]
 */
export async function montarQuadro(tenantId, pedido, autor, opcoes = {}) {
  const fuso = await fusoDoTenant(tenantId);
  const dias = diasDoQuadro(pedido.data, pedido.dias, fuso);
  const janela = { de: new Date(dias[0].inicio), ate: new Date(dias.at(-1).fim) };
  const recursos = await listarRecursosDoQuadro(tenantId, pedido.recursoId ?? null);

  if (pedido.recursoId && recursos.length === 0) {
    throw erroRecursoNaoEncontrado();
  }

  const ids = recursos.map((recurso) => recurso.id);
  const idsDoBloqueio = [
    ...new Set([...ids, ...recursos.map((r) => r.unidade_id).filter(Boolean)]),
  ];
  const [expediente, bloqueios, reservas] = await Promise.all([
    listarExpedienteDosRecursos(tenantId, ids),
    listarBloqueiosDoPeriodo(tenantId, idsDoBloqueio, janela),
    reservasDaJanela(tenantId, { ...janela, recursoId: pedido.recursoId }, autor, opcoes),
  ]);

  return {
    fuso,
    dias,
    recursos: recursos.map((recurso) => ({
      ...formatarRecurso(recurso),
      expediente: expediente
        .filter((linha) => linha.recurso_id === recurso.id)
        .map((linha) => ({
          diaSemana: linha.dia_semana,
          inicio: minutosParaHora(linha.inicio_minutos),
          fim: minutosParaHora(linha.fim_minutos),
        })),
      bloqueios: bloqueios.flatMap((bloqueio) => {
        const escopo = escopoDoBloqueio(bloqueio, recurso);

        return escopo
          ? [
              {
                id: bloqueio.id,
                recursoId: bloqueio.recurso_id,
                tipo: bloqueio.tipo,
                motivo: bloqueio.motivo,
                inicio: new Date(bloqueio.inicio).toISOString(),
                fim: new Date(bloqueio.fim).toISOString(),
                escopo,
              },
            ]
          : [];
      }),
    })),
    reservas: reservas.itens,
    truncado: reservas.truncado,
  };
}
