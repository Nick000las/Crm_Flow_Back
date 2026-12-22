/* eslint-disable no-magic-numbers -- datas, horas e contagens de fixture */
import { describe, expect, it } from 'vitest';

import { BOTOES_DO_LEMBRETE } from './constants.js';
import {
  anamneseDaReserva,
  comOsDadosDoLocal,
  configuracaoPadrao,
  dataParaOCliente,
  estaNaHora,
  horarioDeEnvio,
  horasDoLembrete,
  idDoBotao,
  lembretesDaConfiguracao,
  lerIdDoBotao,
  mensagemComBotoes,
  mensagemDeTemplate,
  momentoDoEnvio,
  primeiroNome,
  proximaTentativa,
  situacaoDaAnamnese,
  textoDaAnamnese,
  textoDaConfirmacao,
  textoDoLembrete,
  textoDoLembreteJaConfirmado,
  textoSemFormatacao,
  valoresDoTemplate,
} from './regras.js';

const FUSO = 'America/Sao_Paulo';
// Segunda a sexta, das 09:00 às 18:00 (0 = domingo).
const HORARIO = {
  fuso: FUSO,
  semana: [1, 2, 3, 4, 5].map((dia) => ({ dia, intervalos: [{ inicio: '09:00', fim: '18:00' }] })),
  feriados: [],
};
const em = (iso) => new Date(`${iso}-03:00`);
const CONTEXTO = {
  nome: 'Maria da Silva',
  servico: 'Consulta',
  profissional: 'Dra. Ana',
  data: '2030-03-06',
  hora: '14:00',
};

describe('momentoDoEnvio (nunca de madrugada)', () => {
  it('24 h antes dentro do expediente: a hora ideal', () => {
    // Quarta 14:00 -> terça 14:00.
    const inicio = em('2030-03-06T14:00');

    expect(momentoDoEnvio({ inicio, horas: 24, horario: HORARIO })).toEqual(em('2030-03-05T14:00'));
  });

  it('24 h antes de uma reserva de segunda cedo: cai no domingo e recua para o fim do expediente de sexta', () => {
    // Segunda 08:30 -> domingo 08:30 (fechado); a abertura de segunda (09:00) passa da margem.
    const inicio = em('2030-03-04T08:30');

    expect(momentoDoEnvio({ inicio, horas: 24, horario: HORARIO })).toEqual(em('2030-03-01T17:55'));
  });

  it('2 h antes fora do expediente: avança para a abertura se ainda sobra a margem', () => {
    const inicio = em('2030-03-06T09:30');

    expect(momentoDoEnvio({ inicio, horas: 2, horario: HORARIO })).toEqual(em('2030-03-06T09:00'));
  });

  it('2 h antes de uma reserva na abertura: recua para a véspera, nunca de madrugada', () => {
    const inicio = em('2030-03-06T09:00');
    const momento = momentoDoEnvio({ inicio, horas: 2, horario: HORARIO });

    expect(momento).toEqual(em('2030-03-05T17:55'));
  });

  it('sem horário cadastrado vale 08:00 às 20:00 no fuso do negócio', () => {
    const horario = horarioDeEnvio(null, FUSO);
    const inicio = em('2030-03-06T08:30');

    expect(momentoDoEnvio({ inicio, horas: 2, horario })).toEqual(em('2030-03-06T08:00'));

    // 24 h antes de 07:00 cairia às 07:00 da véspera: avança para as 08:00.
    expect(momentoDoEnvio({ inicio: em('2030-03-06T07:00'), horas: 24, horario })).toEqual(
      em('2030-03-05T08:00'),
    );
  });

  it('horário do tenant sem nenhum intervalo cai no padrão', () => {
    const horario = horarioDeEnvio({ fuso: FUSO, semana: [], feriados: [] }, FUSO);

    expect(horario.semana).toHaveLength(7);
  });

  it('feriado fecha o dia: o envio vai para o dia aberto mais próximo', () => {
    const comFeriado = { ...HORARIO, feriados: [{ data: '2030-03-05', nome: 'Feriado' }] };
    // 24 h antes de quarta 14:00 seria terça 14:00 (feriado): avança até a margem (13:30 de quarta).
    // Quarta abre às 09:00 e fica antes da margem.
    const momento = momentoDoEnvio({
      inicio: em('2030-03-06T14:00'),
      horas: 24,
      horario: comFeriado,
    });

    expect(momento).toEqual(em('2030-03-06T09:00'));
  });

  it('horário que nunca abre: sem momento', () => {
    const fechado = { fuso: FUSO, semana: [], feriados: [] };

    expect(
      momentoDoEnvio({ inicio: em('2030-03-06T14:00'), horas: 2, horario: fechado }),
    ).toBeNull();
  });
});

