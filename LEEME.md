# Hipposupermarket · Empresas y facturación

Esta versión parte del `index.html` entregado para el proyecto. Usa el mismo Supabase y el mismo alojamiento estático. La base de datos asigna los registros existentes a **Hipposupermarket**. Las nuevas empresas empiezan con su propio catálogo, inventario, usuarios, configuración y ventas.

## Abrir el demo

Abre `Demo_Hipposupermarket.html` en el navegador o pulsa **Entrar al demo** en la pantalla de acceso. Elige **Master**, **Gerencia de Hippo Centro** o **Gerencia de Mercado Norte**. Todos los perfiles de prueba entran sin contraseña.

- **Master** puede recorrer ambas empresas desde **Cambiar empresa**, crear otras y probar sus módulos.
- Cada **Gerencia** administra el personal, los permisos, el inventario, la caja, la facturación y los reportes de su propio negocio.
- Con **Cambiar perfil demo** puedes volver al selector. Los cambios se conservan entre perfiles en esa pestaña hasta que recargues el archivo o pulses **Reiniciar datos de ejemplo**. Los formularios de empleo e impulsaciones funcionan como pruebas de esa empresa dentro de la app.
- Los datos de ejemplo se procesan dentro de la pestaña. Las funciones que generan Excel o PDF cargan sus bibliotecas cuando el navegador tiene conexión.

## Preparar y activar

1. En una copia de prueba del proyecto, respalda la base de datos y revisa las tablas y funciones adicionales que consuma tu instalación. La migración cubre las tablas usadas por el HTML adjunto, las reglas de duplicados conocidas y las vistas que dependen de esas tablas. Si hay integraciones externas que usan esas tablas con el rol anónimo, actualízalas para usar un acceso autorizado.
2. Ejecuta [la migración de empresas y facturación](supabase/2026-11-25_empresas_facturacion.sql) en **Supabase → SQL Editor**. Es una transacción. Ejecútala una vez por entorno. Si ya instalaste la conciliación del 24 de noviembre, la migración ajusta sus reglas existentes por empresa.
3. En **Supabase → Authentication → Users** prepara las cuentas de acceso. El personal entra con **usuario y contraseña**. El identificador de correo de Auth se usa internamente para vincular la cuenta y puede ser una dirección de recuperación o una referencia administrativa. Cuando la cuenta use una referencia sin buzón, Gerencia administra la entrega y el restablecimiento de su contraseña. Ejecuta la [migración de usuarios de acceso](supabase/2026-12-08_login_usuario.sql) y despliega [la función `hp-ingresar`](supabase/functions/hp-ingresar/index.ts) en el mismo proyecto de Supabase. Otorga el rol Master, vincula los perfiles de la empresa original y asigna sus nombres de usuario desde SQL Editor. Sustituye los datos de ejemplo por los tuyos.

   ```sql
   insert into public.hp_master (auth_id)
   select id from auth.users where lower(email) = 'master@ejemplo.com'
   on conflict do nothing;

   select id, nombre, es_gerencia, activo
   from public.usuarios
   where empresa_id = '00000000-0000-4000-8000-000000000001'
   order by nombre;

   select public.hp_vincular_usuario(
     'hipposupermarket', 'ID-DE-LA-FICHA', 'gerencia@ejemplo.com'
   );

   select public.hp_asignar_login('master', 'master@ejemplo.com');
   select public.hp_asignar_login('gerencia', 'gerencia@ejemplo.com');
   ```

   Usa `hp_vincular_usuario` y `hp_asignar_login` para cada ficha. El nombre de usuario debe ser único y no distingue mayúsculas de minúsculas. Conservas el ID, el empleado vinculado y los permisos. Las contraseñas se administran en Supabase Auth. Los PIN anteriores dejan de servir para iniciar sesión.
