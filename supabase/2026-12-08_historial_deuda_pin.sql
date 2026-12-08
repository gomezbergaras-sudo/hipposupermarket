begin;

-- Ejecutar después de la migración de acceso con PIN de esta versión.
alter table public.facturas_rec add column if not exists rubro text;
alter table public.pagos_prov add column if not exists referencia_pago text;

create table public.hp_movimientos_deuda (
  id bigint generated always as identity primary key,
  registrado_en timestamptz not null default clock_timestamp(),
  tabla text not null check (tabla in ('deudas','facturas_rec','pagos_prov','config')),
  registro_id text not null,
  accion text not null check (accion in ('inicial','registro','edicion','eliminacion')),
  pago_origen_id text,
  usuario_id text,
  usuario_nombre text,
  anterior jsonb,
  nuevo jsonb,
  saldo_antes_usd numeric,
  saldo_despues_usd numeric not null
);

alter table public.hp_movimientos_deuda enable row level security;
revoke all on public.hp_movimientos_deuda from public, anon, authenticated;
create index hp_movimientos_deuda_registro on public.hp_movimientos_deuda(tabla, registro_id, id desc);

create function hp_pin.numero_deuda(p_valor text) returns numeric
language sql immutable set search_path = ''
as $$
  select case when btrim(p_valor) ~ '^[+-]?([0-9]+([.][0-9]*)?|[.][0-9]+)([eE][+-]?[0-9]{1,2})?$'
    then p_valor::numeric else 0 end
$$;

create function hp_pin.fecha_deuda(p_valor text) returns timestamptz
language plpgsql stable set search_path = ''
as $$
begin
  return nullif(btrim(p_valor, ' "'), '')::timestamptz;
exception when invalid_datetime_format or datetime_field_overflow then
  return null;
end $$;

create function hp_pin.es_moneda_usd(p_moneda text) returns boolean
language sql immutable set search_path = ''
as $$ select coalesce(upper(p_moneda) ~ 'US|[$]|DOL', false) $$;

create function hp_pin.detalle_pago_deuda(p_detalle jsonb) returns jsonb
language sql immutable set search_path = ''
as $$ select case when jsonb_typeof(p_detalle) = 'array' then p_detalle else '[]'::jsonb end $$;

create function hp_pin.tasa_deuda(p_valor text) returns numeric
language sql stable set search_path = ''
as $$ select coalesce(nullif(greatest(hp_pin.numero_deuda(p_valor), 0), 0), 745) $$;

-- La contribución replica el saldo de Finanzas. Los pagos vinculados se reflejan en el abonado de la factura.
create function hp_pin.saldo_registro_deuda(p_tabla text, p_fila jsonb, p_tasa numeric, p_corte timestamptz)
returns numeric language plpgsql stable set search_path = ''
as $$
declare importe numeric;
declare tasa_pago numeric;
begin
  if p_fila is null or (p_corte is not null and
      coalesce(hp_pin.fecha_deuda(p_fila->>'creado'), '-infinity'::timestamptz) < p_corte) then
    return 0;
  end if;
  importe := hp_pin.numero_deuda(p_fila->>'monto') - hp_pin.numero_deuda(p_fila->>'abonado');
  if p_tabla = 'deudas' then
    return case when p_fila->>'tipo' = 'Nota de crédito' or p_fila->>'status' = 'Pagado total' then 0 else importe end;
  elsif p_tabla = 'facturas_rec' then
    importe := greatest(importe, 0);
    return case when hp_pin.es_moneda_usd(p_fila->>'moneda') then importe
      when p_tasa > 0 then importe / p_tasa else 0 end;
  end if;
  if exists (select 1 from jsonb_array_elements(hp_pin.detalle_pago_deuda(p_fila->'facturas')) d
      where nullif(d->>'fid', '') is not null) then
    return 0;
  end if;
  importe := hp_pin.numero_deuda(p_fila->>'total_pagado');
  tasa_pago := coalesce(nullif(hp_pin.numero_deuda(p_fila->>'tasa'), 0), p_tasa);
  return case when p_fila->>'moneda' = 'USD' then -importe
    when tasa_pago > 0 then -importe / tasa_pago else 0 end;
end $$;

