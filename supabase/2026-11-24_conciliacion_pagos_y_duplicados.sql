-- Hipposupermarket · conciliación de pagos y bloqueo de duplicados
-- Ejecutar una sola vez en Supabase → SQL Editor.
-- Primero revisar los resultados de preflight_duplicados.sql.

ALTER TABLE public.pagos_prov
  ADD COLUMN IF NOT EXISTS referencia_pago text;

-- Firma estable de las facturas asociadas a un pago. Se ordenan los elementos
-- para que cambiar el orden de las facturas no convierta el mismo pago en otro.
CREATE OR REPLACE FUNCTION public.hp_firma_facturas_pago(p_facturas jsonb)
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
AS $func$
  SELECT md5(COALESCE(string_agg(
    COALESCE(v->>'fid', '') || '|' ||
      upper(regexp_replace(trim(COALESCE(v->>'numero', '')), '[^A-Z0-9]', '', 'g')) || '|' ||
      CASE
        WHEN COALESCE(v->>'monto', '') ~ '^-?[0-9]+([.][0-9]+)?$'
          THEN round((v->>'monto')::numeric, 2)::text
        ELSE COALESCE(v->>'monto', '')
      END, E'\n' ORDER BY
      COALESCE(v->>'fid', ''),
      upper(regexp_replace(trim(COALESCE(v->>'numero', '')), '[^A-Z0-9]', '', 'g')),
      COALESCE(v->>'monto', '')
  ), ''))
  FROM jsonb_array_elements(COALESCE(p_facturas, '[]'::jsonb)) AS item(v);
$func$;

-- La misma referencia puede repetirse si corresponde a facturas distintas.
-- Se bloquea repetir en el mismo día, proveedor, banco y conjunto de facturas.
DO $pagos_index$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.pagos_prov
    WHERE NULLIF(trim(COALESCE(referencia_pago, '')), '') IS NOT NULL
      AND CASE WHEN jsonb_typeof(COALESCE(facturas::jsonb, '[]'::jsonb)) = 'array'
               THEN jsonb_array_length(COALESCE(facturas::jsonb, '[]'::jsonb)) ELSE 0 END > 0
    GROUP BY fecha_pago,
      COALESCE(
        NULLIF(regexp_replace(upper(COALESCE(rif, '')), '[^A-Z0-9]', '', 'g'), ''),
        NULLIF(trim(proveedor_id::text), ''), lower(trim(COALESCE(proveedor, '')))
      ),
      lower(trim(COALESCE(banco, ''))), lower(trim(COALESCE(referencia_pago, ''))),
      public.hp_firma_facturas_pago(COALESCE(facturas::jsonb, '[]'::jsonb))
    HAVING count(*) > 1
  ) THEN
    RAISE NOTICE 'Hay pagos repetidos con la misma referencia y facturas. Se omite el índice; revisa los pagos existentes.';
  ELSE
    EXECUTE $create_index$
      CREATE UNIQUE INDEX IF NOT EXISTS ux_pagos_prov_referencia_facturas_v3
      ON public.pagos_prov (
        (fecha_pago),
        (COALESCE(
          NULLIF(regexp_replace(upper(COALESCE(rif, '')), '[^A-Z0-9]', '', 'g'), ''),
          NULLIF(trim(proveedor_id::text), ''),
          lower(trim(COALESCE(proveedor, '')))
        )),
        (lower(trim(COALESCE(banco, '')))),
        (lower(trim(COALESCE(referencia_pago, '')))),
        (COALESCE(facturas::jsonb, '[]'::jsonb))
      )
      WHERE NULLIF(trim(COALESCE(referencia_pago, '')), '') IS NOT NULL
        AND CASE WHEN jsonb_typeof(COALESCE(facturas::jsonb, '[]'::jsonb)) = 'array'
                 THEN jsonb_array_length(COALESCE(facturas::jsonb, '[]'::jsonb)) ELSE 0 END > 0
    $create_index$;
  END IF;
  IF to_regclass('public.ux_pagos_prov_referencia_facturas_v3') IS NOT NULL THEN
    EXECUTE 'DROP INDEX IF EXISTS public.ux_pagos_prov_referencia_facturas_v2';
    EXECUTE 'DROP INDEX IF EXISTS public.ux_pagos_prov_referencia_facturas';
  END IF;
