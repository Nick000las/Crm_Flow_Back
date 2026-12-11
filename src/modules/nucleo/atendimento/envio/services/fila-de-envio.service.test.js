/**
 * @file Testes da fila de envio (S1-A03, OPS-01): enfileirar com a chave da mensagem, job
 * idempotente (teste 2 do sprint), retentativa só do transitório, prazo do incerto e limite por
 * número. Banco e Redis são falsos, em memória; o serviço de envio é o real.
 */
import { DelayedError, UnrecoverableError } from 'bullmq';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ROLES } from '#shared/constants/index.js';

import { CAPACIDADES_DO_WHATSAPP, LIMITES_DO_WHATSAPP } from '../../canais/constants.js';
import { ErroDoCanal, erroDoCanal } from '../../canais/erro-do-canal.js';
import { validarMensagem } from '../../canais/mensagem-de-saida.js';
import { STATUS_DE_ENTREGA, TIPOS_DE_ENVIO } from '../../constants.js';
import { criarLimiteDeTaxa } from '../adapters/limite-de-taxa.repository.js';
import {
  CODIGOS_DA_FILA,
  ESTADOS_DO_ENVIO,
  FILA_DE_ENVIO,
  PRAZO_DO_INCERTO_MS,
} from '../constants.js';
import { enviarMensagem, registrarMensagemDeSaida } from './envio.service.js';
import {
  criarProcessadorDoEnvio,
  ErroTransitorioDoEnvio,
  esperaDoEnvio,
} from './fila-de-envio.service.js';

const TENANT = '00000000-0000-4000-8000-000000000001';
const CONVERSA = '00000000-0000-4000-8000-0000000000c2';
const OUTRA_CONVERSA = '00000000-0000-4000-8000-0000000000c3';
const CANAL = '00000000-0000-4000-8000-0000000000c1';
const OUTRO_CANAL = '00000000-0000-4000-8000-0000000000c9';
const OPERADOR = '00000000-0000-4000-8000-0000000000b1';
const PARA = '5511911112222';
const TEXTO_SECRETO = 'Meu CPF é 123';
const TIPO_FALSO = 'canal_falso';
const ESPERA_DA_META_MS = 30_000;
const UM_SEGUNDO_MS = 1_000;
const EXECUCOES_PARALELAS = 5;
const UMA = 1;
const DUAS = 2;
const TERCEIRA_TENTATIVA = 2;
const TENTATIVAS_FEITAS_DEMAIS = 20;
const DIA_MS = 86_400_000;

/**
 * Banco falso das mensagens de saída: as transições são condicionais e
 * atômicas (checagem e troca sem `await` no meio), como os `UPDATE`s do
 * repositório real.
 */