4. Publica juntos `index.html`, `empresas-facturacion.js`, `demo-hippo.js` y `historial-deuda.js` en la raíz de GitHub Pages. Conserva `sw.js` y `.nojekyll`. En la copia de prueba configura la URL y la clave pública de ese entorno en `index.html`.
5. Prueba el inicio de sesión con un Master y cuentas de dos empresas. Confirma que cada cuenta ve sus propios productos y facturas, que solo el Master tiene selector, y que el inventario se descuenta y reintegra como se espera. Prepara los perfiles y las credenciales antes de repetir el cambio en producción. Coordina la migración y la publicación porque la pantalla de acceso anterior deja de funcionar al activar el aislamiento.

## Administrar empresas

- **Master** abre **Cambiar empresa** desde la cabecera para crear negocios o cambiar la empresa activa. Se pueden registrar varios Master desde Supabase.
- **Gerencia** abre **Ajustes → Módulos de la empresa** para decidir qué secciones aparecen en su empresa. En **Ajustes → Usuarios** gestiona permisos individuales. Para una ficha nueva, crea la cuenta en Auth, vincúlala con `hp_vincular_usuario` y registra el nombre de usuario con `hp_asignar_login`.
- Los enlaces públicos de empleo e impulsaciones incluyen la empresa de destino. Los enlaces anteriores sin empresa apuntan a Hipposupermarket. Las nuevas solicitudes de impulsación reciben un código privado para consultar el estado. Para una solicitud anterior, la empresa puede confirmar el estado por sus canales habituales.

## Consultar y corregir la deuda a proveedores

- Abre **Finanzas → Historial de deuda** para buscar movimientos por proveedor, RIF, documento o referencia. En **Facturas recibidas**, usa **Historial** en una factura para ver sus cambios y los pagos vinculados.
- El historial muestra quién registró, corrigió o eliminó el movimiento, la fecha, los valores y su efecto en el saldo en USD. Los cortes, las reaperturas y los cambios de tasa muestran el saldo de la empresa antes y después.
- Gerencia puede corregir registros desde **Editar registro** en el historial. Para delegar, abre **Ajustes → Usuarios**, selecciona la cuenta y habilita **Finanzas** y **Corregir deuda**. Una cuenta con Finanzas puede consultar el historial y registrar documentos, deudas y pagos nuevos. Los cortes y las tasas se administran desde Gerencia.
- Los documentos, deudas y pagos que ya existían al activar la función aparecen como **Saldo de partida**. El historial detallado comienza al activar la migración. Supabase conserva la bitácora de cada empresa y aplica los permisos de corrección.

Para activar el historial, ejecuta la [migración de historial de deuda](supabase/2026-12-08_historial_deuda.sql) en una copia de prueba después de instalar la migración de empresas. La versión nueva registra cada pago y su abono vinculado en una sola transacción. Coordina la migración con la publicación de los cuatro archivos web y pide al personal que recargue la aplicación antes de volver a registrar pagos. Repite la prueba con una cuenta de Finanzas y otra con **Corregir deuda** antes de activar el cambio en producción.

## Registrar y consultar ventas

- Abre **Caja y Finanzas → Facturación**. Busca por nombre o código y agrega la cantidad. La venta usa el precio del catálogo y comprueba inventario en la base de datos.
- Puedes combinar efectivo, tarjeta, Pago móvil, transferencia, Zelle, Cashea y otros pagos. Los cobros en bolívares usan la tasa configurada en **Tesorería** y guardan la tasa aplicada. El comprobante interno se puede imprimir.
- **Reporte de ventas** permite filtrar por fecha y descargar el Excel con ventas, cobros por método y moneda, referencias y productos. **Mis ventas** muestra las ventas del cajero. Gerencia puede anular una venta con motivo y restituir el inventario.
- Facturación registra ventas internas. Los cobros se registran como recibidos de forma manual y el módulo emite un comprobante interno. La emisión fiscal, la conexión a procesadores de pago y el traslado de estas ventas a los arqueos o cierres históricos de Caja requieren integraciones adicionales.
