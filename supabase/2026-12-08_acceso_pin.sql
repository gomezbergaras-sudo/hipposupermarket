begin;

create schema hp_pin;
revoke all on schema hp_pin from public, anon, authenticated;
create extension if not exists pgcrypto with schema extensions;

create table hp_pin.credenciales (
  usuario_id text primary key,
  pin_hash text not null,
  ventana timestamptz not null default now(),
  intentos integer not null default 0
);

create table hp_pin.sesiones (
  token_hash bytea primary key,
  usuario_id text not null,
  vence timestamptz not null
);
create index hp_pin_sesiones_usuario on hp_pin.sesiones(usuario_id);
create index hp_pin_sesiones_vence on hp_pin.sesiones(vence);

-- Resuelve la ubicación de pgcrypto sin añadir esquemas al search_path de las funciones.
do $$
declare esquema text;
begin
  select n.nspname into strict esquema from pg_extension e join pg_namespace n on n.oid = e.extnamespace
  where e.extname = 'pgcrypto';
  execute format('create function hp_pin.cifrar_pin(text,text) returns text language sql immutable set search_path = '''' as %L',
    format('select %I.crypt($1, $2)', esquema));
  execute format('create function hp_pin.nuevo_hash(text) returns text language sql volatile set search_path = '''' as %L',
    format('select %I.crypt($1, %I.gen_salt(''bf'', 10))', esquema, esquema));
end $$;

alter table public.usuarios alter column clave drop not null;
insert into hp_pin.credenciales(usuario_id, pin_hash)
select id::text, hp_pin.nuevo_hash(btrim(clave::text)) from public.usuarios where nullif(btrim(clave::text), '') is not null;

-- Conserva los PIN anteriores fuera del alcance de la API, también para poder revertir el despliegue.
revoke select on public.usuarios from public, anon, authenticated;
revoke select (clave) on public.usuarios from public, anon, authenticated;
do $$
declare campos text;
begin
  select string_agg(quote_ident(a.attname), ', ' order by a.attnum) into campos
  from pg_attribute a where a.attrelid = 'public.usuarios'::regclass and a.attnum > 0 and not a.attisdropped
    and a.attname in ('id','nombre','activo','es_gerencia','es_supervisor','es_asistente','es_rrhh',
      'permisos','area','areas','empleado_id','idioma','creado','actualizado');
  execute format('grant select (%s) on public.usuarios to anon, authenticated',campos);
end $$;

create function hp_pin.proteger_clave() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    delete from hp_pin.credenciales where usuario_id = old.id::text;
    delete from hp_pin.sesiones where usuario_id = old.id::text;
    return old;
  end if;
  if new.clave is not null then
    if new.clave::text !~ '^[0-9]{6}$' then raise exception 'El PIN debe tener 6 dígitos'; end if;
    insert into hp_pin.credenciales(usuario_id, pin_hash) values (new.id::text, hp_pin.nuevo_hash(new.clave::text))
      on conflict (usuario_id) do update set pin_hash = excluded.pin_hash, ventana = now(), intentos = 0;
    delete from hp_pin.sesiones where usuario_id = new.id::text;
    new.clave := null;
  end if;
  return new;
end $$;

create trigger hp_proteger_clave_pin before insert or update of clave or delete on public.usuarios
for each row execute function hp_pin.proteger_clave();

create function hp_pin.perfil(p_token text) returns public.usuarios
language sql stable security definer set search_path = ''
as $$
  select u from hp_pin.sesiones s join public.usuarios u on u.id::text = s.usuario_id
  where p_token ~ '^[a-f0-9]{64}$' and s.token_hash = sha256(convert_to(p_token, 'UTF8'))
    and s.vence > now() and u.activo is distinct from false
$$;

create function hp_pin.puede(p_perfil public.usuarios, p_permiso text) returns boolean
language sql stable set search_path = ''
as $$ select coalesce(p_perfil.es_gerencia, false) or coalesce(to_jsonb(p_perfil.permisos) ? p_permiso, false) $$;

create function public.hp_pin_ingresar(p_usuario text, p_pin text) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  usuario public.usuarios%rowtype;
  clave_hash text;
  token text;
  ahora timestamptz := statement_timestamp();
  limite timestamptz := ahora - interval '10 minutes';