describe('estaNaHora', () => {
  const inicio = em('2030-03-06T14:00');
  const momento = em('2030-03-05T14:00');

  it('só entre o momento e o começo da reserva', () => {
    expect(estaNaHora({ momento, inicio, agora: em('2030-03-05T13:59') })).toBe(false);
    expect(estaNaHora({ momento, inicio, agora: em('2030-03-05T14:00') })).toBe(true);
    expect(estaNaHora({ momento, inicio, agora: em('2030-03-06T13:59') })).toBe(true);
    expect(estaNaHora({ momento, inicio, agora: em('2030-03-06T14:00') })).toBe(false);
    expect(estaNaHora({ momento: null, inicio, agora: em('2030-03-05T15:00') })).toBe(false);
  });
});

describe('configuração', () => {
  it('o padrão nasce desligado: nada é enviado ao cliente até o dono ligar', () => {
    const padrao = configuracaoPadrao();

    expect(padrao).toMatchObject({
      lembrete: 'desligado',
      confirmacaoAtiva: false,
      anamnesePadrao: null,
    });

    expect(horasDoLembrete(padrao)).toBeNull();
    expect(horasDoLembrete({ lembrete: '24h' })).toBe(24);
    expect(horasDoLembrete({ lembrete: '2h' })).toBe(2);
    expect(horasDoLembrete({ lembrete: 'desligado' })).toBeNull();
  });

  it('anamnese: a do serviço vence a do tenant e o serviço desligado não envia', () => {
    const padrao = { anamnesePadrao: { formularioId: 'F0', antecedenciaHoras: 48 } };
    const porServico = [
      { servicoId: 'S1', formularioId: 'F1', antecedenciaHoras: 24, ativo: true },
      { servicoId: 'S2', formularioId: 'F2', antecedenciaHoras: 24, ativo: false },
    ];

    expect(anamneseDaReserva(padrao, porServico, 'S1')).toEqual({
      formularioId: 'F1',
      antecedenciaHoras: 24,
    });

    expect(anamneseDaReserva(padrao, porServico, 'S2')).toBeNull();
    expect(anamneseDaReserva(padrao, porServico, 'S3')).toEqual(padrao.anamnesePadrao);
    expect(anamneseDaReserva(padrao, porServico, null)).toEqual(padrao.anamnesePadrao);
    expect(anamneseDaReserva({ anamnesePadrao: null }, [], 'S3')).toBeNull();
  });

  it('a situação da anamnese: pendente, enviada ou preenchida', () => {
    expect(
      situacaoDaAnamnese({ configurada: false, enviadoEm: null, preenchida: false }),
    ).toBeNull();

    expect(situacaoDaAnamnese({ configurada: true, enviadoEm: null, preenchida: false })).toBe(
      'pendente',
    );

    expect(
      situacaoDaAnamnese({ configurada: true, enviadoEm: new Date(), preenchida: false }),
    ).toBe('enviada');

    expect(situacaoDaAnamnese({ configurada: true, enviadoEm: new Date(), preenchida: true })).toBe(
      'preenchida',
    );
  });
});

