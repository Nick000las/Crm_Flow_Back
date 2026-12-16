/**
 * @file Testes de `quemResponde` (S2-AJ04): a ordem de precedência escrita, cada regra sozinha,
 * cada par de regras (a de cima vence), o que NÃO decide quem responde (etapa, rotina,
 * autonomia) e a equivalência exaustiva com a lógica que o orquestrador tinha antes do S2-AJ04.
 */
import { describe, expect, it } from 'vitest';

import { MOTIVOS_PARA_IGNORAR } from './constants.js';
import { MOTIVO_BOT_PAUSADO_POR_LOOP } from './protecao/constants.js';
import {
  ORDEM_DE_PRECEDENCIA,
  QUEM_RESPONDE,
  quemResponde,
  REGRAS_DE_QUEM_RESPONDE as R,
} from './quem-responde.js';
import {
  motivoDaRodadaIgnorada,
  quemRespondeNaRodada,
  SINAIS_FAVORAVEIS,
} from './quem-responde-na-rodada.js';

const AGORA = new Date('2026-12-12T12:00:00Z');
const DEPOIS = new Date('2026-12-13T12:00:00Z');
const ANTES = new Date('2026-12-11T12:00:00Z');
const PRAZO = '2026-12-12T13:00:00Z';
/** 18 regras = 153 pares, menos os 5 exclusivos. */
const PARES_CONFERIDOS = 148;
/** 2·2·2·2·3·2·3·2·3·2·2·2 situações (inclui o contato bloqueado) × 16 combinações dos sinais. */
const CASOS_DA_TABELA = 221_184;
/** Quantas divergências mostrar se a equivalência quebrar. */
const AMOSTRA = 3;

/** Conversa aberta com o bot no autopilot, tudo liberado. */
const BASE = Object.freeze({
  mensagem: { entrada: true, temTexto: true, superada: false, rajadaJaRespondida: false },
  conversaResolvida: false,
  modoIa: 'autopilot',
  pausadoAte: null,
  humanoNaConversa: false,
  aguardandoHumano: false,
  gatilhoDoTransbordo: null,
  janelaAberta: true,
  iaLiberada: true,
  botLigado: true,
  observacao: false,
  pausadoPorLoop: false,
});

/** O mínimo que liga cada regra, a partir da base. */
const LIGA = Object.freeze({
  [R.CONTATO_BLOQUEADO]: { contatoBloqueado: true },
  [R.NAO_E_ENTRADA]: { mensagem: { ...BASE.mensagem, entrada: false } },
  [R.SEM_TEXTO]: { mensagem: { ...BASE.mensagem, temTexto: false } },
  [R.CONVERSA_RESOLVIDA]: { conversaResolvida: true },
  [R.PAUSA_MANUAL]: { modoIa: 'desativado', pausadoAte: PRAZO },
  [R.BOT_DESATIVADO_NA_CONVERSA]: { modoIa: 'desativado' },
  [R.HUMANO_NA_CONVERSA]: { humanoNaConversa: true },
  [R.AGUARDANDO_HUMANO]: { aguardandoHumano: true, gatilhoDoTransbordo: 'regra' },
  [R.ETAPA_PARAR_BOT]: { aguardandoHumano: true, gatilhoDoTransbordo: 'etapa' },
  [R.JANELA_FECHADA]: { janelaAberta: false },
  [R.MENSAGEM_SUPERADA]: { mensagem: { ...BASE.mensagem, superada: true } },
  [R.RAJADA_JA_RESPONDIDA]: { mensagem: { ...BASE.mensagem, rajadaJaRespondida: true } },
  [R.IA_DESLIGADA]: { iaLiberada: false },
  [R.BOT_DESLIGADO]: { botLigado: false },
  [R.PAUSADO_POR_LOOP]: { pausadoPorLoop: true },
  [R.OBSERVACAO]: { observacao: true },
  [R.BOT_EM_SOMBRA]: { modoIa: 'shadow' },
  [R.BOT_ATIVO]: {},
});

/** Junta dois "liga", inclusive os campos da mensagem. */
function juntar(a, b) {
  const junto = { ...BASE, ...a, ...b };

  if (a.mensagem && b.mensagem) {
    junto.mensagem = {
      entrada: a.mensagem.entrada && b.mensagem.entrada,
      temTexto: a.mensagem.temTexto && b.mensagem.temTexto,
      superada: a.mensagem.superada || b.mensagem.superada,
      rajadaJaRespondida: a.mensagem.rajadaJaRespondida || b.mensagem.rajadaJaRespondida,
    };
  }

  return junto;
}

