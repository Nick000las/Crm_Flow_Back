import { describe, expect, it } from 'vitest';

import { montarArquivoDoTitular } from './montagem.js';

const GERADO_EM = new Date('2026-12-16T12:00:00.000Z');
const TAMANHO_DO_AUDIO = 2048;
const DUAS_MENSAGENS = 2;
const PESSOA = { id: '00000000-0000-4000-8000-000000000001', anonimizada: false };

describe('montagem do arquivo da exportação (S2-G11)', () => {
  it('monta o cabeçalho, o titular, os contatos e as conversas com as mensagens da conversa', () => {
    const { arquivo, contagens } = montarArquivoDoTitular({
      pessoa: PESSOA,
      geradoEm: GERADO_EM,
      contatos: [
        {
          id: 'c1',
          canal: 'whatsapp',
          identificador_externo: '5511999999999',
          nome_perfil: 'Ana',
          chave_telefone: '5511999999999',
          bloqueado: false,
        },
      ],
      conversas: [
        {
          id: 'v1',
          canal: 'whatsapp',
          status: 'aberta',
          created_at: new Date('2026-12-01T10:00:00.000Z'),
          ultima_mensagem_em: null,
        },
      ],
      mensagens: [
        {
          id: 'm1',
          conversa_id: 'v1',
          direcao: 'entrada',
          tipo: 'texto',
          conteudo: 'Oi',
          transcricao: null,
          created_at: new Date('2026-12-01T10:01:00.000Z'),
          arquivo_mime: null,
          arquivo_tamanho_bytes: null,
        },
        {
          id: 'm2',
          conversa_id: 'v1',
          direcao: 'saida',
          tipo: 'audio',
          conteudo: null,
          transcricao: 'Pode ser amanhã',
          created_at: new Date('2026-12-01T10:02:00.000Z'),
          arquivo_mime: 'audio/ogg',
          arquivo_tamanho_bytes: String(TAMANHO_DO_AUDIO),
        },
      ],
    });

    expect(arquivo.formato).toBe('crm-flow.exportacao-do-titular');
    expect(arquivo.versao).toBe(1);
    expect(arquivo.geradoEm).toBe('2026-12-16T12:00:00.000Z');
    expect(arquivo.titular).toEqual({ pessoaId: PESSOA.id, anonimizado: false });

    expect(arquivo.contatos).toEqual([
      {
        canal: 'whatsapp',
        identificadorExterno: '5511999999999',
        nomePerfil: 'Ana',
        telefone: '5511999999999',
        bloqueado: false,
      },
    ]);

    expect(arquivo.conversas).toHaveLength(1);

    expect(arquivo.conversas[0].mensagens).toEqual([
      {
        id: 'm1',
        direcao: 'recebida',
        tipo: 'texto',
        criadaEm: '2026-12-01T10:01:00.000Z',
        conteudo: 'Oi',
        transcricao: null,
        midia: null,
      },
      {
        id: 'm2',
        direcao: 'enviada',
        tipo: 'audio',
        criadaEm: '2026-12-01T10:02:00.000Z',
        conteudo: null,
        transcricao: 'Pode ser amanhã',
        midia: { mime: 'audio/ogg', tamanhoBytes: TAMANHO_DO_AUDIO },
      },
    ]);

    expect(contagens).toEqual({ conversas: 1, contatos: 1, mensagens: DUAS_MENSAGENS, midias: 1 });
  });

  it('titular sem conversa sai com listas vazias, não com erro', () => {
    const { arquivo, contagens } = montarArquivoDoTitular({
      pessoa: PESSOA,
      geradoEm: GERADO_EM,
      contatos: [],
      conversas: [],
      mensagens: [],
    });

    expect(arquivo.conversas).toEqual([]);
    expect(arquivo.contatos).toEqual([]);
    expect(contagens).toEqual({ conversas: 0, contatos: 0, mensagens: 0, midias: 0 });
  });

  it('titular anonimizado: marca o titular e mantém o que sobrou (campos nulos)', () => {
    const { arquivo } = montarArquivoDoTitular({
      pessoa: { id: PESSOA.id, anonimizada: true },
      geradoEm: GERADO_EM,
      contatos: [
        {
          id: 'c1',
          canal: 'whatsapp',
          identificador_externo: 'anonimizado:c1',
          nome_perfil: null,
          chave_telefone: null,
          bloqueado: false,
        },
      ],
      conversas: [
        {
          id: 'v1',
          canal: 'whatsapp',
          status: 'resolvida',
          created_at: new Date('2026-12-01T10:00:00.000Z'),
          ultima_mensagem_em: new Date('2026-12-01T10:05:00.000Z'),
        },
      ],
      mensagens: [
        {
          id: 'm1',
          conversa_id: 'v1',
          direcao: 'entrada',
          tipo: 'texto',
          conteudo: null,
          transcricao: null,
          created_at: new Date('2026-12-01T10:01:00.000Z'),
          arquivo_mime: null,
          arquivo_tamanho_bytes: null,
        },
      ],
    });

    expect(arquivo.titular.anonimizado).toBe(true);
    expect(arquivo.contatos[0]).toMatchObject({ nomePerfil: null, telefone: null });
    expect(arquivo.conversas[0].mensagens[0].conteudo).toBeNull();
  });

  it('não leva para o arquivo campos fora do escopo, mesmo que a consulta os traga', () => {
    const { arquivo } = montarArquivoDoTitular({
      pessoa: PESSOA,
      geradoEm: GERADO_EM,
      contatos: [
        {
          id: 'c1',
          canal: 'whatsapp',
          identificador_externo: '5511',
          nome_perfil: null,
          chave_telefone: null,
          bloqueado: false,
          canal_token: 'segredo-do-canal',
          usuario_atribuido_id: 'equipe-1',
        },
      ],
      conversas: [
        {
          id: 'v1',
          canal: 'whatsapp',
          status: 'aberta',
          created_at: new Date('2026-12-01T10:00:00.000Z'),
          ultima_mensagem_em: null,
          usuario_atribuido_id: 'equipe-1',
        },
      ],
      mensagens: [],
    });

    const texto = JSON.stringify(arquivo);

    expect(texto).not.toContain('segredo-do-canal');
    expect(texto).not.toContain('equipe-1');
    expect(arquivo.escopo.deixaDeFora).toContain('notas_da_equipe');
  });
});
