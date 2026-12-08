-- Pedido LUIZ (Ale, 7-dez-2026): venda com nº de pedido LUIZ é do Luiz — a Suprema tira a nota,
-- mas não é venda nossa. Sai do Painel para todos os papéis (o vendedor lê só por esta função).
-- Mesmo corpo da versão de 18-nov; só muda o WHERE. Tipo de retorno igual → CREATE OR REPLACE mantém os GRANTs.
CREATE OR REPLACE FUNCTION public.painel_orcamentos_resumo()
 RETURNS TABLE(id text, cliente_telefone text, cliente_estado text, vendedor_id text, status text, total numeric, data timestamp with time zone, data_entrega date, lead_id bigint, frete numeric, v_gondola numeric, v_mpp numeric, v_outros numeric)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
  SELECT o.id::text, o.cliente_telefone::text, o.cliente_estado::text, o.vendedor_id::text, o.status::text,
         CASE WHEN x.oc THEN 0 ELSE o.total::numeric END,
         o.data, o.data_entrega, o.lead_id,
         CASE WHEN x.oc THEN 0 ELSE coalesce(o.frete::numeric, 0) END,
         CASE WHEN x.oc THEN 0 ELSE coalesce(r.g, 0) END,
         CASE WHEN x.oc THEN 0 ELSE coalesce(r.m, 0) END,
         CASE WHEN x.oc THEN 0 ELSE coalesce(r.o, 0) END
  FROM public.orcamentos o
  CROSS JOIN LATERAL (SELECT (upper(trim(coalesce(o.cliente_estado::text,''))) = 'RS' AND o.vendedor_id::text = 'v1') AS oc,
                             greatest(0, coalesce(o.total::numeric,0) - coalesce(o.frete::numeric,0)) AS venda) x
  CROSS JOIN LATERAL (
    SELECT CASE WHEN coalesce(sum(it.custo),0) <= 0 THEN 0 ELSE sum(it.custo) FILTER (WHERE it.l = 'g') * x.venda / sum(it.custo) END AS g,
           CASE WHEN coalesce(sum(it.custo),0) <= 0 THEN 0 ELSE sum(it.custo) FILTER (WHERE it.l = 'm') * x.venda / sum(it.custo) END AS m,
           CASE WHEN coalesce(sum(it.custo),0) <= 0 THEN x.venda ELSE sum(it.custo) FILTER (WHERE it.l = 'o') * x.venda / sum(it.custo) END AS o
    FROM (
      SELECT public.painel_linha_item(i->>'cat', i->>'name') AS l,
             greatest(0, CASE WHEN jsonb_typeof(i->'total') = 'number' THEN (i->>'total')::numeric
                              WHEN (i->>'total') ~ '^-?[0-9]+(\.[0-9]+)?$' THEN (i->>'total')::numeric ELSE 0 END) AS custo
      FROM jsonb_array_elements(CASE WHEN jsonb_typeof(o.items) = 'array' THEN o.items ELSE '[]'::jsonb END) i
    ) it
  ) r
  WHERE (auth.jwt() -> 'app_metadata' ->> 'role') IN ('admin','gestor','vendedor')
    AND upper(coalesce(o.numero_pedido::text, '')) !~ '\mLUIZ\M';
$function$;