/**
 * Pares que não convivem (mexem no mesmo campo com valores diferentes) ou em que a regra de
 * baixo, por definição, exclui a de cima: ficam fora da conferência de pares.
 */
const PARES_EXCLUSIVOS = new Set([
  `${R.PAUSA_MANUAL}|${R.BOT_DESATIVADO_NA_CONVERSA}`,
  `${R.PAUSA_MANUAL}|${R.BOT_EM_SOMBRA}`,
  `${R.BOT_DESATIVADO_NA_CONVERSA}|${R.BOT_EM_SOMBRA}`,
  `${R.AGUARDANDO_HUMANO}|${R.ETAPA_PARAR_BOT}`,
  // Observação ligada desliga a regra "bot desligado" (S2-A08: observa com o bot desligado).
  `${R.BOT_DESLIGADO}|${R.OBSERVACAO}`,
]);

describe('ordem de precedência (S2-AJ04)', () => {
  it('é a escrita no contrato (docs/bot/contratos.md, "Precedência etapa × bot")', () => {
    expect(ORDEM_DE_PRECEDENCIA).toEqual([
      'contato_bloqueado',
      'nao_e_entrada',
      'sem_texto',
      'conversa_resolvida',
      'pausa_manual',
      'bot_desativado_na_conversa',
      'humano_na_conversa',
      'aguardando_humano',
      'etapa_parar_bot',
      'janela_fechada',
      'mensagem_superada',
      'rajada_ja_respondida',
      'ia_desligada',
      'bot_desligado',
      'pausado_por_loop',
      'observacao',
      'bot_em_sombra',
      'bot_ativo',
    ]);

    expect(Object.values(R).sort()).toEqual([...ORDEM_DE_PRECEDENCIA].sort());
  });

  it.each(ORDEM_DE_PRECEDENCIA.map((regra) => [regra]))('%s sozinha decide', (regra) => {
    const quem = quemResponde({ ...BASE, ...LIGA[regra] });

    expect(quem.regraAplicada).toBe(regra);
    expect(quem.motivo).toEqual(expect.any(String));
    expect(quem.motivo.length).toBeGreaterThan(0);
    expect(quem.observa).toBe(regra === R.OBSERVACAO);
  });

  it('cada par de regras: a de cima vence (tabela completa de pares)', () => {
    let conferidos = 0;

    ORDEM_DE_PRECEDENCIA.forEach((cima, i) => {
      ORDEM_DE_PRECEDENCIA.slice(i + 1).forEach((baixo) => {
        if (PARES_EXCLUSIVOS.has(`${cima}|${baixo}`)) {
          return;
        }

        const quem = quemResponde(juntar(LIGA[cima], LIGA[baixo]));

        expect(quem.regraAplicada, `${cima} × ${baixo}`).toBe(cima);
        conferidos += 1;
      });
    });

    expect(conferidos).toBe(PARES_CONFERIDOS);
  });

  it('quem responde em cada regra', () => {
    const responde = Object.fromEntries(
      ORDEM_DE_PRECEDENCIA.map((regra) => [regra, quemResponde({ ...BASE, ...LIGA[regra] })]),
    );

    expect(
      Object.entries(responde)
        .filter(([, quem]) => quem.responde === QUEM_RESPONDE.NINGUEM)
        .map(([regra]) => regra),
    ).toEqual([
      R.NAO_E_ENTRADA,
      R.SEM_TEXTO,
      R.CONVERSA_RESOLVIDA,
      R.MENSAGEM_SUPERADA,
      R.RAJADA_JA_RESPONDIDA,
    ]);

    expect(
      Object.entries(responde)
        .filter(([, quem]) => quem.responde === QUEM_RESPONDE.BOT)
        .map(([regra]) => regra),
    ).toEqual([R.BOT_EM_SOMBRA, R.BOT_ATIVO]);
  });

  it('sinal ausente não cala o bot (contexto vazio = bot ativo; estado da conversa sem mensagem)', () => {
    expect(quemResponde({})).toMatchObject({ responde: 'bot', regraAplicada: R.BOT_ATIVO });
    expect(quemResponde(undefined)).toMatchObject({ regraAplicada: R.BOT_ATIVO });

    expect(quemResponde({ modoIa: 'shadow', janelaAberta: undefined }).regraAplicada).toBe(
      R.BOT_EM_SOMBRA,
    );
  });
});