const banco = vi.hoisted(() => {
  /** @type {Map<string, any>} */
  const linhas = new Map();
  const relogio = { agora: 0 };
  const DIGITOS_DO_ID = 12;
  let sequencia = 0;

  const condicional = (id, estado, mudanca) => {
    const linha = linhas.get(id);

    if (!linha || linha.envioEstado !== estado || linha.externalId) {
      return false;
    }

    Object.assign(linha, mudanca);

    return true;
  };

  return {
    linhas,
    relogio,
    limpar() {
      linhas.clear();
      relogio.agora = 0;
      sequencia = 0;
    },
    async inserirMensagemDeSaida(_tenant, dados) {
      sequencia += 1;

      const id = `00000000-0000-4000-8000-${String(sequencia).padStart(DIGITOS_DO_ID, '0')}`;

      linhas.set(id, {
        sequencia,
        conversaId: dados.conversaId,
        canalId: dados.canalId,
        mensagem: dados.conteudoSaida,
        envioEstado: 'pendente',
        statusEntrega: 'enviado',
        externalId: null,
        erroCodigo: null,
        erroExterno: null,
        iniciadoEm: null,
      });

      return { id, criadaEm: new Date() };
    },
    async tomarPosseDoEnvio(_tenant, id) {
      const linha = linhas.get(id);

      if (!condicional(id, 'pendente', { envioEstado: 'enviando', iniciadoEm: relogio.agora })) {
        return null;
      }

      return {
        mensagemId: id,
        conversaId: linha.conversaId,
        canalId: linha.canalId,
        canalTipo: 'canal_falso',
        para: '5511911112222',
        mensagem: linha.mensagem,
      };
    },
    async concluirEnvio(_tenant, id, externalId) {
      return condicional(id, 'enviando', { envioEstado: 'enviado', externalId });
    },
    async devolverParaPendente(_tenant, id) {
      return condicional(id, 'enviando', { envioEstado: 'pendente', iniciadoEm: null });
    },
    async marcarEnvioComoFalho(_tenant, id, { erroCodigo, erroExterno }) {
      return condicional(id, 'enviando', {
        envioEstado: 'falhou',
        statusEntrega: 'falhou',
        erroCodigo,
        erroExterno,
      });
    },
    async falharEnvioPendente(_tenant, id, { erroCodigo, erroExterno }) {
      return condicional(id, 'pendente', {
        envioEstado: 'falhou',
        statusEntrega: 'falhou',
        erroCodigo,
        erroExterno,
      });
    },
    async marcarResultadoIncerto(_tenant, id, { erroCodigo, prazoDoIncertoMs }) {
      const linha = linhas.get(id);

      if (!linha || relogio.agora - linha.iniciadoEm < prazoDoIncertoMs) {
        return false;
      }

      return condicional(id, 'enviando', {
        envioEstado: 'falhou',
        statusEntrega: 'falhou',
        erroCodigo,
      });
    },
    async lerEstadoDoEnvio(_tenant, id) {
      const linha = linhas.get(id);

      return linha
        ? {
            envioEstado: linha.envioEstado,
            conversaId: linha.conversaId,
            statusEntrega: linha.statusEntrega,
            externalId: linha.externalId,
            erroCodigo: linha.erroCodigo,
          }
        : null;
    },
    async lerEnvioDaFila(_tenant, id, prazoDoIncertoMs) {
      const linha = linhas.get(id);

      if (!linha) {
        return null;
      }

      const decorrido = linha.iniciadoEm === null ? 0 : relogio.agora - linha.iniciadoEm;

      return {
        envioEstado: linha.envioEstado,
        conversaId: linha.conversaId,
        externalId: linha.externalId,
        canalId: linha.canalId,
        restanteDoPrazoMs: Math.max(0, prazoDoIncertoMs - decorrido),
        anteriorAberta: [...linhas.values()].some(
          (outra) =>
            outra.conversaId === linha.conversaId &&
            outra.sequencia < linha.sequencia &&
            ['pendente', 'enviando'].includes(outra.envioEstado),
        ),
      };
    },
  };
});

const mocks = vi.hoisted(() => ({
  obterAdaptador: vi.fn(),
  buscarConversaParaEnvio: vi.fn(),
  enfileirarEnvio: vi.fn(),
  avisarConversa: vi.fn(),
  tenantLiberado: vi.fn(),
}));

vi.mock('#core/tenant/status-acesso.js', () => ({ tenantLiberado: mocks.tenantLiberado }));

vi.mock('#modules/nucleo/atendimento/inbox/tempo-real.publico.js', async (importOriginal) => ({
  ...(await importOriginal()),
  avisarConversa: mocks.avisarConversa,
}));

vi.mock('../../canais/adaptadores.js', () => ({ obterAdaptador: mocks.obterAdaptador }));

vi.mock('../../adapters/filas.repository.js', () => ({ enfileirarEnvio: mocks.enfileirarEnvio }));

vi.mock('../adapters/envio.repository.js', () => ({
  buscarConversaParaEnvio: mocks.buscarConversaParaEnvio,
  buscarArquivoDeSaida: vi.fn(),
  inserirMensagemDeSaida: banco.inserirMensagemDeSaida,
  tomarPosseDoEnvio: banco.tomarPosseDoEnvio,
  concluirEnvio: banco.concluirEnvio,
  devolverParaPendente: banco.devolverParaPendente,
  marcarEnvioComoFalho: banco.marcarEnvioComoFalho,
  falharEnvioPendente: banco.falharEnvioPendente,
  marcarResultadoIncerto: banco.marcarResultadoIncerto,
  lerEstadoDoEnvio: banco.lerEstadoDoEnvio,
  lerEnvioDaFila: banco.lerEnvioDaFila,
}));

/**
 * Redis falso, só com o que o limite usa (`multi` com `pttl`, `set` NX PX,
 * `incr`; e `set` PX), num relógio próprio.
 *
 * @param {{ agora: number }} relogio
 */