create function hp_pin.saldo_empresa_deuda(p_tasa numeric, p_corte timestamptz)
returns numeric language sql stable set search_path = ''
as $$
  select coalesce(sum(hp_pin.saldo_registro_deuda(tabla, fila, p_tasa, p_corte)), 0)
  from (
    select 'deudas' as tabla, to_jsonb(d) as fila from public.deudas d
    union all select 'facturas_rec', to_jsonb(f) from public.facturas_rec f
    union all select 'pagos_prov', to_jsonb(p) from public.pagos_prov p
  ) datos
$$;

create function hp_pin.registrar_historial_deuda() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  antes jsonb := case when tg_op <> 'INSERT' then to_jsonb(old) end;
  despues jsonb := case when tg_op <> 'DELETE' then to_jsonb(new) end;
  fila jsonb := coalesce(despues, antes);
  actor text := nullif(current_setting('hp.pin_actor', true), '');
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

  select to_jsonb(c.valor) #>> '{}' into valor_tasa from public.config c where c.id = 'tipo_cambio';
  tasa := hp_pin.tasa_deuda(valor_tasa);
  select hp_pin.fecha_deuda(to_jsonb(c.valor) #>> '{}') into corte from public.config c where c.id = 'deuda_corte';
  if tg_table_name = 'config' then
    saldo_antes := hp_pin.saldo_empresa_deuda(
      case when clave = 'tipo_cambio' then hp_pin.tasa_deuda(antes->'valor' #>> '{}') else tasa end,
      case when clave = 'deuda_corte' then hp_pin.fecha_deuda(antes->'valor' #>> '{}') else corte end);
    saldo_despues := hp_pin.saldo_empresa_deuda(
      case when clave = 'tipo_cambio' then hp_pin.tasa_deuda(despues->'valor' #>> '{}') else tasa end,
      case when clave = 'deuda_corte' then hp_pin.fecha_deuda(despues->'valor' #>> '{}') else corte end);
  else
    saldo_antes := hp_pin.saldo_registro_deuda(tg_table_name, antes, tasa, corte);
    saldo_despues := hp_pin.saldo_registro_deuda(tg_table_name, despues, tasa, corte);
  end if;

  select nullif(u.nombre, '') into autor from public.usuarios u where u.id::text = actor;
  insert into public.hp_movimientos_deuda(tabla, registro_id, accion, pago_origen_id, usuario_id, usuario_nombre,
      anterior, nuevo, saldo_antes_usd, saldo_despues_usd)
  values (tg_table_name, clave, case tg_op when 'INSERT' then 'registro' when 'DELETE' then 'eliminacion' else 'edicion' end,
      case when tg_table_name = 'facturas_rec' and pg_trigger_depth() > 1 then nullif(current_setting('hp.pago_en_aplicacion', true), '') end,
      actor, coalesce(autor, 'Sistema'), antes, despues, saldo_antes, saldo_despues);
  return null;
end $$;

-- La foto inicial conserva los registros existentes, incluidos los archivados. Su autor y cambios previos se desconocen.
insert into public.hp_movimientos_deuda(tabla, registro_id, accion, nuevo, saldo_despues_usd)
select tabla, fila->>'id', 'inicial', fila,
  hp_pin.saldo_registro_deuda(tabla, fila, hp_pin.tasa_deuda(to_jsonb(tasa.valor) #>> '{}'),
    hp_pin.fecha_deuda(to_jsonb(corte.valor) #>> '{}'))
from (
  select 'deudas' as tabla, to_jsonb(d) as fila from public.deudas d
  union all select 'facturas_rec', to_jsonb(f) from public.facturas_rec f
  union all select 'pagos_prov', to_jsonb(p) from public.pagos_prov p
) datos
left join public.config tasa on tasa.id = 'tipo_cambio'
left join public.config corte on corte.id = 'deuda_corte';

do $$
declare tabla text;
begin
  foreach tabla in array array['deudas','facturas_rec','pagos_prov','config'] loop
    execute format('create trigger hp_registrar_historial_deuda after insert or update or delete on public.%I
      for each row execute function hp_pin.registrar_historial_deuda()', tabla);
  end loop;
end $$;

-- Los abonos vinculados se aplican en la misma transacción que el pago. Un error revierte ambos movimientos.
create function hp_pin.aplicar_pago_deuda() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  antes jsonb := case when tg_op <> 'INSERT' then to_jsonb(old) end;
  despues jsonb := case when tg_op <> 'DELETE' then to_jsonb(new) end;
  vinculos_antes jsonb := hp_pin.detalle_pago_deuda(antes->'facturas');
  vinculos_despues jsonb := hp_pin.detalle_pago_deuda(despues->'facturas');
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
  if current_setting('hp.restaurando_pagos', true) = 'si' then return null; end if;
  -- Durante la publicación, las páginas anteriores todavía aplican el abono desde el navegador.
  if not hp_pin.activado() and nullif(current_setting('hp.pin_actor', true), '') is null then return null; end if;
  misma_identidad := (antes->>'proveedor_id', antes->>'proveedor', antes->>'rif', antes->>'moneda')
    is not distinct from (despues->>'proveedor_id', despues->>'proveedor', despues->>'rif', despues->>'moneda');
  if misma_identidad and vinculos_antes = vinculos_despues then return null; end if;
  if exists (select 1 from jsonb_array_elements(vinculos_despues) d
      where nullif(d->>'fid', '') is not null and hp_pin.numero_deuda(d->>'monto') <= 0)
      and vinculos_antes is distinct from vinculos_despues then
    raise exception 'El monto vinculado a una factura debe ser mayor a cero';
  end if;
  select hp_pin.fecha_deuda(to_jsonb(c.valor) #>> '{}') into corte from public.config c
    where c.id = 'deuda_corte';

  for vinculo in
    select fid, sum(previo) as previo, sum(actual) as actual
    from (
      select d->>'fid' as fid, hp_pin.numero_deuda(d->>'monto') as previo, 0 as actual from jsonb_array_elements(vinculos_antes) d
      union all
      select d->>'fid', 0, hp_pin.numero_deuda(d->>'monto') from jsonb_array_elements(vinculos_despues) d
    ) montos
    where nullif(fid, '') is not null
    group by fid having sum(previo) <> sum(actual) or (not misma_identidad and sum(actual) > 0)
    order by fid
  loop
    diferencia := vinculo.actual - vinculo.previo;
    select * into factura from public.facturas_rec f where f.id::text = vinculo.fid for update;
    if vinculo.actual > 0 and (diferencia > 0 or not misma_identidad) then
      if not found then raise exception 'La factura vinculada ya no está disponible'; end if;
      if corte is not null and ((coalesce(hp_pin.fecha_deuda(factura.creado::text), '-infinity'::timestamptz) < corte)
          is distinct from (coalesce(hp_pin.fecha_deuda(despues->>'creado'), '-infinity'::timestamptz) < corte)) then
        raise exception 'El pago y la factura deben pertenecer al mismo período de deuda';
      end if;
      mismo_proveedor := case
        when nullif(factura.proveedor_id::text, '') is not null and nullif(despues->>'proveedor_id', '') is not null
          then factura.proveedor_id::text = despues->>'proveedor_id'
        when nullif(btrim(factura.rif), '') is not null and nullif(btrim(despues->>'rif'), '') is not null
          then regexp_replace(lower(factura.rif), '[^a-z0-9]', '', 'g') = regexp_replace(lower(despues->>'rif'), '[^a-z0-9]', '', 'g')
        else nullif(lower(btrim(factura.proveedor)), '') = lower(btrim(despues->>'proveedor')) end;
      if mismo_proveedor is not true or hp_pin.es_moneda_usd(factura.moneda) is distinct from hp_pin.es_moneda_usd(despues->>'moneda') then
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
      where f.id = factura.id;
    perform set_config('hp.pago_en_aplicacion', coalesce(pago_previo, ''), true);
  end loop;
  return null;
end $$;

create trigger hp_aplicar_pago_deuda after insert or update or delete on public.pagos_prov
for each row execute function hp_pin.aplicar_pago_deuda();

create function public.hp_historial_deuda(p_token text, p_tabla text, p_registro text, p_buscar text, p_antes bigint)
returns setof public.hp_movimientos_deuda
language sql stable security definer set search_path = ''
as $$
  select h.* from public.hp_movimientos_deuda h
  where (select hp_pin.puede(hp_pin.perfil(p_token),'deudas'))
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

revoke all on function public.hp_historial_deuda(text,text,text,text,bigint) from public, anon, authenticated;
grant execute on function public.hp_historial_deuda(text,text,text,text,bigint) to anon, authenticated;
notify pgrst, 'reload schema';

commit;