describe('textos', () => {
  it('a confirmação traz data, hora, serviço e profissional e o primeiro nome', () => {
    const texto = textoDaConfirmacao(CONTEXTO);

    expect(texto).toContain('Olá, Maria!');
    expect(texto).toContain('Consulta com Dra. Ana');
    expect(texto).toContain('qua, 06/03/2030 às 14:00');
    expect(texto).not.toContain('Silva');
  });

  it('o lembrete pergunta pela presença; sem nome e sem serviço cai no genérico', () => {
    expect(textoDoLembrete(CONTEXTO)).toContain('Você confirma a sua presença?');

    expect(textoDoLembrete({ ...CONTEXTO, nome: null, servico: null, profissional: null })).toMatch(
      /^Olá! Lembrete do seu agendamento: atendimento, qua, 06\/03\/2030 às 14:00\./u,
    );
  });

  it('a anamnese leva só o link pessoal, sem resposta nem dado de saúde', () => {
    const texto = textoDaAnamnese({
      ...CONTEXTO,
      link: 'https://app.test/f/abc',
      nomeDoFormulario: 'Anamnese',
      validoAte: '13/03/2030',
    });

    expect(texto).toContain('https://app.test/f/abc');
    expect(texto).toContain('válido até 13/03/2030');
    expect(texto).toContain('formulário Anamnese');
  });

  it('data e nome', () => {
    expect(dataParaOCliente('2030-03-04')).toBe('seg, 04/03/2030');
    expect(primeiroNome('  Ana   Paula ')).toBe('Ana');
    expect(primeiroNome(null)).toBe('');
  });
});

describe('botões e template', () => {
  const ID = '0b7d0a3a-6f4e-4f55-9d1d-8a64d4a0c111';

  it('o id do botão vai e volta, e id de outra coisa não é de lembrete', () => {
    expect(idDoBotao(ID, BOTOES_DO_LEMBRETE.CONFIRMAR)).toBe(`lemb:${ID}:confirmar`);
    expect(lerIdDoBotao(`lemb:${ID}:remarcar`)).toEqual({ lembreteId: ID, acao: 'remarcar' });
    expect(lerIdDoBotao(`lemb:${ID}:cancelar`)).toBeNull();
    expect(lerIdDoBotao('rotina:I1')).toBeNull();
    expect(lerIdDoBotao(null)).toBeNull();
  });

  it('mensagem com dois botões, "Confirmo" e "Quero remarcar"', () => {
    const mensagem = mensagemComBotoes({ texto: 'Oi', lembreteId: ID });

    expect(mensagem).toEqual({
      tipo: 'botoes',
      texto: 'Oi',
      botoes: [
        { id: `lemb:${ID}:confirmar`, titulo: 'Confirmo' },
        { id: `lemb:${ID}:remarcar`, titulo: 'Quero remarcar' },
      ],
    });
  });

  it('variáveis tipadas na ordem do dono, sem valor em branco', () => {
    expect(valoresDoTemplate(['nome', 'servico', 'data', 'hora'], CONTEXTO)).toEqual([
      'Maria',
      'Consulta',
      'qua, 06/03/2030',
      '14:00',
    ]);

    expect(
      valoresDoTemplate(['nome', 'servico', 'profissional'], {
        ...CONTEXTO,
        nome: null,
        servico: null,
        profissional: null,
      }),
    ).toEqual(['cliente', 'atendimento', 'nossa equipe']);

    expect(() => valoresDoTemplate(['link'], CONTEXTO)).toThrow('variavel_sem_valor:link');
  });

  it('template do lembrete: corpo na ordem e os dois botões de resposta rápida com o id', () => {
    const template = {
      nome: 'lembrete_de_agendamento',
      idioma: 'pt_BR',
      variaveis: ['nome', 'hora'],
      comBotoes: true,
    };
    const mensagem = mensagemDeTemplate({
      template,
      contexto: CONTEXTO,
      lembreteId: ID,
      comBotoes: true,
    });

    expect(mensagem).toEqual({
      tipo: 'template',
      nome: 'lembrete_de_agendamento',
      idioma: 'pt_BR',
      componentes: {
        corpo: ['Maria', '14:00'],
        botoes: [
          { indice: 0, valor: `lemb:${ID}:confirmar`, subType: 'quick_reply' },
          { indice: 1, valor: `lemb:${ID}:remarcar`, subType: 'quick_reply' },
        ],
      },
    });
  });

  it('template sem botões configurados não manda o componente de botões', () => {
    const template = { nome: 'x', idioma: 'pt_BR', variaveis: ['nome'], comBotoes: false };

    expect(
      mensagemDeTemplate({ template, contexto: CONTEXTO, lembreteId: ID, comBotoes: true })
        .componentes,
    ).toEqual({ corpo: ['Maria'] });
  });
});