END;
$pagos_index$;

-- Índice natural de factura. La fecha se incluye para permitir que un proveedor
-- vuelva a usar una numeración en otro día/periodo. Si ya hay conflictos, no se
-- borran datos ni se aborta la migración; el trigger inferior bloquea nuevas altas.
DO $facturas_index$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.facturas_rec
    WHERE NULLIF(trim(COALESCE(numero, '')), '') IS NOT NULL
      AND (NULLIF(trim(proveedor_id::text), '') IS NOT NULL
           OR NULLIF(trim(COALESCE(rif, '')), '') IS NOT NULL
           OR NULLIF(trim(COALESCE(proveedor, '')), '') IS NOT NULL)
    GROUP BY
      COALESCE(
        NULLIF(regexp_replace(upper(COALESCE(rif, '')), '[^A-Z0-9]', '', 'g'), ''),
        NULLIF(trim(proveedor_id::text), ''),
        lower(trim(COALESCE(proveedor, '')))
      ),
      upper(regexp_replace(trim(COALESCE(numero, '')), '[^A-Z0-9]', '', 'g')),
      CASE WHEN lower(trim(COALESCE(tipo, ''))) IN ('', 'factura fiscal')
           THEN 'factura' ELSE lower(trim(COALESCE(tipo, ''))) END,
      fecha
    HAVING count(*) > 1
  ) THEN
    RAISE NOTICE 'Hay facturas duplicadas ya cargadas. Se omite el índice único; consulta preflight_duplicados.sql. El trigger evitará nuevas duplicaciones.';
  ELSE
    EXECUTE $create_index$
      CREATE UNIQUE INDEX IF NOT EXISTS ux_facturas_rec_proveedor_numero_tipo_v3
      ON public.facturas_rec (
        (COALESCE(
          NULLIF(regexp_replace(upper(COALESCE(rif, '')), '[^A-Z0-9]', '', 'g'), ''),
          NULLIF(trim(proveedor_id::text), ''),
          lower(trim(COALESCE(proveedor, '')))
        )),
        (upper(regexp_replace(trim(COALESCE(numero, '')), '[^A-Z0-9]', '', 'g'))),
        (CASE WHEN lower(trim(COALESCE(tipo, ''))) IN ('', 'factura fiscal')
              THEN 'factura' ELSE lower(trim(COALESCE(tipo, ''))) END),
        (fecha)
      )
      WHERE NULLIF(trim(COALESCE(numero, '')), '') IS NOT NULL
        AND (NULLIF(trim(proveedor_id::text), '') IS NOT NULL
             OR NULLIF(trim(COALESCE(rif, '')), '') IS NOT NULL
             OR NULLIF(trim(COALESCE(proveedor, '')), '') IS NOT NULL)
    $create_index$;
  END IF;

  IF to_regclass('public.ux_facturas_rec_proveedor_numero_tipo_v3') IS NOT NULL THEN
    EXECUTE 'DROP INDEX IF EXISTS public.ux_facturas_rec_proveedor_numero_tipo_v2';
    EXECUTE 'DROP INDEX IF EXISTS public.ux_facturas_rec_proveedor_numero_tipo';
  END IF;
END;
$facturas_index$;

-- Aunque existan duplicados históricos, no permite agregar otros con el mismo
-- proveedor, número, tipo y fecha. El advisory lock evita carreras entre usuarios.
CREATE OR REPLACE FUNCTION public.hp_bloquear_factura_duplicada()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $func$
DECLARE
  v_nuevo jsonb := to_jsonb(NEW);
  v_proveedor text;
  v_numero text;
  v_tipo text;
  v_fecha text;
  v_duplicada boolean;
