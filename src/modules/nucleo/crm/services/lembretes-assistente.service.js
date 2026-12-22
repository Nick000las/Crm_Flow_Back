/**
 * @file SERVICE: o lembrete de tarefa visto pelo assistente de configuração (M8.2): o que ele
 * sabe da empresa, o que precisa ter sido dito pelo cliente e a prévia. Confere com as mesmas
 * validações da rota da tela, que é quem grava depois da confirmação.
 */
import { numeroDaOpcao, opcoesDitas } from '#core/assistente/citacao.js';
import { ACAO } from '#core/assistente/constants.js';
import { normalizar } from '#core/assistente/conversa.js';
import { erroDeValidacao, erroNaoEncontrado } from '#core/errors/app-error.js';

import {
  CANAIS_LEMBRETE,
  LEITURA_DE_CITACAO,
  LEMBRETES,
  MODULO_CRM,
  TIPOS_LISTA,
  VALORES_DO_TEMPLATE_LEMBRETE,
} from '../constants.js';
import {
  criarRegraLembreteBodySchema,
  editarRegraLembreteBodySchema,
} from '../schemas/lembretes.schema.js';
import { obterSchemaCampos } from './field-schema.service.js';
import {
  conferirAlteracaoDeLembrete,
  conferirLembreteNovo,
  erroDeLimiteDeLembretes,
  obterConfiguracoesDeLembretes,
} from './lembretes.service.js';
import {
  antecedenciasDitas,
  ativoDito,
  canalDito,
  minutosDitos,
  tiposDitos,
} from './lembretes-citacao.service.js';
import { renderizarTextoLembrete } from './lembretes-texto.service.js';

const CAMINHO_DAS_REGRAS = '/crm/configuracoes/lembretes/regras';

/** Contato fictício da prévia. */
const VALORES_DO_EXEMPLO = Object.freeze({
  nome: 'Maria',
  data: '15/03/2027',
  hora: '14:30',
  empresaTenant: 'Sua empresa',
});
const VALOR_DO_CADASTRO = '[dado do cadastro]';

/**
 * @typedef {Awaited<ReturnType<typeof lerContexto>>} Contexto
 * @typedef {{ acao: string, id?: string, dados: Record<string, any> }} Proposta
 */

/** @param {string} tenantId */
async function lerContexto(tenantId) {
  const [configuracoes, { listas }] = await Promise.all([
    obterConfiguracoesDeLembretes(tenantId),
    obterSchemaCampos(tenantId),
  ]);

  return {
    ...configuracoes,
    tipos: (listas[TIPOS_LISTA.TIPO_ATIVIDADE] ?? []).map(({ key, label, ativo }) => ({
      key,
      label,
      ativo,
    })),
  };
}

/** @param {{ label: string }[]} opcoes */
const rotulos = (opcoes) => opcoes.map(({ label }) => label).join(', ');

/** "E-mail ao contato 1 dia antes de cada tarefa do tipo Reunião". */
function descrever(regra, { tipos, opcoes }) {
  const canal = opcoes.canais.find(({ key }) => key === regra.canal)?.label ?? regra.canal;
  const antecedencia = opcoes.antecedencias.find(
    ({ minutos }) => minutos === regra.antecedenciaMinutos,
  )?.label;
  const tipo = tipos.find(({ key }) => key === regra.tipoAtividade)?.label ?? regra.tipoAtividade;

  return `${canal} ao contato ${antecedencia} antes de cada tarefa do tipo ${tipo}${regra.ativo ? '' : ' (desligado)'}`;
}

/** Só o que o modelo usa para achar e alterar o lembrete. @param {Contexto['regras'][number]} regra */
const paraOModelo = ({
  id,
  tipoAtividade,
  canal,
  antecedenciaMinutos,
  assunto,
  texto,
  ativo,
  templateId,
  variaveis,
}) => ({
  id,
  tipoAtividade,
  canal,
  antecedenciaMinutos,
  ativo,
  ...(canal === CANAIS_LEMBRETE.EMAIL ? { assunto, texto } : { templateId, variaveis }),
});

