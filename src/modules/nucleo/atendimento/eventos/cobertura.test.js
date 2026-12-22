import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

/**
 * S2-E01: toda origem de escrita na conversa, nas mensagens e nas pausas do bot ou publica o
 * evento do C1 na mesma transação, ou está aqui com o motivo de não publicar. Um arquivo novo
 * que grava nessas tabelas sem uma das duas coisas quebra este teste. O banco
 * (`eventos.db.test.js`) prova cada função, uma a uma.
 */

const RAIZ = fileURLToPath(new URL('..', import.meta.url));

/** SQL que muda conversa, mensagem ou pausa do bot. */
const ESCRITA =
  /(INSERT\s+INTO\s+modulo_atendimento\.(conversas|mensagens|pausas_bot)\b|UPDATE\s+modulo_atendimento\.(conversas|mensagens|pausas_bot)\b|DELETE\s+FROM\s+modulo_atendimento\.(conversas|mensagens|pausas_bot)\b)/;

/** Publicam: o arquivo grava o evento na transação da mudança (`publicarEventos`). */
const PUBLICAM = Object.freeze({
  'adapters/entrada.repository.js': 'conversa.aberta, mensagem.recebida, conversa.pessoa_vinculada',
  'envio/adapters/envio.repository.js': 'mensagem.enviada',
  'inbox/adapters/atribuicao.repository.js': 'conversa.atribuida',
  'inbox/adapters/vinculo.repository.js': 'conversa.pessoa_vinculada',
  'transbordo/adapters/transbordo.repository.js': 'conversa.transbordo',
  'bot/adapters/bot-na-conversa.repository.js': 'conversa.bot_pausado, conversa.bot_devolvido',
  'bot/adapters/protecao.repository.js': 'conversa.bot_pausado (anti-loop)',
  'bot/adapters/avisos-automaticos.repository.js': 'conversa.resolvida (inatividade)',
  'bot/adapters/intencao.repository.js': 'conversa.intencao_definida',
  'adapters/anonimizacao.repository.js': 'conversa.resolvida (anonimização)',
  'inbox/adapters/situacao.repository.js': 'conversa.resolvida (resolução manual, origem pessoa)',
  // A fila da conversa (`fila_id`) é atributo, como a origem: sem evento próprio.
  'roteamento/adapters/roteamento.repository.js': 'conversa.atribuida (roteamento automático)',
  'sla/adapters/sla.repository.js': 'conversa.atribuida (devolvida à fila por falta de resposta)',
});

/**
 * Não publicam, de propósito. Também ficam sem evento, nos arquivos que publicam: o estado do
 * envio e o status de entrega (`envio.repository.js`, `entrada.repository.js`: o C12 avisa a
 * tela), a marca de opt-out na mensagem recebida, o fim da pausa do anti-loop (só acontece
 * dentro da devolução ao bot, que já publica `conversa.bot_devolvido`) e o conteúdo apagado da
 * anonimização.
 */
const ISENTOS = Object.freeze({
  'resumo-da-conversa/adapters/resumo-da-conversa.repository.js':
    'marca interna `resumo_ate` do resumo da conversa',
  'adapters/transcricao.repository.js': 'transcrição do áudio na mensagem já publicada',
  'adapters/midia.repository.js': 'mídia baixada da mensagem já publicada',
  'adapters/retencao.repository.js':
    'expurgo por prazo: tira a mídia e o id da Meta; a conversa resolvida sai por `limparConversas`',
  'adapters/origem-da-conversa.repository.js':
    'atributo da abertura (link ou anúncio, S2-E05), gravado uma vez; não é mudança de estado',
  'moderacao/adapters/moderacao.repository.js':
    'marca de conteúdo ofensivo na mensagem recebida (S2-G08), como a marca de opt-out; o aviso à tela sai pelo aviso da conversa',
});

/** @param {string} pasta */
function arquivosDeProducao(pasta) {
  return readdirSync(pasta, { withFileTypes: true }).flatMap((item) => {
    const caminho = join(pasta, item.name);

    if (item.isDirectory()) {
      return item.name === '__fixtures__' ? [] : arquivosDeProducao(caminho);
    }

    return item.name.endsWith('.js') && !item.name.endsWith('.test.js') ? [caminho] : [];
  });
}

describe('eventos da conversa: toda origem de escrita publica ou é isenta (S2-E01)', () => {
  const quemEscreve = arquivosDeProducao(RAIZ)
    .filter((caminho) => ESCRITA.test(readFileSync(caminho, 'utf8')))
    .map((caminho) => relative(RAIZ, caminho).split('\\').join('/'))
    .sort();

  it('todo arquivo que grava está na lista de quem publica ou de quem é isento', () => {
    const conhecidos = [...Object.keys(PUBLICAM), ...Object.keys(ISENTOS)];

    expect(quemEscreve.filter((arquivo) => !conhecidos.includes(arquivo))).toEqual([]);
  });

  it('as listas não guardam arquivo que não grava mais', () => {
    const conhecidos = [...Object.keys(PUBLICAM), ...Object.keys(ISENTOS)].sort();

    expect(conhecidos.filter((arquivo) => !quemEscreve.includes(arquivo))).toEqual([]);
  });

  it.each(Object.keys(PUBLICAM))('%s publica pelo outbox', (arquivo) => {
    const codigo = readFileSync(join(RAIZ, arquivo), 'utf8');

    expect(codigo).toMatch(/import \{[^}]*\bpublicarEventos\b[^}]*\} from/);
    expect(codigo).toMatch(/await publicarEventos\(\s*tx,/);
  });
});
