-- ============================================================================
-- Hub Feijó Souza — schema do banco de dados (Supabase / Postgres)
-- ============================================================================
-- Como usar: no painel do Supabase, vá em "SQL Editor" > "New query",
-- cole todo este arquivo e clique em "Run". Ele cria as tabelas, as regras
-- de segurança (RLS) e o gatilho que cria automaticamente o perfil de cada
-- pessoa na primeira vez que ela faz login.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. PROFILES — um registro por pessoa do escritório
-- ----------------------------------------------------------------------------
create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  email text not null,
  full_name text,
  birth_date date,          -- aniversário da pessoa (dia/mês; o ano é ignorado na exibição)
  is_admin boolean not null default false,
  created_at timestamptz not null default now()
);

alter table public.profiles enable row level security;

-- Qualquer pessoa autenticada pode VER todos os perfis (nomes e aniversários)
create policy "profiles_select_all_authenticated"
  on public.profiles for select
  to authenticated
  using (true);

-- Cada pessoa só pode ATUALIZAR o próprio nome e data de aniversário
-- (o campo is_admin é ignorado pela política de coluna abaixo; promoção a
-- admin deve ser feita manualmente pelo SQL Editor, nunca pelo app)
create policy "profiles_update_own"
  on public.profiles for update
  to authenticated
  using (auth.uid() = id)
  with check (auth.uid() = id);

-- ----------------------------------------------------------------------------
-- 2. HOMEOFFICE_ENTRIES — dias de home office indicados por cada pessoa
-- ----------------------------------------------------------------------------
create table if not exists public.homeoffice_entries (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.profiles (id) on delete cascade,
  entry_date date not null,
  created_at timestamptz not null default now(),
  unique (user_id, entry_date)
);

alter table public.homeoffice_entries enable row level security;

-- Todos podem VER a escala de todo mundo (para saber quem estará no escritório)
create policy "homeoffice_select_all_authenticated"
  on public.homeoffice_entries for select
  to authenticated
  using (true);

-- Cada pessoa só pode marcar/desmarcar os PRÓPRIOS dias
create policy "homeoffice_insert_own"
  on public.homeoffice_entries for insert
  to authenticated
  with check (auth.uid() = user_id);

create policy "homeoffice_delete_own"
  on public.homeoffice_entries for delete
  to authenticated
  using (auth.uid() = user_id);

-- ----------------------------------------------------------------------------
-- 3. OFFICE_SETTINGS — configurações gerais (ex.: data de fundação do escritório)
-- ----------------------------------------------------------------------------
create table if not exists public.office_settings (
  key text primary key,
  value text,
  updated_at timestamptz not null default now()
);

alter table public.office_settings enable row level security;

create policy "settings_select_all_authenticated"
  on public.office_settings for select
  to authenticated
  using (true);

-- Somente administradores podem alterar configurações
create policy "settings_admin_write"
  on public.office_settings for all
  to authenticated
  using (exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin))
  with check (exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin));

-- Valor inicial de exemplo — troque a data pela data real de fundação do escritório
insert into public.office_settings (key, value)
values ('office_founding_date', '2010-01-01')
on conflict (key) do nothing;

-- ----------------------------------------------------------------------------
-- 4. MANUALS — manuais e procedimentos do escritório (links para os arquivos)
-- ----------------------------------------------------------------------------
create table if not exists public.manuals (
  id bigint generated always as identity primary key,
  title text not null,
  category text,
  url text not null,
  created_by uuid references public.profiles (id),
  updated_at timestamptz not null default now()
);

alter table public.manuals enable row level security;

create policy "manuals_select_all_authenticated"
  on public.manuals for select
  to authenticated
  using (true);

create policy "manuals_admin_write"
  on public.manuals for all
  to authenticated
  using (exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin))
  with check (exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin));

-- ----------------------------------------------------------------------------
-- 5. Gatilho: cria automaticamente um perfil quando alguém faz login por vez
-- ----------------------------------------------------------------------------
-- OBS (atualizado depois, ver seção 15): esta função também trava o domínio
-- do e-mail (só @feijosouza.com.br), como defesa em profundidade além da
-- config. do Azure AD. O corpo abaixo já reflete essa versão atualizada.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer set search_path = public
as $$
begin
  if new.email is null or new.email not ilike '%@feijosouza.com.br' then
    raise exception 'Domínio de e-mail não autorizado para o Hub Feijó Souza: %', new.email;
  end if;

  insert into public.profiles (id, email, full_name)
  values (
    new.id,
    new.email,
    coalesce(new.raw_user_meta_data ->> 'name', new.raw_user_meta_data ->> 'full_name', new.email)
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute procedure public.handle_new_user();

-- ----------------------------------------------------------------------------
-- 6. Depois de rodar este script e a primeira pessoa (você) fizer login pelo
--    site uma vez, torne-se administrador rodando (troque o e-mail):
-- ----------------------------------------------------------------------------
-- update public.profiles set is_admin = true where email = 'seu-email@feijosouza.com.br';

-- ----------------------------------------------------------------------------
-- 7. MANUALS — upload de arquivo (Word/PDF) direto no hub, em vez de link
--    externo. Os arquivos ficam num bucket PRIVADO do Supabase Storage:
--    só quem estiver logado no hub consegue abrir, através de um link
--    temporário gerado na hora pelo próprio app.
-- ----------------------------------------------------------------------------
alter table public.manuals
  add column if not exists storage_path text,
  add column if not exists file_name text;

alter table public.manuals
  alter column url drop not null;

insert into storage.buckets (id, name, public)
values ('manuals', 'manuals', false)
on conflict (id) do nothing;

drop policy if exists "manuals_bucket_select_authenticated" on storage.objects;
create policy "manuals_bucket_select_authenticated"
  on storage.objects for select
  to authenticated
  using (bucket_id = 'manuals');

drop policy if exists "manuals_bucket_admin_insert" on storage.objects;
create policy "manuals_bucket_admin_insert"
  on storage.objects for insert
  to authenticated
  with check (
    bucket_id = 'manuals'
    and exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin)
  );

drop policy if exists "manuals_bucket_admin_update" on storage.objects;
create policy "manuals_bucket_admin_update"
  on storage.objects for update
  to authenticated
  using (
    bucket_id = 'manuals'
    and exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin)
  );

drop policy if exists "manuals_bucket_admin_delete" on storage.objects;
create policy "manuals_bucket_admin_delete"
  on storage.objects for delete
  to authenticated
  using (
    bucket_id = 'manuals'
    and exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin)
  );

-- ----------------------------------------------------------------------------
-- 8. ANNOUNCEMENTS — avisos do escritório (somente administradores publicam)
-- ----------------------------------------------------------------------------
create table if not exists public.announcements (
  id bigint generated always as identity primary key,
  title text not null,
  body text not null,
  created_by uuid references public.profiles (id),
  created_at timestamptz not null default now()
);

alter table public.announcements enable row level security;

drop policy if exists "announcements_select_all_authenticated" on public.announcements;
create policy "announcements_select_all_authenticated"
  on public.announcements for select
  to authenticated
  using (true);

drop policy if exists "announcements_admin_write" on public.announcements;
create policy "announcements_admin_write"
  on public.announcements for all
  to authenticated
  using (exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin))
  with check (exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin));

-- ----------------------------------------------------------------------------
-- 9. VACATIONS — férias de cada pessoa (cada um cadastra as próprias)
-- ----------------------------------------------------------------------------
create table if not exists public.vacations (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.profiles (id) on delete cascade,
  start_date date not null,
  end_date date not null,
  created_at timestamptz not null default now(),
  constraint vacations_dates_check check (end_date >= start_date)
);

alter table public.vacations enable row level security;

drop policy if exists "vacations_select_all_authenticated" on public.vacations;
create policy "vacations_select_all_authenticated"
  on public.vacations for select
  to authenticated
  using (true);

drop policy if exists "vacations_insert_own" on public.vacations;
create policy "vacations_insert_own"
  on public.vacations for insert
  to authenticated
  with check (auth.uid() = user_id);

drop policy if exists "vacations_delete_own" on public.vacations;
create policy "vacations_delete_own"
  on public.vacations for delete
  to authenticated
  using (auth.uid() = user_id);

-- ----------------------------------------------------------------------------
-- 10. INTERN_ASSIGNMENTS — escala dos estagiários por projeto/setor
--     (estagiários não usam login próprio; somente administradores cadastram)
-- ----------------------------------------------------------------------------
create table if not exists public.intern_assignments (
  id bigint generated always as identity primary key,
  intern_name text not null,
  project text not null,
  notes text,
  created_by uuid references public.profiles (id),
  updated_at timestamptz not null default now()
);

alter table public.intern_assignments enable row level security;

drop policy if exists "intern_assignments_select_all_authenticated" on public.intern_assignments;
create policy "intern_assignments_select_all_authenticated"
  on public.intern_assignments for select
  to authenticated
  using (true);

drop policy if exists "intern_assignments_admin_write" on public.intern_assignments;
create policy "intern_assignments_admin_write"
  on public.intern_assignments for all
  to authenticated
  using (exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin))
  with check (exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin));

-- ----------------------------------------------------------------------------
-- 11. INTERN_ASSIGNMENTS — alocação passa a ser por semana (segunda-feira
--     da semana em questão), em vez de uma lista única sem data.
-- ----------------------------------------------------------------------------
alter table public.intern_assignments
  add column if not exists week_start date;

-- ----------------------------------------------------------------------------
-- 12. HOMEOFFICE_ENTRIES — passa a ser por período (manhã/tarde), permitindo
--     até 4 períodos por semana (equivalente a 2 dias inteiros).
-- ----------------------------------------------------------------------------
alter table public.homeoffice_entries
  drop constraint if exists homeoffice_entries_user_id_entry_date_key;

alter table public.homeoffice_entries
  add column if not exists period text not null default 'manha';

alter table public.homeoffice_entries
  drop constraint if exists homeoffice_entries_period_check;
alter table public.homeoffice_entries
  add constraint homeoffice_entries_period_check check (period in ('manha', 'tarde'));

alter table public.homeoffice_entries
  drop constraint if exists homeoffice_entries_user_date_period_key;
alter table public.homeoffice_entries
  add constraint homeoffice_entries_user_date_period_key unique (user_id, entry_date, period);

-- ----------------------------------------------------------------------------
-- 13. Estagiárias passam a ter login próprio e marcam home office com um
--     toggle simples de um período por dia (sem manhã/tarde, sem o limite de
--     4 períodos que vale para os advogados).
-- ----------------------------------------------------------------------------
alter table public.profiles
  add column if not exists is_intern boolean not null default false;

alter table public.homeoffice_entries
  drop constraint if exists homeoffice_entries_period_check;
alter table public.homeoffice_entries
  add constraint homeoffice_entries_period_check check (period in ('manha', 'tarde', 'dia'));

-- Depois que a estagiária fizer login pelo menos uma vez, marque-a como
-- estagiária rodando (troque o e-mail):
-- update public.profiles set is_intern = true where email = 'email.da.estagiaria@feijosouza.com.br';

-- ----------------------------------------------------------------------------
-- 14. Segurança: trava is_admin/is_intern contra alteração pelo próprio app,
--     e permite EDITAR (em vez de só apagar e recriar) avisos, férias e
--     alocação de estagiários.
-- ----------------------------------------------------------------------------

-- A política "profiles_update_own" (seção 1) só restringe QUAL linha cada
-- pessoa pode atualizar, não QUAIS COLUNAS. Este gatilho bloqueia a troca de
-- is_admin/is_intern sempre que o pedido vier autenticado como usuário comum
-- (via app/API) — só é possível alterar essas colunas rodando o SQL
-- diretamente pelo SQL Editor do Supabase.
create or replace function public.prevent_self_privilege_escalation()
returns trigger
language plpgsql
security definer set search_path = public
as $$
begin
  if (new.is_admin is distinct from old.is_admin or new.is_intern is distinct from old.is_intern)
     and auth.role() = 'authenticated' then
    raise exception 'Alteração de is_admin/is_intern não é permitida pelo aplicativo. Peça a um administrador para alterar pelo SQL Editor do Supabase.';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_prevent_self_privilege_escalation on public.profiles;
create trigger trg_prevent_self_privilege_escalation
  before update on public.profiles
  for each row execute procedure public.prevent_self_privilege_escalation();

drop policy if exists "announcements_admin_write" on public.announcements;
create policy "announcements_admin_write"
  on public.announcements for all
  to authenticated
  using (exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin))
  with check (exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin));

drop policy if exists "vacations_update_own" on public.vacations;
create policy "vacations_update_own"
  on public.vacations for update
  to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "intern_assignments_admin_write" on public.intern_assignments;
create policy "intern_assignments_admin_write"
  on public.intern_assignments for all
  to authenticated
  using (exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin))
  with check (exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin));

-- manuals_admin_write já é "for all" (cobre update também) — nada a fazer.

-- ----------------------------------------------------------------------------
-- 15. Trava de domínio no login, direto no banco (defesa em profundidade).
-- ----------------------------------------------------------------------------
-- O login é via Microsoft (Azure AD / Entra ID), e o App Registration está
-- configurado como "Somente minha organização" (single-tenant) — a própria
-- Microsoft já rejeita o login de qualquer conta fora do tenant da Feijó
-- Souza antes mesmo de chegar no Supabase. Essa é a trava principal.
--
-- Só que, até aqui, essa era a ÚNICA trava: o gatilho que cria o perfil no
-- primeiro login (handle_new_user, seção 5) nunca checava o domínio do
-- e-mail. Se um dia a config. do Azure mudar (de propósito ou sem querer),
-- ou um "guest" de outro domínio for convidado pro tenant, o app aceitaria
-- o login sem nenhum aviso.
--
-- A função handle_new_user (seção 5, já atualizada acima) agora também
-- rejeita qualquer e-mail que não termine em @feijosouza.com.br, derrubando
-- a criação da conta inteira no Supabase Auth (não só o perfil). Essa trava
-- vale mesmo que a configuração do Azure mude no futuro.
--
-- Testado em produção (dentro de uma transação com rollback, sem deixar
-- rastro): e-mail fora do domínio foi bloqueado com
-- "ERROR: P0001: Domínio de e-mail não autorizado..."; e-mail
-- @feijosouza.com.br passou normalmente.

-- ----------------------------------------------------------------------------
-- 16. FEEDBACK_ENTRIES — feedbacks dados por administradores para cada
--     colaborador(a), com suporte a data retroativa (created_at editável).
--     OBS: esta tabela já existia em produção (criada direto pelo SQL
--     Editor) e só foi documentada aqui depois — reconstruída a partir do
--     schema e das políticas confirmadas em produção em 2026-09-16.
-- ----------------------------------------------------------------------------
create table if not exists public.feedback_entries (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.profiles (id) on delete cascade,
  body text not null,
  score smallint,
  created_by uuid references public.profiles (id),
  created_at timestamptz not null default now()
);

alter table public.feedback_entries enable row level security;

drop policy if exists "feedback_select_own_or_admin" on public.feedback_entries;
create policy "feedback_select_own_or_admin"
  on public.feedback_entries for select
  to authenticated
  using (
    auth.uid() = user_id
    or exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin)
  );

drop policy if exists "feedback_admin_write" on public.feedback_entries;
create policy "feedback_admin_write"
  on public.feedback_entries for all
  to authenticated
  using (exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin))
  with check (exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin));

-- ----------------------------------------------------------------------------
-- 17. EMPLOYEE_PROFILE_DETAILS — também já existe em produção, com RLS
--     ativado e as políticas "profile_details_select_own_or_admin" (SELECT,
--     mesmo padrão "própria linha OU admin" acima) e
--     "profile_details_admin_write" (ALL, somente admin) confirmadas em
--     2026-09-16 — mesmo padrão de segurança das demais tabelas deste
--     arquivo.
--
--     PENDENTE: as colunas exatas dessa tabela ainda não foram copiadas para
--     este arquivo (o acesso ao SQL Editor caiu no meio da revisão). Antes de
--     usar este arquivo para recriar o banco do zero, rode no SQL Editor do
--     Supabase e cole o resultado aqui:
--
--   select column_name, data_type, column_default, is_nullable
--   from information_schema.columns
--   where table_name = 'employee_profile_details'
--   order by ordinal_position;
-- ----------------------------------------------------------------------------

-- ----------------------------------------------------------------------------
-- 18. FÉRIAS — aprovação (pendente / aprovada / recusada)
-- ----------------------------------------------------------------------------
-- Regra do escritório: férias de MAIS DE 5 DIAS ÚTEIS precisam ser autorizadas
-- previamente. A regra é imposta aqui no banco (gatilho), e não só na tela,
-- porque a política "vacations_update_own" deixa cada pessoa editar a própria
-- linha e, sem o gatilho, alguém conseguiria se autoaprovar pela API.

alter table public.vacations
  add column if not exists status text not null default 'approved',
  add column if not exists decided_by uuid references public.profiles (id) on delete set null,
  add column if not exists decided_at timestamptz;

alter table public.vacations drop constraint if exists vacations_status_check;
alter table public.vacations
  add constraint vacations_status_check check (status in ('pending', 'approved', 'rejected'));