begin
  if coalesce(length(p_usuario), 0) not between 1 and 150 or coalesce(p_pin, '') !~ '^[0-9]{6}$' then return null; end if;
  select * into usuario from public.usuarios u where u.activo is distinct from false
    and lower(btrim(u.nombre)) = lower(btrim(p_usuario)) order by u.id limit 1;
  if not found then return null; end if;

  update hp_pin.credenciales c set
    intentos = case when c.ventana <= limite then 1 else c.intentos + 1 end,
    ventana = case when c.ventana <= limite then ahora else c.ventana end
    where c.usuario_id = usuario.id::text and (c.ventana <= limite or c.intentos < 8)
    returning c.pin_hash into clave_hash;
  if clave_hash is null or hp_pin.cifrar_pin(p_pin, clave_hash) is distinct from clave_hash then return null; end if;

  update hp_pin.credenciales set intentos = 0, ventana = ahora where usuario_id = usuario.id::text;
  delete from hp_pin.sesiones where vence <= ahora;
  token := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
  insert into hp_pin.sesiones values (sha256(convert_to(token,'UTF8')), usuario.id::text, ahora + interval '7 days');
  return jsonb_build_object('token',token,'perfil',to_jsonb(usuario) - 'clave');
end $$;

create function public.hp_pin_sesion(p_token text) returns jsonb
language sql stable security definer set search_path = ''
as $$ select to_jsonb(hp_pin.perfil(p_token)) - 'clave' $$;

create function public.hp_pin_salir(p_token text) returns void
language sql security definer set search_path = ''
as $$ delete from hp_pin.sesiones where p_token ~ '^[a-f0-9]{64}$' and token_hash = sha256(convert_to(p_token,'UTF8')) $$;

revoke all on function public.hp_pin_ingresar(text,text), public.hp_pin_sesion(text), public.hp_pin_salir(text) from public, anon, authenticated;
grant execute on function public.hp_pin_ingresar(text,text), public.hp_pin_sesion(text), public.hp_pin_salir(text) to anon, authenticated;

-- El acceso directo se conserva para lectura. Las escrituras de deuda o de roles pasan por la sesión de PIN.
do $$
declare tabla text;
declare campo text;
begin
  foreach tabla in array array['usuarios','facturas_rec','deudas','pagos_prov'] loop
    execute format('revoke insert, update, delete, truncate on public.%I from public, anon, authenticated', tabla);
    for campo in select a.attname from pg_attribute a
      where a.attrelid = format('public.%I', tabla)::regclass and a.attnum > 0 and not a.attisdropped
    loop
      execute format('revoke insert (%I), update (%I) on public.%I from public, anon, authenticated', campo, campo, tabla);
    end loop;
  end loop;
end $$;

alter table public.config enable row level security;
revoke truncate on public.config from public, anon, authenticated;
create policy hp_config_fin_insert on public.config as restrictive for insert to anon, authenticated
with check (id::text not in ('tipo_cambio','deuda_corte'));
create policy hp_config_fin_update on public.config as restrictive for update to anon, authenticated
using (id::text not in ('tipo_cambio','deuda_corte')) with check (id::text not in ('tipo_cambio','deuda_corte'));
create policy hp_config_fin_delete on public.config as restrictive for delete to anon, authenticated
using (id::text not in ('tipo_cambio','deuda_corte'));

create function public.hp_pin_escribir(p_token text, p_tabla text, p_accion text, p_id text, p_datos jsonb, p_esperado jsonb default null)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  usuario public.usuarios%rowtype := hp_pin.perfil(p_token);
  columnas text;
  valores text;
  asignaciones text;
  resultado jsonb;
  anterior_restauracion text := current_setting('hp.restaurando_pagos', true);
