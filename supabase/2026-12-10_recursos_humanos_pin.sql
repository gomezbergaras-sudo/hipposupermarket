begin;

create or replace function hp_pin.es_persona_gerencia(p_id text) returns boolean
language sql stable security definer set search_path = ''
as $$
  select coalesce(starts_with(p_id, 'ger_'), false)
    or exists (select 1 from public.personas_gerencia p where p.id::text = p_id)
$$;
revoke all on function hp_pin.es_persona_gerencia(text) from public;
grant execute on function hp_pin.es_persona_gerencia(text) to anon, authenticated;

alter table public.nomina add column if not exists es_nomina_gerencia boolean not null default false;
update public.nomina n set es_nomina_gerencia = true
where not n.es_nomina_gerencia and hp_pin.es_persona_gerencia(n.empleado_id::text);

-- Conserva la tasa que se usaba para ambos grupos y separa sus futuras correcciones.
insert into public.config(id, valor)
select 'nomina_gerencia_tasa_' || substr(id::text, length('nomina_tasa_') + 1), valor
from public.config where starts_with(id::text, 'nomina_tasa_')
on conflict (id) do nothing;

-- Fija también la tasa que se calculaba por defecto en las quincenas ya registradas.
with periodos as (
  select distinct n.periodo,
    case when right(n.periodo, 2) = 'Q1' then (left(n.periodo, 7) || '-15')::date
      else ((left(n.periodo, 7) || '-01')::date + interval '1 month - 1 day')::date end as fecha
  from public.nomina n
  where n.es_nomina_gerencia and n.periodo ~ '^[0-9]{4}-(0[1-9]|1[0-2])-Q[12]$'
), tasas as (
  select periodo, coalesce(
    (select to_jsonb(p.valor) from public.parametros_legales p
      where p.clave = 'tasa_bcv' and p.vigencia_desde::text <= fecha::text
        and (p.vigencia_hasta is null or p.vigencia_hasta::text >= fecha::text) and p.valor > 0
      order by p.vigencia_desde desc limit 1),
    (select to_jsonb(valor) from public.config where id = 'tipo_cambio')) as valor
  from periodos
)
insert into public.config(id, valor)
select 'nomina_gerencia_tasa_' || periodo,
  (jsonb_populate_record(null::public.config, jsonb_build_object('valor', valor))).valor
from tasas where valor is not null
on conflict (id) do nothing;

alter table public.nomina enable row level security;
alter table public.personas_gerencia enable row level security;
alter table public.config enable row level security;

drop policy if exists hp_reservar_nomina_gerencia on public.nomina;
create policy hp_reservar_nomina_gerencia on public.nomina as restrictive for all to anon, authenticated
using (not es_nomina_gerencia and not hp_pin.es_persona_gerencia(empleado_id::text))
with check (not es_nomina_gerencia and not hp_pin.es_persona_gerencia(empleado_id::text));

drop policy if exists hp_reservar_personas_gerencia on public.personas_gerencia;
create policy hp_reservar_personas_gerencia on public.personas_gerencia as restrictive for all to anon, authenticated
using (false) with check (false);

drop policy if exists hp_reservar_tasa_gerencia on public.config;
create policy hp_reservar_tasa_gerencia on public.config as restrictive for all to anon, authenticated
using (not starts_with(id::text, 'nomina_gerencia_tasa_'))
with check (not starts_with(id::text, 'nomina_gerencia_tasa_'));

create or replace function public.hp_pin_leer_nomina_gerencia(p_token text) returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare usuario public.usuarios%rowtype := hp_pin.perfil(p_token);
begin
  if usuario.id is null then raise exception 'Vuelve a iniciar sesión' using errcode = '28000'; end if;
  if usuario.es_gerencia is not true then raise exception 'Solo Gerencia' using errcode = '42501'; end if;
  return jsonb_build_object(
    'personas_gerencia', coalesce((select jsonb_agg(to_jsonb(p) order by p.id) from public.personas_gerencia p), '[]'::jsonb),
    'nomina', coalesce((select jsonb_agg(to_jsonb(n) order by n.id) from public.nomina n
      where n.es_nomina_gerencia or hp_pin.es_persona_gerencia(n.empleado_id::text)), '[]'::jsonb),
    'config', coalesce((select jsonb_agg(to_jsonb(c) order by c.id) from public.config c
      where starts_with(c.id::text, 'nomina_gerencia_tasa_')), '[]'::jsonb)
  );