-- Páscoa (mesmo algoritmo de Meeus/Jones/Butcher usado em app.js).
create or replace function public.br_easter(y int)
returns date
language plpgsql
immutable
as $$
declare
  a int; b int; c int; d int; e int; f int; g int; h int; i int; k int; l int; m int;
  mo int; dy int;
begin
  a := y % 19;
  b := y / 100;
  c := y % 100;
  d := b / 4;
  e := b % 4;
  f := (b + 8) / 25;
  g := (b - f + 1) / 3;
  h := (19 * a + b - d - g + 15) % 30;
  i := c / 4;
  k := c % 4;
  l := (32 + 2 * e + 2 * i - h - k) % 7;
  m := (a + 11 * h + 22 * l) / 451;
  mo := (h + l - 7 * m + 114) / 31;
  dy := ((h + l - 7 * m + 114) % 31) + 1;
  return make_date(y, mo, dy);
end;
$$;

-- Feriado nacional (mesma lista de app.js: getBrazilHolidayEntries) OU data
-- cadastrada em public.holidays (recesso, feriado municipal etc.).
create or replace function public.br_is_holiday(d date)
returns boolean
language sql
stable
as $$
  select
    ((extract(month from d))::int, (extract(day from d))::int) in
      ((1, 1), (4, 21), (5, 1), (9, 7), (10, 12), (11, 2), (11, 15), (11, 20), (12, 25))
    or d in (
      public.br_easter((extract(year from d))::int) - 48,
      public.br_easter((extract(year from d))::int) - 47,
      public.br_easter((extract(year from d))::int) - 2,
      public.br_easter((extract(year from d))::int) + 60
    )
    or exists (select 1 from public.holidays h where h.date = d);
$$;

-- Dias úteis entre duas datas (inclusive): sem sábado/domingo nem feriados.
create or replace function public.br_business_days(s date, e date)
returns int
language sql
stable
as $$
  select count(*)::int
  from generate_series(s::timestamp, e::timestamp, interval '1 day') as g(d)
  where extract(isodow from g.d) < 6
    and not public.br_is_holiday(g.d::date);
$$;

-- Gatilho: define/protege o status conforme quem está agindo.
create or replace function public.vacations_enforce_approval()
returns trigger
language plpgsql
security definer set search_path = public
as $$
declare
  actor_is_admin boolean := false;
  days int;
begin
  -- Alterações feitas direto no SQL Editor (sem usuário autenticado) passam livres.
  if auth.role() is distinct from 'authenticated' then
    return new;
  end if;

  select coalesce(p.is_admin, false) into actor_is_admin
  from public.profiles p
  where p.id = auth.uid();

  if actor_is_admin then
    -- Administrador decide: registra quem e quando ao aprovar/recusar.
    if tg_op = 'UPDATE' and new.status is distinct from old.status then
      if new.status in ('approved', 'rejected') then
        new.decided_by := auth.uid();
        new.decided_at := now();
      else
        new.decided_by := null;
        new.decided_at := null;
      end if;
    end if;
    return new;
  end if;

  -- Pessoa comum: nunca decide o próprio status.
  if tg_op = 'INSERT'
     or new.start_date is distinct from old.start_date
     or new.end_date is distinct from old.end_date then
    days := public.br_business_days(new.start_date, new.end_date);
    new.status := case when days > 5 then 'pending' else 'approved' end;
    new.decided_by := null;
    new.decided_at := null;
  else
    new.status := old.status;
    new.decided_by := old.decided_by;
    new.decided_at := old.decided_at;
  end if;

  return new;
end;
$$;

drop trigger if exists trg_vacations_enforce_approval on public.vacations;
create trigger trg_vacations_enforce_approval
  before insert or update on public.vacations
  for each row execute procedure public.vacations_enforce_approval();

-- Administradores podem aprovar/recusar (UPDATE) qualquer férias.
drop policy if exists "vacations_admin_update" on public.vacations;
create policy "vacations_admin_update"
  on public.vacations for update
  to authenticated
  using (exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin))
  with check (exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin));

-- ----------------------------------------------------------------------------
-- 19. FSA ESTUDOS — encontros (FSA Talks / FSA Debates) e seus materiais
-- ----------------------------------------------------------------------------
-- Encontros: só administradores cadastram/editam/removem; todos os logados leem.
-- Materiais: qualquer pessoa logada anexa; cada um remove o que enviou e
-- administradores removem qualquer um. Arquivos ficam no bucket PRIVADO "study",
-- dentro de uma pasta com o id de quem enviou, e são abertos por link temporário.

create table if not exists public.study_sessions (
  id bigint generated always as identity primary key,
  kind text not null check (kind in ('talk', 'debate')),
  title text not null check (char_length(title) between 1 and 200),
  description text check (description is null or char_length(description) <= 5000),
  session_date date not null,
  session_time time,
  location text check (location is null or char_length(location) <= 200),
  presenter_id uuid references public.profiles (id) on delete set null,
  summary text check (summary is null or char_length(summary) <= 10000),
  created_by uuid references public.profiles (id) on delete set null default auth.uid(),
  created_at timestamptz not null default now()
);

create index if not exists study_sessions_date_idx on public.study_sessions (session_date);

alter table public.study_sessions enable row level security;

drop policy if exists "study_sessions_select_authenticated" on public.study_sessions;
create policy "study_sessions_select_authenticated"
  on public.study_sessions for select
  to authenticated
  using (true);

drop policy if exists "study_sessions_admin_write" on public.study_sessions;
create policy "study_sessions_admin_write"
  on public.study_sessions for all
  to authenticated
  using (exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin))
  with check (exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin));

create table if not exists public.study_materials (
  id bigint generated always as identity primary key,
  session_id bigint not null references public.study_sessions (id) on delete cascade,
  title text not null check (char_length(title) between 1 and 200),
  category text not null default 'reading_required'
    check (category in ('reading_required', 'reading_optional', 'presentation', 'other')),
  storage_path text,
  file_name text,
  url text check (url is null or url ~* '^https?://'),
  created_by uuid references public.profiles (id) on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  check (storage_path is not null or url is not null)
);

create index if not exists study_materials_session_idx on public.study_materials (session_id);

alter table public.study_materials enable row level security;

drop policy if exists "study_materials_select_authenticated" on public.study_materials;
create policy "study_materials_select_authenticated"
  on public.study_materials for select
  to authenticated
  using (true);

-- Quem anexa precisa constar como autor e só pode apontar para a própria pasta.
drop policy if exists "study_materials_insert_own" on public.study_materials;
create policy "study_materials_insert_own"
  on public.study_materials for insert
  to authenticated
  with check (
    created_by = auth.uid()
    and (storage_path is null or storage_path like auth.uid()::text || '/%')
  );

drop policy if exists "study_materials_delete_own_or_admin" on public.study_materials;
create policy "study_materials_delete_own_or_admin"
  on public.study_materials for delete
  to authenticated
  using (
    created_by = auth.uid()
    or exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin)
  );

-- Bucket privado: até 50 MB por arquivo; só PDF, Word, PowerPoint e Excel.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'study', 'study', false, 52428800,
  array[
    'application/pdf',
    'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.ms-powerpoint',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    'application/vnd.ms-excel',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  ]
)
on conflict (id) do nothing;

drop policy if exists "study_bucket_select_authenticated" on storage.objects;
create policy "study_bucket_select_authenticated"
  on storage.objects for select
  to authenticated
  using (bucket_id = 'study');

drop policy if exists "study_bucket_insert_own_folder" on storage.objects;
create policy "study_bucket_insert_own_folder"
  on storage.objects for insert
  to authenticated
  with check (
    bucket_id = 'study'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

drop policy if exists "study_bucket_delete_own_or_admin" on storage.objects;
create policy "study_bucket_delete_own_or_admin"
  on storage.objects for delete
  to authenticated
  using (
    bucket_id = 'study'
    and (
      (storage.foldername(name))[1] = auth.uid()::text
      or exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin)
    )
  );

-- ----------------------------------------------------------------------------
-- 20. PERMISSÕES EXPLÍCITAS (GRANT) PARA A DATA API DO SUPABASE
-- ----------------------------------------------------------------------------
-- A partir de 30/10/2026 o Supabase deixa de conceder acesso automático à
-- Data API (supabase-js, PostgREST, GraphQL) a tabelas NOVAS do schema public.
-- As tabelas que já existiam em produção mantêm as permissões que tinham, mas
-- quem recriar o banco a partir deste arquivo (projeto novo, branch de
-- preview, "supabase db reset") precisa destes GRANTs, senão a API responde
-- "permission denied".
--
-- Só o papel "authenticated" (pessoas logadas no Hub) e o "service_role"
-- precisam de acesso. O papel "anon" fica de fora de propósito: o Hub exige
-- login, e quem decide o que cada pessoa vê continua sendo a RLS (políticas
-- acima). O GRANT só abre a porta da API; a RLS controla linha a linha.
--
-- REGRA PARA O FUTURO: toda tabela nova do Hub deve trazer o seu GRANT no
-- mesmo bloco que a cria, por exemplo:
--   grant select, insert, update, delete on table public.nova_tabela to authenticated;
--   grant all on table public.nova_tabela to service_role;

-- OBS: a tabela public.employee_profile_details (dados do perfil: admissão,
-- saldo de férias manual e feedbacks) não é criada neste arquivo. Em um banco
-- novo, dê a ela os mesmos GRANTs (authenticated: select, insert, update,
-- delete; service_role: all) no mesmo bloco que a criar.

grant select, insert, update, delete on table
  public.profiles,
  public.feedback_entries,
  public.homeoffice_entries,
  public.vacations,
  public.holidays,
  public.office_settings,
  public.intern_assignments,
  public.manuals,
  public.announcements,
  public.study_sessions,
  public.study_materials
to authenticated;

grant all on table
  public.profiles,
  public.feedback_entries,
  public.homeoffice_entries,
  public.vacations,
  public.holidays,
  public.office_settings,
  public.intern_assignments,
  public.manuals,
  public.announcements,
  public.study_sessions,
  public.study_materials
to service_role;


-- ----------------------------------------------------------------------------
-- 21. ENDURECIMENTO: nada para quem não está logado (papel "anon")
-- ----------------------------------------------------------------------------
-- O Hub só é usado por pessoas logadas (papel "authenticated"). O papel "anon"
-- (quem usa a chave pública sem estar logado) não precisa de acesso a nenhuma
-- tabela, e as funções de gatilho abaixo não devem ser executáveis por ninguém
-- além do próprio banco (o Postgres só checa EXECUTE ao CRIAR o gatilho).
-- Aplicado em produção em 30/10/2026.

revoke all on all tables in schema public from anon;
revoke all on all sequences in schema public from anon;

revoke execute on function
  public.handle_new_user(),
  public.prevent_self_privilege_escalation(),
  public.notify_announcement_webhook(),
  public.vacations_enforce_approval()
from public, anon, authenticated;

-- Em bancos novos, rode esta seção DEPOIS de criar todas as funções e tabelas.


-- ----------------------------------------------------------------------------
-- 22. PEDIDOS INTERNOS (TI, compras, reembolso, abono de falta)
-- ----------------------------------------------------------------------------
-- Cada pessoa abre pedidos e vê só os PRÓPRIOS; administradores veem e tratam
-- todos. Não há autoaprovação: só administradores têm política de UPDATE e o
-- INSERT exige status "pending" sem decisão. Comprovantes ficam no bucket
-- PRIVADO "requests" (só o dono e administradores).

create table if not exists public.internal_requests (
  id bigint generated always as identity primary key,
  kind text not null check (kind in ('ti', 'compras', 'reembolso', 'abono')),
  title text not null check (char_length(title) between 1 and 200),
  description text check (description is null or char_length(description) <= 5000),
  amount numeric(12, 2) check (amount is null or (amount > 0 and amount < 10000000)),
  start_date date,
  end_date date,
  status text not null default 'pending'
    check (status in ('pending', 'approved', 'rejected', 'done')),
  decision_note text check (decision_note is null or char_length(decision_note) <= 1000),
  attachment_path text,
  attachment_name text check (attachment_name is null or char_length(attachment_name) <= 255),
  user_id uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  decided_by uuid references public.profiles (id) on delete set null,
  decided_at timestamptz,
  created_at timestamptz not null default now(),
  check (kind <> 'abono' or start_date is not null),
  check (end_date is null or (start_date is not null and end_date >= start_date)),
  check (kind <> 'reembolso' or amount is not null)
);

create index if not exists internal_requests_user_idx on public.internal_requests (user_id, created_at desc);
create index if not exists internal_requests_status_idx on public.internal_requests (status, created_at desc);
create index if not exists internal_requests_absence_idx
  on public.internal_requests (kind, status, start_date) where kind = 'abono';

alter table public.internal_requests enable row level security;

drop policy if exists "requests_select_own_or_admin" on public.internal_requests;
create policy "requests_select_own_or_admin"
  on public.internal_requests for select
  to authenticated
  using (
    user_id = auth.uid()
    or exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin)
  );

drop policy if exists "requests_insert_own_pending" on public.internal_requests;
create policy "requests_insert_own_pending"
  on public.internal_requests for insert
  to authenticated
  with check (
    user_id = auth.uid()
    and status = 'pending'
    and decided_by is null
    and decided_at is null
    and decision_note is null
    and (attachment_path is null or attachment_path like auth.uid()::text || '/%')
  );

drop policy if exists "requests_admin_update" on public.internal_requests;
create policy "requests_admin_update"
  on public.internal_requests for update
  to authenticated
  using (exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin))
  with check (exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin));

drop policy if exists "requests_delete_own_pending_or_admin" on public.internal_requests;
create policy "requests_delete_own_pending_or_admin"
  on public.internal_requests for delete
  to authenticated
  using (
    (user_id = auth.uid() and status = 'pending')
    or exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin)
  );

-- Carimba quem decidiu e quando sempre que o status muda.
create or replace function public.requests_stamp_decision()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.status is distinct from old.status then
    new.decided_at := now();
    if auth.uid() is not null then
      new.decided_by := auth.uid();
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_requests_stamp_decision on public.internal_requests;
create trigger trg_requests_stamp_decision
  before update on public.internal_requests
  for each row execute function public.requests_stamp_decision();

revoke execute on function public.requests_stamp_decision() from public, anon, authenticated;

grant select, insert, update, delete on table public.internal_requests to authenticated;
grant all on table public.internal_requests to service_role;

-- Bucket privado de comprovantes: até 10 MB; PDF e imagens.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'requests', 'requests', false, 10485760,
  array['application/pdf', 'image/jpeg', 'image/png', 'image/webp']
)
on conflict (id) do nothing;

drop policy if exists "requests_bucket_select_own_or_admin" on storage.objects;
create policy "requests_bucket_select_own_or_admin"
  on storage.objects for select
  to authenticated
  using (
    bucket_id = 'requests'
    and (
      (storage.foldername(name))[1] = auth.uid()::text
      or exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin)
    )
  );

drop policy if exists "requests_bucket_insert_own_folder" on storage.objects;
create policy "requests_bucket_insert_own_folder"
  on storage.objects for insert
  to authenticated
  with check (
    bucket_id = 'requests'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

drop policy if exists "requests_bucket_delete_own_or_admin" on storage.objects;
create policy "requests_bucket_delete_own_or_admin"
  on storage.objects for delete
  to authenticated
  using (
    bucket_id = 'requests'
    and (
      (storage.foldername(name))[1] = auth.uid()::text
      or exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin)
    )
  );

-- ----------------------------------------------------------------------------
-- 23. FUNÇÕES SEGURAS PARA O CALENDÁRIO E OS ANOS DE CASA
-- ----------------------------------------------------------------------------
-- Pedidos e ficha do funcionário são restritos (dono e administradores). Estas
-- funções expõem a TODOS os logados só o mínimo necessário:
--  * team_absences: quem tem abono de falta aprovado e em quais datas (sem
--    motivo, valor ou anexo) — para o calendário da equipe;
--  * work_anniversaries: nome, data do aniversário de casa e anos completos de
--    quem faz no período. Isso revela o mês/dia de admissão e, somando os anos,
--    a data de admissão de quem faz aniversário de casa naquele mês.

create or replace function public.team_absences(d_from date, d_to date)
returns table (user_id uuid, kind text, start_date date, end_date date)
language sql
stable
security definer
set search_path = public
as $$
  select r.user_id, r.kind, r.start_date, coalesce(r.end_date, r.start_date)
  from public.internal_requests r
  where r.kind = 'abono'
    and r.status in ('approved', 'done')
    and r.start_date <= d_to
    and coalesce(r.end_date, r.start_date) >= d_from
$$;

create or replace function public.work_anniversaries(d_from date, d_to date)
returns table (user_id uuid, full_name text, anniversary date, years int)
language sql
stable
security definer
set search_path = public
as $$
  select
    p.id,
    coalesce(nullif(p.full_name, ''), split_part(p.email, '@', 1)),
    a.anniv,
    y.yr - extract(year from d.hire_date)::int
  from public.employee_profile_details d
  join public.profiles p on p.id = d.user_id
  cross join lateral generate_series(extract(year from d_from)::int, extract(year from d_to)::int) as y(yr)
  cross join lateral (
    select make_date(
      y.yr,
      extract(month from d.hire_date)::int,
      least(
        extract(day from d.hire_date)::int,
        extract(day from (date_trunc('month', make_date(y.yr, extract(month from d.hire_date)::int, 1))
                          + interval '1 month - 1 day'))::int
      )
    ) as anniv
  ) a
  where d.hire_date is not null
    and y.yr > extract(year from d.hire_date)::int
    and a.anniv between d_from and d_to
  order by a.anniv, 2
