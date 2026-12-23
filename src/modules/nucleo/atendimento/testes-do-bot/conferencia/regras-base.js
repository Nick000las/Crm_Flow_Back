/**
 * @file As regras de base da conferência da configuração do bot (S2-AJ10): contradições entre
 * autonomia, rotinas, etapas do funil, gatilhos, políticas, módulos e equipe. Cada regra é pura
 * (sem IA, banco ou rede) e devolve o item em conflito com o que, o porquê e como corrigir.
 * Importar este arquivo registra as regras no catálogo (`registro.js`).
 */
import {
  AUTONOMIAS,
  ORDEM_DAS_AUTONOMIAS,
} from '#modules/nucleo/atendimento/ferramentas/constants.js';

import { normalizar } from '../avaliacao.js';
import { SEVERIDADES, TELAS_DA_CONFERENCIA as TELAS } from './constants.js';
import { registrarRegra } from './registro.js';

/**
 * O retrato da configuração do tenant que as regras leem.
 *
 * @typedef {object} Retrato
 * @property {{ nome: string, titulo: string, modulo: string, feature: string | null,
 *   autonomiaMaxima: string, reversivel: boolean, concedeDesconto: boolean }[]} catalogo
 * @property {Record<string, string>} autonomias  autonomia efetiva por ferramenta (sem linha = `desligado`)
 * @property {{ id: string, titulo: string, quandoUsar: string, passos: string,
 *   quandoTermina: string | null, aoTerminar: string, ativa: boolean,
 *   ferramentas: { nome: string, autonomia: string }[] }[]} rotinas
 * @property {{ pipelineId: string, funilNome: string | null, etapa: string, nome: string | null,
 *   existe: boolean, pararBot: boolean, rotinaId: string | null }[]} etapas  gatilhos gravados
 * @property {{ fechamento?: object, geografia?: { ligada?: boolean, convitePresencial?: boolean,
 *   cidades?: string[] } } | null} politicas
 * @property {boolean} observacao
 * @property {boolean} tetoDeDescontoDefinido
 * @property {string[]} modulos  módulos contratados
 * @property {string[]} features  flags ligadas
 * @property {{ operadores: number } | null} equipe  `null` = dado indisponível (a regra se cala)
 */

const FERRAMENTA_DE_MOVER = 'mover_etapa';
const FEATURE_DE_ORCAMENTOS = 'crm.orcamentos';
const TRECHO_DO_NOME = 60;

/** A ferramenta é de orçamento: pelo nome ou pela flag de orçamentos do CRM. */
const ehDeOrcamento = (nomeOuFerramenta) =>
  typeof nomeOuFerramenta === 'string'
    ? /orcamento/.test(normalizar(nomeOuFerramenta))
    : /orcamento/.test(normalizar(nomeOuFerramenta.nome)) ||
      nomeOuFerramenta.feature === FEATURE_DE_ORCAMENTOS;

/** O texto do dono que a rotina carrega, normalizado (para procurar citações). */
const textoDaRotina = (rotina) =>
  normalizar([rotina.titulo, rotina.quandoUsar, rotina.passos, rotina.quandoTermina].join(' '));

/** @param {Retrato} retrato */
const rotinasAtivas = (retrato) => retrato.rotinas.filter((rotina) => rotina.ativa);

/** @param {Retrato} retrato @param {string} nome */
const definicaoDe = (retrato, nome) => retrato.catalogo.find((item) => item.nome === nome) ?? null;

/** Sem linha = "Nunca faz". @param {Retrato} retrato @param {string} nome */
const autonomiaDe = (retrato, nome) => retrato.autonomias[nome] ?? AUTONOMIAS.DESLIGADO;

/** @param {Retrato} retrato @param {string} nome */
const tituloDaFerramenta = (retrato, nome) => definicaoDe(retrato, nome)?.titulo ?? nome;