function criarRedisFalso(relogio) {
  /** @type {Map<string, { valor: number, expiraEm: number | null }>} */
  const chaves = new Map();

  const viva = (chave) => {
    const item = chaves.get(chave);

    if (item && item.expiraEm !== null && item.expiraEm <= relogio.agora) {
      chaves.delete(chave);

      return undefined;
    }

    return item;
  };

  const pttl = (chave) => {
    const item = viva(chave);

    if (!item) {
      return -DUAS;
    }

    return item.expiraEm === null ? -UMA : item.expiraEm - relogio.agora;
  };

  const set = (chave, valor, px, ms, nx) => {
    if (nx === 'NX' && viva(chave)) {
      return null;
    }

    chaves.set(chave, { valor: Number(valor), expiraEm: px === 'PX' ? relogio.agora + ms : null });

    return 'OK';
  };

  const incr = (chave) => {
    const item = viva(chave) ?? { valor: 0, expiraEm: null };

    item.valor += 1;
    chaves.set(chave, item);

    return item.valor;
  };

  return {
    async set(...args) {
      return set(...args);
    },
    multi() {
      const comandos = [];
      const cadeia = {
        pttl: (...args) => (comandos.push(() => pttl(...args)), cadeia),
        set: (...args) => (comandos.push(() => set(...args)), cadeia),
        incr: (...args) => (comandos.push(() => incr(...args)), cadeia),
        exec: async () => comandos.map((comando) => [null, comando()]),
      };

      return cadeia;
    },
  };
}

let adaptador;
let limite;
let processar;

/** Um job do BullMQ falso: só o que o processador usa. */
function jobDe(mensagemId, extra = {}) {
  return {
    data: { tenantId: TENANT, mensagemId },
    attemptsMade: 0,
    opts: { attempts: FILA_DE_ENVIO.TENTATIVAS },
    moveToDelayed: vi.fn(async () => {}),
    ...extra,
  };
}

/** Roda o job e devolve o resultado ou o erro (o BullMQ decide pelo erro). */
async function rodar(job) {
  try {
    return { relatorio: await processar(job, 'token') };
  } catch (erro) {
    return { erro };
  }
}

/** Grava uma mensagem `pendente` pelo serviço real. */
async function gravar(mensagem = { tipo: 'texto', texto: 'Olá' }, conversaId = CONVERSA) {
  const { mensagemId } = await registrarMensagemDeSaida({
    tenantId: TENANT,
    conversaId,
    mensagem,
    tipoEnvio: TIPOS_DE_ENVIO.MANUAL,
    usuarioId: OPERADOR,
  });

  return mensagemId;
}

const linha = (mensagemId) => banco.linhas.get(mensagemId);

const logs = () =>
  [...vi.mocked(console.warn).mock.calls, ...vi.mocked(console.error).mock.calls].flat().join('\n');

