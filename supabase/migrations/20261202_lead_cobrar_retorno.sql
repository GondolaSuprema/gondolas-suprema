-- Aba Leads › Ver Retorno (Ale, 02-dez-2026): cada clique em "Cobrar retorno no WhatsApp" grava a data,
-- para o cartão mostrar "1º retorno cobrado em…", "2º retorno…". Vale no máximo 1 por dia (fuso de Brasília):
-- abrir o WhatsApp de novo no mesmo dia não conta como outra cobrança.
-- SECURITY INVOKER: roda com as permissões de quem clicou (o app já pode dar UPDATE em mariana_leads).
alter table public.mariana_leads add column if not exists retorno_cobrado_em timestamptz[] not null default '{}';

create or replace function public.lead_cobrar_retorno(p_id bigint)
returns timestamptz[]
language sql
security invoker
set search_path to 'public', 'pg_catalog'
as $$
  update public.mariana_leads
     set retorno_cobrado_em = case
           when cardinality(retorno_cobrado_em) > 0
            and (retorno_cobrado_em[cardinality(retorno_cobrado_em)] at time zone 'America/Sao_Paulo')::date
                = (now() at time zone 'America/Sao_Paulo')::date
           then retorno_cobrado_em
           else array_append(retorno_cobrado_em, now())
         end,
         ultimo_contato_em = now()
   where id = p_id
  returning retorno_cobrado_em;
$$;
revoke all on function public.lead_cobrar_retorno(bigint) from public, anon;
grant execute on function public.lead_cobrar_retorno(bigint) to authenticated;