const aprox = (texto) =>
  texto.length > TRECHO_DO_NOME ? `${texto.slice(0, TRECHO_DO_NOME)}…` : texto;

/** @param {{ id: string, titulo: string }} rotina */
const ondeDaRotina = (rotina) => ({
  tela: TELAS.ROTINAS,
  itemId: rotina.id,
  itemNome: rotina.titulo,
});

/** @param {{ pipelineId: string, etapa: string, nome: string | null }} etapa */
const ondeDaEtapa = (etapa) => ({
  tela: TELAS.ETAPAS,
  itemId: `${etapa.pipelineId}:${etapa.etapa}`,
  itemNome: etapa.nome ?? etapa.etapa,
});

/** @param {string} nome @param {string} titulo */
const ondeDaFerramenta = (nome, titulo) => ({
  tela: TELAS.AUTONOMIA,
  itemId: nome,
  itemNome: titulo,
});

/** Frases que convidam o cliente a ir até o local (convite presencial). */
const CONVITE_PRESENCIAL =
  /\b(visita|visitar|presencial|presencialmente|conhecer pessoalmente|passar aqui|passar ai|vir ate|venha ate|venha conhecer)\b/;

// ---------------------------------------------------------------------------
// 1. Orçamento em "Nunca faz" com rotina que o usa
// ---------------------------------------------------------------------------

registrarRegra({
  id: 'orcamento_desligado_com_rotina',
  severidade: SEVERIDADES.BLOQUEIA,
  titulo: 'Rotina de orçamento com a ação de orçamento em "Nunca faz"',
  avaliar(/** @type {Retrato} */ retrato) {
    const orcamentos = retrato.catalogo.filter(ehDeOrcamento);
    const desligadas = orcamentos.filter(
      (ferramenta) => autonomiaDe(retrato, ferramenta.nome) === AUTONOMIAS.DESLIGADO,
    );

    return rotinasAtivas(retrato).flatMap((rotina) => {
      const permitidas = rotina.ferramentas
        .map((item) => item.nome)
        .filter(
          (nome) =>
            ehDeOrcamento(nome) &&
            (!definicaoDe(retrato, nome) || autonomiaDe(retrato, nome) === AUTONOMIAS.DESLIGADO),
        );
      const texto = textoDaRotina(rotina);
      const citada = desligadas.filter((ferramenta) => texto.includes(ferramenta.nome));
      const mandaOrcamento = desligadas.length > 0 && /\borcament/.test(texto);
      const nomes = [...new Set([...permitidas, ...citada.map((item) => item.nome)])];

      if (nomes.length === 0 && !mandaOrcamento) {
        return [];
      }

      const acao = nomes[0] ?? desligadas[0].nome;

      return [
        {
          chaveDoItem: rotina.id,
          oQue: `A rotina "${aprox(rotina.titulo)}" envia ou cita orçamento, mas a ação "${tituloDaFerramenta(retrato, acao)}" está em "Nunca faz".`,
          porQue:
            'O bot não consegue montar nem enviar o orçamento: a rotina vai travar nesse passo.',
          comoCorrigir:
            'Em "O que o bot pode fazer", libere a ação de orçamento ("Pede minha aprovação" é o mais seguro) ou desative a rotina.',
          onde: ondeDaRotina(rotina),
          // Os nomes das ações a liberar: a tela junta por rotina.
          acoes: (nomes.length > 0 ? nomes : [acao]).map((nome) =>
            tituloDaFerramenta(retrato, nome),
          ),
        },
      ];
    });
  },
});

// ---------------------------------------------------------------------------
// 2. "Parar o bot ao entrar" numa etapa que o bot move por rotina ou ferramenta
// ---------------------------------------------------------------------------