$$;

revoke all on function public.team_absences(date, date) from public, anon;
revoke all on function public.work_anniversaries(date, date) from public, anon;
grant execute on function public.team_absences(date, date) to authenticated, service_role;
grant execute on function public.work_anniversaries(date, date) to authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 24. PADRÃO PARA TABELAS NOVAS: NADA PARA O PAPEL "anon"
-- ----------------------------------------------------------------------------
-- O Supabase ainda concede acesso ao "anon" por padrão em tabelas criadas pelo
-- SQL Editor. Aplicado em produção em 30/10/2026: revoga o acesso da tabela
-- internal_requests e muda o padrão do schema public para tabelas e sequências
-- futuras (criadas pelo mesmo papel que roda o SQL Editor).

revoke all on table public.internal_requests from anon;
alter default privileges in schema public revoke all on tables from anon;
alter default privileges in schema public revoke all on sequences from anon;

-- ----------------------------------------------------------------------------
-- 25. REMOÇÃO DO ABONO DE FALTA DOS PEDIDOS INTERNOS
-- ----------------------------------------------------------------------------
-- Os pedidos passam a ter apenas TI, compras e reembolso. Substitui a função
-- team_absences (seção 23) e o tipo "abono" da seção 22. As colunas start_date e
-- end_date continuam na tabela, sem uso. Aplicado em produção após conferir que
-- não havia pedidos do tipo abono.

drop function if exists public.team_absences(date, date);
drop index if exists public.internal_requests_absence_idx;
alter table public.internal_requests drop constraint if exists internal_requests_kind_check;
alter table public.internal_requests
  add constraint internal_requests_kind_check check (kind in ('ti', 'compras', 'reembolso'));

-- ----------------------------------------------------------------------------
-- 26. COMERCIAL (CRM) — leads, propostas, histórico, scripts e metas
-- ----------------------------------------------------------------------------
-- Tudo aqui é visível e editável SOMENTE por administradores (is_admin) — as
-- políticas de RLS abaixo são a trava real; esconder o botão no app é só
-- conveniência. Nenhuma tabela é exposta ao papel "anon".
-- As propostas enviadas ficam no bucket PRIVADO "crm" (só administradores).
-- (Depois de 30/10/2026 tabelas novas precisam de GRANT explícito; ver seção 20.)

-- Leads (mesmos campos da planilha CRM_FSA, mais "trilha" e "motivo da recusa").
create table if not exists public.crm_leads (
  id bigint generated always as identity primary key,
  company text not null check (char_length(company) between 1 and 200),
  contact_name text check (contact_name is null or char_length(contact_name) <= 200),
  contact_info text check (contact_info is null or char_length(contact_info) <= 1000),
  city text check (city is null or char_length(city) <= 120),
  source text check (source is null or char_length(source) <= 80),
  sector text check (sector is null or char_length(sector) <= 80),
  product text check (product is null or char_length(product) <= 120),
  track text check (track is null or track in ('urgente', 'consultivo')),
  stage text not null default 'Lead Gerado' check (stage in (
    'Lead Gerado', 'Tentativa de Contato', 'Lead qualificado', 'Agendamento',
    'Diagnóstico realizado', 'Proposta enviada', 'Contrato fechado', 'Atendimento recusado'
  )),
  created_on date not null default current_date,
  meeting_date date,
  closed_date date,
  value numeric(12, 2) check (value is null or (value >= 0 and value < 100000000)),
  owner_id uuid references public.profiles (id) on delete set null,
  follow_up_date date,
  last_update text check (last_update is null or char_length(last_update) <= 1000),
  notes text check (notes is null or char_length(notes) <= 5000),
  lost_reason text check (lost_reason is null or char_length(lost_reason) <= 120),
  created_by uuid default auth.uid() references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists crm_leads_stage_idx on public.crm_leads (stage);
create index if not exists crm_leads_followup_idx on public.crm_leads (follow_up_date) where follow_up_date is not null;
create index if not exists crm_leads_owner_idx on public.crm_leads (owner_id);

-- Propostas enviadas (várias por lead, cada uma com valor, data, situação e arquivo).
create table if not exists public.crm_proposals (
  id bigint generated always as identity primary key,
  lead_id bigint not null references public.crm_leads (id) on delete cascade,
  title text not null check (char_length(title) between 1 and 200),
  fee_type text check (fee_type is null or fee_type in ('pontual', 'mensal', 'exito', 'misto')),
  value numeric(12, 2) not null check (value > 0 and value < 100000000),
  sent_on date not null default current_date,
  status text not null default 'enviada' check (status in ('enviada', 'aceita', 'recusada')),
  notes text check (notes is null or char_length(notes) <= 2000),
  attachment_path text,
  attachment_name text check (attachment_name is null or char_length(attachment_name) <= 255),
  created_by uuid default auth.uid() references public.profiles (id) on delete set null,
  created_at timestamptz not null default now()
);

create index if not exists crm_proposals_lead_idx on public.crm_proposals (lead_id, sent_on desc);

-- Histórico de etapas (preenchido por gatilho; ninguém precisa enviar nada).
create table if not exists public.crm_stage_log (
  id bigint generated always as identity primary key,
  lead_id bigint not null references public.crm_leads (id) on delete cascade,
  from_stage text,
  to_stage text not null,
  changed_by uuid default auth.uid() references public.profiles (id) on delete set null,
  changed_at timestamptz not null default now()
);

create index if not exists crm_stage_log_lead_idx on public.crm_stage_log (lead_id, changed_at desc);

-- Scripts de mensagem (abertura, ligação, transição, pós-venda).
create table if not exists public.crm_scripts (
  id bigint generated always as identity primary key,
  category text not null check (category in ('abertura', 'ligacao', 'transicao', 'posvenda')),
  title text not null check (char_length(title) between 1 and 200),
  body text not null default '' check (char_length(body) <= 5000),
  sort_order int not null default 0,
  created_by uuid default auth.uid() references public.profiles (id) on delete set null,
  created_at timestamptz not null default now()
);

-- Configurações do comercial (hoje: as metas). Um registro por chave.
create table if not exists public.crm_settings (
  key text primary key check (char_length(key) <= 60),
  value jsonb not null,
  updated_by uuid default auth.uid() references public.profiles (id) on delete set null,
  updated_at timestamptz not null default now()
);

-- Antes de gravar: carimba "atualizado em" e preenche a data de fechamento quando
-- o lead vira "Contrato fechado" sem data.
create or replace function public.crm_leads_before_write()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.updated_at := now();
  if new.stage = 'Contrato fechado' and new.closed_date is null then
    new.closed_date := current_date;
  end if;
  return new;
end;
$$;

-- Depois de gravar: registra a mudança de etapa no histórico.
create or replace function public.crm_leads_log_stage()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'INSERT' then
    insert into public.crm_stage_log (lead_id, from_stage, to_stage) values (new.id, null, new.stage);
  elsif new.stage is distinct from old.stage then
    insert into public.crm_stage_log (lead_id, from_stage, to_stage) values (new.id, old.stage, new.stage);
  end if;
  return null;
end;
$$;

drop trigger if exists trg_crm_leads_before_write on public.crm_leads;
create trigger trg_crm_leads_before_write
  before insert or update on public.crm_leads
  for each row execute function public.crm_leads_before_write();

drop trigger if exists trg_crm_leads_log_stage on public.crm_leads;
create trigger trg_crm_leads_log_stage
  after insert or update on public.crm_leads
  for each row execute function public.crm_leads_log_stage();

revoke execute on function public.crm_leads_before_write() from public, anon, authenticated;
revoke execute on function public.crm_leads_log_stage() from public, anon, authenticated;

-- RLS: somente administradores, em todas as operações.
alter table public.crm_leads enable row level security;
alter table public.crm_proposals enable row level security;
alter table public.crm_stage_log enable row level security;
alter table public.crm_scripts enable row level security;
alter table public.crm_settings enable row level security;

drop policy if exists "crm_leads_admin_all" on public.crm_leads;
create policy "crm_leads_admin_all" on public.crm_leads for all to authenticated
  using (exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin))
  with check (exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin));

drop policy if exists "crm_proposals_admin_all" on public.crm_proposals;
create policy "crm_proposals_admin_all" on public.crm_proposals for all to authenticated
  using (exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin))
  with check (exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin));

drop policy if exists "crm_scripts_admin_all" on public.crm_scripts;
create policy "crm_scripts_admin_all" on public.crm_scripts for all to authenticated
  using (exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin))
  with check (exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin));

drop policy if exists "crm_settings_admin_all" on public.crm_settings;
create policy "crm_settings_admin_all" on public.crm_settings for all to authenticated
  using (exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin))
  with check (exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin));

-- O histórico é só leitura pelo app (o gatilho é quem escreve).
drop policy if exists "crm_stage_log_admin_select" on public.crm_stage_log;
create policy "crm_stage_log_admin_select" on public.crm_stage_log for select to authenticated
  using (exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin));

grant select, insert, update, delete on table public.crm_leads, public.crm_proposals,
  public.crm_scripts, public.crm_settings to authenticated;
grant select on table public.crm_stage_log to authenticated;
grant all on table public.crm_leads, public.crm_proposals, public.crm_stage_log,
  public.crm_scripts, public.crm_settings to service_role;
revoke all on table public.crm_leads, public.crm_proposals, public.crm_stage_log,
  public.crm_scripts, public.crm_settings from anon;

-- Bucket privado das propostas: até 20 MB; PDF, Word e imagens.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'crm', 'crm', false, 20971520,
  array[
    'application/pdf',
    'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'image/jpeg', 'image/png', 'image/webp'
  ]
)
on conflict (id) do nothing;

drop policy if exists "crm_bucket_admin_select" on storage.objects;
create policy "crm_bucket_admin_select" on storage.objects for select to authenticated
  using (bucket_id = 'crm' and exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin));

drop policy if exists "crm_bucket_admin_insert" on storage.objects;
create policy "crm_bucket_admin_insert" on storage.objects for insert to authenticated
  with check (bucket_id = 'crm' and exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin));

drop policy if exists "crm_bucket_admin_delete" on storage.objects;
create policy "crm_bucket_admin_delete" on storage.objects for delete to authenticated
  using (bucket_id = 'crm' and exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin));

-- Metas do CRM: faturamento e novos clientes por mês; novos leads e novas
-- reuniões por semana. Os valores reais ficam só no banco (tela de metas do
-- CRM) e NÃO devem ser escritos neste arquivo, que é público.
insert into public.crm_settings (key, value)
values ('goals', '{"revenue_month": 0, "clients_month": 0, "leads_week": 0, "meetings_week": 0}'::jsonb)
on conflict (key) do nothing;

-- ----------------------------------------------------------------------------
-- 27. ANOS DE CASA — e-mail diário para os administradores
-- ----------------------------------------------------------------------------
-- Os anos de casa deixaram de aparecer para a equipe toda (tela inicial e aba
-- Aniversários). Cada pessoa vê o próprio tempo de casa em "Meu perfil" e os
-- administradores recebem um e-mail no dia do aniversário de casa, enviado pela
-- Edge Function "work-anniversary-email" (Microsoft Graph, mesmas credenciais do
-- Azure da função notify-announcement). Código da função: _db/work-anniversary-email.ts.

-- Registro de quem já gerou e-mail em cada data (evita e-mail em duplicidade).
create table if not exists public.anniversary_email_log (
  user_id uuid not null references public.profiles (id) on delete cascade,
  anniversary date not null,
  sent_at timestamptz not null default now(),
  primary key (user_id, anniversary)
);

alter table public.anniversary_email_log enable row level security;
-- Sem políticas de propósito: só a Edge Function (service_role) acessa.
revoke all on table public.anniversary_email_log from anon, authenticated;
grant select, insert, delete on table public.anniversary_email_log to service_role;

-- work_anniversaries passa a ser chamável só pela Edge Function: antes qualquer
-- pessoa logada podia consultar os anos de casa da equipe pelo app.
revoke execute on function public.work_anniversaries(date, date) from authenticated;

-- Agendamento: todo dia às 11:00 UTC (8h em Brasília) chama a função, que só
-- envia e-mail quando há aniversário de casa no dia. A função fica com "Verify
-- JWT" desligado (o projeto usa chaves publishable); ela é idempotente, só
-- escreve para administradores e responde apenas com contagens.
create extension if not exists pg_cron;

select cron.schedule(
  'work-anniversary-email',
  '0 11 * * *',
  $cron$
  select net.http_post(
    url := 'https://xxielcplccjklkmyqbxx.supabase.co/functions/v1/work-anniversary-email',
    headers := jsonb_build_object('Content-Type', 'application/json'),
    body := '{}'::jsonb
  );
  $cron$
);

-- ----------------------------------------------------------------------------
-- 28. DESLIGAMENTO DE PESSOAS — marcador "desligada em" (histórico preservado)
-- ----------------------------------------------------------------------------
-- Quando alguém sai do escritório NADA é apagado: férias, feedbacks e ficha
-- ficam guardados. O marcador profiles.left_at (data do desligamento) faz o app
-- esconder a pessoa das listas, calendários, aniversários e e-mails, e a função
-- work_anniversaries deixa de considerá-la. O login é bloqueado à parte, em
-- Supabase > Authentication > Users > "Ban user". Para reativar: left_at = null
-- e remover o bloqueio.
--
-- Para desligar outra pessoa no futuro:
--   update public.profiles set left_at = 'AAAA-MM-DD' where email = '...';
-- e bloquear o login dela no painel do Supabase.

alter table public.profiles add column if not exists left_at date;

-- Só administrador (ou o SQL Editor / service_role) altera left_at.
create or replace function public.protect_profile_left_at()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.left_at is distinct from old.left_at
     and auth.uid() is not null
     and not exists (select 1 from public.profiles a where a.id = auth.uid() and a.is_admin) then
    raise exception 'Somente administradores podem alterar a data de desligamento.';
  end if;
  return new;
end;
$$;

drop trigger if exists protect_profile_left_at on public.profiles;
create trigger protect_profile_left_at
  before update on public.profiles
  for each row execute function public.protect_profile_left_at();

-- Aniversários de casa: ignora quem já foi desligado.
create or replace function public.work_anniversaries(d_from date, d_to date)
returns table (user_id uuid, full_name text, anniversary date, years int)
language sql
stable
security definer
set search_path = public
as $$
  select
    p.id,
    coalesce(nullif(p.full_name, ''), split_part(p.email, '@', 1)),
    a.anniv,
    y.yr - extract(year from d.hire_date)::int
  from public.employee_profile_details d
  join public.profiles p on p.id = d.user_id
  cross join lateral generate_series(extract(year from d_from)::int, extract(year from d_to)::int) as y(yr)
  cross join lateral (
    select make_date(
      y.yr,
      extract(month from d.hire_date)::int,
      least(
        extract(day from d.hire_date)::int,
        extract(day from (date_trunc('month', make_date(y.yr, extract(month from d.hire_date)::int, 1))
                          + interval '1 month - 1 day'))::int
      )
    ) as anniv
  ) a
  where d.hire_date is not null
    and p.left_at is null
    and y.yr > extract(year from d.hire_date)::int
    and a.anniv between d_from and d_to
  order by a.anniv, 2
$$;

revoke all on function public.work_anniversaries(date, date) from public, anon, authenticated;
grant execute on function public.work_anniversaries(date, date) to service_role;

-- Desligamentos são registrados direto no banco (SQL Editor), sem constar neste
-- arquivo público. Modelo:
--   update public.profiles set left_at = 'AAAA-MM-DD' where email = 'pessoa@feijosouza.com.br';

-- ----------------------------------------------------------------------------
-- 29. FEEDBACK PARA ESTAGIÁRIAS DADO POR ADVOGADOS — lista "quem pode dar feedback a quem"
-- ----------------------------------------------------------------------------
-- Até aqui só administradores criavam e liam feedbacks (feedback_entries). Agora
-- existe a tabela feedback_givers (giver_id = quem escreve, intern_id = sobre quem).
-- Quem está na lista para uma pessoa pode, SOMENTE sobre essa pessoa:
--   * ler todos os feedbacks dela (inclusive os escritos por administradores);
--   * criar feedback (sempre em seu próprio nome: created_by = auth.uid());
--   * remover apenas os feedbacks que ela mesma escreveu.
-- A própria pessoa avaliada continua lendo os feedbacks sobre si (política antiga).
-- Administradores continuam com acesso total. Quem entra na lista só muda por
-- administrador (tela do Hub não existe; usar o SQL Editor):
--   insert into public.feedback_givers (giver_id, intern_id) values ('<id advogado>', '<id estagiária>');
--   delete from public.feedback_givers where giver_id = '<id>' and intern_id = '<id>';

create table if not exists public.feedback_givers (
  giver_id uuid not null references public.profiles (id) on delete cascade,
  intern_id uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (giver_id, intern_id),
  check (giver_id <> intern_id)
);

