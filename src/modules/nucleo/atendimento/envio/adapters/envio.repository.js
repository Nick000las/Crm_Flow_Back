/**
 * @file ADAPTER: persistência do envio de mensagens (S1-A02): conversa e arquivo de quem envia,
 * gravação prévia da mensagem de saída, posse atômica do envio e o resultado dele; e o que a fila
 * de envio (S1-A03) lê e grava (prazo do incerto, falha sem posse).
 */
import { getTenantClient } from '#core/db/tenantClient.js';
import { DIRECOES_DA_MENSAGEM, STATUS_DE_ENTREGA } from '#modules/nucleo/atendimento/constants.js';
import { publicarEventos } from '#modules/nucleo/atendimento/eventos/adapters/eventos.repository.js';
import { eventoMensagemEnviada } from '#modules/nucleo/atendimento/eventos/payloads.js';

import { ESTADOS_DO_ENVIO } from '../constants.js';

/**
 * Tudo pela RLS do tenant (`getTenantClient`), com `tenant_id` explícito.
 * As transições do envio são `UPDATE`s condicionais: só mudam a linha que
 * está no estado esperado e dizem se mudaram, para dois processos nunca
 * enviarem a mesma mensagem (regra de idempotência do C9).
 *
 * @typedef {object} ConversaParaEnvio
 * @property {string} id
 * @property {string} canalId
 * @property {string} canalTipo  `canais.tipo`: escolhe o adaptador
 * @property {string} status
 * @property {string} modoIa  `conversas.modo_ia`: shadow | autopilot | desativado
 * @property {string | null} responsavelId  `conversas.usuario_atribuido_id`
 * @property {Date | null} janelaExpiraEm  `conversas.janela_24h_expira_em` (última recebida + 24 h)
 * @property {string | null} pessoaId  `conversas.lead_id`: a pessoa do CRM (S1-B05, opt-out de marketing)
 * @property {boolean} contatoBloqueado  `contatos_canal.bloqueado_em` (S2-G08): bot e automação não enviam
 *
 * @typedef {object} ArquivoDeSaida
 * @property {string} modulo
 * @property {string} estado
 * @property {string} mime
 * @property {number} tamanho
 *
 * @typedef {object} NovaMensagemDeSaida
 * @property {string} conversaId
 * @property {string} canalId
 * @property {string | null} usuarioId
 * @property {string} tipo  `mensagens.tipo`
 * @property {string} tipoEnvio  `mensagens.tipo_envio`
 * @property {string | null} conteudo
 * @property {object} conteudoSaida  a mensagem do C9, só os campos do contrato
 * @property {string | null} arquivoId
 *
 * @typedef {object} EnvioEmPosse
 * @property {string} mensagemId
 * @property {string} conversaId
 * @property {string} canalId
 * @property {string} canalTipo
 * @property {string} para  `contatos_canal.identificador_externo`
 * @property {string} modoIa  `conversas.modo_ia` (S1-A06: regra do modo sombra)
 * @property {string | null} tipoEnvio  `mensagens.tipo_envio`
 * @property {any} mensagem  `conteudo_saida` (nulo se a anonimização apagou)
 *
 * @typedef {object} EstadoDoEnvio
 * @property {string | null} envioEstado
 * @property {string} conversaId
 * @property {string} statusEntrega
 * @property {string | null} externalId
 * @property {string | null} erroCodigo
 */

/**
 * A conversa e o canal dela, no tenant. Outro tenant ou inexistente: `null`.
 *
 * @param {string} tenantId
 * @param {string} conversaId
 * @returns {Promise<ConversaParaEnvio | null>}
 */