registrarRegra({
  id: 'etapa_para_bot_movida_pelo_bot',
  severidade: SEVERIDADES.AVISA,
  titulo: 'Etapa que para o bot, mas que uma rotina move o card para ela',
  avaliar(/** @type {Retrato} */ retrato) {
    const quePara = retrato.etapas.filter((etapa) => etapa.pararBot && etapa.existe);
    const comMover = rotinasAtivas(retrato).filter((rotina) =>
      rotina.ferramentas.some((item) => item.nome === FERRAMENTA_DE_MOVER),
    );

    return quePara.flatMap((etapa) => {
      const nome = normalizar(etapa.nome ?? etapa.etapa);
      const rotina = nome ? comMover.find((item) => textoDaRotina(item).includes(nome)) : null;

      if (!rotina) {
        return [];
      }

      return [
        {
          chaveDoItem: `${etapa.pipelineId}:${etapa.etapa}:${rotina.id}`,
          oQue: `A etapa "${etapa.nome ?? etapa.etapa}" para o bot ao entrar, e a rotina "${aprox(rotina.titulo)}" move o card para ela.`,
          porQue:
            'O bot nunca se silencia sozinho: mover para uma etapa que para o bot só acontece com uma pessoa aprovando. Essa rotina ficará sempre esperando aprovação nesse passo.',
          comoCorrigir:
            'Tire "parar o bot ao entrar" desta etapa, ou tire a mudança de etapa da rotina (a equipe move o card).',
          onde: ondeDaEtapa(etapa),
        },
      ];
    });
  },
});

registrarRegra({
  id: 'mover_etapa_sozinho_com_etapa_que_para',
  severidade: SEVERIDADES.AVISA,
  titulo: '"Mover de etapa" em "Faz sozinho" com etapa que para o bot',
  avaliar(/** @type {Retrato} */ retrato) {
    const quePara = retrato.etapas.filter((etapa) => etapa.pararBot && etapa.existe);

    if (autonomiaDe(retrato, FERRAMENTA_DE_MOVER) !== AUTONOMIAS.AUTONOMO || quePara.length === 0) {
      return [];
    }

    return [
      {
        chaveDoItem: FERRAMENTA_DE_MOVER,
        oQue: `"${tituloDaFerramenta(retrato, FERRAMENTA_DE_MOVER)}" está em "Faz sozinho" e ${quePara.length === 1 ? 'há uma etapa que para' : `há ${quePara.length} etapas que param`} o bot ao entrar.`,
        porQue:
          'Mover para uma etapa que para o bot, Ganho ou Perdido sempre pede aprovação humana, mesmo em "Faz sozinho". Esses movimentos vão esperar você.',
        comoCorrigir:
          'Está tudo certo se for isso que você quer. Para o bot mover sem esperar, a etapa não pode parar o bot.',
        onde: ondeDaFerramenta(
          FERRAMENTA_DE_MOVER,
          tituloDaFerramenta(retrato, FERRAMENTA_DE_MOVER),
        ),
      },
    ];
  },
});

// ---------------------------------------------------------------------------
// 3. Rotina que permite ferramenta em "Nunca faz"
// ---------------------------------------------------------------------------

registrarRegra({
  id: 'rotina_usa_ferramenta_desligada',
  severidade: SEVERIDADES.BLOQUEIA,
  titulo: 'Rotina permite uma ação que está em "Nunca faz"',
  avaliar(/** @type {Retrato} */ retrato) {
    return rotinasAtivas(retrato).flatMap((rotina) =>
      rotina.ferramentas
        // O orçamento tem regra própria (mais específica).
        .filter((item) => !ehDeOrcamento(item.nome))
        .filter((item) => autonomiaDe(retrato, item.nome) === AUTONOMIAS.DESLIGADO)
        .map((item) => ({
          chaveDoItem: `${rotina.id}:${item.nome}`,
          oQue: `A rotina "${aprox(rotina.titulo)}" permite a ação "${tituloDaFerramenta(retrato, item.nome)}", mas ela está em "Nunca faz".`,
          porQue:
            'O bot nunca vai conseguir usar essa ação nessa rotina: o passo não será cumprido.',
          comoCorrigir:
            'Em "O que o bot pode fazer", libere a ação ("Pede minha aprovação" é o mais seguro) ou tire-a da rotina.',
          onde: ondeDaRotina(rotina),
          acoes: [tituloDaFerramenta(retrato, item.nome)],
        })),
    );
  },
});