alter table public.feedback_givers enable row level security;
revoke all on table public.feedback_givers from anon, authenticated;
grant select, insert, update, delete on table public.feedback_givers to authenticated;
grant all on table public.feedback_givers to service_role;

drop policy if exists "feedback_givers_select" on public.feedback_givers;
create policy "feedback_givers_select" on public.feedback_givers
  for select to authenticated
  using (
    giver_id = auth.uid()
    or exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin)
  );

drop policy if exists "feedback_givers_admin_write" on public.feedback_givers;
create policy "feedback_givers_admin_write" on public.feedback_givers
  for all to authenticated
  using (exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin))
  with check (exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin));

-- feedback_entries: acrescenta as políticas de quem está na lista.
drop policy if exists "feedback_givers_read" on public.feedback_entries;
create policy "feedback_givers_read" on public.feedback_entries
  for select to authenticated
  using (exists (
    select 1 from public.feedback_givers g
    where g.giver_id = auth.uid() and g.intern_id = feedback_entries.user_id
  ));

drop policy if exists "feedback_givers_insert" on public.feedback_entries;
create policy "feedback_givers_insert" on public.feedback_entries
  for insert to authenticated
  with check (
    created_by = auth.uid()
    and exists (
      select 1 from public.feedback_givers g
      where g.giver_id = auth.uid() and g.intern_id = feedback_entries.user_id
    )
  );

drop policy if exists "feedback_givers_delete_own" on public.feedback_entries;
create policy "feedback_givers_delete_own" on public.feedback_entries
  for delete to authenticated
  using (
    created_by = auth.uid()
    and exists (
      select 1 from public.feedback_givers g
      where g.giver_id = auth.uid() and g.intern_id = feedback_entries.user_id
    )
  );

-- Liberações de quem pode dar feedback a quem são feitas direto no banco, sem
-- nomes neste arquivo público. Modelo:
--   insert into public.feedback_givers (giver_id, intern_id)
--   select g.id, i.id from public.profiles g cross join public.profiles i
--   where g.email = 'advogado@feijosouza.com.br' and i.email = 'estagiaria@feijosouza.com.br'
--   on conflict do nothing;


-- ----------------------------------------------------------------------------
-- 30. MEIO PERÍODO NA SEMANA DE PROVA (estagiárias) — Lei 11.788/2008, art. 10, §2º
-- ----------------------------------------------------------------------------
-- Em períodos de avaliação da faculdade a carga horária do estágio é reduzida
-- pelo menos à metade. A estagiária marca direto (sem aprovação) os dias em que
-- fará só meia tarde; todos veem no Calendário e admins/advogados são avisados
-- na tela inicial. Sem comprovante (boa-fé). Só dias úteis de hoje em diante.
create table if not exists public.intern_half_days (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  day date not null,
  created_at timestamptz not null default now(),
  notified_at timestamptz,  -- preenchido pela função half-day-email ao avisar a equipe
  unique (user_id, day),
  constraint intern_half_days_weekday check (extract(isodow from day) between 1 and 5)
);

alter table public.intern_half_days enable row level security;
revoke all on table public.intern_half_days from anon, authenticated;
grant select, insert, delete on table public.intern_half_days to authenticated;
grant all on table public.intern_half_days to service_role;

drop policy if exists "intern_half_days_select_all" on public.intern_half_days;
create policy "intern_half_days_select_all" on public.intern_half_days
  for select to authenticated using (true);

drop policy if exists "intern_half_days_insert_own" on public.intern_half_days;
create policy "intern_half_days_insert_own" on public.intern_half_days
  for insert to authenticated
  with check (
    user_id = auth.uid()
    and day >= (now() at time zone 'America/Sao_Paulo')::date
    and exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_intern)
  );

drop policy if exists "intern_half_days_delete_own" on public.intern_half_days;
create policy "intern_half_days_delete_own" on public.intern_half_days
  for delete to authenticated
  using (
    user_id = auth.uid()
    and day >= (now() at time zone 'America/Sao_Paulo')::date
  );

-- E-mail de aviso (admins e advogados = todas as pessoas ativas que não são
-- estagiárias). A Edge Function "half-day-email" (código em _db/half-day-email.ts)
-- roda de hora em hora no horário comercial, junta as marcações ainda não
-- avisadas (notified_at nulo) e envia UM e-mail. É idempotente: a reserva
-- (notified_at) é atômica e é desfeita se o envio falhar.
select cron.schedule(
  'half-day-email',
  '0 11-21 * * 1-5',
  $cron$
  select net.http_post(
    url := 'https://xxielcplccjklkmyqbxx.supabase.co/functions/v1/half-day-email',
    headers := jsonb_build_object('Content-Type', 'application/json'),
    body := '{}'::jsonb
  );
  $cron$
);

-- Aviso imediato: ao marcar meio período, o banco chama a função half-day-email na
-- hora (o cron de hora em hora continua como reserva caso o envio falhe). A função
-- é idempotente (reserva notified_at) e a falha na chamada nunca bloqueia a marcação.
create or replace function public.intern_half_days_notify()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform net.http_post(
    url := 'https://xxielcplccjklkmyqbxx.supabase.co/functions/v1/half-day-email',
    headers := jsonb_build_object('Content-Type', 'application/json'),
    body := '{}'::jsonb
  );
  return null;
exception when others then
  return null;
end;
$$;

revoke execute on function public.intern_half_days_notify() from public, anon, authenticated;

drop trigger if exists intern_half_days_notify on public.intern_half_days;
create trigger intern_half_days_notify
  after insert on public.intern_half_days
  for each statement execute function public.intern_half_days_notify();

-- =============================================================================
-- 32. Auditoria de segurança (menor privilégio) — aplicado em 24/11/2026
-- Remove permissões que o Hub não usa. Tabelas já têm RLS; isto apenas tira
-- TRUNCATE/TRIGGER/REFERENCES (que a RLS não controla) dos papéis de API.
-- =============================================================================
revoke truncate, trigger, references on all tables in schema public from public, anon, authenticated;
alter default privileges in schema public revoke truncate, trigger, references on tables from anon, authenticated;
revoke execute on function public.protect_profile_left_at() from public, anon, authenticated;

-- =============================================================================
-- 33. Senha interna das Edge Functions de e-mail — aplicado em 24/11/2026
-- As funções half-day-email e work-anniversary-email passaram a exigir o cabeçalho
-- x-hub-secret (variável HUB_FN_SECRET no painel de segredos do Supabase). O valor
-- NÃO fica neste repositório (que é público): ele existe só no painel de segredos e
-- no corpo da função intern_half_days_notify() e dos jobs 1 e 2 do pg_cron.
-- Para recriar: gere um valor aleatório, grave em HUB_FN_SECRET e refaça:
--   (a) create or replace function public.intern_half_days_notify() com
--       headers := jsonb_build_object('Content-Type','application/json','x-hub-secret','<VALOR>')
--   (b) select cron.alter_job(1, command := $c$select net.http_post(url := '.../work-anniversary-email',
--         headers := jsonb_build_object('Content-Type','application/json','x-hub-secret','<VALOR>'), body := '{}'::jsonb);$c$);
--   (c) o mesmo para o job 2 com a URL de half-day-email.
-- Também: login por e-mail do Supabase Auth desligado (o app só usa a Microsoft).
-- =============================================================================

-- ----------------------------------------------------------------------------
-- 34. FINANCEIRO — receitas, despesas por tipo, resultados, metas, distribuições,
--     reservas e bônus
-- ----------------------------------------------------------------------------
-- Tudo aqui é visível e editável SOMENTE por administradores (is_admin). As
-- políticas de RLS são a trava real; esconder o botão no app é só conveniência.
-- Nenhuma tabela é exposta ao papel "anon". Toda inclusão, alteração e exclusão
-- fica registrada em fin_audit_log (gatilho), e o histórico só pode ser lido.
-- Nenhum dado financeiro fica no repositório: os valores vivem só neste banco.
-- (Depois de 30/10/2026 tabelas novas precisam de GRANT explícito; ver seção 20.)

-- Tipos de despesa (categorias).
create table if not exists public.fin_categories (
  id bigint generated always as identity primary key,
  name text not null unique check (char_length(name) between 1 and 80),
  sort_order int not null default 0,
  active boolean not null default true,
  created_at timestamptz not null default now()
);

-- Receitas do mês: "faturado" = projetado, "recebido" = pago pelo cliente.
-- "counted" = entra nos totais (linhas que ficaram fora da soma da planilha original
-- são importadas com counted = false, para os totais baterem com o histórico).
create table if not exists public.fin_revenues (
  id bigint generated always as identity primary key,
  month date not null check (extract(day from month) = 1),
  client text not null check (char_length(client) between 1 and 200),
  billed numeric(14, 2) not null default 0 check (billed >= 0 and billed < 1000000000),
  received numeric(14, 2) not null default 0 check (received >= 0 and received < 1000000000),
  invoice_day smallint check (invoice_day is null or invoice_day between 1 and 31),
  invoice_ok boolean not null default false,
  client_class text check (client_class is null or client_class in ('extraordinario', 'recorrente_fixo', 'recorrente', 'novo')),
  counted boolean not null default true,
  note text check (note is null or char_length(note) <= 1000),
  created_by uuid default auth.uid() references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists fin_revenues_month_idx on public.fin_revenues (month);

-- Despesas do mês: "projetado" e "executado" (pode ser negativo, ex.: devolução).
create table if not exists public.fin_expenses (
  id bigint generated always as identity primary key,
  month date not null check (extract(day from month) = 1),
  description text not null check (char_length(description) between 1 and 200),
  category_id bigint not null references public.fin_categories (id) on delete restrict,
  planned numeric(14, 2) not null default 0 check (planned > -1000000000 and planned < 1000000000),
  executed numeric(14, 2) not null default 0 check (executed > -1000000000 and executed < 1000000000),
  counted boolean not null default true,
  note text check (note is null or char_length(note) <= 1000),
  created_by uuid default auth.uid() references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists fin_expenses_month_idx on public.fin_expenses (month);
create index if not exists fin_expenses_category_idx on public.fin_expenses (category_id);

-- Dados do mês: meta de faturamento e imposto realmente pago (no mês seguinte).
create table if not exists public.fin_months (
  month date primary key check (extract(day from month) = 1),
  revenue_goal numeric(14, 2) check (revenue_goal is null or (revenue_goal >= 0 and revenue_goal < 1000000000)),
  tax_planned_override numeric(14, 2) check (tax_planned_override is null or (tax_planned_override >= 0 and tax_planned_override < 1000000000)),
  tax_received_override numeric(14, 2) check (tax_received_override is null or (tax_received_override >= 0 and tax_received_override < 1000000000)),
  tax_paid numeric(14, 2) check (tax_paid is null or (tax_paid >= 0 and tax_paid < 1000000000)),
  tax_paid_on date,
  note text check (note is null or char_length(note) <= 1000),
  updated_at timestamptz not null default now()
);

-- Distribuições de lucro (por sócio; a data é opcional).
create table if not exists public.fin_distributions (
  id bigint generated always as identity primary key,
  month date not null check (extract(day from month) = 1),
  partner text not null check (char_length(partner) between 1 and 80),
  amount numeric(14, 2) not null check (amount > 0 and amount < 1000000000),
  paid_on date,
  note text check (note is null or char_length(note) <= 1000),
  created_by uuid default auth.uid() references public.profiles (id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists fin_distributions_month_idx on public.fin_distributions (month);

-- Reservas e provisionamentos (saldo de cada reserva no fim do mês).
create table if not exists public.fin_reserves (
  id bigint generated always as identity primary key,
  month date not null check (extract(day from month) = 1),
  name text not null check (char_length(name) between 1 and 120),
  amount numeric(14, 2) not null check (amount > -1000000000 and amount < 1000000000),
  note text check (note is null or char_length(note) <= 1000),
  created_at timestamptz not null default now(),
  unique (month, name)
);

-- Meta anual e projeção mensal por cenário.
create table if not exists public.fin_year_goals (
  year int primary key check (year between 2000 and 2100),
  revenue_goal numeric(14, 2) check (revenue_goal is null or (revenue_goal >= 0 and revenue_goal < 100000000000)),
  margin_goal numeric(5, 4) check (margin_goal is null or (margin_goal >= 0 and margin_goal <= 1)),
  updated_at timestamptz not null default now()
);

create table if not exists public.fin_projections (
  year int not null check (year between 2000 and 2100),
  month_num smallint not null check (month_num between 1 and 12),
  scenario text not null check (scenario in ('estabilidade', 'crescimento', 'meta_bonus')),
  amount numeric(14, 2) not null check (amount >= 0 and amount < 1000000000),
  primary key (year, month_num, scenario)
);

-- Bônus da equipe: notas por critério (0 a 10), multiplicador e valor.
create table if not exists public.fin_bonus (
  id bigint generated always as identity primary key,
  period text not null check (char_length(period) between 1 and 60),
  person text not null check (char_length(person) between 1 and 120),
  base numeric(14, 2) check (base is null or (base >= 0 and base < 1000000000)),
  max_multiple numeric(6, 2) not null default 3 check (max_multiple > 0 and max_multiple <= 20),
  scores jsonb,
  score_notes jsonb,
  financial_part numeric(5, 4) not null default 0.4 check (financial_part >= 0 and financial_part <= 1),
  multiplier numeric(6, 4) check (multiplier is null or (multiplier >= 0 and multiplier <= 20)),
  amount_override numeric(14, 2) check (amount_override is null or (amount_override >= 0 and amount_override < 1000000000)),
  note text check (note is null or char_length(note) <= 1000),
  created_by uuid default auth.uid() references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (period, person)
);

-- Configurações (hoje: alíquota estimada do imposto e parte de cada sócio).
create table if not exists public.fin_settings (
  key text primary key check (char_length(key) <= 60),
  value jsonb not null,
  updated_at timestamptz not null default now()
);

-- Histórico de tudo que mudou (preenchido por gatilho; só leitura pelo app).
create table if not exists public.fin_audit_log (
  id bigint generated always as identity primary key,
  table_name text not null,
  row_id text,
  action text not null,
  old_data jsonb,
  new_data jsonb,
  changed_by uuid,
  changed_at timestamptz not null default now()
);
create index if not exists fin_audit_log_at_idx on public.fin_audit_log (changed_at desc);

-- Carimba "atualizado em" (só nas tabelas que têm essa coluna).
create or replace function public.fin_touch_updated_at()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

-- Registra no histórico toda inclusão, alteração e exclusão.
create or replace function public.fin_audit_row()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  rid text;
begin
  if tg_op = 'DELETE' then
    rid := coalesce(to_jsonb(old)->>'id', to_jsonb(old)->>'month', to_jsonb(old)->>'key', to_jsonb(old)->>'year');
    insert into public.fin_audit_log (table_name, row_id, action, old_data, changed_by)
    values (tg_table_name, rid, tg_op, to_jsonb(old), auth.uid());
    return old;
  elsif tg_op = 'UPDATE' then
    rid := coalesce(to_jsonb(new)->>'id', to_jsonb(new)->>'month', to_jsonb(new)->>'key', to_jsonb(new)->>'year');
    insert into public.fin_audit_log (table_name, row_id, action, old_data, new_data, changed_by)
    values (tg_table_name, rid, tg_op, to_jsonb(old), to_jsonb(new), auth.uid());
    return new;
  else
    rid := coalesce(to_jsonb(new)->>'id', to_jsonb(new)->>'month', to_jsonb(new)->>'key', to_jsonb(new)->>'year');
    insert into public.fin_audit_log (table_name, row_id, action, new_data, changed_by)
    values (tg_table_name, rid, tg_op, to_jsonb(new), auth.uid());
    return new;
  end if;
end;
$$;

revoke execute on function public.fin_touch_updated_at() from public, anon, authenticated;
revoke execute on function public.fin_audit_row() from public, anon, authenticated;

drop trigger if exists trg_fin_revenues_touch on public.fin_revenues;
create trigger trg_fin_revenues_touch before update on public.fin_revenues
  for each row execute function public.fin_touch_updated_at();
drop trigger if exists trg_fin_expenses_touch on public.fin_expenses;
create trigger trg_fin_expenses_touch before update on public.fin_expenses
  for each row execute function public.fin_touch_updated_at();
drop trigger if exists trg_fin_months_touch on public.fin_months;
create trigger trg_fin_months_touch before update on public.fin_months
  for each row execute function public.fin_touch_updated_at();
drop trigger if exists trg_fin_year_goals_touch on public.fin_year_goals;
create trigger trg_fin_year_goals_touch before update on public.fin_year_goals
  for each row execute function public.fin_touch_updated_at();
drop trigger if exists trg_fin_bonus_touch on public.fin_bonus;
create trigger trg_fin_bonus_touch before update on public.fin_bonus
  for each row execute function public.fin_touch_updated_at();
drop trigger if exists trg_fin_settings_touch on public.fin_settings;
create trigger trg_fin_settings_touch before update on public.fin_settings
  for each row execute function public.fin_touch_updated_at();

drop trigger if exists trg_fin_categories_audit on public.fin_categories;
create trigger trg_fin_categories_audit after insert or update or delete on public.fin_categories
  for each row execute function public.fin_audit_row();
drop trigger if exists trg_fin_revenues_audit on public.fin_revenues;
create trigger trg_fin_revenues_audit after insert or update or delete on public.fin_revenues
  for each row execute function public.fin_audit_row();
drop trigger if exists trg_fin_expenses_audit on public.fin_expenses;
create trigger trg_fin_expenses_audit after insert or update or delete on public.fin_expenses
  for each row execute function public.fin_audit_row();
drop trigger if exists trg_fin_months_audit on public.fin_months;
create trigger trg_fin_months_audit after insert or update or delete on public.fin_months
  for each row execute function public.fin_audit_row();
drop trigger if exists trg_fin_distributions_audit on public.fin_distributions;
create trigger trg_fin_distributions_audit after insert or update or delete on public.fin_distributions
  for each row execute function public.fin_audit_row();
drop trigger if exists trg_fin_reserves_audit on public.fin_reserves;
create trigger trg_fin_reserves_audit after insert or update or delete on public.fin_reserves
  for each row execute function public.fin_audit_row();
drop trigger if exists trg_fin_year_goals_audit on public.fin_year_goals;
create trigger trg_fin_year_goals_audit after insert or update or delete on public.fin_year_goals
  for each row execute function public.fin_audit_row();
drop trigger if exists trg_fin_projections_audit on public.fin_projections;
create trigger trg_fin_projections_audit after insert or update or delete on public.fin_projections
  for each row execute function public.fin_audit_row();
drop trigger if exists trg_fin_bonus_audit on public.fin_bonus;
create trigger trg_fin_bonus_audit after insert or update or delete on public.fin_bonus
  for each row execute function public.fin_audit_row();
drop trigger if exists trg_fin_settings_audit on public.fin_settings;
create trigger trg_fin_settings_audit after insert or update or delete on public.fin_settings
  for each row execute function public.fin_audit_row();

-- RLS: somente administradores, em todas as operações.
alter table public.fin_categories enable row level security;
alter table public.fin_revenues enable row level security;
alter table public.fin_expenses enable row level security;
alter table public.fin_months enable row level security;
alter table public.fin_distributions enable row level security;
alter table public.fin_reserves enable row level security;
alter table public.fin_year_goals enable row level security;
alter table public.fin_projections enable row level security;
alter table public.fin_bonus enable row level security;
alter table public.fin_settings enable row level security;
alter table public.fin_audit_log enable row level security;

drop policy if exists "fin_categories_admin_all" on public.fin_categories;
create policy "fin_categories_admin_all" on public.fin_categories for all to authenticated
  using (exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin))
  with check (exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin));
drop policy if exists "fin_revenues_admin_all" on public.fin_revenues;
create policy "fin_revenues_admin_all" on public.fin_revenues for all to authenticated
  using (exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin))
  with check (exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin));
