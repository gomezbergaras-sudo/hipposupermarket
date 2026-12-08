begin;

create table public.hp_empresas (
  id uuid primary key default gen_random_uuid(),
  nombre text not null check (length(trim(nombre)) between 1 and 100),
  slug text not null unique check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and length(slug) <= 60),
  modulos_inactivos text[] not null default '{}',
  siguiente_venta bigint not null default 1,
  creado timestamptz not null default now()
);
insert into public.hp_empresas(id, nombre, slug)
values ('00000000-0000-4000-8000-000000000001', 'Hipposupermarket', 'hipposupermarket');

create table public.hp_master (
  auth_id uuid primary key references auth.users(id) on delete cascade
);
alter table public.hp_empresas enable row level security;
alter table public.hp_master enable row level security;
revoke all on public.hp_empresas, public.hp_master from public, anon, authenticated;

create schema hp_privado;
revoke all on schema hp_privado from public, anon, authenticated;
grant usage on schema hp_privado to authenticated;

-- Las filas existentes pertenecen a la empresa original. El DEFAULT de backfill
-- se quita antes de habilitar el nuevo alcance de cada petición.
do $$
declare
  t text;
  pk text;
  original constant uuid := '00000000-0000-4000-8000-000000000001';
begin
  foreach t in array array[
    'usuarios','config','empleados','bonos','evaluaciones','evalsup','asistencia','tareas',
    'asignaciones','nomina','dias_libres','proveedores','productos','ordenes','recepciones',
    'merma','piso_secciones','piso_incidencias','cajas','cierres_caja','cierres_dia','deudas',
    'pagos_prov','facturas_rec','prestamos','inc_personal','quiebres','sesiones','notificaciones',
    'conceptos_pago','salidas','eval_compras','candidatos','parametros_legales','conceptos_nomina',
    'gastos','liquidaciones','historial_salarios','faltantes_desc','personas_gerencia','impulsaciones',
    'cashea_banco','solicitudes_prov','push_subs'
  ] loop
    if to_regclass(format('public.%I',t)) is null then
      if t in ('usuarios','config','productos','impulsaciones','candidatos') then
        raise exception 'Falta la tabla requerida public.%',t;
      end if;
      continue;
    end if;
    execute format('alter table public.%I add column empresa_id uuid not null default %L references public.hp_empresas(id)',t,original);
    execute format('alter table public.%I alter column empresa_id drop default',t);
    if t <> 'push_subs' then
      execute format('create index on public.%I (empresa_id, id)',t);
    else
      execute 'create index on public.push_subs (empresa_id)';
    end if;
  end loop;

  select conname into pk from pg_constraint
  where conrelid = 'public.config'::regclass and contype = 'p';
  if pk is not null then
    execute format('alter table public.config drop constraint %I',pk);
  end if;
  alter table public.config add primary key (empresa_id,id);
end $$;

alter table public.usuarios add column auth_usuario_id uuid unique references auth.users(id) on delete set null;
alter table public.usuarios add column correo_acceso text;
-- Las nuevas fichas solo usan Auth. La columna antigua queda fuera de los grants.
alter table public.usuarios alter column clave drop not null;

create function hp_privado.es_master() returns boolean
language sql stable security definer set search_path = ''
as $$ select exists(select 1 from public.hp_master where auth_id = auth.uid()) $$;

create function hp_privado.empresa_actual() returns uuid
language plpgsql stable security definer set search_path = ''
as $$
declare
  solicitada text := (nullif(current_setting('request.headers',true),'')::jsonb)->>'x-hp-empresa';
  asignada uuid;
begin
  if auth.uid() is null then return null; end if;
  if hp_privado.es_master() then
    select id into asignada from public.hp_empresas where id::text = solicitada;
    return asignada;
  end if;
  select empresa_id into asignada from public.usuarios
  where auth_usuario_id = auth.uid() and activo is distinct from false;
  if solicitada is null or solicitada = asignada::text then return asignada; end if;
  return null;
end $$;

create function hp_privado.es_gerencia() returns boolean
language sql stable security definer set search_path = ''
as $$
  select hp_privado.empresa_actual() is not null and (
    hp_privado.es_master() or exists (
      select 1 from public.usuarios
      where auth_usuario_id = auth.uid() and empresa_id = hp_privado.empresa_actual()
      and activo is distinct from false and es_gerencia is true
    )
  )
