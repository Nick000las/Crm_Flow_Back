import { randomUUID } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { TIPOS_DE_ENVIO } from '../constants.js';
import { EVENTOS_DA_CONVERSA, ORIGENS_DO_EVENTO, VERSAO_DOS_EVENTOS } from './constants.js';
import {
  autorDaSaida,
  eventoBotDevolvido,
  eventoBotPausado,
  eventoConversaAberta,
  eventoConversaAtribuida,
  eventoConversaEtiquetada,
  eventoConversaResolvida,
  eventoEtiquetaRemovida,
  eventoFerramentaExecutada,
  eventoIntencaoDefinida,
  eventoMensagemEnviada,
  eventoMensagemRecebida,
  eventoPessoaVinculada,
  eventoTransbordo,
} from './payloads.js';
import { PAYLOAD_DO_EVENTO } from './schemas/eventos.schema.js';

/**
 * S2-E01: os builders dos eventos da conversa. Todo payload passa pelo schema do tipo, leva a
 * versão, só tem texto (o C1 entrega `Record<string, string>`) e nunca dado da conversa.
 */

const conversaId = randomUUID();
const mensagemId = randomUUID();
const usuarioId = randomUUID();

/** Chaves que nenhum evento pode ter: texto da conversa ou dado pessoal. */
const PROIBIDAS = ['conteudo', 'texto', 'transcricao', 'nome', 'telefone', 'termo', 'nota'];

