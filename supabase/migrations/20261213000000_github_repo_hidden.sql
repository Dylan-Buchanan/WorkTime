-- Hidden repositories (F-013, issue 280).
--
-- public.github_repos gains is_hidden: a browser-managed preference, like
-- selected, that keeps a repository out of the GitHub card's lists and out of
-- sync while true. Enumeration upserts omit it, so a stored value survives
-- re-enumeration and new rows start visible. Row-level security is row-based,
-- so the existing owner policies already cover the new column.

alter table public.github_repos
    add column is_hidden boolean not null default false;

grant select (is_hidden) on table public.github_repos to authenticated;
grant update (is_hidden) on table public.github_repos to authenticated;

comment on column public.github_repos.is_hidden is
    'Browser-managed flag: hidden repositories are left out of repository lists and are not synced';
