begin;

-- Ejecutar después de verificar que GitHub Pages sirve la versión nueva.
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

insert into hp_pin.vigencia default values;

commit;