$$;

create function hp_privado.puede_gestionar(p_permisos text[]) returns boolean
language sql stable security definer set search_path = ''
as $$
  select hp_privado.es_gerencia() or exists (
    select 1 from public.usuarios u
    where u.auth_usuario_id=auth.uid() and u.empresa_id=hp_privado.empresa_actual()
    and u.activo is distinct from false and coalesce(to_jsonb(u.permisos) ?| p_permisos, false)
  )
$$;

create function hp_privado.puede_configurar(p_clave text) returns boolean
language sql stable security definer set search_path = ''
as $$
  select hp_privado.es_gerencia() or (
    (p_clave in ('retardo_tol','retardo_bsmin','constancia_cfg') or p_clave like 'nomina_tasa_%')
    and exists (
      select 1 from public.usuarios u where u.auth_usuario_id=auth.uid()
        and u.empresa_id=hp_privado.empresa_actual() and u.activo is distinct from false
        and coalesce((to_jsonb(u)->>'es_rrhh')::boolean,false)
    )
  ) or (p_clave='rubros_fac' and hp_privado.puede_gestionar(array['rubros']))
$$;

create function hp_privado.puede_facturar(p_permiso text) returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.hp_empresas e
    where e.id = hp_privado.empresa_actual() and not ('facturacion' = any(e.modulos_inactivos))
    and (
      hp_privado.es_gerencia() or exists (
        select 1 from public.usuarios u
        where u.auth_usuario_id = auth.uid() and u.empresa_id = e.id and u.activo is distinct from false
        and coalesce(to_jsonb(u.permisos) ? p_permiso, false)
      )
    )
  )
$$;

create function hp_privado.empresa_inmutable() returns trigger
language plpgsql set search_path = ''
as $$
begin
  if new.empresa_id is distinct from old.empresa_id then
    raise exception 'No se puede trasladar un registro entre empresas' using errcode='42501';
  end if;
  return new;
end $$;

do $$
declare
  t record;
  p record;
  condicion text;
  campo text;
begin
  for t in
    select c.relname as nombre from pg_constraint con
    join pg_class c on c.oid=con.conrelid
    join pg_namespace n on n.oid=c.relnamespace
    where con.confrelid='public.hp_empresas'::regclass and n.nspname='public'
  loop
    execute format('alter table public.%I enable row level security',t.nombre);
    execute format('revoke all on public.%I from public, anon, authenticated',t.nombre);
    for campo in select attname from pg_attribute
      where attrelid=format('public.%I',t.nombre)::regclass and attnum>0 and not attisdropped
    loop
      execute format('revoke all (%I) on public.%I from public, anon, authenticated',campo,t.nombre);
    end loop;
    for p in select policyname from pg_policies where schemaname='public' and tablename=t.nombre loop
      execute format('drop policy %I on public.%I',p.policyname,t.nombre);
    end loop;
    execute format('alter table public.%I alter column empresa_id set default hp_privado.empresa_actual()',t.nombre);
    execute format('create trigger hp_empresa_inmutable before update of empresa_id on public.%I
                    for each row execute function hp_privado.empresa_inmutable()',t.nombre);
    condicion := 'empresa_id = (select hp_privado.empresa_actual())';
    execute format('create policy hp_leer_empresa on public.%I for select to authenticated using (%s)',t.nombre,condicion);
    if t.nombre = 'usuarios' then
      condicion := condicion || ' and (select hp_privado.es_gerencia())';
    elsif t.nombre = 'config' then
      condicion := condicion || ' and hp_privado.puede_configurar(id::text)';
    elsif t.nombre = 'productos' then
      condicion := condicion || ' and (select hp_privado.puede_gestionar(
        array[''inventario_editar'',''precios_editar'',''recepcion'',''merma'',''compras'']))';
    end if;
    execute format('create policy hp_insertar_empresa on public.%I for insert to authenticated with check (%s)',t.nombre,condicion);
    execute format('create policy hp_editar_empresa on public.%I for update to authenticated using (%s) with check (%s)',t.nombre,condicion,condicion);
    execute format('create policy hp_borrar_empresa on public.%I for delete to authenticated using (%s)',t.nombre,condicion);
    if t.nombre <> 'usuarios' then
      execute format('grant select, insert, update, delete on public.%I to authenticated',t.nombre);
    else
      -- El navegador administra perfiles, pero solo un administrador de Supabase
      -- puede asociarlos a identidades de Auth.
      for campo in select attname from pg_attribute
        where attrelid='public.usuarios'::regclass and attnum>0 and not attisdropped
        and attname in ('id','nombre','activo','es_gerencia','es_supervisor','es_asistente','es_rrhh',
                        'permisos','area','areas','empleado_id','idioma','creado','actualizado','correo_acceso','empresa_id')
      loop
        execute format('grant select (%I) on public.usuarios to authenticated',campo);
        if campo <> 'empresa_id' then
          execute format('grant insert (%I), update (%I) on public.usuarios to authenticated',campo,campo);
        end if;
      end loop;
      grant delete on public.usuarios to authenticated;
    end if;
  end loop;