// ---------------------------------------------------------------------------
// 4. Rotina com autonomia maior que o teto da ação
// ---------------------------------------------------------------------------

registrarRegra({
  id: 'rotina_autonomia_acima_do_teto',
  severidade: SEVERIDADES.AVISA,
  titulo: 'Rotina pede mais autonomia do que a ação permite',
  avaliar(/** @type {Retrato} */ retrato) {
    return rotinasAtivas(retrato).flatMap((rotina) =>
      rotina.ferramentas
        .filter((item) => item.autonomia === AUTONOMIAS.AUTONOMO)
        .flatMap((item) => {
          const definicao = definicaoDe(retrato, item.nome);
          const efetiva = autonomiaDe(retrato, item.nome);

          // "Bloqueado" (S3-A07) é escolha do dono de passar à equipe: não é teto da ação.
          if (
            !definicao ||
            efetiva === AUTONOMIAS.DESLIGADO ||
            efetiva === AUTONOMIAS.BLOQUEADO ||
            efetiva === AUTONOMIAS.AUTONOMO
          ) {
            return [];
          }

          const doTipo =
            definicao.reversivel === false ||
            ORDEM_DAS_AUTONOMIAS.indexOf(definicao.autonomiaMaxima) <
              ORDEM_DAS_AUTONOMIAS.indexOf(AUTONOMIAS.AUTONOMO);

          return [
            {
              chaveDoItem: `${rotina.id}:${item.nome}`,
              oQue: `A rotina "${aprox(rotina.titulo)}" deixa "${definicao.titulo}" em "Faz sozinho", mas o limite dessa ação é "Pede minha aprovação".`,
              porQue: doTipo
                ? 'Essa ação sempre pede aprovação, em qualquer rotina. A rotina nunca a fará sozinha.'
                : 'A rotina só pode restringir a autonomia, nunca liberar mais do que está em "O que o bot pode fazer". A ação continuará pedindo aprovação.',
              comoCorrigir: doTipo
                ? 'Troque a autonomia dessa ação na rotina para "Pede minha aprovação".'
                : 'Em "O que o bot pode fazer", escolha "Faz sozinho" para a ação, ou troque na rotina para "Pede minha aprovação".',
              onde: ondeDaRotina(rotina),
            },
          ];
        }),
    );
  },
});

// ---------------------------------------------------------------------------
// 5. Rotina que usa ação de módulo ou flag que a empresa não tem
// ---------------------------------------------------------------------------

registrarRegra({
  id: 'rotina_usa_acao_sem_modulo',
  severidade: SEVERIDADES.BLOQUEIA,
  titulo: 'Rotina usa uma ação de um módulo que a empresa não tem',
  avaliar(/** @type {Retrato} */ retrato) {
    return rotinasAtivas(retrato).flatMap((rotina) =>
      rotina.ferramentas.flatMap((item) => {
        const definicao = definicaoDe(retrato, item.nome);

        // Desligada já é a regra 3; aqui só a que o dono liberou mas o plano não cobre.
        if (!definicao || autonomiaDe(retrato, item.nome) === AUTONOMIAS.DESLIGADO) {
          return [];
        }

        const semModulo = !retrato.modulos.includes(definicao.modulo);
        const semFlag =
          Boolean(definicao.feature) && !retrato.features.includes(definicao.feature ?? '');

        if (!semModulo && !semFlag) {
          return [];
        }

        const faltando = semModulo
          ? `o módulo "${definicao.modulo}"`
          : `o recurso "${definicao.feature}"`;

        return [
          {
            chaveDoItem: `${rotina.id}:${item.nome}`,
            oQue: `A rotina "${aprox(rotina.titulo)}" usa "${definicao.titulo}", mas a empresa não tem ${faltando}.`,
            porQue: 'Sem isso contratado, a ação é recusada na hora e o bot não cumpre o passo.',
            comoCorrigir:
              'Contrate ou ative o módulo (fale com o suporte) ou tire a ação da rotina e desative a rotina.',
            onde: ondeDaRotina(rotina),
          },
        ];
      }),
    );
  },
});

