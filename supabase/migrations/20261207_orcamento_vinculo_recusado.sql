-- Aba Leads › sugestões de vínculo venda ↔ lead (Ale, 07-dez-2026).
-- Quando a pessoa marca "Nenhum destes" numa sugestão, a venda não volta a ser sugerida.
-- Gravado pelo próprio app (UPDATE em orcamentos, a RLS já limita ao que a pessoa pode editar).
alter table public.orcamentos add column if not exists vinculo_lead_recusado_em timestamptz;