end $$;

-- Conserva cada FK original y exige además que el registro referenciado sea
-- de la misma empresa. NOT VALID conserva vínculos históricos para revisión y
-- sí valida todas las altas y modificaciones posteriores.
do $$
declare
  r record;
begin
  for r in
    select fk.oid, fk.conrelid::regclass as origen, fk.confrelid::regclass as destino,
           string_agg(quote_ident(a.attname), ', ' order by k.pos) as columnas,
           string_agg(quote_ident(b.attname), ', ' order by k.pos) as referencias
    from pg_constraint fk
    cross join lateral unnest(fk.conkey,fk.confkey) with ordinality k(a,b,pos)
    join pg_attribute a on a.attrelid=fk.conrelid and a.attnum=k.a
    join pg_attribute b on b.attrelid=fk.confrelid and b.attnum=k.b
    where fk.contype='f' and fk.confmatchtype='s'
      and exists(select 1 from pg_attribute x where x.attrelid=fk.conrelid and x.attname='empresa_id' and not x.attisdropped)
      and exists(select 1 from pg_attribute x where x.attrelid=fk.confrelid and x.attname='empresa_id' and not x.attisdropped)
    group by fk.oid,fk.conrelid,fk.confrelid
  loop
    execute format('create unique index if not exists %I on %s (empresa_id, %s)',
      'hp_ref_'||md5(r.destino::text||r.referencias),r.destino,r.referencias);
    execute format('alter table %s add constraint %I foreign key (empresa_id, %s) references %s (empresa_id, %s) deferrable initially deferred not valid',
      r.origen,'hp_empresa_fk_'||r.oid,r.columnas,r.destino,r.referencias);
  end loop;
end $$;

-- Las vistas con dependencias del ecosistema deben respetar las mismas RLS.
do $$
declare r record;
begin
  for r in
    with recursive relacionadas(oid) as (
      select conrelid from pg_constraint where confrelid='public.hp_empresas'::regclass
      union
      select v.oid from relacionadas b join pg_depend d on d.refobjid=b.oid
      join pg_rewrite w on w.oid=d.objid and d.classid='pg_rewrite'::regclass
      join pg_class v on v.oid=w.ev_class where v.relkind in ('v','m')
    )
    select c.oid::regclass as relacion, c.relkind
    from relacionadas b join pg_class c using(oid) where c.relkind in ('v','m')
  loop
    execute format('revoke all on %s from public, anon',r.relacion);
    if r.relkind='v' then
      execute format('alter view %s set (security_invoker=true)',r.relacion);
    else
      execute format('revoke all on %s from authenticated',r.relacion);
    end if;
  end loop;
end $$;

create function public.hp_contexto() returns jsonb
language sql stable security definer set search_path = ''
as $$
  select jsonb_build_object(
    'master', hp_privado.es_master(),
    'nombre', coalesce(nullif(auth.jwt()->'user_metadata'->>'full_name',''), auth.jwt()->>'email','Master'),
    'empresas', coalesce((
      select jsonb_agg(jsonb_build_object('id',e.id,'nombre',e.nombre,'slug',e.slug,
        'modulos_inactivos',e.modulos_inactivos) order by e.nombre)
      from public.hp_empresas e
      where hp_privado.es_master() or e.id = hp_privado.empresa_actual()
    ), '[]'::jsonb),
    'usuario_id', (select u.id::text from public.usuarios u
      where u.auth_usuario_id=auth.uid() and u.activo is distinct from false)
  )