registrarRegra({
  id: 'rotina_cita_orcamento_sem_modulo',
  severidade: SEVERIDADES.AVISA,
  titulo: 'Rotina fala de orçamento, mas a empresa não tem Orçamentos',
  avaliar(/** @type {Retrato} */ retrato) {
    if (retrato.features.includes(FEATURE_DE_ORCAMENTOS)) {
      return [];
    }

    return rotinasAtivas(retrato)
      .filter((rotina) => /\borcament/.test(textoDaRotina(rotina)))
      .map((rotina) => ({
        chaveDoItem: rotina.id,
        oQue: `A rotina "${aprox(rotina.titulo)}" fala de orçamento, mas o recurso de Orçamentos não está ligado na empresa.`,
        porQue: 'O bot não tem como montar ou enviar um orçamento sem esse recurso.',
        comoCorrigir: 'Ative Orçamentos (fale com o suporte) ou tire o orçamento do passo a passo.',
        onde: ondeDaRotina(rotina),
      }));
  },
});

// ---------------------------------------------------------------------------
// 6. Rotina preferida da etapa inativa ou apagada
// ---------------------------------------------------------------------------

registrarRegra({
  id: 'etapa_com_rotina_preferida_indisponivel',
  severidade: SEVERIDADES.AVISA,
  titulo: 'A rotina preferida da etapa está inativa ou foi apagada',
  avaliar(/** @type {Retrato} */ retrato) {
    return retrato.etapas
      .filter((etapa) => etapa.existe && etapa.rotinaId)
      .flatMap((etapa) => {
        const rotina = retrato.rotinas.find((item) => item.id === etapa.rotinaId);

        if (rotina?.ativa) {
          return [];
        }

        return [
          {
            chaveDoItem: `${etapa.pipelineId}:${etapa.etapa}`,
            oQue: rotina
              ? `A etapa "${etapa.nome ?? etapa.etapa}" prefere a rotina "${aprox(rotina.titulo)}", que está desativada.`
              : `A etapa "${etapa.nome ?? etapa.etapa}" prefere uma rotina que foi apagada.`,
            porQue: 'Sem a rotina ativa, o bot ignora a preferência e a etapa fica sem rotina.',
            comoCorrigir: 'Ative a rotina em Rotinas ou escolha outra rotina para a etapa.',
            onde: ondeDaEtapa(etapa),
          },
        ];
      });
  },
});

// ---------------------------------------------------------------------------
// 7. Desconto sem teto
// ---------------------------------------------------------------------------

registrarRegra({
  id: 'desconto_sem_teto',
  severidade: SEVERIDADES.BLOQUEIA,
  titulo: 'Ação que dá desconto liberada sem teto de desconto',
  avaliar(/** @type {Retrato} */ retrato) {
    if (retrato.tetoDeDescontoDefinido) {
      return [];
    }

    return retrato.catalogo
      .filter(
        (ferramenta) =>
          ferramenta.concedeDesconto &&
          autonomiaDe(retrato, ferramenta.nome) !== AUTONOMIAS.DESLIGADO &&
          autonomiaDe(retrato, ferramenta.nome) !== AUTONOMIAS.BLOQUEADO,
      )
      .map((ferramenta) => ({
        chaveDoItem: ferramenta.nome,
        oQue: `A ação "${ferramenta.titulo}" está liberada, mas não há teto de desconto definido.`,
        porQue: 'Sem teto, nenhum desconto passa: o bot recusa todo pedido de desconto dessa ação.',
        comoCorrigir:
          'Em "O que o bot pode fazer", defina o teto de desconto (use 0 para não dar desconto) ou volte a ação para "Nunca faz".',
        onde: ondeDaFerramenta(ferramenta.nome, ferramenta.titulo),
      }));
  },
});