beforeEach(() => {
  vi.clearAllMocks();
  banco.limpar();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});

  let sequenciaDaMeta = 0;
  const canal = { capacidades: CAPACIDADES_DO_WHATSAPP, limites: LIMITES_DO_WHATSAPP };

  adaptador = {
    tipo: TIPO_FALSO,
    ...canal,
    validar: (mensagem) => validarMensagem(mensagem, canal),
    enviar: vi.fn(async () => ({ externalId: `wamid.FICTICIO.${(sequenciaDaMeta += 1)}` })),
    marcarComoLida: vi.fn(),
    indicarDigitando: vi.fn(),
  };

  mocks.obterAdaptador.mockReturnValue(adaptador);

  mocks.buscarConversaParaEnvio.mockImplementation(async (_tenant, conversaId) => ({
    id: conversaId,
    canalId: CANAL,
    canalTipo: TIPO_FALSO,
    status: 'aberta',
    responsavelId: null,
    // Janela de 24 h aberta (S1-A08): o texto livre passa.
    janelaExpiraEm: new Date(Date.now() + DIA_MS),
  }));

  mocks.enfileirarEnvio.mockResolvedValue(undefined);
  mocks.avisarConversa.mockResolvedValue(undefined);
  mocks.tenantLiberado.mockResolvedValue(true);

  limite = criarLimiteDeTaxa(criarRedisFalso(banco.relogio));
  processar = criarProcessadorDoEnvio({ limite });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('enviarMensagem: grava e põe na fila', () => {
  const pedido = (mensagem) => ({
    tenantId: TENANT,
    conversaId: CONVERSA,
    mensagem,
    tipoEnvio: TIPOS_DE_ENVIO.MANUAL,
    usuarioId: OPERADOR,
    leitor: { usuarioId: OPERADOR, papel: ROLES.OPERADOR },
  });

  it('enfileira só { tenantId, mensagemId } e responde pendente, sem chamar o adaptador', async () => {
    const resultado = await enviarMensagem(pedido({ tipo: 'texto', texto: 'Oi' }));

    expect(mocks.enfileirarEnvio).toHaveBeenCalledWith({
      tenantId: TENANT,
      mensagemId: resultado.mensagemId,
    });

    expect(resultado.envioEstado).toBe(ESTADOS_DO_ENVIO.PENDENTE);
    expect(adaptador.enviar).not.toHaveBeenCalled();
  });

  it('fila fora do ar: a mensagem fica falhou com rede, e o log não leva o texto', async () => {
    mocks.enfileirarEnvio.mockRejectedValue(new Error('Tempo esgotado ao enfileirar'));

    const resultado = await enviarMensagem(pedido({ tipo: 'texto', texto: TEXTO_SECRETO }));

    expect(resultado).toMatchObject({
      envioEstado: ESTADOS_DO_ENVIO.FALHOU,
      statusEntrega: STATUS_DE_ENTREGA.FALHOU,
      erroCodigo: CODIGOS_DA_FILA.REDE,
    });

    expect(linha(resultado.mensagemId).erroExterno).toBe(CODIGOS_DA_FILA.FILA_INDISPONIVEL);
    expect(logs()).toContain(resultado.mensagemId);
    expect(logs()).not.toContain(TEXTO_SECRETO);
  });

  it('o job que entrou mesmo assim encontra falhou e não envia', async () => {
    mocks.enfileirarEnvio.mockRejectedValue(new Error('Tempo esgotado ao enfileirar'));

    const { mensagemId } = await enviarMensagem(pedido({ tipo: 'texto', texto: 'Oi' }));

    expect((await rodar(jobDe(mensagemId))).relatorio).toEqual({ resultado: 'falhou' });
    expect(adaptador.enviar).not.toHaveBeenCalled();
  });
});

describe('teste 2 do sprint: o mesmo job duas vezes não manda duas mensagens', () => {
  it('em sequência: a segunda execução encontra enviado e não chama o adaptador', async () => {
    const mensagemId = await gravar();

    expect((await rodar(jobDe(mensagemId))).relatorio).toEqual({ resultado: 'enviado' });
    expect((await rodar(jobDe(mensagemId))).relatorio).toEqual({ resultado: 'enviado' });

    expect(adaptador.enviar).toHaveBeenCalledTimes(UMA);
    expect(adaptador.enviar.mock.calls[0][0].referencia).toBe(mensagemId);
    expect(linha(mensagemId).envioEstado).toBe(ESTADOS_DO_ENVIO.ENVIADO);
  });

  it('em paralelo: uma posse só, uma chamada ao adaptador', async () => {
    const mensagemId = await gravar();

    await Promise.all(Array.from({ length: EXECUCOES_PARALELAS }, () => rodar(jobDe(mensagemId))));

    expect(adaptador.enviar).toHaveBeenCalledTimes(UMA);
    expect(linha(mensagemId).externalId).toBeTruthy();
  });

  it('job repetido depois do incerto não chama o adaptador', async () => {
    adaptador.enviar.mockRejectedValueOnce(
      erroDoCanal('indisponivel', { codigoExterno: 'http_503' }),
    );

    const mensagemId = await gravar();
    const primeira = await rodar(jobDe(mensagemId));
    const repetida = jobDe(mensagemId);
    const segunda = await rodar(repetida);

    expect(primeira.erro).toBeInstanceOf(DelayedError);
    expect(segunda.erro).toBeInstanceOf(DelayedError);
    expect(repetida.moveToDelayed).toHaveBeenCalled();
    expect(adaptador.enviar).toHaveBeenCalledTimes(UMA);
    expect(linha(mensagemId).envioEstado).toBe(ESTADOS_DO_ENVIO.ENVIANDO);
  });
});

