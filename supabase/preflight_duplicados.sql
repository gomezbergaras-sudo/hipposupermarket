-- Ejecutar antes de la migración. Devuelve solo grupos que necesitan revisión.
-- No borra ni modifica datos.

-- Trabajadores con cédula repetida
WITH repetidas AS (
  SELECT regexp_replace(upper(COALESCE(cedula, '')), '[^A-Z0-9]', '', 'g') AS cedula_normalizada
  FROM public.empleados
  WHERE NULLIF(regexp_replace(upper(COALESCE(cedula, '')), '[^A-Z0-9]', '', 'g'), '') IS NOT NULL
  GROUP BY 1 HAVING count(*) > 1
)
SELECT e.id, e.nombre, e.cedula, e.cargo, e.area, e.telefono, e.estado,
       regexp_replace(upper(COALESCE(e.cedula, '')), '[^A-Z0-9]', '', 'g') AS cedula_normalizada
FROM public.empleados e
JOIN repetidas r ON regexp_replace(upper(COALESCE(e.cedula, '')), '[^A-Z0-9]', '', 'g') = r.cedula_normalizada
ORDER BY cedula_normalizada, e.nombre;

-- Proveedores con el mismo RIF
SELECT regexp_replace(upper(COALESCE(rif, '')), '[^A-Z0-9]', '', 'g') AS rif_normalizado,
       count(*) AS cantidad, string_agg(id::text, ', ' ORDER BY id::text) AS ids
FROM public.proveedores
WHERE NULLIF(regexp_replace(upper(COALESCE(rif, '')), '[^A-Z0-9]', '', 'g'), '') IS NOT NULL
GROUP BY 1 HAVING count(*) > 1;

-- Proveedores sin RIF con el mismo nombre
SELECT lower(trim(COALESCE(nombre, ''))) AS nombre_normalizado,
       count(*) AS cantidad, string_agg(id::text, ', ' ORDER BY id::text) AS ids
FROM public.proveedores
WHERE NULLIF(trim(COALESCE(rif, '')), '') IS NULL
  AND NULLIF(trim(COALESCE(nombre, '')), '') IS NOT NULL
GROUP BY 1 HAVING count(*) > 1;

-- Códigos de producto repetidos
SELECT regexp_replace(upper(COALESCE(codigo, '')), '[^A-Z0-9]', '', 'g') AS codigo_normalizado,
       count(*) AS cantidad, string_agg(id::text, ', ' ORDER BY id::text) AS ids
FROM public.productos
WHERE NULLIF(regexp_replace(upper(COALESCE(codigo, '')), '[^A-Z0-9]', '', 'g'), '') IS NOT NULL
GROUP BY 1 HAVING count(*) > 1;

-- Documentos con el mismo proveedor, número, tipo y fecha. Muestra las filas
-- completas para decidir si son duplicados reales o una numeración reutilizada.
WITH normalizadas AS (
  SELECT f.*,
         COALESCE(
           NULLIF(regexp_replace(upper(COALESCE(rif, '')), '[^A-Z0-9]', '', 'g'), ''),
           NULLIF(trim(proveedor_id::text), ''),
           lower(trim(COALESCE(proveedor, '')))
         ) AS proveedor_key,
         upper(regexp_replace(trim(COALESCE(numero, '')), '[^A-Z0-9]', '', 'g')) AS numero_key,
         CASE WHEN lower(trim(COALESCE(tipo, ''))) IN ('', 'factura fiscal')
              THEN 'factura' ELSE lower(trim(COALESCE(tipo, ''))) END AS tipo_key
  FROM public.facturas_rec f
  WHERE NULLIF(trim(COALESCE(numero, '')), '') IS NOT NULL
), llaves_repetidas AS (
  SELECT proveedor_key, numero_key, tipo_key, fecha
  FROM normalizadas
  WHERE NULLIF(proveedor_key, '') IS NOT NULL
  GROUP BY proveedor_key, numero_key, tipo_key, fecha
  HAVING count(*) > 1
)
SELECT n.id, n.fecha, n.proveedor, n.rif, n.numero, n.tipo,
       n.monto, n.abonado, n.notas, n.proveedor_key, n.numero_key, n.tipo_key
FROM normalizadas n
JOIN llaves_repetidas d
  ON n.proveedor_key = d.proveedor_key
 AND n.numero_key = d.numero_key
 AND n.tipo_key = d.tipo_key
 AND n.fecha IS NOT DISTINCT FROM d.fecha
ORDER BY n.fecha, n.proveedor, n.numero, n.id;