end $$;

create or replace function public.hp_pin_escribir_nomina_gerencia(p_token text, p_tabla text, p_accion text, p_id text, p_datos jsonb)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  usuario public.usuarios%rowtype := hp_pin.perfil(p_token);
  anterior jsonb;
  columnas text;
  valores text;
  asignaciones text;
  resultado jsonb;
begin
  if usuario.id is null then raise exception 'Vuelve a iniciar sesión' using errcode = '28000'; end if;
  if usuario.es_gerencia is not true then raise exception 'Solo Gerencia' using errcode = '42501'; end if;
  if coalesce(p_tabla, '') not in ('personas_gerencia','nomina','config')
     or coalesce(p_accion, '') not in ('insertar','editar','borrar','restaurar')
     or nullif(p_id, '') is null or jsonb_typeof(p_datos) is distinct from 'object'
     or (p_tabla = 'config' and not starts_with(p_id, 'nomina_gerencia_tasa_')) then
    raise exception 'Operación inválida';
  end if;

  if p_accion in ('editar','borrar') then
    execute format('select to_jsonb(t) from public.%I t where t.id = $1 for update', p_tabla) into anterior using p_id;
    if anterior is null then return null; end if;
  end if;
  if p_tabla = 'nomina' then
    if p_accion in ('editar','borrar') then
      if not coalesce((anterior->>'es_nomina_gerencia')::boolean, false)
         and not hp_pin.es_persona_gerencia(anterior->>'empleado_id') then raise exception 'Registro fuera de Nómina de gerencia'; end if;
      p_datos := p_datos - array['empleado_id','periodo','es_nomina_gerencia'];
    else
      if not hp_pin.es_persona_gerencia(p_datos->>'empleado_id') then raise exception 'Falta la persona de Gerencia'; end if;
      p_datos := p_datos || '{"es_nomina_gerencia":true}'::jsonb;
    end if;
  end if;

  if p_accion = 'borrar' then
    execute format('delete from public.%I t where t.id = $1 returning to_jsonb(t)', p_tabla) into resultado using p_id;
    return resultado;
  end if;
  if p_accion = 'editar' then
    p_datos := p_datos - array['id','creado','actualizado'];
  else
    p_datos := p_datos || jsonb_build_object('id', p_id);
  end if;
  select string_agg(quote_ident(a.attname), ', ' order by a.attnum),
         string_agg('r.' || quote_ident(a.attname), ', ' order by a.attnum),
         string_agg(format('%1$I = r.%1$I', a.attname), ', ' order by a.attnum)
  into columnas, valores, asignaciones
  from pg_attribute a
  where a.attrelid = format('public.%I', p_tabla)::regclass and a.attnum > 0 and not a.attisdropped
    and a.attgenerated = '' and a.attidentity = '' and p_datos ? a.attname;
  if columnas is null then raise exception 'No hay cambios'; end if;

  if p_accion = 'editar' then
    execute format('update public.%1$I t set %2$s from jsonb_populate_record(null::public.%1$I, $1) r where t.id = $2 returning to_jsonb(t)',
      p_tabla, asignaciones) into resultado using p_datos, p_id;
  else
    execute format('insert into public.%1$I as t (%2$s) select %3$s from jsonb_populate_record(null::public.%1$I, $1) r %4$s returning to_jsonb(t)',
      p_tabla, columnas, valores, case p_accion when 'restaurar' then 'on conflict (id) do nothing' else '' end)
      into resultado using p_datos;
  end if;
  return resultado;
end $$;

revoke all on function public.hp_pin_leer_nomina_gerencia(text),
  public.hp_pin_escribir_nomina_gerencia(text,text,text,text,jsonb) from public, anon, authenticated;
grant execute on function public.hp_pin_leer_nomina_gerencia(text),
  public.hp_pin_escribir_nomina_gerencia(text,text,text,text,jsonb) to anon, authenticated;
notify pgrst, 'reload schema';
commit;