$$;

create function public.hp_crear_empresa(p_nombre text,p_slug text) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare resultado uuid;
begin
  if not hp_privado.es_master() then raise exception 'Solo Master puede crear empresas' using errcode='42501'; end if;
  insert into public.hp_empresas(nombre,slug) values (trim(p_nombre),lower(trim(p_slug))) returning id into resultado;
  return resultado;
end $$;

create function public.hp_guardar_modulos(p_inactivos text[]) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if not hp_privado.es_gerencia() then raise exception 'Solo gerencia puede configurar módulos' using errcode='42501'; end if;
  if p_inactivos is null or cardinality(p_inactivos)>80
    or exists(select 1 from unnest(p_inactivos) m
      where m is null or m in ('inicio','ajustes') or m !~ '^[a-z_]{2,40}$') then
    raise exception 'Lista de módulos inválida';
  end if;
  update public.hp_empresas set modulos_inactivos=p_inactivos where id=hp_privado.empresa_actual();
end $$;

-- Uso administrativo. Conserva el ID de la ficha, sus permisos y las referencias.
create function public.hp_vincular_usuario(p_empresa text, p_perfil text, p_correo text) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  cuenta uuid;
begin
  select id into strict cuenta from auth.users where lower(email)=lower(trim(p_correo));
  if exists(select 1 from public.hp_master where auth_id=cuenta) then
    raise exception 'La cuenta ya es Master';
  end if;
  update public.usuarios u set auth_usuario_id=cuenta, correo_acceso=lower(trim(p_correo))
  from public.hp_empresas e
  where e.slug=p_empresa and u.empresa_id=e.id and u.id::text=p_perfil
    and (u.auth_usuario_id is null or u.auth_usuario_id=cuenta);
  if not found then raise exception 'La ficha no existe en esa empresa o ya está vinculada'; end if;
  return cuenta;
end $$;
revoke all on function public.hp_vincular_usuario(text,text,text) from public,anon,authenticated;

revoke all on function public.hp_contexto(), public.hp_crear_empresa(text,text),
  public.hp_guardar_modulos(text[]) from public,anon,authenticated;
grant execute on function public.hp_contexto(), public.hp_crear_empresa(text,text),
  public.hp_guardar_modulos(text[]) to authenticated;

-- HP_LEGACY_SCOPED_INDEXES
alter table if exists public.pagos_prov add column if not exists referencia_pago text;

do $$
declare
  nombre text;
  definicion text;
begin
  foreach nombre in array array[
    'ux_pagos_prov_referencia_facturas_v3','ux_pagos_prov_referencia_facturas_v2','ux_pagos_prov_referencia_facturas',
    'ux_facturas_rec_proveedor_numero_tipo_v3','ux_facturas_rec_proveedor_numero_tipo_v2','ux_facturas_rec_proveedor_numero_tipo',
    'ux_empleados_cedula_normalizada','ux_proveedores_rif_normalizado',
    'ux_proveedores_nombre_sin_rif','ux_productos_codigo_normalizado'
  ] loop
    select pg_get_indexdef(to_regclass(format('public.%I',nombre))) into definicion;
    if definicion is null then continue; end if;
    definicion:=replace(definicion,'INDEX '||nombre||' ON','INDEX '||nombre||'_empresa ON');
    definicion:=replace(definicion,'USING btree (','USING btree (empresa_id, ');
    execute definicion;
    execute format('drop index public.%I',nombre);
  end loop;
end $$;

-- Si la conciliación anterior ya se instaló, conserva sus validaciones con
-- un alcance explícito también cuando el llamado lo hace una función SQL.
do $$
declare
  nombre text;
  definicion text;