export function buscarConversaParaEnvio(tenantId, conversaId) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = /** @type {ConversaParaEnvio[]} */ (
      await tx.$queryRaw`
        SELECT
          v.id::text,
          v.canal_id::text AS "canalId",
          k.tipo AS "canalTipo",
          v.status,
          v.modo_ia AS "modoIa",
          v.usuario_atribuido_id::text AS "responsavelId",
          v.janela_24h_expira_em AS "janelaExpiraEm",
          v.lead_id::text AS "pessoaId",
          EXISTS (
            SELECT
              1
            FROM
              modulo_atendimento.contatos_canal ct
            WHERE
              ct.tenant_id = v.tenant_id
              AND ct.id = v.contato_id
              AND ct.bloqueado_em IS NOT NULL
          ) AS "contatoBloqueado"
        FROM
          modulo_atendimento.conversas v
          JOIN modulo_atendimento.canais k ON k.tenant_id = v.tenant_id
          AND k.id = v.canal_id
        WHERE
          v.tenant_id = ${tenantId}::uuid
          AND v.id = ${conversaId}::uuid
      `
    );

    return linhas[0] ?? null;
  });
}

/**
 * O `external_id` da última mensagem RECEBIDA da conversa (a que o "lida" e o
 * "digitando" da Meta precisam). `null` se o cliente nunca mandou nada.
 *
 * @param {string} tenantId
 * @param {string} conversaId
 * @returns {Promise<string | null>}
 */
export function buscarUltimaRecebida(tenantId, conversaId) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = /** @type {{ externalId: string }[]} */ (
      await tx.$queryRaw`
        SELECT
          external_id AS "externalId"
        FROM
          modulo_atendimento.mensagens
        WHERE
          tenant_id = ${tenantId}::uuid
          AND conversa_id = ${conversaId}::uuid
          AND direcao = ${DIRECOES_DA_MENSAGEM.ENTRADA}
          AND external_id IS NOT NULL
        ORDER BY
          created_at DESC
        LIMIT
          1
      `
    );

    return linhas[0]?.externalId ?? null;
  });
}

/**
 * O arquivo do C5 (`public.arquivos`) que a mensagem quer enviar, lido pela
 * RLS do tenant: arquivo de outro tenant não aparece.
 *
 * @param {string} tenantId
 * @param {string} arquivoId
 * @returns {Promise<ArquivoDeSaida | null>}
 */
export function buscarArquivoDeSaida(tenantId, arquivoId) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = /** @type {ArquivoDeSaida[]} */ (
      await tx.$queryRaw`
        SELECT
          modulo,
          estado,
          mime,
          tamanho_bytes::float8 AS tamanho
        FROM
          public.arquivos
        WHERE
          tenant_id = ${tenantId}::uuid
          AND id = ${arquivoId}::uuid
      `
    );

    return linhas[0] ?? null;
  });
}

/**
 * Grava a mensagem de saída `pendente`, sem `external_id`, e avança a última
 * mensagem da conversa, numa transação, com o `mensagem.enviada` do C1
 * (S2-E01). O id devolvido é a `referencia` do envio (C9).
 *
 * @param {string} tenantId
 * @param {NovaMensagemDeSaida} dados
 * @returns {Promise<{ id: string, criadaEm: Date }>}
 */
export function inserirMensagemDeSaida(tenantId, dados) {
  const { conversaId, canalId, usuarioId, tipo, tipoEnvio, conteudo, conteudoSaida, arquivoId } =
    dados;

  return getTenantClient(tenantId, async (tx) => {
    const [mensagem] = /** @type {{ id: string, criadaEm: Date }[]} */ (
      await tx.$queryRaw`
        INSERT INTO
          modulo_atendimento.mensagens (
            tenant_id,
            conversa_id,
            canal_id,
            usuario_id,
            direcao,
            tipo,
            tipo_envio,
            conteudo,
            conteudo_saida,
            arquivo_id,
            envio_estado
          )
        VALUES
          (
            ${tenantId}::uuid,
            ${conversaId}::uuid,
            ${canalId}::uuid,
            ${usuarioId}::uuid,
            ${DIRECOES_DA_MENSAGEM.SAIDA},
            ${tipo},
            ${tipoEnvio},
            ${conteudo},
            ${JSON.stringify(conteudoSaida)}::jsonb,
            ${arquivoId}::uuid,
            ${ESTADOS_DO_ENVIO.PENDENTE}
          )
        RETURNING
          id::text,
          created_at AS "criadaEm"
      `
    );

    await tx.$executeRaw`
      UPDATE modulo_atendimento.conversas
      SET
        ultima_mensagem_em = GREATEST(ultima_mensagem_em, CURRENT_TIMESTAMP)
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${conversaId}::uuid
    `;

    await publicarEventos(tx, tenantId, [
      eventoMensagemEnviada({ conversaId, mensagemId: mensagem.id, tipo, tipoEnvio, usuarioId }),
    ]);

    return mensagem;
  });
}