describe('proximaTentativa', () => {
  it('espera crescente: 2 min, 4, 8', () => {
    const agora = new Date('2030-03-05T12:00:00Z');

    expect(proximaTentativa(1, agora).getTime() - agora.getTime()).toBe(120_000);
    expect(proximaTentativa(2, agora).getTime() - agora.getTime()).toBe(240_000);
    expect(proximaTentativa(3, agora).getTime() - agora.getTime()).toBe(480_000);
  });
});

describe('duas antecedências (S3-A04)', () => {
  it('cada antecedência é um tipo; a configuração antiga continua com um lembrete só', () => {
    expect(lembretesDaConfiguracao({ lembrete: '24h' })).toEqual([['lembrete', 24]]);
    expect(lembretesDaConfiguracao({ lembrete: '2h' })).toEqual([['lembrete', 2]]);
    expect(lembretesDaConfiguracao({ lembrete: 'desligado' })).toEqual([]);

    expect(lembretesDaConfiguracao({ lembrete: '24h_2h' })).toEqual([
      ['lembrete', 24],
      ['lembrete_2h', 2],
    ]);
  });

  it('quem já confirmou recebe só o aviso, sem pergunta', () => {
    const texto = textoDoLembreteJaConfirmado(CONTEXTO);

    expect(texto).toContain('14:00');
    expect(texto).not.toContain('Você confirma');
  });
});

describe('endereço, mapa e preparo (S3-A03)', () => {
  const contexto = {
    endereco: 'Rua A, 10\nSala 2',
    linkDoMapa: 'https://maps.app.goo.gl/a_b',
    instrucoesDePreparo: 'Jejum de *8 horas*.',
  };

  it('tira a formatação do WhatsApp e mantém o sublinhado no meio da palavra', () => {
    expect(textoSemFormatacao('*a* ~b~ ```c``` _d_ e_f\n> g')).toBe('a b c d e_f\ng');
  });

  it('acrescenta só o que existe', () => {
    expect(comOsDadosDoLocal('Oi.', {}, 4096)).toBe('Oi.');

    expect(comOsDadosDoLocal('Oi.', contexto, 4096)).toBe(
      'Oi.\n\nEndereço: Rua A, 10 Sala 2\n\nMapa: https://maps.app.goo.gl/a_b\n\nPreparo: Jejum de 8 horas.',
    );
  });

  it('respeita o limite: corta o preparo e nunca parte o link', () => {
    const texto = comOsDadosDoLocal(
      'x'.repeat(600),
      { ...contexto, instrucoesDePreparo: 'p'.repeat(1000) },
      1024,
    );

    expect(texto).toHaveLength(1024);
    expect(texto).toContain(contexto.linkDoMapa);
    expect(texto.endsWith('…')).toBe(true);
    expect(comOsDadosDoLocal('x'.repeat(1000), contexto, 1024)).not.toContain('https://');
  });
});
