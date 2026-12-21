-- M7.1b (decisão do dono, 20/12/2026): o pedido de impersonação traz, à parte, os módulos
-- sensíveis que o suporte quer ver (hoje, o financeiro). O DONO concede esses módulos, ou parte
-- deles, ou nenhum, ao aprovar a sessão. Com o módulo concedido, a sessão só lê nele, mesmo no
-- modo ação; sem ele, a sessão não lê nada do módulo. Pedidos antigos ficam sem módulo sensível.
ALTER TABLE public.impersonacoes
  ADD COLUMN modulos_sensiveis_pedidos TEXT[] NOT NULL DEFAULT '{}',
  ADD COLUMN modulos_sensiveis TEXT[];

ALTER TABLE public.impersonacoes
  ADD CONSTRAINT chk_impersonacoes_modulos_sensiveis
    CHECK (modulos_sensiveis IS NULL OR modulos_sensiveis <@ modulos_sensiveis_pedidos);