/**
 * Posse atômica do envio (regra 2 do C9): move a mensagem de `pendente` para
 * `enviando` e devolve o que o adaptador precisa (canal, destinatário e a
 * mensagem). Só pega mensagem de saída sem `external_id` (regra 3). `null`
 * = outra execução já pegou, já terminou ou a mensagem não existe: quem
 * chamou não chama o adaptador.
 *
 * @param {string} tenantId
 * @param {string} mensagemId
 * @returns {Promise<EnvioEmPosse | null>}
 */
export function tomarPosseDoEnvio(tenantId, mensagemId) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = /** @type {EnvioEmPosse[]} */ (
      await tx.$queryRaw`
        UPDATE modulo_atendimento.mensagens m
        SET
          envio_estado = ${ESTADOS_DO_ENVIO.ENVIANDO},
          envio_iniciado_em = CURRENT_TIMESTAMP
        FROM
          modulo_atendimento.conversas v
          JOIN modulo_atendimento.contatos_canal c ON c.tenant_id = v.tenant_id
          AND c.id = v.contato_id
          JOIN modulo_atendimento.canais k ON k.tenant_id = v.tenant_id
          AND k.id = v.canal_id
        WHERE
          m.tenant_id = ${tenantId}::uuid
          AND m.id = ${mensagemId}::uuid
          AND m.direcao = ${DIRECOES_DA_MENSAGEM.SAIDA}
          AND m.envio_estado = ${ESTADOS_DO_ENVIO.PENDENTE}
          AND m.external_id IS NULL
          AND v.tenant_id = m.tenant_id
          AND v.id = m.conversa_id
        RETURNING
          m.id::text AS "mensagemId",
          m.conversa_id::text AS "conversaId",
          m.canal_id::text AS "canalId",
          k.tipo AS "canalTipo",
          c.identificador_externo AS para,
          v.modo_ia AS "modoIa",
          m.tipo_envio AS "tipoEnvio",
          m.conteudo_saida AS mensagem
      `
    );

    return linhas[0] ?? null;
  });
}

/**
 * A Meta aceitou: grava o `external_id` e `enviado` na mesma instrução
 * (regra 3 do C9). `false` = a mensagem já não estava `enviando` (o webhook
 * resolveu antes pela `referencia`).
 *
 * @param {string} tenantId
 * @param {string} mensagemId
 * @param {string} externalId
 * @returns {Promise<boolean>}
 */
export function concluirEnvio(tenantId, mensagemId, externalId) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = await tx.$executeRaw`
      UPDATE modulo_atendimento.mensagens
      SET
        external_id = ${externalId},
        envio_estado = ${ESTADOS_DO_ENVIO.ENVIADO}
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${mensagemId}::uuid
        AND envio_estado = ${ESTADOS_DO_ENVIO.ENVIANDO}
        AND external_id IS NULL
    `;

    return linhas > 0;
  });
}

/**
 * Falha transitória (com certeza não saiu): volta para `pendente`, para a
 * fila (S1-A03) repetir (regra 4 do C9).
 *
 * @param {string} tenantId
 * @param {string} mensagemId
 * @returns {Promise<boolean>}
 */
export function devolverParaPendente(tenantId, mensagemId) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = await tx.$executeRaw`
      UPDATE modulo_atendimento.mensagens
      SET
        envio_estado = ${ESTADOS_DO_ENVIO.PENDENTE},
        envio_iniciado_em = NULL
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${mensagemId}::uuid
        AND envio_estado = ${ESTADOS_DO_ENVIO.ENVIANDO}
        AND external_id IS NULL
    `;

    return linhas > 0;
  });
}