drop policy if exists "fin_expenses_admin_all" on public.fin_expenses;
create policy "fin_expenses_admin_all" on public.fin_expenses for all to authenticated
  using (exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin))
  with check (exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin));
drop policy if exists "fin_months_admin_all" on public.fin_months;
create policy "fin_months_admin_all" on public.fin_months for all to authenticated
  using (exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin))
  with check (exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin));
drop policy if exists "fin_distributions_admin_all" on public.fin_distributions;
create policy "fin_distributions_admin_all" on public.fin_distributions for all to authenticated
  using (exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin))
  with check (exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin));
drop policy if exists "fin_reserves_admin_all" on public.fin_reserves;
create policy "fin_reserves_admin_all" on public.fin_reserves for all to authenticated
  using (exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin))
  with check (exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin));
drop policy if exists "fin_year_goals_admin_all" on public.fin_year_goals;
create policy "fin_year_goals_admin_all" on public.fin_year_goals for all to authenticated
  using (exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin))
  with check (exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin));
drop policy if exists "fin_projections_admin_all" on public.fin_projections;
create policy "fin_projections_admin_all" on public.fin_projections for all to authenticated
  using (exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin))
  with check (exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin));
drop policy if exists "fin_bonus_admin_all" on public.fin_bonus;
create policy "fin_bonus_admin_all" on public.fin_bonus for all to authenticated
  using (exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin))
  with check (exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin));
drop policy if exists "fin_settings_admin_all" on public.fin_settings;
create policy "fin_settings_admin_all" on public.fin_settings for all to authenticated
  using (exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin))
  with check (exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin));

-- O histórico é só leitura pelo app (o gatilho é quem escreve).
drop policy if exists "fin_audit_log_admin_select" on public.fin_audit_log;
create policy "fin_audit_log_admin_select" on public.fin_audit_log for select to authenticated
  using (exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin));

grant select, insert, update, delete on table public.fin_categories, public.fin_revenues,
  public.fin_expenses, public.fin_months, public.fin_distributions, public.fin_reserves,
  public.fin_year_goals, public.fin_projections, public.fin_bonus, public.fin_settings
  to authenticated;
grant select on table public.fin_audit_log to authenticated;
grant all on table public.fin_categories, public.fin_revenues, public.fin_expenses,
  public.fin_months, public.fin_distributions, public.fin_reserves, public.fin_year_goals,
  public.fin_projections, public.fin_bonus, public.fin_settings, public.fin_audit_log
  to service_role;
revoke all on table public.fin_categories, public.fin_revenues, public.fin_expenses,
  public.fin_months, public.fin_distributions, public.fin_reserves, public.fin_year_goals,
  public.fin_projections, public.fin_bonus, public.fin_settings, public.fin_audit_log
  from anon;
revoke insert, update, delete on table public.fin_audit_log from authenticated;

-- Valores iniciais: tipos de despesa e configurações.
insert into public.fin_categories (name, sort_order) values
  ('Sócios', 1),
  ('Equipe', 2),
  ('Comissões e participações', 3),
  ('Escritório', 4),
  ('Sistemas', 5),
  ('Marketing e eventos', 6),
  ('Contabilidade', 7),
  ('Custas e diligências', 8),
  ('Consumo e material', 9),
  ('Viagens e reembolsos', 10),
  ('Outros', 11)
on conflict (name) do nothing;

insert into public.fin_settings (key, value) values
  ('tax_rate', '0.13'::jsonb),
  ('partner_share', '0.5'::jsonb),
  ('partners', '["Otávio", "Feijó"]'::jsonb)
on conflict (key) do nothing;

-- ============================================================================
-- 35. Financeiro: reembolsos (quem pagou do próprio bolso e se já foi devolvido)
-- ============================================================================
-- paid_by: quem pagou a compra (vazio = saiu do caixa do escritório).
-- reimbursed_on: data em que a pessoa foi reembolsada (vazio = ainda não).
alter table public.fin_expenses
  add column if not exists paid_by text check (paid_by is null or char_length(paid_by) between 1 and 80),
  add column if not exists reimbursed_on date;

-- ============================================================================
-- 36. Financeiro: marca de despesa/receita fixa (se repete todo mês)
-- ============================================================================
-- Usada pelo botão "Copiar fixas para os meses seguintes" e pela planilha exportada.
alter table public.fin_expenses add column if not exists is_fixed boolean not null default false;
alter table public.fin_revenues add column if not exists is_fixed boolean not null default false;

-- ----------------------------------------------------------------------------
-- 37. FÉRIAS — "descontar do saldo de outro ano" (charge_year)
-- ----------------------------------------------------------------------------
-- Normalmente as férias descontam do ano civil em que COMEÇAM. Quando a
-- administração antecipa o período aquisitivo de alguém (férias que começam
-- antes de a pessoa completar 6 meses), charge_year indica de qual ano elas
-- devem sair (ex.: começam em dez/2026 e saem do saldo de 2027). Só
-- administradores definem; nulo = regra normal (ano do início).
alter table public.vacations
  add column if not exists charge_year smallint
  check (charge_year is null or charge_year between 2000 and 2100);

create or replace function public.vacations_enforce_approval()
returns trigger
language plpgsql
security definer set search_path = public
as $$
declare
  actor_is_admin boolean := false;
  days int;
begin
  -- Alterações feitas direto no SQL Editor (sem usuário autenticado) passam livres.
  if auth.role() is distinct from 'authenticated' then
    return new;
  end if;

  select coalesce(p.is_admin, false) into actor_is_admin
  from public.profiles p
  where p.id = auth.uid();

  if actor_is_admin then
    -- Administrador decide: registra quem e quando ao aprovar/recusar.
    if tg_op = 'UPDATE' and new.status is distinct from old.status then
      if new.status in ('approved', 'rejected') then
        new.decided_by := auth.uid();
        new.decided_at := now();
      else
        new.decided_by := null;
        new.decided_at := null;
      end if;
    end if;
    return new;
  end if;

  -- Pessoa comum: nunca define o ano de desconto.
  new.charge_year := case when tg_op = 'INSERT' then null else old.charge_year end;

  -- Pessoa comum: nunca decide o próprio status.
  if tg_op = 'INSERT'
     or new.start_date is distinct from old.start_date
     or new.end_date is distinct from old.end_date then
    days := public.br_business_days(new.start_date, new.end_date);
    new.status := case when days > 5 then 'pending' else 'approved' end;
    new.decided_by := null;
    new.decided_at := null;
  else
    new.status := old.status;
    new.decided_by := old.decided_by;
    new.decided_at := old.decided_at;
  end if;

  return new;
end;
$$;

-- ============================================================================
-- 38 a 51. NEMO — processos e casos, agenda, kanban, timesheet, comentários e
--          avisos por e-mail (estrutura consolidada em produção)
-- ----------------------------------------------------------------------------
-- O Nemo nasceu num ambiente de teste (esquema "teste") e foi promovido para o
-- esquema "public" em 05/12/2026. Este bloco reúne, já na forma final de
-- produção, o que antes eram as seções 38 (processos e casos), 39 (atividades e
-- timesheet), 40 e 41 (agenda), 42 e 43 (kanban), 44 a 46 e 50 a 51 (timesheet:
-- tipos, metas, feriados, isenções, fechamento do mês e clientes por hora),
-- 47 (aviso de atividade delegada), 48 (comentários com @menção) e 49 (aviso de
-- aniversário). Foi gerado a partir do próprio banco e conferido contra ele.
-- Só estrutura: nenhum dado de cliente, valor de hora ou segredo fica no
-- repositório público. Dados iniciais (quadros do kanban, tipos de lançamento,
-- feriados, clientes por hora) são cadastrados direto no sistema.
-- Obs.: timesheet_hourly_clients.finance_name é o nome da linha da receita do
-- cliente no Financeiro (usado pelo botão "Faturar mês").
-- nemo_cron_token guarda a senha interna dos avisos agendados; o valor nunca
-- entra aqui (cada ambiente cria o seu). Avisos: Edge Functions daily-digest-email
-- (desligado), birthday-email, activity-delegation-email e activity-comment-email.
-- (Depois de 30/10/2026 tabelas novas precisam de GRANT explícito; ver seção 20.)
-- ============================================================================

-- ---------------------------------------------------------------------------
-- Tabelas
-- ---------------------------------------------------------------------------
create table if not exists public.folders (
  id uuid default gen_random_uuid() not null,
  name text not null,
  created_at timestamp with time zone default now() not null,
  constraint folders_pkey primary key (id)
);

create table if not exists public.action_types (
  id uuid default gen_random_uuid() not null,
  name text not null,
  created_at timestamp with time zone default now() not null,
  constraint action_types_pkey primary key (id)
);

create table if not exists public.subject_types (
  id uuid default gen_random_uuid() not null,
  name text not null,
  created_at timestamp with time zone default now() not null,
  constraint subject_types_pkey primary key (id)
);

create table if not exists public.processes (
  id bigint generated always as identity not null,
  cnj_number text,
  title text not null,
  client_name text,
  folder text,
  action_type text,
  court text,
  instance text,
  status text default 'ativo'::text not null,
  responsible_id uuid,
  cause_value numeric(16,2),
  distributed_on date,
  last_movement_on date,
  notes text,
  astrea_ref text,
  created_by uuid default auth.uid(),
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null,
  kind text default 'processo'::text not null,
  folder_id uuid,
  subject text,
  constraint processes_action_type_check CHECK (((action_type IS NULL) OR (char_length(action_type) <= 200))),
  constraint processes_astrea_ref_check CHECK (((astrea_ref IS NULL) OR (char_length(astrea_ref) <= 80))),
  constraint processes_cause_value_check CHECK (((cause_value IS NULL) OR ((cause_value >= (0)::numeric) AND (cause_value < ('100000000000'::bigint)::numeric)))),
  constraint processes_client_name_check CHECK (((client_name IS NULL) OR (char_length(client_name) <= 200))),
  constraint processes_cnj_number_check CHECK (((cnj_number IS NULL) OR ((char_length(cnj_number) >= 5) AND (char_length(cnj_number) <= 40)))),
  constraint processes_court_check CHECK (((court IS NULL) OR (char_length(court) <= 300))),
  constraint processes_folder_check CHECK (((folder IS NULL) OR (char_length(folder) <= 200))),
  constraint processes_instance_check CHECK (((instance IS NULL) OR (char_length(instance) <= 40))),
  constraint processes_kind_check CHECK ((kind = ANY (ARRAY['processo'::text, 'caso'::text]))),
  constraint processes_notes_check CHECK (((notes IS NULL) OR (char_length(notes) <= 5000))),
  constraint processes_status_check CHECK ((status = ANY (ARRAY['ativo'::text, 'suspenso'::text, 'arquivado'::text, 'encerrado'::text]))),
  constraint processes_title_check CHECK (((char_length(title) >= 1) AND (char_length(title) <= 300))),
  constraint processes_pkey primary key (id)
);

create table if not exists public.process_parties (
  id bigint generated always as identity not null,
  process_id bigint not null,
  name text not null,
  role text,
  is_client boolean default false not null,
  created_at timestamp with time zone default now() not null,
  constraint process_parties_name_check CHECK (((char_length(name) >= 1) AND (char_length(name) <= 300))),
  constraint process_parties_role_check CHECK (((role IS NULL) OR (char_length(role) <= 80))),
  constraint process_parties_pkey primary key (id)
);

create table if not exists public.process_history (
  id bigint generated always as identity not null,
  process_id bigint not null,
  occurred_on date default CURRENT_DATE not null,
  kind text default 'andamento'::text not null,
  body text not null,
  created_by uuid default auth.uid(),
  created_at timestamp with time zone default now() not null,
  degree text,
  constraint process_history_body_check CHECK (((char_length(body) >= 1) AND (char_length(body) <= 10000))),
  constraint process_history_degree_check CHECK (((degree IS NULL) OR (char_length(degree) <= 200))),
  constraint process_history_kind_check CHECK ((kind = ANY (ARRAY['andamento'::text, 'nota'::text, 'publicacao'::text, 'atividade'::text]))),
  constraint process_history_pkey primary key (id)
);

create table if not exists public.proc_audit_log (
  id bigint generated always as identity not null,
  table_name text not null,
  row_id text,
  action text not null,
  old_data jsonb,
  new_data jsonb,
  changed_by uuid,
  changed_at timestamp with time zone default now() not null,
  constraint proc_audit_log_pkey primary key (id)
);

create table if not exists public.kanban_boards (
  id uuid default gen_random_uuid() not null,
  slug text not null,
  name text not null,
  "position" integer default 0 not null,
  created_at timestamp with time zone default now() not null,
  constraint kanban_boards_name_check CHECK (((char_length(name) >= 1) AND (char_length(name) <= 100))),
  constraint kanban_boards_pkey primary key (id),
  constraint kanban_boards_slug_key UNIQUE (slug)
);

create table if not exists public.kanban_columns (
  id uuid default gen_random_uuid() not null,
  board_id uuid not null,
  name text not null,
  "position" integer default 0 not null,
  is_done boolean default false not null,
  created_at timestamp with time zone default now() not null,
  constraint kanban_columns_name_check CHECK (((char_length(name) >= 1) AND (char_length(name) <= 100))),
  constraint kanban_columns_pkey primary key (id)
);

create table if not exists public.process_activities (
  id bigint generated always as identity not null,
  process_id bigint,
  kind text default 'tarefa'::text not null,
  title text not null,
  due_date date not null,
  due_time time without time zone,
  alert_days integer default 0 not null,
  location text,
  status text default 'a_fazer'::text not null,
  responsible_id uuid,
  participants uuid[] default '{}'::uuid[] not null,
  notes text,
  completed_at timestamp with time zone,
  completed_by uuid,
  created_by uuid default auth.uid(),
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null,
  priority text,
  end_date date,
  end_time time without time zone,
  tags text[] default '{}'::text[] not null,
  responsible_label text,
  context_label text,
  astrea_ref text,
  kanban_column_id uuid,
  kanban_pos double precision,
  delegation_notified_to text,
  constraint process_activities_alert_days_check CHECK (((alert_days >= 0) AND (alert_days <= 365))),
  constraint process_activities_end_chk CHECK (((end_date IS NULL) OR (end_date >= due_date))),
  constraint process_activities_kind_check CHECK ((kind = ANY (ARRAY['tarefa'::text, 'evento'::text, 'prazo'::text, 'audiencia'::text]))),
  constraint process_activities_location_check CHECK (((location IS NULL) OR (char_length(location) <= 300))),
  constraint process_activities_notes_check CHECK (((notes IS NULL) OR (char_length(notes) <= 5000))),
  constraint process_activities_priority_chk CHECK (((priority IS NULL) OR (priority = ANY (ARRAY['baixa'::text, 'media'::text, 'alta'::text])))),
  constraint process_activities_status_check CHECK ((status = ANY (ARRAY['a_fazer'::text, 'em_andamento'::text, 'concluida'::text, 'cancelada'::text]))),
  constraint process_activities_title_len CHECK (((char_length(title) >= 1) AND (char_length(title) <= 1000))),
  constraint process_activities_pkey primary key (id)
);

