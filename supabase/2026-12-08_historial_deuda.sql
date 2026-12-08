begin;

-- Ejecutar después de la migración de empresas y facturación.
alter table public.facturas_rec add column if not exists rubro text;

create function hp_privado.puede_usar_deuda() returns boolean
language sql stable security definer set search_path = ''
as $$
  select hp_privado.puede_gestionar(array['deudas']) and exists (
    select 1 from public.hp_empresas e
    where e.id = hp_privado.empresa_actual() and not ('deudas' = any(e.modulos_inactivos))
  )
$$;

create function hp_privado.puede_editar_deuda() returns boolean
language sql stable security definer set search_path = ''
as $$
  select hp_privado.puede_usar_deuda() and hp_privado.puede_gestionar(array['pagos_editar'])
$$;

do $$
declare tabla text;
begin
  foreach tabla in array array['deudas','facturas_rec','pagos_prov'] loop
    execute format('drop policy hp_insertar_empresa on public.%I', tabla);
    execute format('drop policy hp_editar_empresa on public.%I', tabla);
    execute format('drop policy hp_borrar_empresa on public.%I', tabla);
    execute format('create policy hp_insertar_empresa on public.%I for insert to authenticated
      with check (empresa_id = (select hp_privado.empresa_actual()) and (select hp_privado.puede_usar_deuda()))', tabla);
    execute format('create policy hp_editar_empresa on public.%I for update to authenticated
      using (empresa_id = (select hp_privado.empresa_actual()) and (select hp_privado.puede_editar_deuda()))
      with check (empresa_id = (select hp_privado.empresa_actual()) and (select hp_privado.puede_editar_deuda()))', tabla);
    execute format('create policy hp_borrar_empresa on public.%I for delete to authenticated
      using (empresa_id = (select hp_privado.empresa_actual()) and (select hp_privado.puede_editar_deuda()))', tabla);
  end loop;
end $$;

create table public.hp_movimientos_deuda (
  id bigint generated always as identity primary key,
  empresa_id uuid not null references public.hp_empresas(id),
  registrado_en timestamptz not null default clock_timestamp(),
  tabla text not null check (tabla in ('deudas','facturas_rec','pagos_prov','config')),
  registro_id text not null,
  accion text not null check (accion in ('inicial','registro','edicion','eliminacion')),
  pago_origen_id text,
  usuario_auth uuid,
  usuario_nombre text,
  anterior jsonb,
  nuevo jsonb,
  saldo_antes_usd numeric,
  saldo_despues_usd numeric not null
);

alter table public.hp_movimientos_deuda enable row level security;
revoke all on public.hp_movimientos_deuda from public, anon, authenticated;
grant select on public.hp_movimientos_deuda to authenticated;
create policy hp_leer_movimientos_deuda on public.hp_movimientos_deuda for select to authenticated
using (empresa_id = (select hp_privado.empresa_actual()) and (select hp_privado.puede_usar_deuda()));
create index hp_movimientos_deuda_empresa on public.hp_movimientos_deuda(empresa_id, id desc);
create index hp_movimientos_deuda_registro on public.hp_movimientos_deuda(empresa_id, tabla, registro_id, id desc);

create function hp_privado.numero_deuda(p_valor text) returns numeric
language sql immutable set search_path = ''
as $$
  select case when btrim(p_valor) ~ '^[+-]?([0-9]+([.][0-9]*)?|[.][0-9]+)([eE][+-]?[0-9]{1,2})?$'
    then p_valor::numeric else 0 end
$$;

create function hp_privado.fecha_deuda(p_valor text) returns timestamptz
language plpgsql stable set search_path = ''
as $$
begin
  return nullif(btrim(p_valor, ' "'), '')::timestamptz;
exception when invalid_datetime_format or datetime_field_overflow then
  return null;
end $$;

create function hp_privado.es_moneda_usd(p_moneda text) returns boolean
language sql immutable set search_path = ''
as $$ select coalesce(upper(p_moneda) ~ 'US|[$]|DOL', false) $$;

create function hp_privado.detalle_pago_deuda(p_detalle jsonb) returns jsonb
language sql immutable set search_path = ''
as $$ select case when jsonb_typeof(p_detalle) = 'array' then p_detalle else '[]'::jsonb end $$;

create function hp_privado.tasa_deuda(p_empresa uuid, p_valor text) returns numeric
language sql stable set search_path = ''
as $$
  select coalesce(nullif(greatest(hp_privado.numero_deuda(p_valor), 0), 0),
    (select case when slug = 'hipposupermarket' then 745 else 0 end from public.hp_empresas where id = p_empresa), 0)
$$;

-- La contribución replica el saldo de Finanzas. Los pagos vinculados se reflejan en el abonado de la factura.
create function hp_privado.saldo_registro_deuda(p_tabla text, p_fila jsonb, p_tasa numeric, p_corte timestamptz)
returns numeric language plpgsql stable set search_path = ''
as $$
declare importe numeric;
declare tasa_pago numeric;
begin
  if p_fila is null or (p_corte is not null and
      coalesce(hp_privado.fecha_deuda(p_fila->>'creado'), '-infinity'::timestamptz) < p_corte) then
    return 0;
  end if;
  importe := hp_privado.numero_deuda(p_fila->>'monto') - hp_privado.numero_deuda(p_fila->>'abonado');
  if p_tabla = 'deudas' then
    return case when p_fila->>'tipo' = 'Nota de crédito' or p_fila->>'status' = 'Pagado total' then 0 else importe end;
  elsif p_tabla = 'facturas_rec' then
    importe := greatest(importe, 0);
    return case when hp_privado.es_moneda_usd(p_fila->>'moneda') then importe
      when p_tasa > 0 then importe / p_tasa else 0 end;
  end if;
  if exists (select 1 from jsonb_array_elements(hp_privado.detalle_pago_deuda(p_fila->'facturas')) d
      where nullif(d->>'fid', '') is not null) then
    return 0;
  end if;
  importe := hp_privado.numero_deuda(p_fila->>'total_pagado');
  tasa_pago := coalesce(nullif(hp_privado.numero_deuda(p_fila->>'tasa'), 0), p_tasa);
  return case when p_fila->>'moneda' = 'USD' then -importe
    when tasa_pago > 0 then -importe / tasa_pago else 0 end;
end $$;

create function hp_privado.saldo_empresa_deuda(p_empresa uuid, p_tasa numeric, p_corte timestamptz)
returns numeric language sql stable set search_path = ''
as $$
  select coalesce(sum(hp_privado.saldo_registro_deuda(tabla, fila, p_tasa, p_corte)), 0)
  from (
    select 'deudas' as tabla, to_jsonb(d) as fila from public.deudas d where d.empresa_id = p_empresa
    union all select 'facturas_rec', to_jsonb(f) from public.facturas_rec f where f.empresa_id = p_empresa
    union all select 'pagos_prov', to_jsonb(p) from public.pagos_prov p where p.empresa_id = p_empresa
  ) datos
$$;

create function hp_privado.registrar_historial_deuda() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  antes jsonb := case when tg_op <> 'INSERT' then to_jsonb(old) end;
  despues jsonb := case when tg_op <> 'DELETE' then to_jsonb(new) end;
  fila jsonb := coalesce(despues, antes);
  empresa uuid := (fila->>'empresa_id')::uuid;
  clave text := fila->>'id';
  valor_tasa text;
  tasa numeric;
  corte timestamptz;
  saldo_antes numeric;
  saldo_despues numeric;
  autor text;
begin
  if tg_table_name = 'config' then
    if clave not in ('deuda_corte','tipo_cambio') or (antes->'valor') is not distinct from (despues->'valor') then
      return null;
    end if;
  elsif (antes - array['actualizado','modificado']) is not distinct from (despues - array['actualizado','modificado']) then
    return null;
  end if;

  select to_jsonb(c.valor) #>> '{}' into valor_tasa from public.config c where c.empresa_id = empresa and c.id = 'tipo_cambio';
  tasa := hp_privado.tasa_deuda(empresa, valor_tasa);
  select hp_privado.fecha_deuda(to_jsonb(c.valor) #>> '{}') into corte from public.config c where c.empresa_id = empresa and c.id = 'deuda_corte';
  if tg_table_name = 'config' then
    saldo_antes := hp_privado.saldo_empresa_deuda(empresa,
      case when clave = 'tipo_cambio' then hp_privado.tasa_deuda(empresa, antes->'valor' #>> '{}') else tasa end,
      case when clave = 'deuda_corte' then hp_privado.fecha_deuda(antes->'valor' #>> '{}') else corte end);
    saldo_despues := hp_privado.saldo_empresa_deuda(empresa,
      case when clave = 'tipo_cambio' then hp_privado.tasa_deuda(empresa, despues->'valor' #>> '{}') else tasa end,
      case when clave = 'deuda_corte' then hp_privado.fecha_deuda(despues->'valor' #>> '{}') else corte end);
  else
    saldo_antes := hp_privado.saldo_registro_deuda(tg_table_name, antes, tasa, corte);
    saldo_despues := hp_privado.saldo_registro_deuda(tg_table_name, despues, tasa, corte);
  end if;

  select nullif(u.nombre, '') into autor from public.usuarios u where u.empresa_id = empresa and u.auth_usuario_id = auth.uid();
  insert into public.hp_movimientos_deuda(empresa_id, tabla, registro_id, accion, pago_origen_id, usuario_auth, usuario_nombre,
      anterior, nuevo, saldo_antes_usd, saldo_despues_usd)
  values (empresa, tg_table_name, clave, case tg_op when 'INSERT' then 'registro' when 'DELETE' then 'eliminacion' else 'edicion' end,
      case when tg_table_name = 'facturas_rec' and pg_trigger_depth() > 1 then nullif(current_setting('hp.pago_en_aplicacion', true), '') end,
      auth.uid(), coalesce(autor, auth.jwt()->>'email', 'Sistema'), antes, despues, saldo_antes, saldo_despues);
  return null;
end $$;

-- La foto inicial conserva los registros existentes, incluidos los archivados. Su autor y cambios previos se desconocen.
insert into public.hp_movimientos_deuda(empresa_id, tabla, registro_id, accion, nuevo, saldo_despues_usd)
select datos.empresa_id, tabla, fila->>'id', 'inicial', fila,
  hp_privado.saldo_registro_deuda(tabla, fila, hp_privado.tasa_deuda(datos.empresa_id, to_jsonb(tasa.valor) #>> '{}'),
    hp_privado.fecha_deuda(to_jsonb(corte.valor) #>> '{}'))
from (
  select empresa_id, 'deudas' as tabla, to_jsonb(d) as fila from public.deudas d
  union all select empresa_id, 'facturas_rec', to_jsonb(f) from public.facturas_rec f
  union all select empresa_id, 'pagos_prov', to_jsonb(p) from public.pagos_prov p
) datos
left join public.config tasa on tasa.empresa_id = datos.empresa_id and tasa.id = 'tipo_cambio'
left join public.config corte on corte.empresa_id = datos.empresa_id and corte.id = 'deuda_corte';

do $$
declare tabla text;
begin
  foreach tabla in array array['deudas','facturas_rec','pagos_prov','config'] loop
    execute format('create trigger hp_registrar_historial_deuda after insert or update or delete on public.%I
      for each row execute function hp_privado.registrar_historial_deuda()', tabla);
  end loop;
end $$;

-- Los abonos vinculados se aplican en la misma transacción que el pago. Un error revierte ambos movimientos.
create function hp_privado.aplicar_pago_deuda() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  antes jsonb := case when tg_op <> 'INSERT' then to_jsonb(old) end;
  despues jsonb := case when tg_op <> 'DELETE' then to_jsonb(new) end;
  empresa uuid := (coalesce(despues, antes)->>'empresa_id')::uuid;
  vinculos_antes jsonb := hp_privado.detalle_pago_deuda(antes->'facturas');
  vinculos_despues jsonb := hp_privado.detalle_pago_deuda(despues->'facturas');
  misma_identidad boolean;
  corte timestamptz;
  vinculo record;
  factura public.facturas_rec%rowtype;
  nuevo_abonado numeric;
  diferencia numeric;
  monto_factura numeric;
  mismo_proveedor boolean;
  pago_previo text := current_setting('hp.pago_en_aplicacion', true);
begin
  if current_setting('hp.restaurando_pagos', true) = 'si' and hp_privado.es_gerencia() then return null; end if;
  misma_identidad := (antes->>'proveedor_id', antes->>'proveedor', antes->>'rif', antes->>'moneda')
    is not distinct from (despues->>'proveedor_id', despues->>'proveedor', despues->>'rif', despues->>'moneda');
  if misma_identidad and vinculos_antes = vinculos_despues then return null; end if;
  if exists (select 1 from jsonb_array_elements(vinculos_despues) d
      where nullif(d->>'fid', '') is not null and hp_privado.numero_deuda(d->>'monto') <= 0)
      and vinculos_antes is distinct from vinculos_despues then
    raise exception 'El monto vinculado a una factura debe ser mayor a cero';
  end if;
  select hp_privado.fecha_deuda(to_jsonb(c.valor) #>> '{}') into corte from public.config c
    where c.empresa_id = empresa and c.id = 'deuda_corte';

  for vinculo in
    select fid, sum(previo) as previo, sum(actual) as actual
    from (
      select d->>'fid' as fid, hp_privado.numero_deuda(d->>'monto') as previo, 0 as actual from jsonb_array_elements(vinculos_antes) d
      union all
      select d->>'fid', 0, hp_privado.numero_deuda(d->>'monto') from jsonb_array_elements(vinculos_despues) d
    ) montos
    where nullif(fid, '') is not null
    group by fid having sum(previo) <> sum(actual) or (not misma_identidad and sum(actual) > 0)
    order by fid
  loop
    diferencia := vinculo.actual - vinculo.previo;
    select * into factura from public.facturas_rec f where f.empresa_id = empresa and f.id::text = vinculo.fid for update;
    if vinculo.actual > 0 and (diferencia > 0 or not misma_identidad) then
      if not found then raise exception 'La factura vinculada ya no está disponible'; end if;
      if corte is not null and ((coalesce(hp_privado.fecha_deuda(factura.creado::text), '-infinity'::timestamptz) < corte)
          is distinct from (coalesce(hp_privado.fecha_deuda(despues->>'creado'), '-infinity'::timestamptz) < corte)) then
        raise exception 'El pago y la factura deben pertenecer al mismo período de deuda';
      end if;
      mismo_proveedor := case
        when nullif(factura.proveedor_id::text, '') is not null and nullif(despues->>'proveedor_id', '') is not null
          then factura.proveedor_id::text = despues->>'proveedor_id'
        when nullif(btrim(factura.rif), '') is not null and nullif(btrim(despues->>'rif'), '') is not null
          then regexp_replace(lower(factura.rif), '[^a-z0-9]', '', 'g') = regexp_replace(lower(despues->>'rif'), '[^a-z0-9]', '', 'g')
        else nullif(lower(btrim(factura.proveedor)), '') = lower(btrim(despues->>'proveedor')) end;
      if mismo_proveedor is not true or hp_privado.es_moneda_usd(factura.moneda) is distinct from hp_privado.es_moneda_usd(despues->>'moneda') then
        raise exception 'El proveedor y la moneda del pago deben coincidir con los de la factura vinculada';
      end if;
    end if;
    if factura.id is null or diferencia = 0 then continue; end if;
    monto_factura := coalesce(factura.monto, 0);
    nuevo_abonado := greatest(0, coalesce(factura.abonado, 0) + diferencia);
    if diferencia > 0 and nuevo_abonado > monto_factura + 0.00000001 then
      raise exception 'El abono supera el saldo pendiente de la factura %', coalesce(factura.numero, vinculo.fid);
    end if;
    perform set_config('hp.pago_en_aplicacion', coalesce(despues, antes)->>'id', true);
    update public.facturas_rec f set abonado = case when diferencia > 0 then least(monto_factura, nuevo_abonado) else nuevo_abonado end
      where f.empresa_id = empresa and f.id = factura.id;
    perform set_config('hp.pago_en_aplicacion', coalesce(pago_previo, ''), true);
  end loop;
  return null;
end $$;

create trigger hp_aplicar_pago_deuda after insert or update or delete on public.pagos_prov
for each row execute function hp_privado.aplicar_pago_deuda();

-- El respaldo contiene el abonado acumulado de las facturas y sus pagos. Restaurar pagos no vuelve a abonarlos.
create function public.hp_restaurar_pagos_deuda(p_filas jsonb) returns integer
language plpgsql set search_path = ''
as $$
declare
  empresa uuid := hp_privado.empresa_actual();
  fila jsonb;
  columnas text;
  valores text;
  insertados integer;
  total integer := 0;
begin
  if not hp_privado.es_gerencia() or not hp_privado.puede_usar_deuda() then
    raise exception 'Solo Gerencia puede restaurar pagos' using errcode = '42501';
  end if;
  if jsonb_typeof(p_filas) is distinct from 'array' or jsonb_array_length(p_filas) > 200 then
    raise exception 'El lote de pagos debe contener hasta 200 registros';
  end if;
  perform set_config('hp.restaurando_pagos', 'si', true);
  for fila in select value from jsonb_array_elements(p_filas) loop
    if nullif(fila->>'id', '') is null then raise exception 'Falta el identificador del pago'; end if;
    fila := fila || jsonb_build_object('empresa_id', empresa);
    select string_agg(quote_ident(a.attname), ', ' order by a.attnum),
      string_agg('r.' || quote_ident(a.attname), ', ' order by a.attnum)
      into columnas, valores
    from pg_attribute a where a.attrelid = 'public.pagos_prov'::regclass and a.attnum > 0 and not a.attisdropped
      and a.attgenerated = '' and a.attidentity = '' and fila ? a.attname;
    execute format('insert into public.pagos_prov (%s) select %s from jsonb_populate_record(null::public.pagos_prov, $1) r
      on conflict (id) do nothing', columnas, valores) using fila;
    get diagnostics insertados = row_count;
    total := total + insertados;
  end loop;
  perform set_config('hp.restaurando_pagos', 'no', true);
  return total;
end $$;

create function public.hp_historial_deuda(p_tabla text, p_registro text, p_buscar text, p_antes bigint)
returns setof public.hp_movimientos_deuda
language sql stable set search_path = ''
as $$
  select h.* from public.hp_movimientos_deuda h
  where h.empresa_id = (select hp_privado.empresa_actual()) and (select hp_privado.puede_usar_deuda())
    and (p_antes is null or h.id < p_antes)
    and (p_tabla is null or (h.tabla = p_tabla and (p_registro is null or h.registro_id = p_registro))
      or (p_tabla = 'facturas_rec' and p_registro is not null and h.tabla = 'pagos_prov' and (
        h.anterior->'facturas' @> jsonb_build_array(jsonb_build_object('fid', p_registro)) or
        h.nuevo->'facturas' @> jsonb_build_array(jsonb_build_object('fid', p_registro)))))
    and (coalesce(btrim(p_buscar), '') = '' or strpos(lower(concat_ws(' ', h.usuario_nombre,
      h.anterior->>'proveedor', h.nuevo->>'proveedor', h.anterior->>'rif', h.nuevo->>'rif',
      h.anterior->>'numero', h.nuevo->>'numero', h.anterior->>'referencia_pago', h.nuevo->>'referencia_pago',
      h.anterior->>'info_factura', h.nuevo->>'info_factura')), lower(btrim(p_buscar))) > 0)
  order by h.id desc limit 41
$$;

revoke all on function hp_privado.puede_usar_deuda(), hp_privado.puede_editar_deuda(),
  hp_privado.numero_deuda(text), hp_privado.fecha_deuda(text), hp_privado.es_moneda_usd(text),
  hp_privado.detalle_pago_deuda(jsonb), hp_privado.tasa_deuda(uuid,text),
  hp_privado.saldo_registro_deuda(text,jsonb,numeric,timestamptz), hp_privado.saldo_empresa_deuda(uuid,numeric,timestamptz),
  hp_privado.registrar_historial_deuda(), hp_privado.aplicar_pago_deuda() from public, anon, authenticated;
grant execute on function hp_privado.puede_usar_deuda(), hp_privado.puede_editar_deuda() to authenticated;
revoke all on function public.hp_restaurar_pagos_deuda(jsonb), public.hp_historial_deuda(text,text,text,bigint) from public, anon, authenticated;
grant execute on function public.hp_restaurar_pagos_deuda(jsonb), public.hp_historial_deuda(text,text,text,bigint) to authenticated;

commit;