/**
 * Falha definitiva: `falhou` no envio e na entrega, com o código do C9 e o
 * código cru (decisão 4 do C9).
 *
 * @param {string} tenantId
 * @param {string} mensagemId
 * @param {{ erroCodigo: string, erroExterno: string | null }} erro
 * @returns {Promise<boolean>}
 */
export function marcarEnvioComoFalho(tenantId, mensagemId, { erroCodigo, erroExterno }) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = await tx.$executeRaw`
      UPDATE modulo_atendimento.mensagens
      SET
        envio_estado = ${ESTADOS_DO_ENVIO.FALHOU},
        status_entrega = ${STATUS_DE_ENTREGA.FALHOU},
        erro_codigo = ${erroCodigo},
        erro_externo = ${erroExterno}
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${mensagemId}::uuid
        AND envio_estado = ${ESTADOS_DO_ENVIO.ENVIANDO}
        AND external_id IS NULL
    `;

    return linhas > 0;
  });
}

/**
 * O estado atual do envio de uma mensagem de saída; `null` se não existir.
 *
 * @param {string} tenantId
 * @param {string} mensagemId
 * @returns {Promise<EstadoDoEnvio | null>}
 */
export function lerEstadoDoEnvio(tenantId, mensagemId) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = /** @type {EstadoDoEnvio[]} */ (
      await tx.$queryRaw`
        SELECT
          envio_estado AS "envioEstado",
          conversa_id::text AS "conversaId",
          status_entrega AS "statusEntrega",
          external_id AS "externalId",
          erro_codigo AS "erroCodigo"
        FROM
          modulo_atendimento.mensagens
        WHERE
          tenant_id = ${tenantId}::uuid
          AND id = ${mensagemId}::uuid
          AND direcao = ${DIRECOES_DA_MENSAGEM.SAIDA}
      `
    );

    return linhas[0] ?? null;
  });
}

/**
 * @typedef {object} EnvioDaFila
 * @property {string | null} envioEstado
 * @property {string} conversaId  o aviso do C12 da mudança de estado
 * @property {string | null} externalId
 * @property {string} canalId  o "número" do limite de taxa
 * @property {number} restanteDoPrazoMs  do `incerto`, contado da posse pelo relógio do banco
 * @property {boolean} anteriorAberta  há mensagem de saída mais antiga da conversa ainda em andamento (S1-A04)
 */

/**
 * O que o job da fila (S1-A03) precisa para decidir, antes de tomar posse:
 * estado, `external_id`, canal e quanto falta do prazo do `incerto`. O prazo
 * é medido pelo relógio do banco (o mesmo que gravou `envio_iniciado_em`).
 * `null` se a mensagem de saída não existir (ou foi apagada).
 *
 * `anteriorAberta` (ordem na conversa, S1-A04): existe saída mais antiga da mesma conversa
 * `pendente` (criada há menos de `idadeMaximaDaAnteriorMs`, senão o job dela se perdeu) ou
 * `enviando` (posse há menos que o prazo do incerto, senão o job dela já vai marcá-la). A mais
 * antiga é a de menor `(created_at, id)`.
 *
 * @param {string} tenantId
 * @param {string} mensagemId
 * @param {number} prazoDoIncertoMs
 * @param {number} idadeMaximaDaAnteriorMs
 * @returns {Promise<EnvioDaFila | null>}
 */