BEGIN
  v_proveedor := COALESCE(
    NULLIF(regexp_replace(upper(COALESCE(v_nuevo->>'rif', '')), '[^A-Z0-9]', '', 'g'), ''),
    NULLIF(trim(COALESCE(v_nuevo->>'proveedor_id', '')), ''),
    lower(trim(COALESCE(v_nuevo->>'proveedor', '')))
  );
  v_numero := upper(regexp_replace(trim(COALESCE(v_nuevo->>'numero', '')), '[^A-Z0-9]', '', 'g'));
  v_tipo := CASE WHEN lower(trim(COALESCE(v_nuevo->>'tipo', ''))) IN ('', 'factura fiscal')
                 THEN 'factura' ELSE lower(trim(COALESCE(v_nuevo->>'tipo', ''))) END;
  v_fecha := COALESCE(v_nuevo->>'fecha', '');
  IF v_proveedor = '' OR v_numero = '' THEN RETURN NEW; END IF;

  -- Permite editar otros campos de facturas históricas que ya compartan clave.
  IF TG_OP = 'UPDATE' THEN
    IF COALESCE(
         NULLIF(regexp_replace(upper(COALESCE(to_jsonb(OLD)->>'rif', '')), '[^A-Z0-9]', '', 'g'), ''),
         NULLIF(trim(COALESCE(to_jsonb(OLD)->>'proveedor_id', '')), ''),
         lower(trim(COALESCE(to_jsonb(OLD)->>'proveedor', '')))
       ) = v_proveedor
       AND upper(regexp_replace(trim(COALESCE(to_jsonb(OLD)->>'numero', '')), '[^A-Z0-9]', '', 'g')) = v_numero
       AND (CASE WHEN lower(trim(COALESCE(to_jsonb(OLD)->>'tipo', ''))) IN ('', 'factura fiscal')
                 THEN 'factura' ELSE lower(trim(COALESCE(to_jsonb(OLD)->>'tipo', ''))) END) = v_tipo
       AND COALESCE(to_jsonb(OLD)->>'fecha', '') = v_fecha THEN
      RETURN NEW;
    END IF;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(
    'public.facturas_rec|' || v_proveedor || '|' || v_numero || '|' || v_tipo || '|' || v_fecha, 0
  ));

  SELECT EXISTS (
    SELECT 1 FROM public.facturas_rec f
    WHERE COALESCE(
      NULLIF(regexp_replace(upper(COALESCE(f.rif, '')), '[^A-Z0-9]', '', 'g'), ''),
      NULLIF(trim(f.proveedor_id::text), ''),
      lower(trim(COALESCE(f.proveedor, '')))
    ) = v_proveedor
      AND upper(regexp_replace(trim(COALESCE(f.numero, '')), '[^A-Z0-9]', '', 'g')) = v_numero
      AND (CASE WHEN lower(trim(COALESCE(f.tipo, ''))) IN ('', 'factura fiscal')
                THEN 'factura' ELSE lower(trim(COALESCE(f.tipo, ''))) END) = v_tipo
      AND COALESCE(to_jsonb(f)->>'fecha', '') = v_fecha
      AND (to_jsonb(f)->>'id') IS DISTINCT FROM (v_nuevo->>'id')
  ) INTO v_duplicada;

  IF v_duplicada THEN
    RAISE EXCEPTION 'Ya existe una factura o nota con el mismo proveedor, número, tipo y fecha.'
      USING ERRCODE = '23505', CONSTRAINT = 'hp_factura_duplicada';
  END IF;
  RETURN NEW;
END;
$func$;

DO $facturas_trigger$
BEGIN
  IF to_regclass('public.facturas_rec') IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_trigger
    WHERE tgrelid = to_regclass('public.facturas_rec')
      AND tgname = 'hp_bloquear_factura_duplicada'
      AND NOT tgisinternal
  ) THEN
    EXECUTE 'CREATE TRIGGER hp_bloquear_factura_duplicada
      BEFORE INSERT OR UPDATE ON public.facturas_rec
      FOR EACH ROW EXECUTE FUNCTION public.hp_bloquear_factura_duplicada()';
  END IF;
END;
$facturas_trigger$;

