-- Lista dos links do Projeto enviados ao cliente, com a hora em que o cliente abriu (aba Projeto, 9-dez-2026).
-- Quem gerou vê só os seus; o admin vê os de todos. Não devolve o projeto inteiro: só título, consultor e datas.
-- A tabela continua com RLS e sem policies: o acesso é só por esta função e pelas duas que já existiam.
create or replace function public.projeto_links_listar(p_limite int default 40)
returns table (token uuid, titulo text, consultor text, criado_em timestamptz, aberto_em timestamptz)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_admin boolean := coalesce(auth.jwt() -> 'app_metadata' ->> 'role', '') = 'admin';
begin
  if auth.uid() is null then
    raise exception 'login necessário' using errcode = '42501';
  end if;
  return query
    select l.token,
           left(l.dados -> 'textos' ->> 'titulo', 200),
           left(l.dados ->> 'consultor', 60),
           l.criado_em,
           l.aberto_em
      from public.projeto_links l
     where v_admin or l.criado_por = auth.uid()
     order by l.criado_em desc
     limit least(greatest(coalesce(p_limite, 40), 1), 100);
end;
$$;

revoke all on function public.projeto_links_listar(int) from public, anon;
grant execute on function public.projeto_links_listar(int) to authenticated;
