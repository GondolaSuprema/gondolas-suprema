-- Link já aberto: devolve também o WhatsApp de quem gerou o link (só o número, validado),
-- para o botão "Pedir um novo link" ir ao consultor que fez o projeto e não ao número geral.
-- Nada do projeto é devolvido nesse caso. Link antigo sem número: o site usa o da empresa.
create or replace function public.projeto_link_abrir(p_token uuid, p_aparelho uuid default null)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_dados jsonb;
  v_por uuid;
  v_em timestamptz;
  v_whats text;
begin
  update public.projeto_links
     set aberto_em = now(), aberto_por = p_aparelho
   where token = p_token and aberto_em is null
  returning dados into v_dados;
  if v_dados is not null then
    return jsonb_build_object('dados', v_dados);
  end if;
  select dados, aberto_por, aberto_em into v_dados, v_por, v_em
    from public.projeto_links where token = p_token;
  if not found then
    return null; -- link não existe
  end if;
  if p_aparelho is not null and v_por = p_aparelho and v_em > now() - interval '1 hour' then
    return jsonb_build_object('dados', v_dados); -- mesma aba pedindo de novo
  end if;
  v_whats := v_dados ->> 'whatsapp';
  if v_whats ~ '^55[0-9]{10,11}$' then
    return jsonb_build_object('usado', true, 'whatsapp', v_whats);
  end if;
  return jsonb_build_object('usado', true);
end;
$function$;