create table if not exists public.process_timesheets (
  id bigint generated always as identity not null,
  process_id bigint,
  work_date date default CURRENT_DATE not null,
  minutes integer not null,
  kind text,
  description text not null,
  user_id uuid default auth.uid(),
  created_by uuid default auth.uid(),
  created_at timestamp with time zone default now() not null,
  type_id uuid,
  status text default 'lancado'::text not null,
  amount numeric(12,2),
  context_label text,
  astrea_ref text,
  constraint process_timesheets_description_check CHECK (((char_length(description) >= 1) AND (char_length(description) <= 1000))),
  constraint process_timesheets_kind_check CHECK (((kind IS NULL) OR (char_length(kind) <= 80))),
  constraint process_timesheets_minutes_check CHECK (((minutes >= 1) AND (minutes <= 1440))),
  constraint process_timesheets_status_check CHECK ((status = ANY (ARRAY['lancado'::text, 'faturado'::text, 'faturado_recebido'::text]))),
  constraint process_timesheets_pkey primary key (id)
);

create table if not exists public.activity_comments (
  id bigint generated always as identity not null,
  activity_id bigint not null,
  author_id uuid default auth.uid(),
  body text not null,
  mentions uuid[] default '{}'::uuid[] not null,
  mention_notified_at timestamp with time zone,
  created_at timestamp with time zone default now() not null,
  constraint activity_comments_body_check CHECK (((char_length(btrim(body)) >= 1) AND (char_length(btrim(body)) <= 4000))),
  constraint activity_comments_pkey primary key (id)
);

create table if not exists public.timesheet_types (
  id uuid default gen_random_uuid() not null,
  name text not null,
  hourly_rate numeric(12,2) default 0 not null,
  billable boolean default true not null,
  active boolean default true not null,
  "position" integer default 0 not null,
  created_at timestamp with time zone default now() not null,
  folder_id uuid,
  constraint timesheet_types_hourly_rate_check CHECK ((hourly_rate >= (0)::numeric)),
  constraint timesheet_types_name_check CHECK (((char_length(name) >= 1) AND (char_length(name) <= 100))),
  constraint timesheet_types_pkey primary key (id),
  constraint timesheet_types_name_key UNIQUE (name)
);

create table if not exists public.timesheet_goals (
  role text not null,
  daily_minutes integer not null,
  note text,
  constraint timesheet_goals_daily_minutes_check CHECK (((daily_minutes >= 0) AND (daily_minutes <= 1440))),
  constraint timesheet_goals_role_check CHECK ((role = ANY (ARRAY['advogado'::text, 'estagiario'::text]))),
  constraint timesheet_goals_pkey primary key (role)
);

create table if not exists public.timesheet_holidays (
  date date not null,
  name text not null,
  constraint timesheet_holidays_pkey primary key (date)
);

create table if not exists public.timesheet_exempt (
  user_id uuid not null,
  note text,
  created_at timestamp with time zone default now() not null,
  constraint timesheet_exempt_pkey primary key (user_id)
);

create table if not exists public.timesheet_closings (
  id bigint generated always as identity not null,
  month date not null,
  client_key text not null,
  client_label text not null,
  minutes integer default 0 not null,
  amount numeric(12,2) default 0 not null,
  closed_by uuid,
  closed_at timestamp with time zone default now() not null,
  reopened_at timestamp with time zone,
  constraint timesheet_closings_month_check CHECK ((EXTRACT(day FROM month) = (1)::numeric)),
  constraint timesheet_closings_pkey primary key (id)
);

create table if not exists public.timesheet_hourly_clients (
  client_key text not null,
  client_label text not null,
  created_at timestamp with time zone default now() not null,
  finance_name text,
  constraint timesheet_hourly_clients_pkey primary key (client_key)
);

create table if not exists public.birthday_email_log (
  profile_id uuid not null,
  sent_on date not null,
  created_at timestamp with time zone default now() not null,
  constraint birthday_email_log_pkey primary key (profile_id, sent_on)
);

create table if not exists public.nemo_cron_token (
  id integer default 1 not null,
  token text not null,
  constraint nemo_cron_token_id_check CHECK ((id = 1)),
  constraint nemo_cron_token_pkey primary key (id)
);

-- ---------------------------------------------------------------------------
-- Chaves estrangeiras (idempotentes: se já existirem, são ignoradas)
-- ---------------------------------------------------------------------------
do $$ begin alter table public.processes add constraint processes_created_by_fkey foreign key (created_by) references profiles(id) on delete set null; exception when duplicate_object then null; end $$;
do $$ begin alter table public.processes add constraint processes_folder_id_fkey foreign key (folder_id) references folders(id) on delete set null; exception when duplicate_object then null; end $$;
do $$ begin alter table public.processes add constraint processes_responsible_id_fkey foreign key (responsible_id) references profiles(id) on delete set null; exception when duplicate_object then null; end $$;
do $$ begin alter table public.process_parties add constraint process_parties_process_id_fkey foreign key (process_id) references processes(id) on delete cascade; exception when duplicate_object then null; end $$;
do $$ begin alter table public.process_history add constraint process_history_created_by_fkey foreign key (created_by) references profiles(id) on delete set null; exception when duplicate_object then null; end $$;
do $$ begin alter table public.process_history add constraint process_history_process_id_fkey foreign key (process_id) references processes(id) on delete cascade; exception when duplicate_object then null; end $$;
do $$ begin alter table public.kanban_columns add constraint kanban_columns_board_id_fkey foreign key (board_id) references kanban_boards(id) on delete cascade; exception when duplicate_object then null; end $$;
do $$ begin alter table public.process_activities add constraint process_activities_completed_by_fkey foreign key (completed_by) references profiles(id) on delete set null; exception when duplicate_object then null; end $$;
do $$ begin alter table public.process_activities add constraint process_activities_created_by_fkey foreign key (created_by) references profiles(id) on delete set null; exception when duplicate_object then null; end $$;
do $$ begin alter table public.process_activities add constraint process_activities_kanban_column_id_fkey foreign key (kanban_column_id) references kanban_columns(id) on delete set null; exception when duplicate_object then null; end $$;
do $$ begin alter table public.process_activities add constraint process_activities_process_id_fkey foreign key (process_id) references processes(id) on delete cascade; exception when duplicate_object then null; end $$;
do $$ begin alter table public.process_activities add constraint process_activities_responsible_id_fkey foreign key (responsible_id) references profiles(id) on delete set null; exception when duplicate_object then null; end $$;
do $$ begin alter table public.process_timesheets add constraint process_timesheets_created_by_fkey foreign key (created_by) references profiles(id) on delete set null; exception when duplicate_object then null; end $$;
do $$ begin alter table public.process_timesheets add constraint process_timesheets_process_id_fkey foreign key (process_id) references processes(id) on delete cascade; exception when duplicate_object then null; end $$;
do $$ begin alter table public.process_timesheets add constraint process_timesheets_type_id_fkey foreign key (type_id) references timesheet_types(id) on delete set null; exception when duplicate_object then null; end $$;
do $$ begin alter table public.process_timesheets add constraint process_timesheets_user_id_fkey foreign key (user_id) references profiles(id) on delete set null; exception when duplicate_object then null; end $$;
do $$ begin alter table public.activity_comments add constraint activity_comments_activity_id_fkey foreign key (activity_id) references process_activities(id) on delete cascade; exception when duplicate_object then null; end $$;
do $$ begin alter table public.activity_comments add constraint activity_comments_author_id_fkey foreign key (author_id) references profiles(id) on delete set null; exception when duplicate_object then null; end $$;
do $$ begin alter table public.timesheet_types add constraint timesheet_types_folder_id_fkey foreign key (folder_id) references folders(id) on delete set null; exception when duplicate_object then null; end $$;
do $$ begin alter table public.timesheet_exempt add constraint timesheet_exempt_user_id_fkey foreign key (user_id) references profiles(id) on delete cascade; exception when duplicate_object then null; end $$;
do $$ begin alter table public.timesheet_closings add constraint timesheet_closings_closed_by_fkey foreign key (closed_by) references auth.users(id) on delete set null; exception when duplicate_object then null; end $$;
do $$ begin alter table public.birthday_email_log add constraint birthday_email_log_profile_id_fkey foreign key (profile_id) references profiles(id) on delete cascade; exception when duplicate_object then null; end $$;

-- ---------------------------------------------------------------------------
-- Índices
-- ---------------------------------------------------------------------------
create unique index if not exists folders_name_key on public.folders (lower(name));
create unique index if not exists action_types_name_key on public.action_types (lower(name));
create unique index if not exists subject_types_name_key on public.subject_types (lower(name));
create index if not exists processes_last_mov_idx on public.processes (last_movement_on desc nulls last);
create index if not exists processes_responsible_idx on public.processes (responsible_id);
create index if not exists processes_status_idx on public.processes (status);
create unique index if not exists processes_astrea_uidx on public.processes (astrea_ref) where (astrea_ref is not null);
create unique index if not exists processes_cnj_uidx on public.processes (cnj_number) where (cnj_number is not null);
create index if not exists process_parties_process_idx on public.process_parties (process_id);
create index if not exists process_history_process_idx on public.process_history (process_id, occurred_on desc);
create index if not exists proc_audit_log_at_idx on public.proc_audit_log (changed_at desc);
create index if not exists kanban_columns_board_idx on public.kanban_columns (board_id, "position");
create index if not exists process_activities_kanban_idx on public.process_activities (kanban_column_id, kanban_pos) where (kanban_column_id is not null);
create index if not exists process_activities_open_idx on public.process_activities (due_date) where (status = any (array['a_fazer'::text, 'em_andamento'::text]));
create index if not exists process_activities_process_idx on public.process_activities (process_id, due_date);
create index if not exists process_activities_resp_idx on public.process_activities (responsible_id);
create unique index if not exists process_activities_astrea_ref_uidx on public.process_activities (astrea_ref) where (astrea_ref is not null);
create index if not exists process_timesheets_date_idx on public.process_timesheets (work_date, user_id);
create index if not exists process_timesheets_process_idx on public.process_timesheets (process_id, work_date desc);
create index if not exists process_timesheets_user_idx on public.process_timesheets (user_id, work_date desc);
create unique index if not exists process_timesheets_astrea_ref_uq on public.process_timesheets (astrea_ref) where (astrea_ref is not null);
create index if not exists activity_comments_act_idx on public.activity_comments (activity_id, created_at);
create unique index if not exists timesheet_closings_open_uq on public.timesheet_closings (month, client_key) where (reopened_at is null);

-- ---------------------------------------------------------------------------
-- Funções (gatilhos e verificação de administrador)
-- ---------------------------------------------------------------------------
create or replace function public.proc_audit_row()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'DELETE' then
    insert into public.proc_audit_log (table_name, row_id, action, old_data, changed_by)
    values (tg_table_name, to_jsonb(old)->>'id', tg_op, to_jsonb(old), auth.uid());
    return old;
  elsif tg_op = 'UPDATE' then
    insert into public.proc_audit_log (table_name, row_id, action, old_data, new_data, changed_by)
    values (tg_table_name, to_jsonb(new)->>'id', tg_op, to_jsonb(old), to_jsonb(new), auth.uid());
    return new;
  else
    insert into public.proc_audit_log (table_name, row_id, action, new_data, changed_by)
    values (tg_table_name, to_jsonb(new)->>'id', tg_op, to_jsonb(new), auth.uid());
    return new;
  end if;
end;
$$;

-- Carimba "atualizado em" e impede que quem não é administrador troque o responsável
-- (na criação, a pessoa comum só pode se pôr como responsável ou deixar em branco).
-- Alterações feitas direto no SQL Editor (sem usuário autenticado) passam livres.
create or replace function public.processes_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  actor_is_admin boolean := false;
begin
  if tg_op = 'UPDATE' then
    new.updated_at := now();
  end if;
  if auth.role() is distinct from 'authenticated' then
    return new;
  end if;
  select coalesce(p.is_admin, false) into actor_is_admin from public.profiles p where p.id = auth.uid();
  if not actor_is_admin then
    if tg_op = 'UPDATE' then
      new.responsible_id := old.responsible_id;
    elsif new.responsible_id is not null and new.responsible_id is distinct from auth.uid() then
      new.responsible_id := auth.uid();
    end if;
  end if;
  return new;
end;
$$;

create or replace function public.touch_updated_at()
returns trigger language plpgsql set search_path to 'public' as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

-- valor = tempo x valor/hora do tipo, quando não vier informado
create or replace function public.timesheet_amount()
returns trigger language plpgsql set search_path to 'public' as $$
declare v_rate numeric;
begin
  if new.type_id is not null and (new.amount is null or (tg_op = 'UPDATE' and (new.minutes is distinct from old.minutes or new.type_id is distinct from old.type_id) and new.amount is not distinct from old.amount)) then
    select hourly_rate into v_rate from public.timesheet_types where id = new.type_id;
    if v_rate is not null then new.amount := round(new.minutes / 60.0 * v_rate, 2); end if;
  end if;
  return new;
end $$;

-- mantém a coluna do Kanban e a situação da atividade coerentes
create or replace function public.kanban_sync()
returns trigger language plpgsql set search_path to 'public' as $$
declare v_board uuid; v_done boolean; v_target uuid;
begin
  if new.kanban_column_id is not null and new.kanban_column_id is distinct from old.kanban_column_id then
    -- moveu o cartão: para "Concluído" conclui; saindo de "Concluído" reabre
    select is_done into v_done from public.kanban_columns where id = new.kanban_column_id;
    if v_done and new.status in ('a_fazer','em_andamento') then
      new.status := 'concluida'; new.completed_at := coalesce(new.completed_at, now()); new.completed_by := coalesce(new.completed_by, auth.uid());
    elsif not v_done and new.status = 'concluida' then
      new.status := 'a_fazer'; new.completed_at := null; new.completed_by := null;
    end if;
  elsif new.kanban_column_id is not null and new.status is distinct from old.status then
    -- mudou a situação: o cartão acompanha (concluída -> coluna Concluído; reaberta -> coluna A Fazer)
    select board_id, is_done into v_board, v_done from public.kanban_columns where id = new.kanban_column_id;
    if new.status = 'concluida' and not v_done then
      select id into v_target from public.kanban_columns where board_id = v_board and is_done order by position limit 1;
    elsif new.status in ('a_fazer','em_andamento') and v_done then
      select id into v_target from public.kanban_columns where board_id = v_board and not is_done order by (name like 'A Fazer%') desc, position limit 1;
    end if;
    if v_target is not null then new.kanban_column_id := v_target; end if;
  end if;
  return new;
end $$;

-- administrador do Nemo (usada nas regras de acesso abaixo)
create or replace function public.nemo_is_admin()
returns boolean language sql stable security definer set search_path to 'public' as $$
  select coalesce((select is_admin from public.profiles where id = auth.uid()), false)
$$;

revoke execute on function public.proc_audit_row() from public, anon, authenticated;
revoke execute on function public.processes_guard() from public, anon, authenticated;
revoke execute on function public.touch_updated_at() from public, anon, authenticated;
revoke execute on function public.timesheet_amount() from public, anon, authenticated;
revoke execute on function public.kanban_sync() from public, anon, authenticated;
revoke execute on function public.nemo_is_admin() from public, anon;
grant execute on function public.nemo_is_admin() to authenticated;

-- ---------------------------------------------------------------------------
-- Gatilhos
-- ---------------------------------------------------------------------------
drop trigger if exists trg_processes_audit on public.processes;
create trigger trg_processes_audit after insert or delete or update on public.processes for each row execute function proc_audit_row();
drop trigger if exists trg_processes_guard on public.processes;
create trigger trg_processes_guard before insert or update on public.processes for each row execute function processes_guard();
drop trigger if exists trg_process_parties_audit on public.process_parties;
create trigger trg_process_parties_audit after insert or delete or update on public.process_parties for each row execute function proc_audit_row();
drop trigger if exists trg_process_history_audit on public.process_history;
create trigger trg_process_history_audit after insert or delete or update on public.process_history for each row execute function proc_audit_row();
drop trigger if exists process_activities_kanban_sync on public.process_activities;
create trigger process_activities_kanban_sync before update on public.process_activities for each row execute function kanban_sync();
drop trigger if exists trg_process_activities_audit on public.process_activities;
create trigger trg_process_activities_audit after insert or delete or update on public.process_activities for each row execute function proc_audit_row();
drop trigger if exists trg_process_activities_touch on public.process_activities;
create trigger trg_process_activities_touch before update on public.process_activities for each row execute function touch_updated_at();
drop trigger if exists trg_process_timesheets_audit on public.process_timesheets;
create trigger trg_process_timesheets_audit after insert or delete or update on public.process_timesheets for each row execute function proc_audit_row();
drop trigger if exists trg_timesheet_amount on public.process_timesheets;
create trigger trg_timesheet_amount before insert or update on public.process_timesheets for each row execute function timesheet_amount();