describe('o que não decide quem responde', () => {
  /** Todas as combinações de 4 regras que calam + a base, com os campos informativos variando. */
  const contextos = [];

  for (const humano of [false, true]) {
    for (const aguardando of [false, true]) {
      for (const observacao of [false, true]) {
        for (const modoIa of ['autopilot', 'shadow', 'desativado']) {
          contextos.push({
            ...BASE,
            humanoNaConversa: humano,
            aguardandoHumano: aguardando,
            gatilhoDoTransbordo: aguardando ? 'etapa' : null,
            observacao,
            modoIa,
          });
        }
      }
    }
  }

  it.each([
    ['a etapa do negócio marcada com "parar o bot"', { etapaParaOBot: true }],
    ['a rotina em andamento', { rotinaEmAndamento: true }],
    ['a autonomia do tenant', { autonomia: 'autonomo' }],
    ['a autonomia sombra', { autonomia: 'sombra' }],
  ])('%s', (_caso, extra) => {
    for (const contexto of contextos) {
      expect(quemResponde({ ...contexto, ...extra })).toEqual(quemResponde(contexto));
    }
  });

  it('decisão 7: o bot move o card para etapa que para o bot e continua respondendo; só a aprovação de uma pessoa (transbordo por etapa) cala; devolver ao bot vale com o negócio ainda na etapa', () => {
    // 1. O bot pediu mover_etapa: vira sugestão; o negócio não mudou e nada transbordou.
    expect(quemResponde({ ...BASE, etapaParaOBot: false }).responde).toBe('bot');

    // 2. Mesmo se o negócio já estivesse na etapa marcada (ex.: movido pelo bot sem a marca, e a
    // marca ligada depois), a etapa sozinha não cala: só a entrada por uma pessoa.
    expect(quemResponde({ ...BASE, etapaParaOBot: true }).regraAplicada).toBe(R.BOT_ATIVO);

    // 3. Uma pessoa aprovou: o gancho para o bot com o transbordo de gatilho `etapa`.
    const parado = { ...BASE, etapaParaOBot: true, aguardandoHumano: true };

    expect(quemResponde({ ...parado, gatilhoDoTransbordo: 'etapa' })).toMatchObject({
      responde: 'humano',
      regraAplicada: R.ETAPA_PARAR_BOT,
    });

    // 4. "Devolver ao bot": o transbordo acaba; sair da etapa não é preciso.
    expect(quemResponde({ ...BASE, etapaParaOBot: true }).responde).toBe('bot');
  });
});