begin
  foreach nombre in array array['hp_bloquear_factura_duplicada','hp_bloquear_clave_natural','hp_evitar_duplicado_exacto'] loop
    select pg_get_functiondef(to_regprocedure('public.'||nombre||'()')) into definicion;
    if definicion is null then continue; end if;
    if nombre = 'hp_bloquear_factura_duplicada' then
      definicion:=replace(definicion, 'WHERE COALESCE(', 'WHERE f.empresa_id = NEW.empresa_id AND COALESCE(');
    elsif nombre = 'hp_bloquear_clave_natural' then
      definicion:=regexp_replace(definicion,
        '(FROM public\.(empleados|proveedores|productos|pagos_prov) ([ep])[[:space:]]+WHERE )',
        '\1\3.empresa_id = NEW.empresa_id AND ', 'g');
    else
      definicion:=replace(definicion, $cadena$'modificado'$cadena$||chr(10),
        $cadena$'modificado', 'codigo_consulta'$cadena$||chr(10));
      definicion:=replace(definicion, $cadena$''modificado'']$cadena$, $cadena$''modificado'', ''codigo_consulta'']$cadena$);
      definicion:=replace(definicion, 'WHERE (to_jsonb(t)', 'WHERE t.empresa_id = $3 AND (to_jsonb(t)');
      definicion:=replace(definicion, 'USING v_datos, v_id;', 'USING v_datos, v_id, NEW.empresa_id;');
    end if;
    execute definicion;
    execute format('revoke all on function public.%I() from public, anon, authenticated',nombre);
  end loop;
end $$;

-- El servicio de Web Push conserva acceso administrativo para entregar avisos.
do $$
begin
  if to_regclass('public.push_subs') is null then return; end if;
  drop policy hp_leer_empresa on public.push_subs;
  drop policy hp_insertar_empresa on public.push_subs;
  drop policy hp_editar_empresa on public.push_subs;
  drop policy hp_borrar_empresa on public.push_subs;
  create policy hp_push_propio on public.push_subs for all to authenticated using (
    empresa_id=(select hp_privado.empresa_actual())
    and usuario_id::text=(select u.id::text from public.usuarios u
      where u.id::text=(public.hp_contexto()->>'usuario_id') and u.empresa_id=public.push_subs.empresa_id)
  ) with check (
    empresa_id=(select hp_privado.empresa_actual())
    and usuario_id::text=(public.hp_contexto()->>'usuario_id')
  );
end $$;
alter table public.impulsaciones add column codigo_consulta uuid unique;

create function public.hp_portal_info(p_slug text,p_tipo text) returns jsonb
language sql stable security definer set search_path = ''
as $$
  select jsonb_build_object('nombre',e.nombre)
  from public.hp_empresas e
  where e.slug=p_slug and p_tipo in ('candidatos','impulsaciones')
    and not (p_tipo=any(e.modulos_inactivos))
$$;

create function public.hp_portal_enviar(p_slug text,p_tipo text,p_datos jsonb) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  empresa uuid;
  codigo uuid:=gen_random_uuid();
  campos text[];
  columnas text;
  datos jsonb;
begin
  if jsonb_typeof(p_datos) is distinct from 'object' or length(p_datos::text)>4400000 then
    raise exception 'Solicitud inválida o demasiado grande';
  end if;
  select e.id into empresa from public.hp_empresas e
  where e.slug=p_slug and not (p_tipo=any(e.modulos_inactivos));
  if not found then raise exception 'Portal no disponible'; end if;

  case p_tipo
    when 'candidatos' then
      campos:=array['oficio','nombre','cedula','telefono','correo','estado_res','poblacion','experiencia','modalidad',
        'empezar','carnet','vehiculo','sobre_ti','cv_nombre','cv_tipo','cv_data'];
      if coalesce(trim(p_datos->>'nombre'),'')='' or coalesce(trim(p_datos->>'cedula'),'')='' then
        raise exception 'Nombre y cédula requeridos';
      end if;
      datos:=jsonb_build_object('estado','Nuevo','asignado_a','','notas','');
    when 'impulsaciones' then
      campos:=array['empresa','rif','contacto','telefono','marca','tipo','producto','fecha','hora_inicio','hora_fin',
        'personas','requerimientos','notas','horas'];
      if coalesce(trim(p_datos->>'rif'),'')='' or coalesce(trim(p_datos->>'producto'),'')=''
        or coalesce(trim(p_datos->>'fecha'),'')='' then raise exception 'RIF, producto y fecha requeridos'; end if;
      datos:=jsonb_build_object('estado','Pendiente','origen','proveedor','codigo_consulta',codigo);
    else
      raise exception 'Portal no disponible';
  end case;
  datos:=datos||(select coalesce(jsonb_object_agg(key,value),'{}') from jsonb_each(p_datos) where key=any(campos))
    ||jsonb_build_object('id','id'||replace(gen_random_uuid()::text,'-',''),'creado',now(),'empresa_id',empresa);
  select string_agg(quote_ident(key),', ' order by key) into columnas from jsonb_object_keys(datos) key;
  execute format('insert into public.%I (%s) select %s from jsonb_populate_record(null::public.%I,$1)',
    p_tipo,columnas,columnas,p_tipo) using datos;
  return codigo;