-- ---------------------------------------------------------------------------
-- Segurança por linha (RLS) e permissões
-- Equipe toda vê e edita; só administradores apagam processos, mexem em tipos,
-- metas, feriados, isenções, fechamentos e clientes por hora, e leem o registro
-- de alterações. Comentários: cada pessoa apaga os seus (administrador apaga qualquer um).
-- birthday_email_log e nemo_cron_token não têm política: só service_role acessa.
-- ---------------------------------------------------------------------------
alter table public.folders enable row level security;
alter table public.action_types enable row level security;
alter table public.subject_types enable row level security;
alter table public.processes enable row level security;
alter table public.process_parties enable row level security;
alter table public.process_history enable row level security;
alter table public.proc_audit_log enable row level security;
alter table public.kanban_boards enable row level security;
alter table public.kanban_columns enable row level security;
alter table public.process_activities enable row level security;
alter table public.process_timesheets enable row level security;
alter table public.activity_comments enable row level security;
alter table public.timesheet_types enable row level security;
alter table public.timesheet_goals enable row level security;
alter table public.timesheet_holidays enable row level security;
alter table public.timesheet_exempt enable row level security;
alter table public.timesheet_closings enable row level security;
alter table public.timesheet_hourly_clients enable row level security;
alter table public.birthday_email_log enable row level security;
alter table public.nemo_cron_token enable row level security;

drop policy if exists team_all on public.folders;
create policy team_all on public.folders for all to authenticated
  using (true)
  with check (true);
drop policy if exists team_all on public.action_types;
create policy team_all on public.action_types for all to authenticated
  using (true)
  with check (true);
drop policy if exists team_all on public.subject_types;
create policy team_all on public.subject_types for all to authenticated
  using (true)
  with check (true);
drop policy if exists team_all on public.process_parties;
create policy team_all on public.process_parties for all to authenticated
  using (true)
  with check (true);
drop policy if exists team_all on public.process_history;
create policy team_all on public.process_history for all to authenticated
  using (true)
  with check (true);
drop policy if exists team_all on public.kanban_boards;
create policy team_all on public.kanban_boards for all to authenticated
  using (true)
  with check (true);
drop policy if exists team_all on public.kanban_columns;
create policy team_all on public.kanban_columns for all to authenticated
  using (true)
  with check (true);
drop policy if exists team_all on public.process_activities;
create policy team_all on public.process_activities for all to authenticated
  using (true)
  with check (true);
drop policy if exists team_all on public.process_timesheets;
create policy team_all on public.process_timesheets for all to authenticated
  using (true)
  with check (true);
drop policy if exists team_select on public.processes;
create policy team_select on public.processes for select to authenticated
  using (true);
drop policy if exists team_insert on public.processes;
create policy team_insert on public.processes for insert to authenticated
  with check (true);
drop policy if exists team_update on public.processes;
create policy team_update on public.processes for update to authenticated
  using (true)
  with check (true);
drop policy if exists admin_delete on public.processes;
create policy admin_delete on public.processes for delete to authenticated
  using (nemo_is_admin());
drop policy if exists admin_select on public.proc_audit_log;
create policy admin_select on public.proc_audit_log for select to authenticated
  using (nemo_is_admin());
drop policy if exists team_select on public.activity_comments;
create policy team_select on public.activity_comments for select to authenticated
  using (true);
drop policy if exists own_insert on public.activity_comments;
create policy own_insert on public.activity_comments for insert to authenticated
  with check ((author_id = auth.uid()));
drop policy if exists own_delete on public.activity_comments;
create policy own_delete on public.activity_comments for delete to authenticated
  using (((author_id = auth.uid()) OR nemo_is_admin()));
drop policy if exists team_select on public.timesheet_types;
create policy team_select on public.timesheet_types for select to authenticated
  using (true);
drop policy if exists admin_write on public.timesheet_types;
create policy admin_write on public.timesheet_types for all to authenticated
  using (nemo_is_admin())
  with check (nemo_is_admin());
drop policy if exists team_select on public.timesheet_goals;
create policy team_select on public.timesheet_goals for select to authenticated
  using (true);
drop policy if exists admin_write on public.timesheet_goals;
create policy admin_write on public.timesheet_goals for all to authenticated
  using (nemo_is_admin())
  with check (nemo_is_admin());
drop policy if exists team_select on public.timesheet_holidays;
create policy team_select on public.timesheet_holidays for select to authenticated
  using (true);
drop policy if exists admin_write on public.timesheet_holidays;
create policy admin_write on public.timesheet_holidays for all to authenticated
  using (nemo_is_admin())
  with check (nemo_is_admin());
drop policy if exists team_select on public.timesheet_exempt;
create policy team_select on public.timesheet_exempt for select to authenticated
  using (true);
drop policy if exists admin_write on public.timesheet_exempt;
create policy admin_write on public.timesheet_exempt for all to authenticated
  using (nemo_is_admin())
  with check (nemo_is_admin());
drop policy if exists team_select on public.timesheet_closings;
create policy team_select on public.timesheet_closings for select to authenticated
  using (true);
drop policy if exists admin_write on public.timesheet_closings;
create policy admin_write on public.timesheet_closings for all to authenticated
  using (nemo_is_admin())
  with check (nemo_is_admin());
drop policy if exists team_select on public.timesheet_hourly_clients;
create policy team_select on public.timesheet_hourly_clients for select to authenticated
  using (true);
drop policy if exists admin_write on public.timesheet_hourly_clients;
create policy admin_write on public.timesheet_hourly_clients for all to authenticated
  using (nemo_is_admin())
  with check (nemo_is_admin());

grant select, insert, update, delete on table public.folders to authenticated;
grant select, insert, update, delete on table public.action_types to authenticated;
grant select, insert, update, delete on table public.subject_types to authenticated;
grant select, insert, update, delete on table public.process_parties to authenticated;
grant select, insert, update, delete on table public.process_history to authenticated;
grant select, insert, update, delete on table public.kanban_boards to authenticated;
grant select, insert, update, delete on table public.kanban_columns to authenticated;
grant select, insert, update, delete on table public.process_activities to authenticated;
grant select, insert, update, delete on table public.process_timesheets to authenticated;
grant select, insert, update, delete on table public.processes to authenticated;
grant select, insert, update, delete on table public.timesheet_types to authenticated;
grant select, insert, update, delete on table public.timesheet_goals to authenticated;
grant select, insert, update, delete on table public.timesheet_holidays to authenticated;
grant select, insert, update, delete on table public.timesheet_exempt to authenticated;
grant select, insert, update, delete on table public.timesheet_closings to authenticated;
grant select, insert, update, delete on table public.timesheet_hourly_clients to authenticated;
grant select on table public.proc_audit_log to authenticated;
grant select, insert, delete on table public.activity_comments to authenticated;

-- Funções de e-mail (service_role): só o necessário
grant select, update on table public.process_activities to service_role;
grant select on table public.processes to service_role;
grant select on table public.activity_comments to service_role;
grant update (mention_notified_at) on table public.activity_comments to service_role;
grant select, insert, delete on table public.birthday_email_log to service_role;
grant select on table public.nemo_cron_token to service_role;

-- ============================================================================
-- 52. Kanban: o cartão "anda" com a pessoa certa em cada etapa
-- ----------------------------------------------------------------------------
-- Só estrutura. Quem é a controladoria de cada quadro (kanban_boards.protocol_user_id)
-- é cadastrado direto no sistema, não aqui. O aviso por e-mail ao novo responsável
-- sai pela Edge Function activity-delegation-email (motivo "revisao" ou "protocolo").
-- ============================================================================

alter table public.process_activities
  add column if not exists reviewer_id uuid references public.profiles(id) on delete set null,
  add column if not exists executor_id uuid references public.profiles(id) on delete set null;

alter table public.kanban_boards
  add column if not exists protocol_user_id uuid references public.profiles(id) on delete set null;

create or replace function public.kanban_handoff() returns trigger
language plpgsql
set search_path to 'public'
as $fn$
declare
  v_new_name text;
  v_new_done boolean;
  v_board uuid;
  v_old_name text;
  v_old_handoff boolean;
  v_proto uuid;
begin
  if new.kanban_column_id is not distinct from old.kanban_column_id then
    return new;
  end if;
  -- responsável trocado de propósito nesta mesma gravação: respeita e não mexe
  if new.responsible_id is distinct from old.responsible_id
     or new.responsible_label is distinct from old.responsible_label then
    return new;
  end if;
  if new.kanban_column_id is null then
    return new;
  end if;

  select lower(name), is_done, board_id into v_new_name, v_new_done, v_board
    from public.kanban_columns where id = new.kanban_column_id;
  if old.kanban_column_id is not null then
    select lower(name) into v_old_name from public.kanban_columns where id = old.kanban_column_id;
  end if;
  v_old_handoff := coalesce(v_old_name like 'revis%' or v_old_name like 'para protocolo%', false);

  if v_new_name like 'revis%' then
    if new.reviewer_id is not null and new.reviewer_id is distinct from new.responsible_id then
      if not v_old_handoff and new.responsible_id is not null then
        new.executor_id := new.responsible_id;
      end if;
      new.responsible_id := new.reviewer_id;
      new.responsible_label := null;
    end if;
  elsif v_new_name like 'para protocolo%' then
    select protocol_user_id into v_proto from public.kanban_boards where id = v_board;
    if v_proto is not null and new.responsible_id is distinct from v_proto then
      if not v_old_handoff and new.responsible_id is not null then
        new.executor_id := new.responsible_id;
      end if;
      new.responsible_id := v_proto;
      new.responsible_label := null;
    end if;
  elsif v_old_handoff and not coalesce(v_new_done, false) then
    -- voltou da revisão/protocolo para trabalho: devolve a quem executou (sem e-mail)
    if new.executor_id is not null and new.responsible_id is distinct from new.executor_id then
      new.responsible_id := new.executor_id;
      new.responsible_label := null;
      new.delegation_notified_to := new.executor_id::text;
    end if;
  end if;
  return new;
end
$fn$;

drop trigger if exists process_activities_kanban_handoff on public.process_activities;
create trigger process_activities_kanban_handoff
  before update of kanban_column_id on public.process_activities
  for each row execute function public.kanban_handoff();

-- ============================================================================
-- 53. Kanban: desde quando o cartão está na coluna atual
-- ----------------------------------------------------------------------------
-- Usado no resumo diário ("Aguardando sua revisão", com os dias na revisão).
-- Cartões antigos, sem esse dado, usam updated_at como aproximação.
-- ============================================================================

alter table public.process_activities
  add column if not exists kanban_moved_at timestamptz;

create or replace function public.kanban_handoff() returns trigger
language plpgsql
set search_path to 'public'
as $fn$
declare
  v_new_name text;
  v_new_done boolean;
  v_board uuid;
  v_old_name text;
  v_old_handoff boolean;
  v_proto uuid;
begin
  if new.kanban_column_id is not distinct from old.kanban_column_id then
    return new;
  end if;
  new.kanban_moved_at := now();
  -- responsável trocado de propósito nesta mesma gravação: respeita e não mexe
  if new.responsible_id is distinct from old.responsible_id
     or new.responsible_label is distinct from old.responsible_label then
    return new;
  end if;
  if new.kanban_column_id is null then
    return new;
  end if;

  select lower(name), is_done, board_id into v_new_name, v_new_done, v_board
    from public.kanban_columns where id = new.kanban_column_id;
  if old.kanban_column_id is not null then
    select lower(name) into v_old_name from public.kanban_columns where id = old.kanban_column_id;
  end if;
  v_old_handoff := coalesce(v_old_name like 'revis%' or v_old_name like 'para protocolo%', false);

  if v_new_name like 'revis%' then
    if new.reviewer_id is not null and new.reviewer_id is distinct from new.responsible_id then
      if not v_old_handoff and new.responsible_id is not null then
        new.executor_id := new.responsible_id;
      end if;
      new.responsible_id := new.reviewer_id;
      new.responsible_label := null;
    end if;
  elsif v_new_name like 'para protocolo%' then
    select protocol_user_id into v_proto from public.kanban_boards where id = v_board;
    if v_proto is not null and new.responsible_id is distinct from v_proto then
      if not v_old_handoff and new.responsible_id is not null then
        new.executor_id := new.responsible_id;
      end if;
      new.responsible_id := v_proto;
      new.responsible_label := null;
    end if;
  elsif v_old_handoff and not coalesce(v_new_done, false) then
    -- voltou da revisão/protocolo para trabalho: devolve a quem executou (sem e-mail)
    if new.executor_id is not null and new.responsible_id is distinct from new.executor_id then
      new.responsible_id := new.executor_id;
      new.responsible_label := null;
      new.delegation_notified_to := new.executor_id::text;
    end if;
  end if;
  return new;
end
$fn$;

-- O resumo diário (service_role) lê as colunas do Kanban para achar as de revisão.
grant select on table public.kanban_columns to service_role;

-- ============================================================================
-- 54) Relatório semanal automático (função de borda "weekly-report-email")
-- Toda segunda às 8h (Brasília) gera um PDF com atrasados + semana + segunda seguinte
-- (prazos, tarefas, eventos/audiências, por responsável e pasta Sherwood) e envia
-- por e-mail somente ao Otávio. A função só lê o banco (nunca grava).
-- "Verify JWT" fica desligado; a autenticação é feita na própria função
-- (cabeçalho x-nemo-cron com o token de nemo_cron_token, ou administrador logado).
-- O agendamento foi criado no banco com o nome 'nemo-weekly-report' e horário '0 11 * * 1' (UTC),
-- chamando a função por net.http_post com o cabeçalho x-nemo-cron (o token fica só no banco).
-- ============================================================================
grant select on table public.folders to service_role;

-- ============================================================================
-- 55) Responsável do processo: qualquer pessoa da equipe escolhe e troca
-- Antes, só administradores trocavam o responsável (o gatilho forçava o responsável a ser
-- quem criava e, na edição, mantinha o antigo). Agora o gatilho só atualiza updated_at.
-- ============================================================================
create or replace function public.processes_guard()
returns trigger language plpgsql security definer set search_path = public as $g$
begin
  if tg_op = 'UPDATE' then new.updated_at := now(); end if;
  -- Qualquer pessoa da equipe pode escolher e trocar o responsavel (ao criar e ao editar).
  return new;
end;
$g$;

-- ============================================================================
-- 56) Pedidos ao financeiro: Nota Fiscal e Conta para pagamento (em Pedidos internos)
-- Dois tipos novos em internal_requests. Quem pede vê só os próprios; administradores
-- (hoje Otávio e Ricardo) veem e tratam todos, como nos demais pedidos.
--   nota_fiscal: cliente (client_name), valor, dados para emissão (description)
--   pagamento:   favorecido (client_name), valor, vencimento (due_date), código/PIX (pay_code), boleto em anexo
-- ============================================================================
alter table public.internal_requests drop constraint if exists internal_requests_kind_check;
alter table public.internal_requests
  add constraint internal_requests_kind_check check (kind in ('ti', 'compras', 'reembolso', 'nota_fiscal', 'pagamento'));
alter table public.internal_requests add column if not exists due_date date;
alter table public.internal_requests add column if not exists client_name text;
alter table public.internal_requests add column if not exists pay_code text;
alter table public.internal_requests drop constraint if exists internal_requests_client_name_check;
alter table public.internal_requests add constraint internal_requests_client_name_check check (client_name is null or char_length(client_name) <= 200);
alter table public.internal_requests drop constraint if exists internal_requests_pay_code_check;
alter table public.internal_requests add constraint internal_requests_pay_code_check check (pay_code is null or char_length(pay_code) <= 300);
alter table public.internal_requests drop constraint if exists internal_requests_finance_check;
alter table public.internal_requests add constraint internal_requests_finance_check check (
  kind not in ('nota_fiscal', 'pagamento') or (amount is not null and client_name is not null)
);
alter table public.internal_requests drop constraint if exists internal_requests_pagamento_check;
alter table public.internal_requests add constraint internal_requests_pagamento_check check (kind <> 'pagamento' or due_date is not null);

-- ============================================================================
-- 57. Tarefa recorrente (série)
-- ----------------------------------------------------------------------------
-- Cada repetição é uma tarefa normal; as da mesma série compartilham series_id.
-- Edição e exclusão perguntam: só esta, esta e as futuras, ou todas.
-- ============================================================================

alter table public.process_activities
  add column if not exists series_id uuid;

create index if not exists process_activities_series_idx
  on public.process_activities (series_id, due_date) where series_id is not null;

-- ============================================================================
-- 58. Cronômetro do timesheet
-- ----------------------------------------------------------------------------
-- Um cronômetro por pessoa (user_id é a chave). Começa a contar na hora, sem
-- processo; o processo, caso ou cliente é escolhido ao lançar as horas.
-- stopped_at preenchido = parado, aguardando lançar ou descartar.
-- Cada pessoa só enxerga e mexe no próprio cronômetro.
-- ============================================================================