describe('equivalência com o orquestrador antes do S2-AJ04 (tabela exaustiva)', () => {
  /**
   * O que a rodada fazia antes, copiado da sequência de `responderMensagem` e do antigo
   * `motivoParaIgnorar` (oráculo): motivo da rodada ignorada, `observa` ou `responde`.
   */
  function antes(situacao, sinais) {
    const { mensagem, conversa } = situacao;

    if (situacao.contatoBloqueado) {
      return MOTIVOS_PARA_IGNORAR.CONTATO_BLOQUEADO;
    }

    if (mensagem.direcao !== 'entrada') {
      return MOTIVOS_PARA_IGNORAR.NAO_E_ENTRADA;
    }

    if (!mensagem.texto) {
      return MOTIVOS_PARA_IGNORAR.SEM_TEXTO;
    }

    if (conversa.status === 'resolvida') {
      return MOTIVOS_PARA_IGNORAR.CONVERSA_RESOLVIDA;
    }

    if (conversa.modoIa === 'desativado') {
      return MOTIVOS_PARA_IGNORAR.BOT_PAUSADO;
    }

    const pendente =
      typeof situacao.transbordoPendente === 'boolean'
        ? situacao.transbordoPendente
        : situacao.ultimaDecisao === 'transbordar';

    if (situacao.ultimaSaidaManual || pendente) {
      return MOTIVOS_PARA_IGNORAR.CONVERSA_COM_HUMANO;
    }

    if (!conversa.janelaExpiraEm || conversa.janelaExpiraEm.getTime() <= AGORA.getTime()) {
      return MOTIVOS_PARA_IGNORAR.JANELA_FECHADA;
    }

    if (situacao.haEntradaMaisNova) {
      return MOTIVOS_PARA_IGNORAR.MENSAGEM_SUPERADA;
    }

    if (situacao.rajadaJaRespondida) {
      return MOTIVOS_PARA_IGNORAR.RAJADA_JA_RESPONDIDA;
    }

    if (!sinais.iaLiberada) {
      return MOTIVOS_PARA_IGNORAR.IA_DESLIGADA;
    }

    if (!sinais.observacao && !sinais.botLigado) {
      return MOTIVOS_PARA_IGNORAR.BOT_DESLIGADO;
    }

    if (sinais.pausadoPorLoop) {
      return MOTIVO_BOT_PAUSADO_POR_LOOP;
    }

    if (situacao.audioSemTranscricao) {
      return MOTIVOS_PARA_IGNORAR.AGUARDANDO_TRANSCRICAO;
    }

    return sinais.observacao ? 'observa' : 'responde';
  }

  /** O que a rodada faz agora: as duas fases do orquestrador (sinais do tenant só se preciso). */
  function agora(situacao, sinais) {
    const semOsDoTenant = quemRespondeNaRodada(situacao, AGORA);
    const quem =
      semOsDoTenant.responde === 'bot'
        ? quemRespondeNaRodada(situacao, AGORA, sinais)
        : semOsDoTenant;
    const motivo = motivoDaRodadaIgnorada(situacao, quem);

    if (motivo) {
      return motivo;
    }

    return quem.observa ? 'observa' : 'responde';
  }

  const BOOLEANOS = [false, true];

  /** Gera todas as combinações dos sinais da rodada. */
  function* combinacoes() {
    for (const contatoBloqueado of BOOLEANOS) {
      for (const direcao of ['entrada', 'saida']) {
        for (const texto of ['Oi', null]) {
          for (const status of ['aberta', 'resolvida']) {
            for (const modoIa of ['autopilot', 'shadow', 'desativado']) {
              for (const ultimaSaidaManual of BOOLEANOS) {
                for (const transbordoPendente of [false, true, undefined]) {
                  for (const ultimaDecisao of ['responder', 'transbordar']) {
                    for (const janelaExpiraEm of [DEPOIS, ANTES, null]) {
                      for (const haEntradaMaisNova of BOOLEANOS) {
                        for (const rajadaJaRespondida of BOOLEANOS) {
                          for (const audioSemTranscricao of BOOLEANOS) {
                            const situacao = {
                              contatoBloqueado,
                              mensagem: { direcao, texto },
                              conversa: { status, modoIa, janelaExpiraEm },
                              ultimaSaidaManual,
                              ultimaDecisao,
                              haEntradaMaisNova,
                              rajadaJaRespondida,
                              audioSemTranscricao,
                              ...(transbordoPendente === undefined ? {} : { transbordoPendente }),
                            };

                            yield situacao;
                          }
                        }
                      }
                    }
                  }
                }
              }
            }
          }
        }
      }
    }
  }

  /** Todas as combinações dos 4 sinais do tenant. */
  const SINAIS = BOOLEANOS.flatMap((iaLiberada) =>
    BOOLEANOS.flatMap((botLigado) =>
      BOOLEANOS.flatMap((observacao) =>
        BOOLEANOS.map((pausadoPorLoop) => ({ iaLiberada, botLigado, observacao, pausadoPorLoop })),
      ),
    ),
  );

  it('para cada combinação (situação × sinais do tenant), o mesmo resultado de antes', () => {
    let casos = 0;
    const divergencias = [];

    for (const situacao of combinacoes()) {
      for (const sinais of SINAIS) {
        const esperado = antes(situacao, sinais);
        const obtido = agora(situacao, sinais);

        if (esperado !== obtido) {
          divergencias.push({ situacao, sinais, esperado, obtido });
        }

        casos += 1;
      }
    }

    expect(casos).toBe(CASOS_DA_TABELA);
    expect(divergencias.slice(0, AMOSTRA)).toEqual([]);
  });

  it('sem os sinais (fase 1), nenhuma regra do tenant aparece', () => {
    expect(SINAIS_FAVORAVEIS).toEqual({
      iaLiberada: true,
      botLigado: true,
      observacao: false,
      pausadoPorLoop: false,
    });
  });
});