-- Las claves naturales se instalan si están limpias. Si existen conflictos,
-- el aviso permite completar la migración y los triggers inferiores bloquean altas nuevas.
DO $natural_indexes$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.empleados
    WHERE NULLIF(regexp_replace(upper(COALESCE(cedula, '')), '[^A-Z0-9]', '', 'g'), '') IS NOT NULL
    GROUP BY regexp_replace(upper(COALESCE(cedula, '')), '[^A-Z0-9]', '', 'g')
    HAVING count(*) > 1
  ) THEN
    RAISE NOTICE 'Hay cédulas repetidas; se omite el índice de empleados. Revisa preflight_duplicados.sql.';
  ELSE
    EXECUTE $idx_empleados$
      CREATE UNIQUE INDEX IF NOT EXISTS ux_empleados_cedula_normalizada
      ON public.empleados ((regexp_replace(upper(COALESCE(cedula, '')), '[^A-Z0-9]', '', 'g')))
      WHERE NULLIF(regexp_replace(upper(COALESCE(cedula, '')), '[^A-Z0-9]', '', 'g'), '') IS NOT NULL
    $idx_empleados$;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.proveedores
    WHERE NULLIF(regexp_replace(upper(COALESCE(rif, '')), '[^A-Z0-9]', '', 'g'), '') IS NOT NULL
    GROUP BY regexp_replace(upper(COALESCE(rif, '')), '[^A-Z0-9]', '', 'g')
    HAVING count(*) > 1
  ) THEN
    RAISE NOTICE 'Hay RIF repetidos; se omite el índice de RIF. Revisa preflight_duplicados.sql.';
  ELSE
    EXECUTE $idx_prov_rif$
      CREATE UNIQUE INDEX IF NOT EXISTS ux_proveedores_rif_normalizado
      ON public.proveedores ((regexp_replace(upper(COALESCE(rif, '')), '[^A-Z0-9]', '', 'g')))
      WHERE NULLIF(regexp_replace(upper(COALESCE(rif, '')), '[^A-Z0-9]', '', 'g'), '') IS NOT NULL
    $idx_prov_rif$;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.proveedores
    WHERE NULLIF(trim(COALESCE(rif, '')), '') IS NULL
      AND NULLIF(trim(COALESCE(nombre, '')), '') IS NOT NULL
    GROUP BY lower(trim(COALESCE(nombre, '')))
    HAVING count(*) > 1
  ) THEN
    RAISE NOTICE 'Hay proveedores sin RIF con el mismo nombre; se omite el índice de nombre. Revisa preflight_duplicados.sql.';
  ELSE
    EXECUTE $idx_prov_nombre$
      CREATE UNIQUE INDEX IF NOT EXISTS ux_proveedores_nombre_sin_rif
      ON public.proveedores ((lower(trim(COALESCE(nombre, '')))))
      WHERE NULLIF(trim(COALESCE(rif, '')), '') IS NULL
        AND NULLIF(trim(COALESCE(nombre, '')), '') IS NOT NULL
    $idx_prov_nombre$;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.productos
    WHERE NULLIF(regexp_replace(upper(COALESCE(codigo, '')), '[^A-Z0-9]', '', 'g'), '') IS NOT NULL
    GROUP BY regexp_replace(upper(COALESCE(codigo, '')), '[^A-Z0-9]', '', 'g')
    HAVING count(*) > 1
  ) THEN
    RAISE NOTICE 'Hay códigos de producto repetidos; se omite el índice de productos. Revisa preflight_duplicados.sql.';
  ELSE
    EXECUTE $idx_productos$
      CREATE UNIQUE INDEX IF NOT EXISTS ux_productos_codigo_normalizado
      ON public.productos ((regexp_replace(upper(COALESCE(codigo, '')), '[^A-Z0-9]', '', 'g')))
      WHERE NULLIF(regexp_replace(upper(COALESCE(codigo, '')), '[^A-Z0-9]', '', 'g'), '') IS NOT NULL
    $idx_productos$;
  END IF;
END;
$natural_indexes$;

-- Reglas naturales con trigger para mantener el bloqueo aunque un índice se
-- omita temporalmente por duplicados históricos ya cargados.
CREATE OR REPLACE FUNCTION public.hp_bloquear_clave_natural()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $func$
DECLARE
  v_nuevo jsonb := to_jsonb(NEW);
  v_id text := to_jsonb(NEW)->>'id';
  v_clave text;
  v_proveedor text;
  v_fecha text;
  v_ref text;
  v_banco text;
  v_firma text;
  v_duplicado boolean := false;