begin
  if usuario.id is null then raise exception 'Vuelve a iniciar sesión con tu usuario y PIN' using errcode = '28000'; end if;
  if p_tabla is null or p_tabla not in ('usuarios','facturas_rec','deudas','pagos_prov','config')
    or p_accion is null or p_accion not in ('insertar','editar','borrar','restaurar') or nullif(p_id,'') is null then
    raise exception 'Operación inválida';
  end if;
  if p_tabla in ('usuarios','config') or p_accion = 'restaurar' then
    if usuario.es_gerencia is not true then raise exception 'Solo Gerencia puede realizar esta operación' using errcode = '42501'; end if;
  elsif not hp_pin.puede(usuario,'deudas') or (p_accion <> 'insertar' and not hp_pin.puede(usuario,'pagos_editar')) then
    raise exception 'Sin permiso para modificar este registro de deuda' using errcode = '42501';
  end if;
  if p_tabla = 'config' and p_id not in ('tipo_cambio','deuda_corte') then raise exception 'Ajuste inválido'; end if;

  if p_tabla = 'usuarios' and p_accion in ('editar','borrar') then
    perform pg_advisory_xact_lock(hashtext('hipposupermarket.usuarios.gerencia'));
    if exists(select 1 from public.usuarios u where u.id::text = p_id and u.es_gerencia is true and u.activo is distinct from false)
      and (p_accion = 'borrar' or p_datos->'es_gerencia' = 'false'::jsonb or p_datos->'activo' = 'false'::jsonb)
      and not exists(select 1 from public.usuarios u where u.id::text <> p_id and u.es_gerencia is true and u.activo is distinct from false) then
      raise exception 'Debe quedar al menos un usuario de Gerencia activo';
    end if;
  end if;

  perform set_config('hp.pin_actor', usuario.id::text, true);
  if p_accion = 'restaurar' and p_tabla = 'pagos_prov' then perform set_config('hp.restaurando_pagos','si',true); end if;

  if p_accion = 'borrar' then
    execute format('delete from public.%I t where t.id::text = $1 returning to_jsonb(t)',p_tabla) into resultado using p_id;
  else
    if jsonb_typeof(p_datos) is distinct from 'object' then raise exception 'Datos inválidos'; end if;
    p_datos := p_datos - 'id';
    if p_accion = 'editar' then
      p_datos := p_datos - array['creado','actualizado','modificado'];
    else
      p_datos := p_datos || jsonb_build_object('id', p_id);
      if p_accion = 'insertar' then p_datos := p_datos || jsonb_build_object('creado',statement_timestamp()); end if;
    end if;
    select string_agg(quote_ident(a.attname), ', ' order by a.attnum),
      string_agg('r.' || quote_ident(a.attname), ', ' order by a.attnum),
      string_agg(format('%1$I = r.%1$I', a.attname), ', ' order by a.attnum)
    into columnas, valores, asignaciones
    from pg_attribute a where a.attrelid = format('public.%I',p_tabla)::regclass and a.attnum > 0 and not a.attisdropped
      and a.attgenerated = '' and a.attidentity = '' and p_datos ? a.attname;
    if columnas is null then raise exception 'No hay cambios'; end if;
    if p_accion = 'editar' then
      execute format('update public.%1$I t set %2$s from jsonb_populate_record(null::public.%1$I, $1) r
        where t.id::text = $2 and ($3 is null or to_jsonb(t) @> $3) returning to_jsonb(t)', p_tabla, asignaciones)
        into resultado using p_datos,p_id,p_esperado;
    elsif p_accion = 'restaurar' then
      execute format('insert into public.%1$I as t (%2$s) select %3$s from jsonb_populate_record(null::public.%1$I, $1) r on conflict (id) do nothing returning to_jsonb(t)', p_tabla,columnas,valores)
        into resultado using p_datos;
    else
      execute format('insert into public.%1$I as t (%2$s) select %3$s from jsonb_populate_record(null::public.%1$I, $1) r returning to_jsonb(t)', p_tabla,columnas,valores)
        into resultado using p_datos;
    end if;
  end if;

  if p_accion = 'restaurar' and p_tabla = 'pagos_prov' then perform set_config('hp.restaurando_pagos',coalesce(anterior_restauracion,''),true); end if;
  if resultado is null and p_esperado is not null then raise exception 'El registro cambió. Actualiza la vista y vuelve a abrirlo'; end if;
  if resultado is null and p_accion not in ('restaurar','borrar') then raise exception 'El registro no está disponible'; end if;
  return case when p_tabla = 'usuarios' then resultado - 'clave' else resultado end;
end $$;

revoke all on function public.hp_pin_escribir(text,text,text,text,jsonb,jsonb) from public, anon, authenticated;
grant execute on function public.hp_pin_escribir(text,text,text,text,jsonb,jsonb) to anon, authenticated;

commit;
