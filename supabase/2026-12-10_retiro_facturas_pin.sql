begin;

-- Ejecutar después del historial de deuda y la activación de permisos de la versión con PIN.
alter table public.facturas_rec
  add column if not exists retirada_del_listado boolean not null default false;

create or replace function hp_pin.validar_retiro_factura() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  actor text := nullif(current_setting('hp.pin_actor', true), '');
  perfil public.usuarios%rowtype;
begin
  if tg_op = 'INSERT' then
    if not new.retirada_del_listado then return new; end if;
  elsif old.retirada_del_listado = new.retirada_del_listado then
    return new;
  end if;

  -- La función de escritura con PIN identifica al usuario en la misma transacción.
  if actor is null and current_setting('role', true) not in ('anon', 'authenticated') then
    return new;
  end if;
  select u.* into perfil from public.usuarios u where u.id::text = actor;
  if hp_pin.puede(perfil, 'deudas') is not true or hp_pin.puede(perfil, 'pagos_editar') is not true then
    raise exception 'Sin permiso para retirar este registro de deuda' using errcode = '42501';
  end if;
  return new;
end $$;

revoke all on function hp_pin.validar_retiro_factura() from public, anon, authenticated;
drop trigger if exists hp_validar_retiro_factura on public.facturas_rec;
create trigger hp_validar_retiro_factura before insert or update of retirada_del_listado on public.facturas_rec
  for each row execute function hp_pin.validar_retiro_factura();

notify pgrst, 'reload schema';
commit;
