begin;

-- Ejecutar después de la migración de empresas. El alias es único en toda la app.
create table hp_privado.accesos_usuario (
  usuario text primary key check (char_length(usuario) between 1 and 100 and usuario !~ '[[:cntrl:]@]'),
  auth_id uuid not null unique references auth.users(id) on delete cascade,
  ventana_inicio timestamptz not null default now(),
  intentos integer not null default 0
);

alter table hp_privado.accesos_usuario enable row level security;
revoke all on hp_privado.accesos_usuario from public, anon, authenticated, service_role;

-- Solo desde la sesión administrativa de SQL Editor, después de vincular la cuenta.
create function public.hp_asignar_login(p_usuario text, p_correo_auth text) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  alias_usuario text := lower(btrim(p_usuario));
  cuenta uuid;
begin
  if alias_usuario is null or char_length(alias_usuario) not between 1 and 100 or alias_usuario ~ '[[:cntrl:]@]' then
    raise exception 'El usuario debe tener de 1 a 100 caracteres y no incluir un correo';
  end if;

  select a.id into cuenta from auth.users a
  where lower(a.email) = lower(btrim(p_correo_auth)) and a.deleted_at is null;
  if cuenta is null then raise exception 'La cuenta de Auth no existe'; end if;

  if not exists (select 1 from public.hp_master m where m.auth_id = cuenta)
    and not exists (select 1 from public.usuarios u where u.auth_usuario_id = cuenta and u.activo is distinct from false) then
    raise exception 'Vincula primero la cuenta con un perfil activo de la empresa';
  end if;

  insert into hp_privado.accesos_usuario (usuario, auth_id) values (alias_usuario, cuenta)
  on conflict (auth_id) do update set usuario = excluded.usuario;
exception when unique_violation then
  raise exception 'El usuario de acceso ya está asignado a otra cuenta';
end $$;

-- La función Edge usa esta consulta. Las sesiones de la app no pueden resolver identidades de Auth.
create function public.hp_resolver_login(p_usuario text) returns text
language plpgsql security definer set search_path = ''
as $$
declare
  ahora timestamptz := statement_timestamp();
  vencimiento timestamptz := ahora - interval '5 minutes';
  cuenta uuid;
begin
  update hp_privado.accesos_usuario a set
    intentos = case when a.ventana_inicio <= vencimiento then 1 else a.intentos + 1 end,
    ventana_inicio = case when a.ventana_inicio <= vencimiento then ahora else a.ventana_inicio end
  where a.usuario = lower(btrim(p_usuario)) and (a.ventana_inicio <= vencimiento or a.intentos < 10)
    and (exists (select 1 from public.hp_master m where m.auth_id = a.auth_id)
      or exists (select 1 from public.usuarios u where u.auth_usuario_id = a.auth_id and u.activo is distinct from false))
  returning a.auth_id into cuenta;
  return (select a.email from auth.users a where a.id = cuenta and a.deleted_at is null);
end $$;

revoke all on function public.hp_asignar_login(text,text), public.hp_resolver_login(text) from public, anon, authenticated, service_role;
grant execute on function public.hp_resolver_login(text) to service_role;

commit;