/**
 * M1 (sprint de negócio, decisão do dono em 10/12): com o tenant suspenso ou
 * cancelado nada sai, nem a mensagem que já estava na fila antes da
 * suspensão. Ela vira `falhou` com `tenant_bloqueado`, sem repetir.
 */
describe('tenant bloqueado (M1)', () => {
  it('o job pendente não chama o adaptador e a mensagem fica falhou com tenant_bloqueado', async () => {
    const mensagemId = await gravar();

    mocks.tenantLiberado.mockResolvedValue(false);

    const { relatorio, erro } = await rodar(jobDe(mensagemId));

    expect(erro).toBeUndefined();
    expect(relatorio).toEqual({ resultado: 'falhou' });
    expect(mocks.tenantLiberado).toHaveBeenCalledWith(TENANT);
    expect(adaptador.enviar).not.toHaveBeenCalled();

    expect(linha(mensagemId)).toMatchObject({
      envioEstado: ESTADOS_DO_ENVIO.FALHOU,
      erroCodigo: CODIGOS_DA_FILA.TENANT_BLOQUEADO,
    });
  });
});

describe('retentativa: só o transitório repete', () => {
  it('falha transitória: volta a pendente, o BullMQ repete e a segunda vez envia', async () => {
    adaptador.enviar.mockRejectedValueOnce(erroDoCanal('rede', { codigoExterno: 'ECONNREFUSED' }));

    const mensagemId = await gravar();
    const primeira = await rodar(jobDe(mensagemId));

    expect(primeira.erro).toBeInstanceOf(ErroTransitorioDoEnvio);
    expect(primeira.erro).not.toBeInstanceOf(UnrecoverableError);
    expect(primeira.erro.code).toBe('rede');
    expect(linha(mensagemId).envioEstado).toBe(ESTADOS_DO_ENVIO.PENDENTE);

    const segunda = await rodar(jobDe(mensagemId, { attemptsMade: UMA }));

    expect(segunda.relatorio).toEqual({ resultado: 'enviado' });
    expect(adaptador.enviar).toHaveBeenCalledTimes(DUAS);
    expect(linha(mensagemId).envioEstado).toBe(ESTADOS_DO_ENVIO.ENVIADO);
  });

  it('última tentativa do transitório: falhou com o código e tentativas_esgotadas', async () => {
    adaptador.enviar.mockRejectedValue(erroDoCanal('rede'));

    const mensagemId = await gravar();
    const { erro } = await rodar(
      jobDe(mensagemId, { attemptsMade: FILA_DE_ENVIO.TENTATIVAS - UMA }),
    );

    expect(erro).toBeInstanceOf(UnrecoverableError);

    expect(linha(mensagemId)).toMatchObject({
      envioEstado: ESTADOS_DO_ENVIO.FALHOU,
      statusEntrega: STATUS_DE_ENTREGA.FALHOU,
      erroCodigo: 'rede',
      erroExterno: CODIGOS_DA_FILA.TENTATIVAS_ESGOTADAS,
    });
  });

  it('definitivo: falhou e UnrecoverableError; repetir o job não chama o adaptador', async () => {
    adaptador.enviar.mockRejectedValueOnce(
      erroDoCanal('destinatario_invalido', { codigoExterno: 'meta:131026' }),
    );

    const mensagemId = await gravar();
    const { erro } = await rodar(jobDe(mensagemId));

    expect(erro).toBeInstanceOf(UnrecoverableError);
    expect(erro.code).toBe('destinatario_invalido');
    expect((await rodar(jobDe(mensagemId))).relatorio).toEqual({ resultado: 'falhou' });
    expect(adaptador.enviar).toHaveBeenCalledTimes(UMA);
  });

  it('erro que não é do canal relança (o BullMQ repete) e não vira falhou', async () => {
    adaptador.enviar.mockRejectedValueOnce(new Error('bug'));

    const mensagemId = await gravar();
    const { erro } = await rodar(jobDe(mensagemId));

    expect(erro).toHaveProperty('message', 'bug');
    expect(linha(mensagemId).envioEstado).toBe(ESTADOS_DO_ENVIO.ENVIANDO);
  });

  it('espera crescente até o máximo; o tentarAposMs do canal vale se for maior', () => {
    expect(esperaDoEnvio(UMA)).toBe(FILA_DE_ENVIO.ESPERA_INICIAL_MS);

    expect(esperaDoEnvio(TERCEIRA_TENTATIVA + UMA)).toBe(
      FILA_DE_ENVIO.ESPERA_INICIAL_MS * FILA_DE_ENVIO.FATOR_DA_ESPERA ** TERCEIRA_TENTATIVA,
    );

    expect(esperaDoEnvio(TENTATIVAS_FEITAS_DEMAIS)).toBe(FILA_DE_ENVIO.ESPERA_MAXIMA_MS);

    expect(
      esperaDoEnvio(UMA, 'envio', new ErroTransitorioDoEnvio('limite_taxa', ESPERA_DA_META_MS)),
    ).toBe(ESPERA_DA_META_MS);
  });
});