BEGIN
  IF TG_TABLE_NAME = 'empleados' THEN
    v_clave := regexp_replace(upper(COALESCE(v_nuevo->>'cedula', '')), '[^A-Z0-9]', '', 'g');
    IF v_clave = '' THEN RETURN NEW; END IF;
    IF TG_OP = 'UPDATE' AND regexp_replace(upper(COALESCE(to_jsonb(OLD)->>'cedula', '')), '[^A-Z0-9]', '', 'g') = v_clave THEN
      RETURN NEW;
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('empleados|cedula|' || v_clave, 0));
    SELECT EXISTS (
      SELECT 1 FROM public.empleados e
      WHERE regexp_replace(upper(COALESCE(e.cedula, '')), '[^A-Z0-9]', '', 'g') = v_clave
        AND (to_jsonb(e)->>'id') IS DISTINCT FROM v_id
    ) INTO v_duplicado;

  ELSIF TG_TABLE_NAME = 'proveedores' THEN
    v_clave := regexp_replace(upper(COALESCE(v_nuevo->>'rif', '')), '[^A-Z0-9]', '', 'g');
    IF v_clave <> '' THEN
      IF TG_OP = 'UPDATE' AND regexp_replace(upper(COALESCE(to_jsonb(OLD)->>'rif', '')), '[^A-Z0-9]', '', 'g') = v_clave THEN
        RETURN NEW;
      END IF;
      PERFORM pg_advisory_xact_lock(hashtextextended('proveedores|rif|' || v_clave, 0));
      SELECT EXISTS (
        SELECT 1 FROM public.proveedores p
        WHERE regexp_replace(upper(COALESCE(p.rif, '')), '[^A-Z0-9]', '', 'g') = v_clave
          AND (to_jsonb(p)->>'id') IS DISTINCT FROM v_id
      ) INTO v_duplicado;
    ELSE
      v_clave := lower(trim(COALESCE(v_nuevo->>'nombre', '')));
      IF v_clave = '' THEN RETURN NEW; END IF;
      IF TG_OP = 'UPDATE'
         AND NULLIF(trim(COALESCE(to_jsonb(OLD)->>'rif', '')), '') IS NULL
         AND lower(trim(COALESCE(to_jsonb(OLD)->>'nombre', ''))) = v_clave THEN
        RETURN NEW;
      END IF;
      PERFORM pg_advisory_xact_lock(hashtextextended('proveedores|nombre|' || v_clave, 0));
      SELECT EXISTS (
        SELECT 1 FROM public.proveedores p
        WHERE NULLIF(trim(COALESCE(p.rif, '')), '') IS NULL
          AND lower(trim(COALESCE(p.nombre, ''))) = v_clave
          AND (to_jsonb(p)->>'id') IS DISTINCT FROM v_id
      ) INTO v_duplicado;
    END IF;

  ELSIF TG_TABLE_NAME = 'productos' THEN
    v_clave := regexp_replace(upper(COALESCE(v_nuevo->>'codigo', '')), '[^A-Z0-9]', '', 'g');
    IF v_clave = '' THEN RETURN NEW; END IF;
    IF TG_OP = 'UPDATE' AND regexp_replace(upper(COALESCE(to_jsonb(OLD)->>'codigo', '')), '[^A-Z0-9]', '', 'g') = v_clave THEN
      RETURN NEW;
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('productos|codigo|' || v_clave, 0));
    SELECT EXISTS (
      SELECT 1 FROM public.productos p
      WHERE regexp_replace(upper(COALESCE(p.codigo, '')), '[^A-Z0-9]', '', 'g') = v_clave
        AND (to_jsonb(p)->>'id') IS DISTINCT FROM v_id
    ) INTO v_duplicado;

  ELSIF TG_TABLE_NAME = 'pagos_prov' THEN
    v_ref := lower(trim(COALESCE(v_nuevo->>'referencia_pago', '')));
    IF v_ref = '' OR COALESCE(jsonb_typeof(v_nuevo->'facturas'), '') <> 'array' THEN RETURN NEW; END IF;
    IF jsonb_array_length(v_nuevo->'facturas') = 0 THEN RETURN NEW; END IF;
    v_proveedor := COALESCE(
      NULLIF(regexp_replace(upper(COALESCE(v_nuevo->>'rif', '')), '[^A-Z0-9]', '', 'g'), ''),
      NULLIF(trim(COALESCE(v_nuevo->>'proveedor_id', '')), ''),
      lower(trim(COALESCE(v_nuevo->>'proveedor', '')))
    );
    v_fecha := COALESCE(v_nuevo->>'fecha_pago', '');
    v_banco := lower(trim(COALESCE(v_nuevo->>'banco', '')));
    v_firma := public.hp_firma_facturas_pago(v_nuevo->'facturas');
    IF TG_OP = 'UPDATE'
       AND COALESCE(to_jsonb(OLD)->>'fecha_pago', '') = v_fecha
       AND COALESCE(
         NULLIF(regexp_replace(upper(COALESCE(to_jsonb(OLD)->>'rif', '')), '[^A-Z0-9]', '', 'g'), ''),
         NULLIF(trim(COALESCE(to_jsonb(OLD)->>'proveedor_id', '')), ''),
         lower(trim(COALESCE(to_jsonb(OLD)->>'proveedor', '')))
       ) = v_proveedor
       AND lower(trim(COALESCE(to_jsonb(OLD)->>'banco', ''))) = v_banco
       AND lower(trim(COALESCE(to_jsonb(OLD)->>'referencia_pago', ''))) = v_ref
       AND COALESCE(jsonb_typeof(to_jsonb(OLD)->'facturas'), '') = 'array'
       AND public.hp_firma_facturas_pago(to_jsonb(OLD)->'facturas') = v_firma THEN
      RETURN NEW;
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended(
      'pagos_prov|' || v_fecha || '|' || v_proveedor || '|' || v_banco || '|' || v_ref || '|' || v_firma, 0
    ));
    SELECT EXISTS (
      SELECT 1 FROM public.pagos_prov p
      WHERE COALESCE(to_jsonb(p)->>'fecha_pago', '') = v_fecha
        AND COALESCE(
          NULLIF(regexp_replace(upper(COALESCE(p.rif, '')), '[^A-Z0-9]', '', 'g'), ''),
          NULLIF(trim(p.proveedor_id::text), ''),
          lower(trim(COALESCE(p.proveedor, '')))
        ) = v_proveedor
        AND lower(trim(COALESCE(p.banco, ''))) = v_banco
        AND lower(trim(COALESCE(p.referencia_pago, ''))) = v_ref
        AND public.hp_firma_facturas_pago(COALESCE(p.facturas::jsonb, '[]'::jsonb)) = v_firma
        AND (to_jsonb(p)->>'id') IS DISTINCT FROM v_id
    ) INTO v_duplicado;
  ELSE
    RETURN NEW;
  END IF;

  IF v_duplicado THEN
    RAISE EXCEPTION 'Ya existe un registro con la misma clave en el módulo %.', TG_TABLE_NAME
      USING ERRCODE = '23505', CONSTRAINT = 'hp_clave_natural_duplicada';
  END IF;
  RETURN NEW;