exception
  when unique_violation then raise exception 'Ya existe una solicitud con esos datos';
end $$;

create function public.hp_portal_estado(p_slug text,p_codigo uuid) returns jsonb
language sql stable security definer set search_path = ''
as $$
  select jsonb_build_object('estado',i.estado,'fecha',i.fecha,'marca',i.marca,
    'producto',i.producto,'respuesta',to_jsonb(i)->>'respuesta')
  from public.impulsaciones i join public.hp_empresas e on e.id=i.empresa_id
  where e.slug=p_slug and i.codigo_consulta=p_codigo and not ('impulsaciones'=any(e.modulos_inactivos))
$$;
revoke all on function public.hp_portal_info(text,text),public.hp_portal_enviar(text,text,jsonb),public.hp_portal_estado(text,uuid)
  from public,anon,authenticated;
grant execute on function public.hp_portal_info(text,text),public.hp_portal_enviar(text,text,jsonb),public.hp_portal_estado(text,uuid)
  to anon,authenticated;
create table public.hp_ventas (
  id uuid primary key,
  empresa_id uuid not null references public.hp_empresas(id),
  numero bigint not null,
  fecha date not null default ((now() at time zone 'America/Caracas')::date),
  creado timestamptz not null default now(),
  usuario_auth uuid not null,
  usuario_nombre text not null,
  cliente text not null default '',
  documento text not null default '',
  total_usd numeric(16,2) not null check (total_usd > 0),
  tasa numeric(16,6) not null check (tasa >= 0),
  items jsonb not null check (jsonb_typeof(items)='array'),
  pagos jsonb not null check (jsonb_typeof(pagos)='array'),
  anulada timestamptz,
  anulada_por uuid,
  motivo_anulacion text,
  unique (empresa_id,numero)
);
create index hp_ventas_empresa_fecha on public.hp_ventas (empresa_id,fecha desc,numero desc);
create index hp_ventas_items_cobrados on public.hp_ventas using gin (items jsonb_path_ops) where anulada is null;
alter table public.hp_ventas enable row level security;
revoke all on public.hp_ventas from public,anon,authenticated;
grant select on public.hp_ventas to authenticated;
create policy hp_leer_ventas on public.hp_ventas for select to authenticated using (
  empresa_id=(select hp_privado.empresa_actual()) and (
    (select hp_privado.puede_facturar('facturacion_reportes')) or
    ((select hp_privado.puede_facturar('facturacion')) and usuario_auth=(select auth.uid()))
  )
);

create function hp_privado.proteger_producto_vendido() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if exists(select 1 from public.hp_ventas v where v.empresa_id=old.empresa_id and v.anulada is null
    and v.items @> jsonb_build_array(jsonb_build_object('producto_id',old.id))) then
    raise exception 'El producto tiene ventas cobradas y debe conservarse para permitir anulaciones';
  end if;
  return old;
end $$;
create trigger hp_proteger_producto_vendido before delete on public.productos
for each row execute function hp_privado.proteger_producto_vendido();