describe('prazo do incerto (2 min, decisão 2 do C9)', () => {
  it('fica enviando, volta no fim do prazo e marca resultado_incerto sem reenviar', async () => {
    adaptador.enviar.mockRejectedValueOnce(
      erroDoCanal('indisponivel', { codigoExterno: 'timeout' }),
    );

    const mensagemId = await gravar();
    const primeira = jobDe(mensagemId);
    const antes = Date.now();

    expect((await rodar(primeira)).erro).toBeInstanceOf(DelayedError);

    const [quando, token] = primeira.moveToDelayed.mock.calls[0];

    expect(quando).toBeGreaterThanOrEqual(antes + PRAZO_DO_INCERTO_MS);
    expect(token).toBe('token');

    banco.relogio.agora += PRAZO_DO_INCERTO_MS;

    const { erro } = await rodar(jobDe(mensagemId));

    expect(erro).toBeInstanceOf(UnrecoverableError);
    expect(erro.code).toBe(CODIGOS_DA_FILA.RESULTADO_INCERTO);

    expect(linha(mensagemId)).toMatchObject({
      envioEstado: ESTADOS_DO_ENVIO.FALHOU,
      statusEntrega: STATUS_DE_ENTREGA.FALHOU,
      erroCodigo: CODIGOS_DA_FILA.RESULTADO_INCERTO,
      externalId: null,
    });

    expect(adaptador.enviar).toHaveBeenCalledTimes(UMA);
  });

  it('o webhook resolveu pela referencia dentro do prazo: o job termina sem reenviar', async () => {
    adaptador.enviar.mockRejectedValueOnce(erroDoCanal('indisponivel'));

    const mensagemId = await gravar();

    await rodar(jobDe(mensagemId));

    Object.assign(linha(mensagemId), {
      envioEstado: ESTADOS_DO_ENVIO.ENVIADO,
      externalId: 'wamid.PELO.WEBHOOK',
    });

    banco.relogio.agora += PRAZO_DO_INCERTO_MS;

    expect((await rodar(jobDe(mensagemId))).relatorio).toEqual({ resultado: 'enviado' });
    expect(adaptador.enviar).toHaveBeenCalledTimes(UMA);
  });
});