// ---------------------------------------------------------------------------
// 8. Duas rotinas ativas com o mesmo "quando usar"
// ---------------------------------------------------------------------------

registrarRegra({
  id: 'rotinas_com_o_mesmo_quando_usar',
  severidade: SEVERIDADES.AVISA,
  titulo: 'Duas rotinas ativas com o mesmo "quando usar"',
  avaliar(/** @type {Retrato} */ retrato) {
    /** @type {Map<string, Retrato['rotinas']>} */
    const grupos = new Map();

    for (const rotina of rotinasAtivas(retrato)) {
      const chave = normalizar(rotina.quandoUsar);

      grupos.set(chave, [...(grupos.get(chave) ?? []), rotina]);
    }

    return [...grupos.values()]
      .filter((grupo) => grupo.length > 1)
      .flatMap((grupo) =>
        grupo.map((rotina) => {
          const outras = grupo.filter((item) => item.id !== rotina.id);

          return {
            chaveDoItem: rotina.id,
            oQue: `A rotina "${aprox(rotina.titulo)}" tem o mesmo "quando usar" que ${outras.map((item) => `"${aprox(item.titulo)}"`).join(', ')}.`,
            porQue: 'O bot não sabe qual das duas escolher e pode alternar entre elas.',
            comoCorrigir: 'Deixe o "quando usar" diferente em cada rotina, ou desative uma delas.',
            onde: ondeDaRotina(rotina),
          };
        }),
      );
  },
});

// ---------------------------------------------------------------------------
// 9. Políticas
// ---------------------------------------------------------------------------

registrarRegra({
  id: 'politica_geografica_sem_cidades',
  severidade: SEVERIDADES.BLOQUEIA,
  titulo: 'Regra geográfica ligada sem nenhuma cidade',
  avaliar(/** @type {Retrato} */ retrato) {
    const geografia = retrato.politicas?.geografia;

    // O esquema da chave já barra ao salvar; isto cobre valor antigo ou restaurado.
    if (!geografia?.ligada || (geografia.cidades ?? []).length > 0) {
      return [];
    }

    return [
      {
        chaveDoItem: 'geografia',
        oQue: 'A regra geográfica está ligada, mas a lista de cidades atendidas está vazia.',
        porQue: 'Sem cidades, o bot não sabe onde a empresa atende.',
        comoCorrigir:
          'Em "Sobre a empresa", informe ao menos uma cidade ou desligue "Atender só algumas cidades".',
        onde: { tela: TELAS.POLITICAS, itemId: 'geografia', itemNome: 'Regra geográfica' },
      },
    ];
  },
});

registrarRegra({
  id: 'politica_geografica_contra_convite_presencial',
  severidade: SEVERIDADES.AVISA,
  titulo: 'A política geográfica não convida para visita, mas uma rotina convida',
  avaliar(/** @type {Retrato} */ retrato) {
    const geografia = retrato.politicas?.geografia;

    if (!geografia?.ligada || geografia.convitePresencial === true) {
      return [];
    }

    return rotinasAtivas(retrato)
      .filter((rotina) => CONVITE_PRESENCIAL.test(textoDaRotina(rotina)))
      .map((rotina) => ({
        chaveDoItem: rotina.id,
        oQue: `A rotina "${aprox(rotina.titulo)}" convida o cliente para uma visita presencial, e a política geográfica está ligada sem convite para visita.`,
        porQue:
          'Cliente de fora das cidades atendidas pode receber o convite da rotina, contra a política.',
        comoCorrigir:
          'Em "Sobre a empresa", ligue o convite para visita presencial, ou tire o convite da rotina.',
        onde: ondeDaRotina(rotina),
      }));
  },
});