/** @param {Contexto} contexto */
function instrucoes(contexto) {
  const { tipos, regras, opcoes, emailResposta } = contexto;

  return `Aqui você configura LEMBRETES DE TAREFA: uma mensagem automática ao CONTATO da tarefa (o cliente da empresa), algum tempo antes da data dela.
Você cria lembretes e altera os que existem. Apagar é feito pela lista da tela.
O lembrete nunca vai para o usuário nem para a equipe: pedidos como "me avise" ou "avise o vendedor" são "nao_suportada".

Campos de "dados" ao criar:
- tipoAtividade: a key de um destes tipos: ${JSON.stringify(tipos.filter(({ ativo }) => ativo))}
- canal: "email" ou "whatsapp"
- antecedenciaMinutos: só um destes valores: ${JSON.stringify(opcoes.antecedencias)}
- só para email: assunto (até ${LEMBRETES.ASSUNTO_MAX} caracteres, uma linha) e texto. Aceitam as variáveis ${opcoes.variaveis.join(', ')}. Se o cliente não disser o que escrever, sugira um texto curto e educado.
- só para whatsapp: templateId (o id de um destes templates aprovados) e variaveis (posição → um de ${opcoes.valoresDeVariavel.join(', ')}; posições em "posicoesComCampo" podem ficar de fora): ${JSON.stringify(opcoes.templates)}
Campos de "dados" ao alterar: tipoAtividade, antecedenciaMinutos, assunto, texto, templateId, variaveis e ativo (true ou false para ligar e desligar). O canal de um lembrete não muda: ofereça criar outro.

Em "citacoes", cite: tipoAtividade, canal, antecedenciaMinutos, templateId e ativo, quando estiverem em "dados". Ao alterar, cite sempre id (o trecho que diz qual lembrete é) e também assunto e texto, que só mudam se o cliente pedir.
Um lembrete novo nasce ligado: só mande ativo se o cliente falar disso.

Lembretes que a empresa já tem: ${JSON.stringify(regras.map(paraOModelo))}
E-mail para respostas: ${emailResposta ? 'configurado' : 'não configurado'}`;
}

/** @param {Contexto['regras'][number]} regra @param {number} indice @param {Contexto} contexto */
const opcaoDeLembrete = (regra, indice, contexto) =>
  `${indice + 1}) ${descrever(regra, contexto)}${regra.assunto ? `, assunto "${regra.assunto}"` : ''}`;

/**
 * Os lembretes de que a mensagem pode estar falando. O que ela cita tem de bater: um tipo, canal
 * ou tempo que nenhum lembrete tem não leva a nenhum. O valor novo ("... para 2 horas") não conta
 * como descrição do lembrete.
 *
 * @param {string} fala
 * @param {Contexto['regras']} regras
 * @param {Record<string, any>} dados  o que muda
 * @param {Contexto} contexto
 */
function lembretesDitos(fala, regras, dados, { tipos }) {
  const canal = canalDito(fala);
  const minutos = minutosDitos(fala).filter((valor) => valor !== dados.antecedenciaMinutos);
  const chaves = tiposDitos(fala, fala, tipos)
    .map(({ key }) => key)
    .filter((key) => key !== dados.tipoAtividade);
  const candidatos = regras.filter(
    (regra) =>
      (chaves.length === 0 || chaves.includes(regra.tipoAtividade)) &&
      (canal === null || canal === dados.canal || canal === regra.canal) &&
      (minutos.length === 0 || minutos.includes(regra.antecedenciaMinutos)),
  );
  const peloAssunto = fala.includes('assunto')
    ? candidatos.filter(({ assunto }) => assunto && fala.includes(normalizar(assunto)))
    : [];

  return peloAssunto.length > 0 ? peloAssunto : candidatos;
}

/**
 * O lembrete a alterar é o único de que o cliente pode estar falando? A resposta a "qual?" pode
 * ser o número da lista; as outras mensagens só desempatam ("o de reunião", depois "o de e-mail").
 *
 * @param {string | undefined} id
 * @param {{ fala: string, falas: string[] }} citacao
 * @param {Record<string, any>} dados
 * @param {Contexto} contexto
 */
function levaAEsteLembrete(id, { fala, falas }, dados, contexto) {
  const { regras } = contexto;
  const numero = numeroDaOpcao(fala);

  if (numero !== null) {
    return regras[numero - 1]?.id === id;
  }

  const candidatos = falas
    .filter((outra) => outra !== fala)
    .reduce(
      (restantes, outra) => {
        const comuns = lembretesDitos(outra, restantes, dados, contexto);

        return comuns.length > 0 ? comuns : restantes;
      },
      lembretesDitos(fala, regras, dados, contexto),
    );

  return candidatos.length === 1 && candidatos[0].id === id;
}

/**
 * O que tem de ter sido dito pelo cliente. Ao criar, assunto e texto não entram: o assistente os
 * sugere. Ao alterar entram, para não reescrever a mensagem sem pedido.
 *
 * @param {Proposta} proposta
 * @param {Contexto} contexto
 */