END;
$func$;

DO $natural_triggers$
DECLARE
  v_tabla text;
  v_tablas text[] := ARRAY['empleados', 'proveedores', 'productos', 'pagos_prov'];
BEGIN
  FOREACH v_tabla IN ARRAY v_tablas LOOP
    IF to_regclass(format('%I.%I', 'public', v_tabla)) IS NOT NULL
       AND NOT EXISTS (
         SELECT 1 FROM pg_catalog.pg_trigger
         WHERE tgrelid = to_regclass(format('%I.%I', 'public', v_tabla))
           AND tgname = 'hp_bloquear_clave_natural'
           AND NOT tgisinternal
       ) THEN
      EXECUTE format(
        'CREATE TRIGGER hp_bloquear_clave_natural
         BEFORE INSERT OR UPDATE ON public.%I
         FOR EACH ROW EXECUTE FUNCTION public.hp_bloquear_clave_natural()', v_tabla
      );
    END IF;
  END LOOP;
END;
$natural_triggers$;

-- Bloqueo exacto para todos los demás módulos, también ante guardados simultáneos.
-- Se excluyen claves y marcas de tiempo para comparar los datos del registro.
CREATE OR REPLACE FUNCTION public.hp_evitar_duplicado_exacto()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $func$
DECLARE
  v_datos jsonb;
  v_id text;
  v_duplicado boolean;