// ---------------------------------------------------------------------------
// 10. Modo observação
// ---------------------------------------------------------------------------

registrarRegra({
  id: 'modo_observacao_ligado',
  severidade: SEVERIDADES.AVISA,
  titulo: 'O modo observação está ligado',
  avaliar(/** @type {Retrato} */ retrato) {
    if (!retrato.observacao) {
      return [];
    }

    return [
      {
        chaveDoItem: 'observacao',
        oQue: 'O modo observação está ligado.',
        porQue: 'Enquanto estiver ligado, o bot não responde nem age: só registra o que faria.',
        comoCorrigir:
          'Em "O que o bot pode fazer", desligue o modo observação quando quiser que o bot atenda.',
        onde: { tela: TELAS.AUTONOMIA, itemId: 'observacao', itemNome: 'Modo observação' },
      },
    ];
  },
});

// ---------------------------------------------------------------------------
// 11. "Ao terminar" = transbordar sem equipe
// ---------------------------------------------------------------------------

registrarRegra({
  id: 'rotina_transbordar_sem_equipe',
  severidade: SEVERIDADES.AVISA,
  titulo: 'Rotina que passa a conversa à equipe, mas não há atendente',
  avaliar(/** @type {Retrato} */ retrato) {
    if (!retrato.equipe || retrato.equipe.operadores > 0) {
      return [];
    }

    return rotinasAtivas(retrato)
      .filter((rotina) => rotina.aoTerminar === 'transbordar')
      .map((rotina) => ({
        chaveDoItem: rotina.id,
        oQue: `A rotina "${aprox(rotina.titulo)}" passa a conversa à equipe ao terminar, mas não há atendente ativo além do dono.`,
        porQue: 'A conversa passada cairá só para o dono e pode ficar sem resposta.',
        comoCorrigir:
          'Convide ao menos um atendente em Configurações > Equipe, ou troque "ao terminar" para voltar ao fluxo.',
        onde: ondeDaRotina(rotina),
      }));
  },
});

// ---------------------------------------------------------------------------
// 12. Etapa que para o bot sem quem assuma
// ---------------------------------------------------------------------------

registrarRegra({
  id: 'etapa_para_bot_sem_quem_assuma',
  severidade: SEVERIDADES.AVISA,
  titulo: 'Etapa que para o bot sem ninguém para assumir',
  avaliar(/** @type {Retrato} */ retrato) {
    const quePara = retrato.etapas.filter((etapa) => etapa.pararBot && etapa.existe);
    const semAtendentes = retrato.equipe !== null && retrato.equipe.operadores === 0;
    const haRotinaDeHumano = rotinasAtivas(retrato).some(
      (rotina) =>
        rotina.aoTerminar === 'transbordar' ||
        rotina.ferramentas.some((item) =>
          ['transferir_para_equipe', 'atribuir_responsavel'].includes(item.nome),
        ),
    );

    if (quePara.length === 0 || (!semAtendentes && haRotinaDeHumano)) {
      return [];
    }

    return quePara.map((etapa) => ({
      chaveDoItem: `${etapa.pipelineId}:${etapa.etapa}`,
      oQue: semAtendentes
        ? `A etapa "${etapa.nome ?? etapa.etapa}" para o bot ao entrar, mas não há atendente ativo além do dono.`
        : `A etapa "${etapa.nome ?? etapa.etapa}" para o bot ao entrar, mas nenhuma rotina ativa passa a conversa para a equipe.`,
      porQue:
        'Quando o bot parar, o cliente fica esperando uma pessoa que talvez não seja avisada.',
      comoCorrigir: semAtendentes
        ? 'Convide ao menos um atendente em Configurações > Equipe.'
        : 'Crie uma rotina que passa a conversa à equipe ao terminar, ou deixe a equipe de olho nessa etapa.',
      onde: ondeDaEtapa(etapa),
    }));
  },
});