describe('ordem na conversa (S1-A04)', () => {
  it('há anterior pendente: a seguinte é adiada sem gastar tentativa e não chama o adaptador', async () => {
    const primeira = await gravar();
    const segunda = await gravar();
    const job = jobDe(segunda);

    expect((await rodar(job)).erro).toBeInstanceOf(DelayedError);

    expect(job.moveToDelayed.mock.calls[0][0]).toBeLessThanOrEqual(
      Date.now() + FILA_DE_ENVIO.ESPERA_DA_ANTERIOR_MS,
    );

    expect(adaptador.enviar).not.toHaveBeenCalled();
    expect(linha(segunda).envioEstado).toBe(ESTADOS_DO_ENVIO.PENDENTE);
    expect(linha(primeira).envioEstado).toBe(ESTADOS_DO_ENVIO.PENDENTE);
  });

  it('duas respostas seguidas saem na ordem, mesmo com o job da segunda rodando primeiro', async () => {
    const primeira = await gravar({ tipo: 'texto', texto: 'um' });
    const segunda = await gravar({ tipo: 'texto', texto: 'dois' });

    expect((await rodar(jobDe(segunda))).erro).toBeInstanceOf(DelayedError);
    expect((await rodar(jobDe(primeira))).relatorio).toEqual({ resultado: 'enviado' });
    expect((await rodar(jobDe(segunda))).relatorio).toEqual({ resultado: 'enviado' });

    const textos = adaptador.enviar.mock.calls.map(([pedido]) => pedido.mensagem.texto);

    expect(textos).toEqual(['um', 'dois']);
  });

  it('a anterior ficou falhou: a seguinte segue', async () => {
    const primeira = await gravar();
    const segunda = await gravar();

    Object.assign(linha(primeira), { envioEstado: ESTADOS_DO_ENVIO.FALHOU });

    expect((await rodar(jobDe(segunda))).relatorio).toEqual({ resultado: 'enviado' });
  });

  it('a anterior presa em enviando segura a seguinte até o incerto virar falhou', async () => {
    const primeira = await gravar();
    const segunda = await gravar();

    Object.assign(linha(primeira), { envioEstado: ESTADOS_DO_ENVIO.ENVIANDO, iniciadoEm: 0 });

    expect((await rodar(jobDe(segunda))).erro).toBeInstanceOf(DelayedError);

    banco.relogio.agora += PRAZO_DO_INCERTO_MS;

    expect((await rodar(jobDe(primeira))).erro).toMatchObject({ code: 'resultado_incerto' });
    expect((await rodar(jobDe(segunda))).relatorio).toEqual({ resultado: 'enviado' });
  });

  it('outra conversa não espera', async () => {
    await gravar();

    const mensagemId = await gravar(undefined, OUTRA_CONVERSA);

    expect((await rodar(jobDe(mensagemId))).relatorio).toEqual({ resultado: 'enviado' });
  });
});

describe('limite por número', () => {
  it('passou do limite na janela: o job é adiado (sem gastar tentativa) e a mensagem segue pendente', async () => {
    processar = criarProcessadorDoEnvio({
      limite: criarLimiteDeTaxa(criarRedisFalso(banco.relogio), {
        mensagens: UMA,
        janelaMs: UM_SEGUNDO_MS,
      }),
    });

    const primeira = await gravar();
    const segunda = await gravar();
    const jobDaSegunda = jobDe(segunda);

    expect((await rodar(jobDe(primeira))).relatorio).toEqual({ resultado: 'enviado' });
    expect((await rodar(jobDaSegunda)).erro).toBeInstanceOf(DelayedError);

    expect(jobDaSegunda.moveToDelayed.mock.calls[0][0]).toBeLessThanOrEqual(
      Date.now() + UM_SEGUNDO_MS,
    );

    expect(linha(segunda).envioEstado).toBe(ESTADOS_DO_ENVIO.PENDENTE);

    banco.relogio.agora += UM_SEGUNDO_MS;

    expect((await rodar(jobDe(segunda))).relatorio).toEqual({ resultado: 'enviado' });
    expect(adaptador.enviar).toHaveBeenCalledTimes(DUAS);
  });

  it('o limite é de cada número: outro canal não espera', async () => {
    const restrito = criarLimiteDeTaxa(criarRedisFalso(banco.relogio), { mensagens: UMA });

    expect(await restrito.reservar(CANAL)).toBe(0);
    expect(await restrito.reservar(CANAL)).toBeGreaterThan(0);
    expect(await restrito.reservar(OUTRO_CANAL)).toBe(0);
  });

  it('a Meta pediu espera (limite_taxa com Retry-After): o número inteiro pausa', async () => {
    adaptador.enviar.mockRejectedValueOnce(
      new ErroDoCanal({ codigo: 'limite_taxa', tentarAposMs: ESPERA_DA_META_MS }),
    );

    // Conversas diferentes: a pausa é do número, a ordem é da conversa.
    const primeira = await gravar();
    const segunda = await gravar(undefined, OUTRA_CONVERSA);
    const { erro } = await rodar(jobDe(primeira));

    expect(erro).toBeInstanceOf(ErroTransitorioDoEnvio);
    expect(esperaDoEnvio(UMA, FILA_DE_ENVIO.TIPO_DA_ESPERA, erro)).toBe(ESPERA_DA_META_MS);

    const jobDaSegunda = jobDe(segunda);

    expect((await rodar(jobDaSegunda)).erro).toBeInstanceOf(DelayedError);
    expect(adaptador.enviar).toHaveBeenCalledTimes(UMA);

    banco.relogio.agora += ESPERA_DA_META_MS;

    expect((await rodar(jobDe(segunda))).relatorio).toEqual({ resultado: 'enviado' });
  });
});

