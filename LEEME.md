# Historial de deuda de Hipposupermarket

Esta versión parte de la app publicada con inicio de sesión por usuario y PIN de seis dígitos. Conserva los perfiles y sus permisos. Los PIN se verifican en Supabase y se ocultan de las respuestas de la API.

## Finanzas y Facturas recibidas

- En **Finanzas → Historial de deuda** se pueden buscar movimientos por proveedor, RIF, documento o referencia. En **Facturas recibidas**, cada documento tiene su propio botón **Historial**.
- La bitácora muestra el usuario, la fecha, los valores anteriores y posteriores y el impacto en el saldo en USD. Los registros previos a la activación aparecen como saldo de partida.
- En **Ajustes → Usuarios**, Gerencia puede habilitar **Finanzas** y **Corregir deuda** para delegar las correcciones. Una cuenta con Finanzas puede registrar nuevas facturas, deudas y pagos.
- Los abonos vinculados actualizan la factura junto con el pago. El historial compartido se consulta con conexión a Supabase.

## Activación

Prueba en una copia del proyecto de Supabase y conserva un respaldo reciente. Ejecuta [acceso por PIN](supabase/2026-12-08_acceso_pin.sql) y [historial de deuda](supabase/2026-12-08_historial_deuda_pin.sql) en ese orden. Puedes reunir los cuerpos de los dos archivos en una sola transacción. La versión anterior puede seguir operando durante esta preparación.

Publica juntos `index.html`, `acceso-pin.js` e `historial-deuda.js` en GitHub Pages. Cuando la versión nueva esté disponible, aplica [la activación de los permisos](supabase/2026-12-08_activar_pin.sql). Tras publicarlos, recarga la app y vuelve a entrar con el mismo usuario y PIN. Verifica que una cuenta de Finanzas pueda registrar un pago, que Gerencia pueda corregirlo y que la factura y la bitácora se actualicen.

Aplica después la [migración de retiro de facturas](supabase/2026-12-10_retiro_facturas_pin.sql). Desde **Finanzas → Facturas por proveedor**, Gerencia y las cuentas con **Finanzas** y **Corregir deuda** pueden eliminar un documento y elegir si conservan su saldo en la deuda total. Las facturas cuyo saldo se conserva están en **Ver facturas retiradas**. Desde **Pagos → Eliminar pago** se revierte el abono de todas las facturas vinculadas a un pago registrado por error.

## Recursos Humanos

Desde **Ajustes → Usuarios y permisos**, Gerencia puede marcar **Recursos Humanos** para delegar la gestión de personal, salarios, asistencia, días libres, incidencias, candidaturas, liquidaciones y nómina del personal. Gerencia conserva el acceso exclusivo a su propia nómina y tasa.

Aplica la [migración de Recursos Humanos para PIN](supabase/2026-12-10_recursos_humanos_pin.sql) y publica juntos el HTML y los scripts actualizados. Verifica que una sesión con Recursos Humanos pueda editar la nómina del personal y que una sesión de Gerencia siga viendo su propia nómina.