create function hp_privado.tasa_ventas(p_empresa uuid) returns numeric
language sql stable security definer set search_path = ''
as $$
  select coalesce((
    select case when trim(both '"' from c.valor::text) ~ '^[0-9]{1,9}(\.[0-9]{1,6})?$'
      then trim(both '"' from c.valor::text)::numeric else 0 end
    from public.config c where c.empresa_id=p_empresa and c.id='tipo_cambio'
  ),0)
$$;

create function public.hp_registrar_venta(
  p_id uuid, p_items jsonb, p_pagos jsonb, p_cliente text, p_documento text, p_tasa numeric
) returns public.hp_ventas
language plpgsql security definer set search_path = ''
as $$
declare
  empresa uuid:=hp_privado.empresa_actual();
  previo public.hp_ventas%rowtype;
  producto public.productos%rowtype;
  fila record;
  pago record;
  lista jsonb:='[]';
  cobros jsonb:='[]';
  total numeric:=0;
  total_pago numeric:=0;
  precio numeric;
  subtotal numeric;
  stock_actualizado numeric;
  convertido numeric;
  tasa_aplicada numeric;
  folio bigint;
  cajero text;
begin
  if not hp_privado.puede_facturar('facturacion') then
    raise exception 'Sin permiso para facturar' using errcode='42501';
  end if;
  if p_id is null then raise exception 'Identificador de venta requerido'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_id::text,0));
  select * into previo from public.hp_ventas where id=p_id and empresa_id=empresa and usuario_auth=auth.uid();
  if found then return previo; end if;
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_typeof(p_pagos) is distinct from 'array' then
    raise exception 'Agrega productos y cobros';
  end if;
  if jsonb_array_length(p_items) not between 1 and 100 or jsonb_array_length(p_pagos) not between 1 and 20
    or length(coalesce(p_cliente,''))>160 or length(coalesce(p_documento,''))>40 then
    raise exception 'Revisa los productos, cobros y datos del cliente';
  end if;

  -- Bloquea los productos siempre en el mismo orden para ventas simultáneas.
  for fila in
    select x.producto_id, sum(x.cantidad) cantidad, min(x.precio) precio,
      max(x.precio) precio_max, bool_and(coalesce(x.cantidad between 0.001 and 100000
        and scale(x.cantidad)<=3 and x.precio>0,false)) valido
    from jsonb_to_recordset(p_items) x(producto_id text,cantidad numeric,precio numeric)
    group by x.producto_id order by x.producto_id
  loop
    if not fila.valido or fila.cantidad>100000 or fila.precio<>fila.precio_max then
      raise exception 'Cantidad o precio inválido';
    end if;
    select * into producto from public.productos
      where empresa_id=empresa and id::text=fila.producto_id for update;
    if not found then raise exception 'Producto no disponible en esta empresa'; end if;
    precio:=round(coalesce(producto.precio_venta,0)::numeric,2);
    if precio<=0 or precio<>fila.precio then raise exception 'Cambió el precio de %. Actualiza el carrito.',producto.nombre; end if;
    if coalesce(producto.stock,0)<fila.cantidad then raise exception 'Existencias insuficientes para %',producto.nombre; end if;
    subtotal:=round(precio*fila.cantidad,2);
    if subtotal<=0 then raise exception 'El importe de % es inferior a un centavo',producto.nombre; end if;
    total:=total+subtotal;
    update public.productos set stock=stock-fila.cantidad
      where id=producto.id and empresa_id=empresa returning stock into stock_actualizado;
    if stock_actualizado is distinct from producto.stock::numeric-fila.cantidad then
      raise exception 'El inventario de % no admite esa precisión en cantidad',producto.nombre;
    end if;
    lista:=lista||jsonb_build_array(jsonb_build_object('producto_id',producto.id,'nombre',producto.nombre,
      'codigo',producto.codigo,'cantidad',fila.cantidad,'precio',precio,'subtotal',subtotal));
  end loop;

  tasa_aplicada:=hp_privado.tasa_ventas(empresa);
  for pago in select * from jsonb_to_recordset(p_pagos) x(metodo text,moneda text,monto numeric,referencia text) loop
    if pago.metodo is null or pago.metodo not in ('efectivo','tarjeta','pago_movil','transferencia','zelle','cashea','otro')
      or pago.moneda is null or pago.moneda not in ('USD','VES') or pago.monto is null
      or pago.monto not between 0.01 and 999999999999.99 or scale(pago.monto)>2
      or length(coalesce(pago.referencia,''))>120 then raise exception 'Método, moneda o importe inválido'; end if;
    if pago.metodo in ('pago_movil','transferencia','zelle','cashea') and coalesce(trim(pago.referencia),'')='' then
      raise exception 'Indica la referencia del medio de pago';
    end if;
    if pago.moneda='VES' and (tasa_aplicada<=0 or tasa_aplicada is distinct from p_tasa) then
      raise exception 'Configura o actualiza la tasa en Tesorería para cobrar en bolívares';
    end if;
    convertido:=case when pago.moneda='VES' then round(pago.monto/tasa_aplicada,2) else pago.monto end;
    if convertido<=0 then raise exception 'El cobro equivale a menos de un centavo'; end if;
    total_pago:=total_pago+convertido;
    cobros:=cobros||jsonb_build_array(jsonb_build_object('metodo',pago.metodo,'moneda',pago.moneda,
      'monto',pago.monto,'monto_usd',convertido,'referencia',trim(coalesce(pago.referencia,''))));
  end loop;
  if total_pago<>total then raise exception 'La suma de los cobros debe coincidir con la venta'; end if;

  update public.hp_empresas set siguiente_venta=siguiente_venta+1 where id=empresa
    and not ('facturacion'=any(modulos_inactivos)) returning siguiente_venta-1 into folio;
  if not found then raise exception 'Facturación está desactivada'; end if;
  select nombre into cajero from public.usuarios where auth_usuario_id=auth.uid() and empresa_id=empresa;
  insert into public.hp_ventas(id,empresa_id,numero,usuario_auth,usuario_nombre,cliente,documento,total_usd,tasa,items,pagos)
  values (p_id,empresa,folio,auth.uid(),coalesce(cajero,auth.jwt()->>'email','Master'),
    trim(coalesce(p_cliente,'')),trim(coalesce(p_documento,'')),total,tasa_aplicada,lista,cobros)
  returning * into previo;
  return previo;
