-- M4 da sprint de negócio: log de acessos da plataforma.
--
-- Decisões do dono (11/12/2026): login, falha de login, MFA, refresh, logout
-- e bloqueios, com IP e dispositivo; só o MASTER vê; guardado por 6 meses
-- (purga diária, `#core/acessos`).
--
-- Tabela global (rls-coverage.test.js, TABELAS_GLOBAIS): `alvo_tenant_id` sem
-- FK (a falha com e-mail inexistente não tem tenant) e o `app_tenant` sem
-- GRANT. Nunca guarda senha, código nem o e-mail digitado.
CREATE TABLE public.log_acessos (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  alvo_tenant_id UUID,
  usuario_id UUID,
  evento VARCHAR(30) NOT NULL,
  escopo VARCHAR(10),
  -- Código do erro na falha ou no bloqueio (ex.: AUTH_INVALID_CREDENTIALS).
  motivo VARCHAR(60),
  ip VARCHAR(64),
  dispositivo VARCHAR(300),
  impersonacao_id UUID,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT chk_log_acessos_evento CHECK (evento IN (
    'login_sucesso', 'login_falha', 'login_bloqueado', 'mfa_enviado', 'mfa_falha',
    'refresh', 'refresh_falha', 'logout', 'impersonacao_inicio'
  )),
  CONSTRAINT chk_log_acessos_escopo CHECK (escopo IS NULL OR escopo IN ('tenant', 'admin'))
);

CREATE INDEX idx_log_acessos_tenant ON public.log_acessos (alvo_tenant_id, criado_em DESC);
CREATE INDEX idx_log_acessos_usuario ON public.log_acessos (usuario_id, criado_em DESC);
CREATE INDEX idx_log_acessos_criado ON public.log_acessos (criado_em);