export function lerEnvioDaFila(tenantId, mensagemId, prazoDoIncertoMs, idadeMaximaDaAnteriorMs) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = /** @type {EnvioDaFila[]} */ (
      await tx.$queryRaw`
        SELECT
          envio_estado AS "envioEstado",
          external_id AS "externalId",
          canal_id::text AS "canalId",
          conversa_id::text AS "conversaId",
          GREATEST(
            0,
            CEIL(
              ${prazoDoIncertoMs}::float8 - EXTRACT(
                EPOCH
                FROM
                  (CURRENT_TIMESTAMP - COALESCE(envio_iniciado_em, CURRENT_TIMESTAMP))
              )::float8 * 1000
            )
          )::float8 AS "restanteDoPrazoMs",
          EXISTS (
            SELECT
              1
            FROM
              modulo_atendimento.mensagens a
            WHERE
              a.tenant_id = m.tenant_id
              AND a.conversa_id = m.conversa_id
              AND a.direcao = ${DIRECOES_DA_MENSAGEM.SAIDA}
              AND (a.created_at, a.id) < (m.created_at, m.id)
              AND a.external_id IS NULL
              AND (
                (
                  a.envio_estado = ${ESTADOS_DO_ENVIO.PENDENTE}
                  AND a.created_at > CURRENT_TIMESTAMP - make_interval(secs => ${idadeMaximaDaAnteriorMs}::float8 / 1000)
                )
                OR (
                  a.envio_estado = ${ESTADOS_DO_ENVIO.ENVIANDO}
                  AND COALESCE(a.envio_iniciado_em, CURRENT_TIMESTAMP) > CURRENT_TIMESTAMP - make_interval(secs => ${prazoDoIncertoMs}::float8 / 1000)
                )
              )
          ) AS "anteriorAberta"
        FROM
          modulo_atendimento.mensagens m
        WHERE
          m.tenant_id = ${tenantId}::uuid
          AND m.id = ${mensagemId}::uuid
          AND m.direcao = ${DIRECOES_DA_MENSAGEM.SAIDA}
      `
    );

    return linhas[0] ?? null;
  });
}

/**
 * A mensagem não saiu e não vai sair sozinha (a fila não aceitou o job ou as
 * tentativas do `transitorio` acabaram): `pendente` → `falhou`, com o código.
 * Só muda quem ainda está `pendente` e sem `external_id`.
 *
 * @param {string} tenantId
 * @param {string} mensagemId
 * @param {{ erroCodigo: string, erroExterno: string | null }} erro
 * @returns {Promise<boolean>}
 */
export function falharEnvioPendente(tenantId, mensagemId, { erroCodigo, erroExterno }) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = await tx.$executeRaw`
      UPDATE modulo_atendimento.mensagens
      SET
        envio_estado = ${ESTADOS_DO_ENVIO.FALHOU},
        status_entrega = ${STATUS_DE_ENTREGA.FALHOU},
        erro_codigo = ${erroCodigo},
        erro_externo = ${erroExterno}
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${mensagemId}::uuid
        AND envio_estado = ${ESTADOS_DO_ENVIO.PENDENTE}
        AND external_id IS NULL
    `;

    return linhas > 0;
  });
}

/**
 * Prazo do `incerto` vencido sem resposta do webhook (regra 5 do C9):
 * `enviando` → `falhou` com `resultado_incerto`. Só muda quem continua
 * `enviando`, sem `external_id`, com a posse mais velha que o prazo (relógio
 * do banco): se o webhook resolveu antes, nada muda.
 *
 * @param {string} tenantId
 * @param {string} mensagemId
 * @param {{ erroCodigo: string, prazoDoIncertoMs: number }} dados
 * @returns {Promise<boolean>}
 */
export function marcarResultadoIncerto(tenantId, mensagemId, { erroCodigo, prazoDoIncertoMs }) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = await tx.$executeRaw`
      UPDATE modulo_atendimento.mensagens
      SET
        envio_estado = ${ESTADOS_DO_ENVIO.FALHOU},
        status_entrega = ${STATUS_DE_ENTREGA.FALHOU},
        erro_codigo = ${erroCodigo}
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${mensagemId}::uuid
        AND envio_estado = ${ESTADOS_DO_ENVIO.ENVIANDO}
        AND external_id IS NULL
        AND envio_iniciado_em <= CURRENT_TIMESTAMP - make_interval(secs => ${prazoDoIncertoMs}::float8 / 1000)
    `;

    return linhas > 0;
  });
}