end $$;

create function public.hp_anular_venta(p_id uuid,p_motivo text) returns public.hp_ventas
language plpgsql security definer set search_path = ''
as $$
declare
  empresa uuid:=hp_privado.empresa_actual();
  venta public.hp_ventas%rowtype;
  fila record;
begin
  if not (hp_privado.puede_facturar('facturacion_reportes') and hp_privado.es_gerencia()) then
    raise exception 'Solo gerencia puede anular ventas' using errcode='42501';
  end if;
  select * into venta from public.hp_ventas where id=p_id and empresa_id=empresa for update;
  if not found then raise exception 'Venta no encontrada'; end if;
  if venta.anulada is not null then return venta; end if;
  if p_motivo is null or length(trim(p_motivo)) not between 3 and 240 then raise exception 'Indica un motivo de anulación'; end if;
  for fila in select * from jsonb_to_recordset(venta.items) x(producto_id text,cantidad numeric) order by producto_id loop
    update public.productos set stock=coalesce(stock,0)+fila.cantidad
      where empresa_id=empresa and id::text=fila.producto_id;
    if not found then raise exception 'Restablece el producto eliminado antes de anular esta venta'; end if;
  end loop;
  update public.hp_ventas set anulada=now(),anulada_por=auth.uid(),motivo_anulacion=trim(p_motivo)
    where id=p_id returning * into venta;
  return venta;
end $$;

revoke all on all functions in schema hp_privado from public,anon,authenticated;
grant execute on function hp_privado.empresa_actual(),hp_privado.es_gerencia(),hp_privado.puede_facturar(text) to authenticated;
grant execute on function hp_privado.puede_configurar(text),hp_privado.puede_gestionar(text[]) to authenticated;
revoke all on function public.hp_registrar_venta(uuid,jsonb,jsonb,text,text,numeric),public.hp_anular_venta(uuid,text)
  from public,anon,authenticated;
grant execute on function public.hp_registrar_venta(uuid,jsonb,jsonb,text,text,numeric),public.hp_anular_venta(uuid,text)
  to authenticated;

notify pgrst, 'reload schema';
commit;