function decisivos({ acao, id, dados }, contexto) {
  const { tipos, regras, opcoes } = contexto;
  const criando = acao === ACAO.CRIAR;
  const ativos = tipos.filter(({ ativo }) => ativo);
  const mudou = (/** @type {string} */ campo) => dados[campo] !== undefined;
  /** O trecho cita uma opção só, e é a escolhida. */
  const soEsta = (/** @type {{ [chave: string]: any }[]} */ ditas, chave, valor) =>
    ditas.length === 1 && ditas[0][chave] === valor;

  return [
    {
      campo: 'id',
      vale: !criando,
      pergunta:
        regras.length === 0
          ? 'Você ainda não tem lembretes para alterar. Quer criar um? Diga o tipo de tarefa, o canal e quanto tempo antes.'
          : `Qual destes lembretes você quer alterar? ${regras.map((regra, i) => opcaoDeLembrete(regra, i, contexto)).join('; ')}.`,
      confirma: (citacao) => levaAEsteLembrete(id, citacao, dados, contexto),
    },
    {
      campo: 'tipoAtividade',
      vale: criando || mudou('tipoAtividade'),
      pergunta: `Para qual tipo de tarefa é o lembrete? Opções: ${rotulos(ativos)}.`,
      confirma: ({ trecho, fala }) =>
        soEsta(
          tiposDitos(trecho, fala, tipos, { resposta: true }),
          'key',
          dados.tipoAtividade,
        ),
    },
    {
      campo: 'canal',
      vale: criando,
      pergunta: 'Por onde o contato recebe: e-mail ou WhatsApp?',
      confirma: ({ trecho, fala }) =>
        canalDito(trecho) === dados.canal && canalDito(fala) === dados.canal,
    },
    {
      campo: 'antecedenciaMinutos',
      vale: criando || mudou('antecedenciaMinutos'),
      pergunta: `Quanto tempo antes da tarefa? Opções: ${rotulos(opcoes.antecedencias)}.`,
      confirma: ({ trecho, fala }) =>
        minutosDitos(trecho).includes(dados.antecedenciaMinutos) &&
        antecedenciasDitas(fala).includes(dados.antecedenciaMinutos),
    },
    {
      campo: 'templateId',
      vale:
        opcoes.templates.length > 0 &&
        (mudou('templateId') || (criando && dados.canal === CANAIS_LEMBRETE.WHATSAPP)),
      pergunta: `Qual template do WhatsApp usar? Opções: ${opcoes.templates.map(({ nome }) => nome).join(', ')}.`,
      confirma: ({ trecho }) =>
        soEsta(
          opcoesDitas(trecho, opcoes.templates, ({ nome }) => nome),
          'id',
          dados.templateId,
        ),
    },
    {
      campo: 'ativo',
      // Lembrete novo nasce ligado, como no formulário.
      vale: mudou('ativo') && !(criando && dados.ativo === true),
      pergunta: 'Você quer este lembrete ligado ou desligado?',
      confirma: ({ trecho, fala }) =>
        ativoDito(trecho) === dados.ativo && ativoDito(fala) === dados.ativo,
    },
    ...['assunto', 'texto'].map((campo) => ({
      campo,
      vale: !criando && mudou(campo),
      pergunta: `Quer mudar também o ${campo} da mensagem? Se sim, diga o que ele deve passar a dizer.`,
      confirma: () => true,
    })),
  ].filter(({ vale }) => vale);
}

/** A mensagem como o contato a receberia. */
function exemplo(regra, { opcoes }) {
  if (regra.canal === CANAIS_LEMBRETE.EMAIL) {
    return {
      assunto: renderizarTextoLembrete(regra.assunto, VALORES_DO_EXEMPLO),
      texto: renderizarTextoLembrete(regra.texto, VALORES_DO_EXEMPLO),
    };
  }

  const { nome, data, hora, empresaTenant } = VALORES_DO_EXEMPLO;
  const valores = {
    [VALORES_DO_TEMPLATE_LEMBRETE.NOME]: nome,
    [VALORES_DO_TEMPLATE_LEMBRETE.DATA]: data,
    [VALORES_DO_TEMPLATE_LEMBRETE.HORA]: hora,
    [VALORES_DO_TEMPLATE_LEMBRETE.EMPRESA_TENANT]: empresaTenant,
  };
  const corpo = opcoes.templates.find(({ id }) => id === regra.templateId)?.corpo ?? '';

  return {
    texto: corpo.replace(
      /\{\{\s*(\d+)\s*\}\}/gu,
      (_, posicao) => valores[regra.variaveis?.[Number(posicao)]] ?? VALOR_DO_CADASTRO,
    ),
  };
}

/** O que o assistente escreveu por conta própria, para a tela marcar como sugestão. */
function sugeridosEm(dados, textoDoCliente) {
  const dito = normalizar(textoDoCliente);

  return ['assunto', 'texto', 'variaveis'].filter((campo) => {
    const valor = dados[campo];

    if (typeof valor !== 'string') {
      return Object.keys(valor ?? {}).length > 0;
    }

    const procurado = normalizar(valor);

    return (
      procurado.split(' ').length < LEITURA_DE_CITACAO.PALAVRAS_DO_TEXTO_DITADO ||
      !dito.includes(procurado)
    );
  });
}