BEGIN
  -- Config usa el id como clave lógica: dos ajustes distintos pueden tener el mismo valor.
  IF TG_TABLE_NAME = 'config' THEN
    RETURN NEW;
  END IF;

  v_datos := to_jsonb(NEW) - ARRAY[
    'id', 'creado', 'actualizado', 'created_at', 'updated_at', 'modificado'
  ]::text[];
  v_id := to_jsonb(NEW)->>'id';

  IF TG_OP = 'UPDATE'
     AND v_datos = (to_jsonb(OLD) - ARRAY[
       'id', 'creado', 'actualizado', 'created_at', 'updated_at', 'modificado'
     ]::text[]) THEN
    RETURN NEW;
  END IF;

  -- La reserva evita que dos dispositivos inserten el mismo contenido a la vez.
  PERFORM pg_advisory_xact_lock(
    hashtextextended(TG_TABLE_SCHEMA || '.' || TG_TABLE_NAME || ':' || md5(v_datos::text), 0)
  );

  EXECUTE format(
    'SELECT EXISTS (
       SELECT 1 FROM %I.%I t
       WHERE (to_jsonb(t) - ARRAY[''id'', ''creado'', ''actualizado'', ''created_at'', ''updated_at'', ''modificado'']::text[]) = $1
         AND (to_jsonb(t)->>''id'') IS DISTINCT FROM $2
     )', TG_TABLE_SCHEMA, TG_TABLE_NAME
  ) INTO v_duplicado USING v_datos, v_id;

  IF v_duplicado THEN
    RAISE EXCEPTION 'Ya existe un registro idéntico en el módulo %.', TG_TABLE_NAME
      USING ERRCODE = '23505', CONSTRAINT = 'hp_duplicado_exacto';
  END IF;
  RETURN NEW;
END;
$func$;

DO $install$
DECLARE
  v_tabla text;
  v_tablas text[] := ARRAY[
    'usuarios', 'empleados', 'bonos', 'evaluaciones', 'evalsup', 'asistencia',
    'tareas', 'asignaciones', 'nomina', 'dias_libres', 'proveedores', 'productos',
    'ordenes', 'recepciones', 'merma', 'piso_secciones', 'piso_incidencias',
    'cajas', 'cierres_caja', 'cierres_dia', 'deudas', 'pagos_prov', 'facturas_rec',
    'prestamos', 'inc_personal', 'quiebres', 'sesiones', 'notificaciones',
    'conceptos_pago', 'salidas', 'eval_compras', 'candidatos', 'parametros_legales',
    'conceptos_nomina', 'gastos', 'liquidaciones', 'historial_salarios',
    'faltantes_desc', 'personas_gerencia', 'impulsaciones', 'cashea_banco',
    'solicitudes_prov'
  ];
BEGIN
  FOREACH v_tabla IN ARRAY v_tablas LOOP
    IF to_regclass(format('%I.%I', 'public', v_tabla)) IS NULL THEN
      CONTINUE;
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM pg_catalog.pg_trigger
      WHERE tgrelid = to_regclass(format('%I.%I', 'public', v_tabla))
        AND tgname = 'hp_evitar_duplicado_exacto'
        AND NOT tgisinternal
    ) THEN
      EXECUTE format(
        'CREATE TRIGGER hp_evitar_duplicado_exacto
         BEFORE INSERT OR UPDATE ON public.%I
         FOR EACH ROW EXECUTE FUNCTION public.hp_evitar_duplicado_exacto()', v_tabla
      );
    END IF;
  END LOOP;
END;
$install$;

COMMENT ON COLUMN public.pagos_prov.referencia_pago IS
  'Referencia bancaria o de pago; una misma referencia puede asociarse a varias facturas.';