describe('log', () => {
  it('leva tenant, mensagem e código; nunca o destinatário nem o texto', async () => {
    adaptador.enviar.mockRejectedValue(erroDoCanal('rede'));

    const mensagemId = await gravar({ tipo: 'texto', texto: TEXTO_SECRETO });

    await rodar(jobDe(mensagemId, { attemptsMade: FILA_DE_ENVIO.TENTATIVAS - UMA }));

    expect(logs()).toContain(mensagemId);
    expect(logs()).toContain(CODIGOS_DA_FILA.TENTATIVAS_ESGOTADAS);
    expect(logs()).not.toContain(PARA);
    expect(logs()).not.toContain(TEXTO_SECRETO);
  });
});

describe('avisos da conversa (C12) quando o estado do envio muda', () => {
  const pedido = {
    tenantId: TENANT,
    conversaId: CONVERSA,
    mensagem: { tipo: 'texto', texto: 'Oi' },
    tipoEnvio: TIPOS_DE_ENVIO.MANUAL,
    usuarioId: OPERADOR,
    leitor: { usuarioId: OPERADOR, papel: ROLES.OPERADOR },
  };

  /** Os avisos da chamada, só tipo e ids, para comparar. */
  const AS_TRES_PRIMEIRAS = 3;
  const avisos = () =>
    mocks.avisarConversa.mock.calls.map((chamada) => chamada.slice(0, AS_TRES_PRIMEIRAS + 1));

  it('gravar avisa `mensagem` com a conversa e a mensagem, antes de enfileirar', async () => {
    const { mensagemId } = await enviarMensagem(pedido);

    expect(avisos()).toEqual([[TENANT, CONVERSA, 'mensagem', { mensagemId }]]);

    expect(mocks.avisarConversa.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.enfileirarEnvio.mock.invocationCallOrder[0],
    );
  });

  it('fila fora do ar: falhou avisa `status` com a conversa e a mensagem', async () => {
    mocks.enfileirarEnvio.mockRejectedValue(new Error('Tempo esgotado ao enfileirar'));

    const { mensagemId } = await enviarMensagem(pedido);

    expect(avisos()).toEqual([
      [TENANT, CONVERSA, 'mensagem', { mensagemId }],
      [TENANT, CONVERSA, 'status', { mensagemId }],
    ]);
  });

  it('última tentativa do transitório avisa `status` (falhou)', async () => {
    adaptador.enviar.mockRejectedValue(erroDoCanal('rede'));

    const mensagemId = await gravar();

    await rodar(jobDe(mensagemId, { attemptsMade: FILA_DE_ENVIO.TENTATIVAS - UMA }));

    expect(avisos()).toContainEqual([TENANT, CONVERSA, 'status', { mensagemId }]);
  });

  it('transitório que ainda vai repetir não avisa `status`', async () => {
    adaptador.enviar.mockRejectedValue(erroDoCanal('rede'));

    const mensagemId = await gravar();

    await rodar(jobDe(mensagemId));

    expect(avisos().map(([, , tipo]) => tipo)).toEqual(['mensagem']);
  });

  it('incerto que vence o prazo avisa `status` (falhou com resultado_incerto)', async () => {
    adaptador.enviar.mockRejectedValueOnce(
      erroDoCanal('indisponivel', { codigoExterno: 'timeout' }),
    );

    const mensagemId = await gravar();

    await rodar(jobDe(mensagemId));

    banco.relogio.agora += PRAZO_DO_INCERTO_MS;
    await rodar(jobDe(mensagemId));

    expect(avisos()).toContainEqual([TENANT, CONVERSA, 'status', { mensagemId }]);
  });

  it('uma falha do aviso não muda o resultado do job', async () => {
    adaptador.enviar.mockRejectedValue(erroDoCanal('rede'));
    mocks.avisarConversa.mockRejectedValue(new Error('redis fora'));

    const mensagemId = await gravar();
    const { erro } = await rodar(
      jobDe(mensagemId, { attemptsMade: FILA_DE_ENVIO.TENTATIVAS - UMA }),
    );

    expect(erro).toBeInstanceOf(UnrecoverableError);
    expect(linha(mensagemId).envioEstado).toBe(ESTADOS_DO_ENVIO.FALHOU);
  });
});
