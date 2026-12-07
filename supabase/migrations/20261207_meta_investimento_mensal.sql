-- Aba Leads › Desempenho (Ale, 07-dez-2026): investido no Meta × leads × vendido.
-- Gasto mensal das campanhas da Suprema na conta de anúncios (act_736216073468322), lido da API do Meta.
-- `ate` = último dia que o valor cobre (mês em andamento fica parcial). Só o admin lê; o app não grava.
create table if not exists public.meta_investimento_mensal (
  mes date primary key check (extract(day from mes) = 1),
  valor numeric(12,2) not null check (valor >= 0),
  ate date not null,
  campanhas text,
  atualizado_em timestamptz not null default now()
);
alter table public.meta_investimento_mensal enable row level security;
revoke all on table public.meta_investimento_mensal from anon, authenticated;
grant select on table public.meta_investimento_mensal to authenticated;
drop policy if exists meta_inv_admin_le on public.meta_investimento_mensal;
create policy meta_inv_admin_le on public.meta_investimento_mensal
  for select to authenticated
  using ((auth.jwt() -> 'app_metadata' ->> 'role') = 'admin');