/** @param {string} tipoAtividade @param {Contexto} contexto @param {string} [exceto] */
function exigirVaga(tipoAtividade, { regras }, exceto) {
  const ocupadas = regras.filter(
    (regra) => regra.tipoAtividade === tipoAtividade && regra.id !== exceto,
  );

  if (ocupadas.length >= LEMBRETES.MAX_REGRAS_POR_TIPO) {
    throw erroDeLimiteDeLembretes();
  }
}

/**
 * @param {string} tenantId
 * @param {Record<string, any>} entrada
 * @param {Contexto} contexto
 */
async function conferirCriacao(tenantId, entrada, contexto) {
  if (entrada.canal === CANAIS_LEMBRETE.WHATSAPP && contexto.opcoes.templates.length === 0) {
    throw erroDeValidacao(
      'templateId',
      'Não há template do WhatsApp aprovado para lembretes. Cadastre um ou use o e-mail.',
    );
  }

  const dados = criarRegraLembreteBodySchema.parse(entrada);

  await conferirLembreteNovo(tenantId, dados);
  exigirVaga(dados.tipoAtividade, contexto);

  return {
    dados,
    previa: { texto: descrever(dados, contexto), exemplo: exemplo(dados, contexto), antes: null },
    salvar: { metodo: 'POST', caminho: CAMINHO_DAS_REGRAS },
  };
}

/**
 * A rota troca o mapa de variáveis inteiro. A posição que o modelo não citou fica como estava, e
 * o mapa vai junto na troca de template, para a prévia e a marca de sugestão o mostrarem.
 *
 * @param {Record<string, any>} entrada
 * @param {Contexto['regras'][number]} atual
 * @param {Contexto['opcoes']['templates']} templates
 */
function comVariaveisCompletas(entrada, atual, templates) {
  if (entrada.templateId === undefined && entrada.variaveis === undefined) {
    return entrada;
  }

  const template = templates.find(({ id }) => id === (entrada.templateId ?? atual.templateId));
  const herdadas = Object.entries(atual.variaveis).filter(([posicao]) =>
    template?.posicoes.includes(Number(posicao)),
  );

  return { ...entrada, variaveis: { ...Object.fromEntries(herdadas), ...entrada.variaveis } };
}

/**
 * @param {string} tenantId
 * @param {string} id
 * @param {Record<string, any>} entrada
 * @param {Contexto} contexto
 */
async function conferirAlteracao(tenantId, id, entrada, contexto) {
  const atual = contexto.regras.find((regra) => regra.id === id);

  if (!atual) {
    throw erroNaoEncontrado('Regra de lembrete não encontrada');
  }

  if (entrada.canal !== undefined && entrada.canal !== atual.canal) {
    throw erroDeValidacao(
      'canal',
      'O canal de um lembrete não muda depois de criado. Posso criar outro lembrete no canal novo; o atual você desliga ou apaga na lista.',
    );
  }

  const dados = editarRegraLembreteBodySchema.parse(
    comVariaveisCompletas(entrada, atual, contexto.opcoes.templates),
  );

  await conferirAlteracaoDeLembrete(tenantId, id, dados);

  const depois = { ...atual, ...dados };

  exigirVaga(depois.tipoAtividade, contexto, id);

  return {
    dados,
    previa: {
      texto: descrever(depois, contexto),
      exemplo: exemplo(depois, contexto),
      antes: { texto: descrever(atual, contexto), exemplo: exemplo(atual, contexto) },
    },
    salvar: { metodo: 'PUT', caminho: `${CAMINHO_DAS_REGRAS}/${id}` },
  };
}

/** @type {import('#core/types/module.js').AlvoDoAssistente} */
export const alvoDosLembretes = Object.freeze({
  alvo: `${MODULO_CRM}.lembretes`,
  titulo: 'Lembretes de tarefas',
  contexto: lerContexto,
  instrucoes,
  decisivos,
  async conferir(tenantId, { acao, id, dados: preenchidos }, contexto, textoDoCliente) {
    // `textoOriginal` é o do cliente, que a tela manda; nunca o do modelo.
    const dados = { ...preenchidos };

    delete dados.textoOriginal;

    const conferida =
      acao === ACAO.CRIAR
        ? await conferirCriacao(tenantId, dados, contexto)
        : await conferirAlteracao(tenantId, id, dados, contexto);

    return { ...conferida, sugeridos: sugeridosEm(conferida.dados, textoDoCliente) };
  },
});