describe('eventos da conversa: builders (S2-E01)', () => {
  const todos = [
    eventoConversaAberta({ conversaId, canalId: randomUUID(), pessoaId: null }),
    eventoMensagemRecebida({ conversaId, mensagemId, tipo: 'texto' }),
    eventoMensagemEnviada({
      conversaId,
      mensagemId,
      tipo: 'texto',
      tipoEnvio: 'manual',
      usuarioId,
    }),
    eventoConversaAtribuida({
      conversaId,
      historicoId: randomUUID(),
      modo: 'atribuicao',
      responsavelId: usuarioId,
      responsavelAnteriorId: null,
      autorId: usuarioId,
    }),
    eventoConversaResolvida({ conversaId, origem: ORIGENS_DO_EVENTO.INATIVIDADE }),
    eventoTransbordo({
      conversaId,
      transbordoId: randomUUID(),
      gatilho: 'palavra_de_risco',
      motivo: 'palavra_de_risco',
      rodadaId: null,
    }),
    eventoBotPausado({
      conversaId,
      origem: ORIGENS_DO_EVENTO.PESSOA,
      usuarioId,
      pausadoAte: new Date('2026-12-11T15:00:00Z'),
    }),
    eventoBotDevolvido({ conversaId, origem: ORIGENS_DO_EVENTO.FIM_DA_PAUSA }),
    eventoPessoaVinculada({ conversaId, pessoaId: randomUUID(), origem: ORIGENS_DO_EVENTO.CANAL }),
    eventoIntencaoDefinida({ conversaId, intencao: 'orcamento' }),
    eventoFerramentaExecutada({
      conversaId,
      chamadaId: randomUUID(),
      ferramenta: 'mover_etapa',
      aprovadaPor: usuarioId,
    }),
    eventoConversaEtiquetada({
      conversaId,
      etiquetaId: randomUUID(),
      origem: ORIGENS_DO_EVENTO.PESSOA,
      usuarioId,
    }),
    eventoEtiquetaRemovida({
      conversaId,
      etiquetaId: randomUUID(),
      origem: ORIGENS_DO_EVENTO.BOT,
    }),
  ];

  it('cobre todo tipo do catálogo, um builder por tipo', () => {
    expect(new Set(todos.map((evento) => evento.tipo))).toEqual(
      new Set(Object.values(EVENTOS_DA_CONVERSA)),
    );

    expect(Object.keys(PAYLOAD_DO_EVENTO).sort()).toEqual(
      Object.values(EVENTOS_DA_CONVERSA).sort(),
    );
  });

  it.each(todos.map((evento) => [evento.tipo, evento]))(
    '%s: versão, conversa, só texto e nada pessoal',
    (_tipo, evento) => {
      expect(evento.conversaId).toBe(conversaId);
      expect(evento.payload.versao).toBe(VERSAO_DOS_EVENTOS);
      expect(evento.payload.conversaId).toBe(conversaId);

      for (const [chave, valor] of Object.entries(evento.payload)) {
        expect(typeof valor, chave).toBe('string');
        expect(PROIBIDAS).not.toContain(chave);
      }
    },
  );

  it('tira o que veio vazio (null e undefined não viram chave)', () => {
    const aberta = eventoConversaAberta({ conversaId, canalId: randomUUID(), pessoaId: null });

    expect(aberta.payload).not.toHaveProperty('pessoaId');

    expect(eventoBotDevolvido({ conversaId, origem: 'fim_da_pausa' }).payload).toEqual({
      versao: VERSAO_DOS_EVENTOS,
      conversaId,
      origem: 'fim_da_pausa',
    });
  });

  it('chave de idempotência pela identidade natural da mudança', () => {
    const historicoId = randomUUID();
    const pausaId = randomUUID();

    expect(eventoMensagemRecebida({ conversaId, mensagemId, tipo: 'texto' }).chave).toBe(
      `mensagem.recebida:${mensagemId}`,
    );

    expect(
      eventoConversaAtribuida({
        conversaId,
        historicoId,
        modo: 'transferencia',
        responsavelId: usuarioId,
      }).chave,
    ).toBe(`conversa.atribuida:${historicoId}`);

    expect(eventoConversaResolvida({ conversaId, origem: 'inatividade' }).chave).toBe(
      `conversa.resolvida:${conversaId}`,
    );

    expect(
      eventoBotPausado({ conversaId, origem: 'anti_loop', motivo: 'eco', pausaId }).chave,
    ).toBe(`conversa.bot_pausado:${pausaId}`);

    // A pausa por uma pessoa e a devolução só acontecem quando o UPDATE muda a linha.
    expect(eventoBotPausado({ conversaId, origem: 'pessoa', usuarioId }).chave).toBeNull();
    expect(eventoBotDevolvido({ conversaId, origem: 'pessoa', usuarioId }).chave).toBeNull();
    expect(eventoIntencaoDefinida({ conversaId, intencao: 'duvida' }).chave).toBeNull();
  });

  it('quem enviou: IA e automação são o bot; manual e template, o atendente', () => {
    expect(autorDaSaida(TIPOS_DE_ENVIO.IA)).toBe('bot');
    expect(autorDaSaida(TIPOS_DE_ENVIO.AUTOMACAO)).toBe('bot');
    expect(autorDaSaida(TIPOS_DE_ENVIO.MANUAL)).toBe('atendente');
    expect(autorDaSaida(TIPOS_DE_ENVIO.TEMPLATE_HSM)).toBe('atendente');

    expect(
      eventoMensagemEnviada({ conversaId, mensagemId, tipo: 'texto', tipoEnvio: 'ia' }).payload,
    ).toEqual({
      versao: VERSAO_DOS_EVENTOS,
      conversaId,
      mensagemId,
      autor: 'bot',
      tipo: 'texto',
      tipoEnvio: 'ia',
    });
  });

  it('a pausa leva o prazo em ISO (UTC)', () => {
    const evento = eventoBotPausado({
      conversaId,
      origem: 'pessoa',
      usuarioId,
      pausadoAte: new Date('2026-12-11T15:00:00Z'),
    });

    expect(evento.payload.pausadoAte).toBe('2026-12-11T15:00:00.000Z');
  });

  it('payload fora do schema lança (desfaz a transação de quem grava)', () => {
    expect(() => eventoMensagemRecebida({ conversaId: 'x', mensagemId, tipo: 'texto' })).toThrow();
    expect(() => eventoMensagemRecebida({ conversaId, mensagemId, tipo: 'Tipo livre' })).toThrow();

    expect(() =>
      eventoTransbordo({
        conversaId,
        transbordoId: randomUUID(),
        gatilho: 'regra',
        motivo: 'Texto livre do cliente',
      }),
    ).toThrow();

    expect(() => eventoConversaResolvida({ conversaId, origem: 'pesquisa' })).toThrow();
    expect(() => eventoIntencaoDefinida({ conversaId, intencao: 'qualquer' })).toThrow();
  });

  it('o schema recusa chave a mais (texto não entra no payload)', () => {
    const schema = PAYLOAD_DO_EVENTO[EVENTOS_DA_CONVERSA.MENSAGEM_RECEBIDA];
    const valido = eventoMensagemRecebida({ conversaId, mensagemId, tipo: 'texto' }).payload;

    expect(schema.safeParse(valido).success).toBe(true);
    expect(schema.safeParse({ ...valido, conteudo: 'oi' }).success).toBe(false);
  });
});
