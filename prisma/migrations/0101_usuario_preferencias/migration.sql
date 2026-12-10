-- Preferências de interface por usuário (S2-019 e S2-020).
--
-- O menu lateral do front guardava "recolhido" só no localStorage; agora a
-- escolha segue o usuário em qualquer navegador. Coluna JSONB na própria
-- `usuarios` (não tabela nova): é um dado 1:1 do usuário, herda a policy
-- `tenant_isolation` (0001) e os GRANTs do `app_tenant` (0006) sem nada novo.
--
-- Formato validado na API (Zod): `{ menu: { recolhido, gruposAbertos } }`.
-- O banco só garante que é um objeto; os padrões são aplicados na leitura,
-- então `'{}'` significa "nunca salvou".
--
-- Número 0101: livre na faixa do Desenvolvedor 1 (0090–0104). Só adiciona
-- coluna com DEFAULT constante (sem reescrever a tabela), então a ordem
-- relativa às 0102–0104 não importa.
ALTER TABLE usuarios
  ADD COLUMN preferencias JSONB NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE usuarios
  ADD CONSTRAINT usuarios_preferencias_objeto
  CHECK (jsonb_typeof(preferencias) = 'object');