create table if not exists public.timesheet_timers (
  user_id uuid primary key default auth.uid() references public.profiles(id) on delete cascade,
  started_at timestamptz not null default now(),
  stopped_at timestamptz
);

alter table public.timesheet_timers enable row level security;

drop policy if exists own_timer on public.timesheet_timers;
create policy own_timer on public.timesheet_timers for all to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

grant select, insert, update, delete on table public.timesheet_timers to authenticated;

-- ============================================================================
-- 59. Árvore processual: vínculos entre processos
-- ============================================================================
-- Liga processos entre si. Três tipos:
--   derivado: related_id é derivado de process_id (recurso, incidente, cumprimento
--             de sentença...). process_id é o principal.
--   apenso:   related_id está apensado a process_id (process_id é o principal).
--   conexo:   os dois têm relação, sem hierarquia. Guardado uma vez só, com
--             process_id < related_id.
-- Regras: um processo só tem um principal (derivado ou apenso); não pode haver
-- ciclo; o mesmo par de processos só se liga uma vez. Ao apagar um processo, os
-- vínculos dele somem junto (os outros processos continuam).
-- ============================================================================

create table if not exists public.process_links (
  id bigint generated always as identity primary key,
  process_id bigint not null references public.processes (id) on delete cascade,
  related_id bigint not null references public.processes (id) on delete cascade,
  kind text not null,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  constraint process_links_kind_check check (kind in ('derivado', 'apenso', 'conexo')),
  constraint process_links_distinct_check check (process_id <> related_id),
  constraint process_links_conexo_order_check check (kind <> 'conexo' or process_id < related_id)
);

-- O mesmo par de processos só se liga uma vez, em qualquer tipo ou ordem.
create unique index if not exists process_links_pair_uidx
  on public.process_links (least(process_id, related_id), greatest(process_id, related_id));

-- Um processo só tem um principal.
create unique index if not exists process_links_one_parent_uidx
  on public.process_links (related_id) where kind in ('derivado', 'apenso');

create index if not exists process_links_process_idx on public.process_links (process_id);
create index if not exists process_links_related_idx on public.process_links (related_id);

-- Impede ciclo: o principal não pode ser derivado/apenso (direto ou indireto) do próprio filho.
create or replace function public.process_links_no_cycle()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.kind in ('derivado', 'apenso') then
    if exists (
      with recursive up(id) as (
        select new.process_id
        union
        select l.process_id
          from public.process_links l
          join up on l.related_id = up.id
         where l.kind in ('derivado', 'apenso')
      )
      select 1 from up where id = new.related_id
    ) then
      raise exception 'Esse vínculo criaria um ciclo entre os processos.' using errcode = 'P0001';
    end if;
  end if;
  return new;
end;
$$;

revoke execute on function public.process_links_no_cycle() from public, anon, authenticated;

drop trigger if exists process_links_no_cycle on public.process_links;
create trigger process_links_no_cycle
  before insert or update on public.process_links
  for each row execute function public.process_links_no_cycle();

alter table public.process_links enable row level security;

-- Toda a equipe vê e mexe nos vínculos, como nos demais dados dos processos.
drop policy if exists team_all on public.process_links;
create policy team_all on public.process_links for all to authenticated
  using (true)
  with check (true);

grant select, insert, delete on table public.process_links to authenticated;
grant all on table public.process_links to service_role;
revoke all on table public.process_links from anon;

-- ============================================================================
-- 60. Tarefas ligadas a um prazo, evento ou audiência (ex.: o prazo é do advogado, que delega uma tarefa ao estagiário)
-- A tarefa continua sendo uma atividade normal (aparece na Agenda, no Meu dia e no Kanban);
-- parent_id só indica a qual prazo/evento/audiência ela pertence. Apagar o prazo/evento/audiência NÃO apaga a tarefa.
-- ============================================================================

alter table public.process_activities
  add column if not exists parent_id bigint references public.process_activities(id) on delete set null;

do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'process_activities_parent_not_self') then
    alter table public.process_activities add constraint process_activities_parent_not_self check (parent_id is null or parent_id <> id);
  end if;
end $$;

create index if not exists process_activities_parent_idx on public.process_activities (parent_id) where parent_id is not null;

create or replace function public.process_activities_parent_chk()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  pk text;
begin
  if new.parent_id is not null then
    if new.kind <> 'tarefa' then
      raise exception 'Só tarefas podem ser ligadas a um prazo, evento ou audiência.';
    end if;
    select kind into pk from public.process_activities where id = new.parent_id;
    if pk is null or pk not in ('prazo', 'evento', 'audiencia') then
      raise exception 'A tarefa só pode ser ligada a um prazo, evento ou audiência.';
    end if;
  end if;
  if tg_op = 'UPDATE' and old.kind in ('prazo', 'evento', 'audiencia') and new.kind <> old.kind
     and exists (select 1 from public.process_activities where parent_id = new.id) then
    raise exception 'Este item tem tarefas ligadas. Desfaça a ligação antes de mudar o tipo.';
  end if;
  return new;
end $$;

revoke execute on function public.process_activities_parent_chk() from public, anon, authenticated;

drop trigger if exists process_activities_parent_trg on public.process_activities;
create trigger process_activities_parent_trg
  before insert or update of parent_id, kind on public.process_activities
  for each row execute function public.process_activities_parent_chk();

-- ============================================================================
-- 61. Kanban: quem executou continua acompanhando o cartão na Revisão e no Para protocolo
-- ----------------------------------------------------------------------------
-- Quando o cartão vai para o revisor ou para a controladoria, o responsável passa a ser
-- outra pessoa. following_id guarda quem executou, para o cartão continuar aparecendo no
-- Meu dia e na Agenda dele até a conclusão. Ao voltar para trabalho, a marca sai.
-- ============================================================================

alter table public.process_activities
  add column if not exists following_id uuid references public.profiles(id) on delete set null;

create index if not exists process_activities_following_idx on public.process_activities (following_id) where following_id is not null;

create or replace function public.kanban_handoff() returns trigger
language plpgsql
set search_path to 'public'
as $fn$
declare
  v_new_name text;
  v_new_done boolean;
  v_board uuid;
  v_old_name text;
  v_old_handoff boolean;
  v_proto uuid;
begin
  if new.kanban_column_id is not distinct from old.kanban_column_id then
    return new;
  end if;
  new.kanban_moved_at := now();
  -- responsável trocado de propósito nesta mesma gravação: respeita e não mexe
  if new.responsible_id is distinct from old.responsible_id
     or new.responsible_label is distinct from old.responsible_label then
    return new;
  end if;
  if new.kanban_column_id is null then
    return new;
  end if;

  select lower(name), is_done, board_id into v_new_name, v_new_done, v_board
    from public.kanban_columns where id = new.kanban_column_id;
  if old.kanban_column_id is not null then
    select lower(name) into v_old_name from public.kanban_columns where id = old.kanban_column_id;
  end if;
  v_old_handoff := coalesce(v_old_name like 'revis%' or v_old_name like 'para protocolo%', false);

  if v_new_name like 'revis%' then
    if new.reviewer_id is not null and new.reviewer_id is distinct from new.responsible_id then
      if not v_old_handoff and new.responsible_id is not null then
        new.executor_id := new.responsible_id;
      end if;
      new.responsible_id := new.reviewer_id;
      new.responsible_label := null;
      new.following_id := case when new.executor_id is distinct from new.responsible_id then new.executor_id else null end;
    end if;
  elsif v_new_name like 'para protocolo%' then
    select protocol_user_id into v_proto from public.kanban_boards where id = v_board;
    if v_proto is not null and new.responsible_id is distinct from v_proto then
      if not v_old_handoff and new.responsible_id is not null then
        new.executor_id := new.responsible_id;
      end if;
      new.responsible_id := v_proto;
      new.responsible_label := null;
      new.following_id := case when new.executor_id is distinct from new.responsible_id then new.executor_id else null end;
    end if;
  elsif v_old_handoff and not coalesce(v_new_done, false) then
    -- voltou da revisão/protocolo para trabalho: devolve a quem executou (sem e-mail)
    new.following_id := null;
    if new.executor_id is not null and new.responsible_id is distinct from new.executor_id then
      new.responsible_id := new.executor_id;
      new.responsible_label := null;
      new.delegation_notified_to := new.executor_id::text;
    end if;
  end if;
  return new;
end
$fn$;

-- Cartões que já estão na Revisão ou no Para protocolo: quem executou passa a acompanhar.
update public.process_activities a
   set following_id = a.executor_id
  from public.kanban_columns c
 where c.id = a.kanban_column_id
   and (lower(c.name) like 'revis%' or lower(c.name) like 'para protocolo%')
   and a.status in ('a_fazer', 'em_andamento')
   and a.executor_id is not null
   and a.responsible_id is distinct from a.executor_id
   and a.following_id is null;

-- ============================================================================
-- 62. Publicações (DJEN): tabelas, regras e proteção
-- A função de borda "publications-sync" busca no DJEN (consulta pública do CNJ) as
-- intimações em nome das OABs de pub_lawyers, às 8h e às 17h (Brasília), e grava em publications.
-- Só estrutura aqui: nenhuma publicação, número de processo, OAB ou nome fica neste arquivo público.
-- A equipe vê e trata; só a função (service_role) cria publicações.
-- ============================================================================
create table if not exists public.pub_lawyers (
  id bigint generated always as identity primary key,
  name text not null,
  oab_number text not null,
  oab_uf text not null,
  active boolean not null default true,
  last_run_at timestamptz,
  last_ok_at timestamptz,
  created_at timestamptz not null default now(),
  constraint pub_lawyers_name_chk check (char_length(name) between 1 and 200),
  constraint pub_lawyers_oab_chk check (oab_number ~ '^[0-9]{1,10}$' and oab_uf ~ '^[A-Z]{2}$'),
  constraint pub_lawyers_oab_uidx unique (oab_number, oab_uf)
);

create table if not exists public.publications (
  id bigint generated always as identity primary key,
  djen_id bigint not null,
  process_number text not null,
  court text,
  organ text,
  available_on date not null,
  comm_type text,
  doc_type text,
  class_name text,
  body text,
  link text,
  process_id bigint references public.processes (id) on delete set null,
  status text not null default 'nao_tratada',
  treated_by uuid,
  treated_at timestamptz,
  note text,
  discard_reason text,
  activity_id bigint references public.process_activities (id) on delete set null,
  first_seen_at timestamptz not null default now(),
  constraint publications_djen_uidx unique (djen_id),
  constraint publications_number_chk check (process_number ~ '^[0-9]{10,25}$'),
  constraint publications_status_chk check (status in ('nao_tratada', 'tratada', 'descartada')),
  constraint publications_note_chk check (note is null or char_length(note) <= 2000),
  constraint publications_reason_chk check (discard_reason is null or char_length(discard_reason) <= 500)
);
create index if not exists publications_status_idx on public.publications (status, available_on desc);
create index if not exists publications_process_idx on public.publications (process_id);
create index if not exists publications_number_idx on public.publications (process_number);

create table if not exists public.publication_lawyers (
  publication_id bigint not null references public.publications (id) on delete cascade,
  lawyer_id bigint not null references public.pub_lawyers (id) on delete cascade,
  constraint publication_lawyers_pkey primary key (publication_id, lawyer_id)
);

create table if not exists public.pub_runs (
  id bigint generated always as identity primary key,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  lawyer_id bigint references public.pub_lawyers (id) on delete set null,
  window_start date,
  window_end date,
  fetched integer not null default 0,
  new_count integer not null default 0,
  ok boolean,
  error text
);
create index if not exists pub_runs_started_idx on public.pub_runs (started_at desc);

create table if not exists public.pub_settings (
  id smallint primary key default 1,
  alert_after_hours integer not null default 24,
  silence_business_days integer not null default 3,
  extra_alert_emails text[] not null default '{}',
  last_error_alert_at timestamptz,
  last_silence_alert_at timestamptz,
  constraint pub_settings_one check (id = 1)
);
insert into public.pub_settings (id) values (1) on conflict (id) do nothing;

-- Liga a publicação ao processo cadastrado (CNJ só com os 20 dígitos).
create or replace function public.publications_link_process()
returns trigger language plpgsql security definer set search_path = public as $fn$
begin
  if new.process_id is null then
    select p.id into new.process_id
      from public.processes p
     where regexp_replace(coalesce(p.cnj_number, ''), '\D', '', 'g') = new.process_number
     order by p.id
     limit 1;
  end if;
  return new;
end
$fn$;
drop trigger if exists trg_publications_link on public.publications;
create trigger trg_publications_link before insert on public.publications
  for each row execute function public.publications_link_process();

-- Quando um processo é cadastrado (ou ganha CNJ), liga as publicações que já estavam esperando.
create or replace function public.processes_link_publications()
returns trigger language plpgsql security definer set search_path = public as $fn$
declare v_num text;
begin
  v_num := regexp_replace(coalesce(new.cnj_number, ''), '\D', '', 'g');
  if v_num <> '' then
    perform set_config('pub.relink', '1', true);
    update public.publications set process_id = new.id where process_id is null and process_number = v_num;
    perform set_config('pub.relink', '0', true);
  end if;
  return new;
end
$fn$;
drop trigger if exists trg_processes_link_publications on public.processes;
create trigger trg_processes_link_publications after insert or update of cnj_number on public.processes
  for each row execute function public.processes_link_publications();

-- A equipe só muda status, observação, motivo e atividade; quem tratou e quando são carimbados aqui.
create or replace function public.publications_guard()
returns trigger language plpgsql security definer set search_path = public as $fn$
begin
  if current_setting('pub.relink', true) = '1' then return new; end if;
  if tg_op = 'UPDATE' and auth.uid() is not null then
    if (to_jsonb(new) - 'status' - 'treated_by' - 'treated_at' - 'note' - 'discard_reason' - 'activity_id')
       is distinct from
       (to_jsonb(old) - 'status' - 'treated_by' - 'treated_at' - 'note' - 'discard_reason' - 'activity_id') then
      raise exception 'Só o status, a observação, o motivo do descarte e a atividade podem ser alterados.';
    end if;
    if new.status is distinct from old.status then
      if new.status = 'nao_tratada' then
        new.treated_by := null; new.treated_at := null;
      else
        new.treated_by := auth.uid(); new.treated_at := now();
      end if;
    else
      new.treated_by := old.treated_by; new.treated_at := old.treated_at;
    end if;
  end if;
  return new;
end
$fn$;
drop trigger if exists trg_publications_guard on public.publications;
create trigger trg_publications_guard before update on public.publications
  for each row execute function public.publications_guard();

-- Registro de auditoria enxuto (sem copiar o texto da publicação).
create or replace function public.publications_audit()
returns trigger language plpgsql security definer set search_path = public as $fn$
begin
  if new.status is distinct from old.status or new.activity_id is distinct from old.activity_id then
    insert into public.proc_audit_log (table_name, row_id, action, old_data, new_data, changed_by)
    values ('publications', new.id::text, 'UPDATE',
            jsonb_build_object('status', old.status, 'activity_id', old.activity_id),
            jsonb_build_object('status', new.status, 'activity_id', new.activity_id), auth.uid());
  end if;
  return new;
end
$fn$;
drop trigger if exists trg_publications_audit on public.publications;
create trigger trg_publications_audit after update on public.publications
  for each row execute function public.publications_audit();

revoke execute on function public.publications_link_process() from public, anon, authenticated;
revoke execute on function public.processes_link_publications() from public, anon, authenticated;
revoke execute on function public.publications_guard() from public, anon, authenticated;
revoke execute on function public.publications_audit() from public, anon, authenticated;

alter table public.pub_lawyers enable row level security;
alter table public.publications enable row level security;
alter table public.publication_lawyers enable row level security;
alter table public.pub_runs enable row level security;
alter table public.pub_settings enable row level security;

drop policy if exists team_select on public.pub_lawyers;
create policy team_select on public.pub_lawyers for select to authenticated using (true);
drop policy if exists admin_write on public.pub_lawyers;
create policy admin_write on public.pub_lawyers for all to authenticated
  using (exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin))
  with check (exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin));

drop policy if exists team_select on public.publications;
create policy team_select on public.publications for select to authenticated using (true);
drop policy if exists team_update on public.publications;
create policy team_update on public.publications for update to authenticated using (true) with check (true);

drop policy if exists team_select on public.publication_lawyers;
create policy team_select on public.publication_lawyers for select to authenticated using (true);

drop policy if exists team_select on public.pub_runs;
create policy team_select on public.pub_runs for select to authenticated using (true);

drop policy if exists team_select on public.pub_settings;
create policy team_select on public.pub_settings for select to authenticated using (true);
drop policy if exists admin_update on public.pub_settings;
create policy admin_update on public.pub_settings for update to authenticated
  using (exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin))
  with check (exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin));

grant select, insert, update, delete on table public.pub_lawyers to authenticated;
grant select, update on table public.publications to authenticated;
grant select on table public.publication_lawyers, public.pub_runs to authenticated;
grant select, update on table public.pub_settings to authenticated;
grant all on table public.pub_lawyers, public.publications, public.publication_lawyers,
  public.pub_runs, public.pub_settings to service_role;
revoke all on table public.pub_lawyers, public.publications, public.publication_lawyers,
  public.pub_runs, public.pub_settings from anon;
