"use strict";

const hpEsDemo = document.documentElement.dataset.hpDemo === "1" || new URLSearchParams(location.search).get("demo") === "1";
let hpDemoConfigBase = null;

function hpEntrarDemo() {
  if (hpEsDemo) {
    hpArrancar();
    return;
  }
  const destino = new URL(location.href);
  destino.hash = "";
  destino.search = "?demo=1";
  location.assign(destino.href);
}

function hpMostrarAccesosDemo() {
  pintarMarca();
  const entrada = document.getElementById("login");
  entrada.classList.add("hp-demo-login");
  document.getElementById("loginNombre").textContent = "Demo de Hipposupermarket";
  document.getElementById("hpInstruccionLogin").textContent = "Elige con qué perfil quieres probar la app. Los cambios se guardan durante esta sesión de demostración.";
  document.getElementById("loginRoles").hidden = true;
  document.getElementById("hpAbrirDemo").hidden = true;
  const accesos = document.getElementById("hpDemoAccesos");
  accesos.hidden = false;
  accesos.innerHTML = `
    <button type="button" class="hp-demo-acceso hp-demo-master" data-demo-rol="master" onclick="hpDemoElegirPerfil('master')">
      <strong>Entrar como Master</strong><span>Ve todos los negocios, cambia de empresa y crea empresas de prueba.</span>
    </button>
    <h2>Gerencia por empresa</h2>
    <div class="hp-demo-opciones">${(sb?.demo.empresas() || []).map(({ id, nombre }) => `
      <button type="button" class="hp-demo-acceso" data-demo-rol="gerencia" data-demo-empresa="${esc(id)}"
        onclick="hpDemoElegirPerfil('gerencia',this.dataset.demoEmpresa)">
        <strong>${esc(nombre)}</strong><span>Administra los módulos y las ventas de esta empresa.</span>
      </button>`).join("")}</div>
    <button type="button" class="hp-demo-restaurar" onclick="hpDemoRestaurar()">Reiniciar datos de ejemplo</button>`;
  entrada.style.display = "flex";
}

async function hpDemoElegirPerfil(rol, empresaId) {
  if (!hpEsDemo || hpArrancando || currentUser || !sb?.demo) return;
  const accesos = document.getElementById("hpDemoAccesos");
  hpArrancando = true;
  accesos.setAttribute("aria-busy", "true");
  document.getElementById("hpLoginError").textContent = "";
  try {
    sb.demo.iniciar(rol, empresaId);
    await hpAbrirSesion(empresaId);
  } catch (error) {
    hpLimpiarDatos();
    sb.demo.salir();
    hpErrorLogin(error);
  } finally {
    hpArrancando = false;
    accesos.removeAttribute("aria-busy");
  }
}

function hpVolverAlDemo() {
  if (!hpEsDemo || hpArrancando || hpVentaGuardando) return;
  if (hpCarrito.length && !confirm("¿Descartar el carrito y elegir otro perfil demo?")) return;
  hpLimpiarDatos();
  hpReiniciarDemoVisual();
  sb.demo.salir();
  mostrarLogin();
}

function hpDemoRestaurar() {
  if (!hpEsDemo || currentUser || hpArrancando || !confirm("¿Reiniciar todos los datos de ejemplo?")) return;
  sb = hpCrearClienteDemo();
  mostrarLogin();
  toast("Demo reiniciado");
}

function hpAbrirPortalDemo(tipo) {
  if (!hpEsDemo || !currentUser || !puede(tipo)) return;
  hpPortal = { slug: hpEmpresa.slug, tipo };
  if (tipo === "candidatos") {
    abrirFormularioPublico();
    resetCandidaturaForm();
  } else abrirPortalImpulso();
  const panel = document.getElementById(tipo === "candidatos" ? "publicoEmpleo" : "publicoImpulso");
  panel.classList.add("hp-demo-portal");
  if (!panel.querySelector(".hp-demo-portal-bar")) panel.insertAdjacentHTML("afterbegin",
    '<div class="hp-demo-portal-bar">Formulario de prueba <button type="button" onclick="hpCerrarPortalDemo()">Volver a la app</button></div>');
}

async function hpCerrarPortalDemo(recargar = true) {
  if (!hpPortal || !hpEsDemo) return;
  const panel = document.getElementById(hpPortal.tipo === "candidatos" ? "publicoEmpleo" : "publicoImpulso");
  panel.style.display = "none";
  hpPortal = null;
  if (recargar) {
    await db.recargar();
    render();
  }
}

function hpPoblarEmpresaDemo(empresa, tablas, muestra, tasa) {
  const fecha = hoy();
  const ahora = new Date();
  const ayer = fechaLocal(new Date(ahora.getTime() - 86400000));
  const mes = fecha.slice(0, 7);
  const quincena = Number(fecha.slice(-2)) <= 15 ? "Q1" : "Q2";
  const id = clave => empresa.id + "-" + clave;
  const monto = base => +(base * muestra.multiplicador).toFixed(2);
  const agregar = (tabla, clave, campos) => {
    const fila = { empresa_id: empresa.id, id: id(clave), creado: ahora.toISOString(), ...campos };
    (tablas[tabla] ||= []).push(fila);
    return fila;
  };
  const emp = [
    [muestra.cajero, "Cajero", "Cajas", monto(210)],
    [muestra.supervisor, "Supervisor", "Piso de venta", monto(340)],
    [muestra.almacén, "Auxiliar de almacén", "Almacén", monto(240)]
  ].map(([nombre, cargo, area, salario_base], i) => agregar("empleados", "persona-" + i, {
    nombre, cargo, area, salario_base, cedula: "V-0001000" + (i + 1), estado: "Activo",
    fecha_ingreso: "2024-04-01", h_entrada: "08:00", h_salida: "17:00", h_almuerzo_ini: "12:00", h_almuerzo_fin: "13:00"
  }));
  const [cajero, supervisor, almacenista] = emp;
  tablas.usuarios[0].area = "Administración";
  agregar("usuarios", "supervisor", { nombre: supervisor.nombre, es_supervisor: true, activo: true, empleado_id: supervisor.id,
    area: "Piso de venta", areas: ["Piso de venta", "Almacén"], permisos: ["tareas", "asignaciones", "piso", "inventario", "quiebre"] });
  agregar("usuarios", "cajero", { nombre: cajero.nombre, activo: true, empleado_id: cajero.id, area: "Cajas", permisos: ["caja", "facturacion"] });
  agregar("bonos", "bono", { empleado_id: cajero.id, fecha, tipo: "Bono", concepto: "Puntualidad", monto: monto(25) });
  agregar("evaluaciones", "evaluacion", { empleado_id: cajero.id, fecha, evaluador: muestra.gerente,
    puntualidad: 5, actitud: 4, productividad: 5, trabajo_equipo: 4, promedio: 4.5, comentario: "Buen desempeño en atención al cliente." });
  agregar("evalsup", "evaluacion-sup", { empleado_id: supervisor.id, fecha, evaluador: muestra.gerente,
    liderazgo: 5, metas: 4, equipo_sup: 5, control_merma: 4, orden: 5, promedio: 4.6, comentario: "Coordina la reposición a tiempo." });
  emp.forEach((persona, i) => agregar("asistencia", "asistencia-" + i, { empleado_id: persona.id, empleado: persona.nombre, fecha,
    entrada: i === 2 ? "08:12" : "08:00", salida: "17:00", almuerzo_inicio: "12:00", almuerzo_fin: "13:00",
    horas: i === 2 ? 7.8 : 8, tardanza: i === 2 ? 12 : 0, extra: 0 }));
  agregar("dias_libres", "descanso", { empleado_id: almacenista.id, fecha: ayer, area: almacenista.area, motivo: "Descanso" });
  agregar("inc_personal", "retardo", { empleado_id: almacenista.id, empleado: almacenista.nombre, fecha,
    area: almacenista.area, hora: "08:12", tipo: "Retardo", nota: "Registro de demostración", justificado: false });
  agregar("nomina", "nomina", { empleado_id: cajero.id, periodo: mes + "-" + quincena, pagado: false });
  agregar("personas_gerencia", "gerencia-nomina", { nombre: muestra.gerente, cargo: "Gerente", area: "Administración",
    estado: "Activo", salario_base: monto(450), fecha_ingreso: "2023-07-01" });
  agregar("historial_salarios", "aumento", { empleado_id: supervisor.id, nombre: supervisor.nombre, anterior: monto(320),
    nuevo: supervisor.salario_base, fecha, usuario: muestra.gerente });
  agregar("prestamos", "prestamo", { empleado_id: cajero.id, empleado: cajero.nombre, fecha, monto: monto(45),
    abonado: monto(15), saldo: monto(30), estado: "Pendiente", notas: "Adelanto de ejemplo" });
  agregar("conceptos_pago", "bono-turno", { nombre: "Bono de turno", tipo: "Bono", monto: monto(12), activo: true });
  agregar("conceptos_nomina", "concepto", { nombre: "Bono de transporte", tipo: "Ingreso", monto: monto(15), activo: true });
  agregar("liquidaciones", "liquidacion", { empleado_id: almacenista.id, nombre: almacenista.nombre, cargo: almacenista.cargo,
    cfg: { fecha_egreso: ayer, motivo: "fin de contrato" }, estado: "Borrador", total_bs: monto(125) * tasa, total_usd: monto(125) });
  agregar("candidatos", "candidato", { nombre: muestra.candidato, oficio: "Cajero(a)", cedula: "V-00020001",
    correo: "candidato@example.com", estado: "Entrevista", modalidad: "Contratado (nómina)", experiencia: "1 a 3 años", asignado_a: muestra.gerente });
  agregar("tareas", "tarea", { titulo: "Revisar precios de góndolas", empleado_id: supervisor.id, fecha_limite: fecha,
    fecha, estado: "Pendiente", prioridad: "Alta", tiempo_estimado: 1, descripcion: "Validar etiquetas con el catálogo." });
  agregar("asignaciones", "asignacion", { titulo: "Reponer productos de alta rotación", empleado_id: almacenista.id,
    fecha, estado: "Asignada", objetivo_min: 25 });
  const seccion = agregar("piso_secciones", "pasillo", { nombre: "Pasillo de " + tablas.productos[0].categoria,
    responsable_id: supervisor.id, estado: "Por reponer", actualizado: fecha });
  agregar("piso_incidencias", "etiqueta", { tipo: "Precio faltante", ubicacion: seccion.nombre, prioridad: "Media",
    descripcion: "Reponer etiquetas del estante principal.", estado: "Abierta", fecha });
  agregar("notificaciones", "aviso", { usuario_id: tablas.usuarios[0].id, titulo: "Revisión de inventario",
    mensaje: "Hay un producto por debajo del mínimo.", fecha, leida: false, tipo: "piso" });
  agregar("sesiones", "sesion", { usuario_id: tablas.usuarios[0].id, usuario_nombre: muestra.gerente, fecha,
    inicio: new Date(ahora.getTime() - 25 * 60000).toISOString(), fin: ahora.toISOString(), geo_estado: "no_config" });

  const [producto, alterno, , agotado] = tablas.productos;
  const proveedor = agregar("proveedores", "proveedor", { nombre: muestra.proveedor, rif: "DEMO-" + muestra.prefijo,
    productos: "Alimentos y bebidas", contacto: "Ventas de ejemplo", email: "proveedor@example.com" });
  tablas.productos.forEach(p => { p.proveedor_id = proveedor.id; });
  agotado.stock = 2;
  const item = (p, cantidad) => ({ producto_id: p.id, nombre: p.nombre, cantidad, precio: p.precio_compra, unidad: p.unidad });
  agregar("ordenes", "orden", { proveedor_id: proveedor.id, fecha, estado: "Pendiente",
    items: [item(producto, 12), item(alterno, 8)], total: ordenTotal([item(producto, 12), item(alterno, 8)]) });
  const orden = agregar("ordenes", "orden-recibida", { proveedor_id: proveedor.id, fecha: ayer, estado: "Recibida",
    items: [item(alterno, 10)], total: ordenTotal([item(alterno, 10)]) });
  agregar("recepciones", "recepcion", { orden_id: orden.id, proveedor_id: proveedor.id, fecha: ayer, tipo_documento: "Factura",
    items: orden.items, total: orden.total, observaciones: "Recepción completa" });
  agregar("merma", "merma", { producto_id: alterno.id, nombre: alterno.nombre, cantidad: 1,
    motivo: "Dañado", area: "Almacén", fecha, precio_compra: alterno.precio_compra });
  agregar("salidas", "salida", { producto_id: producto.id, nombre: producto.nombre, categoria: producto.categoria, cantidad: 5,
    motivo: "Venta", fecha, precio_compra: producto.precio_compra, usuario: supervisor.nombre });
  agregar("quiebres", "quiebre", { producto_id: agotado.id, nombre: agotado.nombre, codigo: agotado.codigo, fecha,
    status: "Pendiente", motivo: "Existencia bajo mínimo", reportado_por: supervisor.nombre,
    items: [{ producto_id: agotado.id, nombre: agotado.nombre, codigo: agotado.codigo, cantidad: 10 }] });
  agregar("eval_compras", "compras", { empleado_id: supervisor.id, fecha, periodo: mes, nombre: supervisor.nombre,
    evaluador: muestra.gerente, puntaje: 84, promedio: 4.2, comentario: "Seguimiento de compras al día." });
  agregar("impulsaciones", "degustacion", { empresa: proveedor.nombre, rif: proveedor.rif, marca: "Selección " + muestra.prefijo,
    contacto: "Ventas de ejemplo", producto: alterno.nombre, fecha, hora_inicio: "10:00", hora_fin: "12:00",
    tipo: "Degustación", estado: "Pendiente", origen: "app" });

  const caja = agregar("cajas", "caja", { numero: "01", nombre: "Caja principal", activa: true, fiscal: true });
  agregar("cierres_caja", "cierre", { caja_id: caja.id, numero_caja: caja.numero, fecha, cajero: cajero.nombre, tasa,
    punto_venta: monto(105) * tasa, efectivo: monto(25) * tasa, cashea: monto(15) * tasa, divisa_usd: monto(10),
    facturado_bs: monto(155) * tasa, facturas: [] });
  agregar("cierres_dia", "cierre-anterior", { fecha: ayer, contado: monto(138) * tasa, facturado: monto(138) * tasa,
    diferencia: 0, usd_dif: 0, tasa, cajas: 1, cerrado_por: muestra.gerente, estado: "Cerrado", hora: "18:00" });
  agregar("cashea_banco", "banco-cashea", { fecha, referencia: muestra.prefijo + "-CAS-01", monto: monto(15) * tasa,
    descripcion: "Abono de ejemplo", origen: "manual" });
  agregar("gastos", "gasto", { fecha, tipo: "Fijo", categoria: "Servicios", descripcion: "Internet y telefonía",
    monto: monto(24), moneda: "USD", tasa, forma_pago: "Transferencia", banco: "Banesco" });
  const factura = agregar("facturas_rec", "factura", { proveedor_id: proveedor.id, proveedor: proveedor.nombre, rif: proveedor.rif,
    fecha, numero: muestra.prefijo + "-001", tipo: "Factura", moneda: "USD", monto: monto(180), abonado: monto(60) });
  agregar("pagos_prov", "pago", { proveedor_id: proveedor.id, proveedor: proveedor.nombre, rif: proveedor.rif, fecha_pago: fecha,
    banco: "Banesco", referencia_pago: muestra.prefijo + "-PAGO-01", moneda: "USD", tasa, monto: monto(60), total: monto(60),
    facturas: [{ fid: factura.id, numero: factura.numero, moneda: factura.moneda, monto: monto(60), fecha }] });
  agregar("deudas", "deuda", { proveedor_id: proveedor.id, proveedor: proveedor.nombre, rif: proveedor.rif, fecha,
    tipo: "Nota de crédito", monto: monto(15), abonado: 0, status: "Pendiente", notas: "Bonificación del proveedor" });
  agregar("solicitudes_prov", "solicitud", { numero: muestra.prefijo + "-SOL-01", fecha, proveedor_id: proveedor.id,
    proveedor: proveedor.nombre, tipo: "Cotización", estado: "Pendiente", solicitante: muestra.gerente, items: [item(producto, 40)] });
  agregar("faltantes_desc", "faltante", { cajero: cajero.nombre, cajero_key: dupTexto(cajero.nombre), periodo: mes + "-" + quincena,
    mes, quincena, monto_usd: monto(2), monto_bs: monto(2) * tasa, fecha, usuario: muestra.gerente });
}

function hpCrearClienteDemo() {
  const empresas = [];
  const registros = new Map();
  let perfil = null;
  hpDemoConfigBase ||= structuredClone({
    areas: AREAS, bancos: BANCOS, nav_tabs: NAV_DEFAULT, ver_costo: true,
    ver_sueldos: true, mod_sueldos: true, retardo_tol: 0, retardo_bsmin: 0, ver_moneda: "$"
  });

  function crearEmpresa(id, nombre, slug, tasa, muestras, personal) {
    const empresa = { id, nombre, slug, modulos_inactivos: [] };
    const productos = muestras.map(([codigo, nombre, precio_venta, stock, categoria]) => ({
      id: id + "-" + codigo, empresa_id: id, nombre, codigo, precio_venta, stock, stock_min: 4, categoria,
      precio_compra: +(precio_venta * 0.65).toFixed(2), unidad: "Unidad"
    }));
    const config = { ...hpDemoConfigBase, ...(tasa && { tipo_cambio: tasa }) };
    const tablas = {
      productos,
      config: Object.entries(config).map(([clave, valor]) => ({ id: clave, empresa_id: id, valor: structuredClone(valor) })),
      hp_ventas: [],
      usuarios: [{ id: id + "-gerencia", empresa_id: id, nombre: personal?.gerente || "Gerencia de " + nombre,
        activo: true, es_gerencia: true, permisos: [] }]
    };
    if (personal) hpPoblarEmpresaDemo(empresa, tablas, personal, tasa);
    registros.set(id, tablas);
    empresas.push(empresa);
    return empresa;
  }

  const centro = crearEmpresa("demo-centro", "Hippo Centro", "demo-centro", 50, [
    ["1001", "Arroz 1 kg", 2.50, 24, "Abarrotes"],
    ["1002", "Leche entera 1 L", 2.20, 16, "Lácteos"],
    ["1003", "Harina de maíz 1 kg", 1.80, 32, "Abarrotes"],
    ["1004", "Aceite vegetal 1 L", 4.50, 12, "Abarrotes"]
  ], { gerente: "Marta Ríos", cajero: "Ana Pérez", supervisor: "Leo Molina", almacén: "Sofía Mora",
    candidato: "Camila Valle", proveedor: "Distribuidora La Colina", prefijo: "HC", multiplicador: 1 });
  const norte = crearEmpresa("demo-norte", "Mercado Norte", "demo-norte", 60, [
    ["2001", "Café molido 250 g", 4.80, 20, "Abarrotes"],
    ["2002", "Pan campesino", 1.40, 24, "Panadería"],
    ["2003", "Jugo de naranja 1 L", 3.50, 18, "Bebidas"],
    ["2004", "Yogur natural 500 g", 3.00, 10, "Lácteos"]
  ], { gerente: "Andrés Vega", cajero: "Elena Soto", supervisor: "Raúl Guerra", almacén: "Diego Gil",
    candidato: "Julia Paz", proveedor: "Alimentos del Norte", prefijo: "MN", multiplicador: 1.4 });

  function puedeAcceder(id) {
    return perfil?.rol === "master" || (perfil?.rol === "gerencia" && perfil.empresaId === id);
  }

  function errorDemo(mensaje, codigo = "P0001") {
    return { data: null, error: { message: mensaje, code: codigo } };
  }

  let idMovimiento = 0;
  function saldoDemo(tabla, fila, config) {
    if (!fila || (config.corte && !(Date.parse(fila.creado) >= Date.parse(config.corte)))) return 0;
    if (tabla === "deudas") return fila.tipo === "Nota de crédito" || fila.status === "Pagado total"
      ? 0 : (Number(fila.monto) || 0) - (Number(fila.abonado) || 0);
    if (tabla === "facturas_rec") return esUSDmon(fila.moneda) ? frPend(fila) : config.tasa > 0 ? frPend(fila) / config.tasa : 0;
    if (pagoLigadoFacturas(fila)) return 0;
    const tasa = Number(fila.tasa) || config.tasa;
    const importe = Number(fila.total_pagado) || 0;
    return fila.moneda === "USD" ? -importe : tasa > 0 ? -importe / tasa : 0;
  }

  function guardarMovimientoDemo(tablas, tabla, antes, despues, inicial = false, pagoOrigen = null) {
    const fila = despues || antes;
    if (tabla === "config" && (!['tipo_cambio', 'deuda_corte'].includes(fila.id) || antes?.valor === despues?.valor)) return;
    if (JSON.stringify(antes) === JSON.stringify(despues)) return;
    const valor = clave => tablas.config.find(item => item.id === clave)?.valor;
    const config = { tasa: Number(valor("tipo_cambio")) || 0, corte: valor("deuda_corte") };
    const saldo = estado => {
      if (tabla !== "config") return saldoDemo(tabla, estado, config);
      const ajustes = { ...config };
      if (fila.id === "tipo_cambio") ajustes.tasa = Number(estado?.valor) || 0;
      else ajustes.corte = estado?.valor;
      return [...FIN_ARCH_T].reduce((total, tipo) => total + (tablas[tipo] || [])
        .reduce((suma, item) => suma + saldoDemo(tipo, item, ajustes), 0), 0);
    };
    (tablas.hp_movimientos_deuda ||= []).push({
      id: ++idMovimiento, empresa_id: fila.empresa_id, registrado_en: new Date().toISOString(),
      tabla, registro_id: fila.id, accion: inicial ? "inicial" : !antes ? "registro" : despues ? "edicion" : "eliminacion",
      usuario_nombre: inicial ? null : perfil?.rol === "master" ? "Master demo" : tablas.usuarios[0].nombre,
      anterior: antes, nuevo: despues, pago_origen_id: pagoOrigen,
      saldo_antes_usd: inicial ? null : saldo(antes), saldo_despues_usd: saldo(despues)
    });
  }

  for (const tablas of registros.values()) {
    for (const tipo of FIN_ARCH_T) for (const fila of tablas[tipo] || []) guardarMovimientoDemo(tablas, tipo, null, structuredClone(fila), true);
  }

  function aplicarPagoDemo(tablas, transaccion, antes, despues) {
    const diferencias = new Map();
    for (const [pago, signo] of [[antes, -1], [despues, 1]]) {
      for (const doc of pago?.facturas || []) {
        if (!doc?.fid) continue;
        diferencias.set(doc.fid, (diferencias.get(doc.fid) || 0) + signo * Number(doc.monto));
      }
    }
    for (const [id, diferencia] of diferencias) {
      if (!diferencia) continue;
      const factura = tablas.facturas_rec?.find(item => item.id === id);
      if (!factura && diferencia < 0) continue;
      if (!factura) throw new Error("La factura vinculada ya no está disponible");
      const siguiente = Math.max(0, (Number(factura.abonado) || 0) + diferencia);
      if (diferencia > 0 && (esUSDmon(factura.moneda) !== esUSDmon(despues.moneda) || dupProveedor(factura) !== dupProveedor(despues))) {
        throw new Error("El proveedor y la moneda del pago deben coincidir con los de la factura vinculada");
      }
      if (diferencia > 0 && siguiente > Number(factura.monto) + 0.00000001) throw new Error("El abono supera el saldo pendiente de la factura");
      const previo = { ...factura };
      factura.abonado = diferencia > 0 ? Math.min(Number(factura.monto), siguiente) : siguiente;
      transaccion.push(["facturas_rec", previo, { ...factura }, false, (despues || antes).id]);
    }
  }

  function ventaDemo(empresa, args, fecha = hpFechaVenta()) {
    if (empresa.modulos_inactivos.includes("facturacion")) return errorDemo("Facturación está desactivada", "42501");
    const tablas = registros.get(empresa.id);
    const previo = tablas.hp_ventas.find(venta => venta.id === args.p_id);
    if (previo) return { data: structuredClone(previo), error: null };
    if (!args.p_items?.length || !args.p_pagos?.length) return errorDemo("Agrega productos y cobros");

    const cambios = [];
    const items = [];
    for (const fila of args.p_items) {
      const producto = tablas.productos.find(p => p.id === fila.producto_id);
      if (!producto) return errorDemo("Producto no disponible en esta empresa");
      if (fila.precio !== producto.precio_venta) return errorDemo("El precio cambió");
      if (!(fila.cantidad > 0) || fila.cantidad > producto.stock) return errorDemo("Existencias insuficientes para " + producto.nombre);
      const subtotal = Math.round(hpCentavos(fila.precio) * Math.round(fila.cantidad * 1000) / 1000) / 100;
      items.push({ ...fila, nombre: producto.nombre, codigo: producto.codigo, subtotal });
      cambios.push({ producto, cantidad: fila.cantidad });
    }

    const tasa = Number(tablas.config.find(fila => fila.id === "tipo_cambio")?.valor) || 0;
    const pagos = [];
    for (const pago of args.p_pagos) {
      if (!(pago.metodo in HP_METODOS) || !["USD", "VES"].includes(pago.moneda) || !(pago.monto > 0)) {
        return errorDemo("Método, moneda o importe inválido");
      }
      if (HP_REF_PAGO.has(pago.metodo) && !pago.referencia?.trim()) return errorDemo("Indica la referencia del cobro");
      if (pago.moneda === "VES" && (!tasa || tasa !== args.p_tasa)) return errorDemo("Configura o actualiza la tasa en Tesorería");
      const monto_usd = pago.moneda === "VES" ? hpCentavos(pago.monto / tasa) / 100 : pago.monto;
      pagos.push({ ...pago, monto_usd });
    }
    const total = items.reduce((suma, item) => suma + hpCentavos(item.subtotal), 0);
    if (total !== pagos.reduce((suma, pago) => suma + hpCentavos(pago.monto_usd), 0)) {
      return errorDemo("La suma de los cobros debe coincidir con la venta");
    }

    const venta = {
      empresa_id: empresa.id, id: args.p_id, numero: tablas.hp_ventas.length + 1, fecha,
      usuario_nombre: perfil?.rol === "gerencia" ? tablas.usuarios.find(u => u.id === empresa.id + "-gerencia")?.nombre || "Gerencia demo" : "Master demo",
      cliente: args.p_cliente, documento: args.p_documento,
      total_usd: total / 100, tasa, items, pagos, anulada: null
    };
    cambios.forEach(({ producto, cantidad }) => { producto.stock = (Math.round(producto.stock * 1000) - Math.round(cantidad * 1000)) / 1000; });
    tablas.hp_ventas.push(venta);
    return { data: structuredClone(venta), error: null };
  }

  function anularVenta(empresa, id, motivo) {
    if (empresa.modulos_inactivos.includes("facturacion")) return errorDemo("Facturación está desactivada", "42501");
    const tablas = registros.get(empresa.id);
    const venta = tablas.hp_ventas.find(fila => fila.id === id);
    if (!venta) return errorDemo("Venta no encontrada");
    if (!venta.anulada) {
      const productos = venta.items.map(item => tablas.productos.find(producto => producto.id === item.producto_id));
      if (productos.some(producto => !producto)) return errorDemo("Restablece los productos eliminados antes de anular");
      productos.forEach((producto, i) => { producto.stock = (Math.round(producto.stock * 1000) + Math.round(venta.items[i].cantidad * 1000)) / 1000; });
      venta.anulada = new Date().toISOString();
      venta.motivo_anulacion = motivo;
    }
    return { data: structuredClone(venta), error: null };
  }

  const ayer = fechaLocal(new Date(Date.now() - 86400000));
  ventaDemo(centro, { p_id: "demo-centro-venta-historia", p_cliente: "Cliente de ejemplo", p_documento: "", p_tasa: 50,
    p_items: [{ producto_id: "demo-centro-1002", cantidad: 3, precio: 2.20 }],
    p_pagos: [{ metodo: "transferencia", moneda: "USD", monto: 6.60, referencia: "DEMO660" }] }, ayer);
  ventaDemo(norte, { p_id: "demo-norte-venta-historia", p_cliente: "Consumidor final", p_documento: "", p_tasa: 60,
    p_items: [{ producto_id: "demo-norte-2003", cantidad: 2, precio: 3.50 }],
    p_pagos: [{ metodo: "efectivo", moneda: "USD", monto: 7 }] }, ayer);
  ventaDemo(centro, { p_id: "demo-centro-venta-1", p_cliente: "Cliente de ejemplo", p_documento: "", p_tasa: 50,
    p_items: [{ producto_id: "demo-centro-1001", cantidad: 2, precio: 2.50 }],
    p_pagos: [{ metodo: "efectivo", moneda: "USD", monto: 2 }, { metodo: "pago_movil", moneda: "VES", monto: 150, referencia: "DEMO150" }] });
  ventaDemo(norte, { p_id: "demo-norte-venta-1", p_cliente: "Consumidor final", p_documento: "", p_tasa: 60,
    p_items: [{ producto_id: "demo-norte-2001", cantidad: 1, precio: 4.80 }],
    p_pagos: [{ metodo: "tarjeta", moneda: "VES", monto: 288, referencia: "DEMO288" }] });

  function consulta(nombre) {
    const empresaId = hpEmpresa?.id;
    const tablas = puedeAcceder(empresaId) ? registros.get(empresaId) : null;
    const filtros = [];
    let ordenar = null;
    let inicio = 0;
    let fin = undefined;
    let modo = "leer";
    let datos = null;
    let omitir = false;
    let restaurarPagos = false;

    function ejecutar() {
      if (!tablas) return errorDemo("Selecciona una empresa de ejemplo");
      const movimiento = FIN_ARCH_T.has(nombre) || nombre === "config";
      const mutacion = movimiento && modo !== "leer";
      const estado = mutacion ? { ...tablas, [nombre]: structuredClone(tablas[nombre] || []) } : tablas;
      if (mutacion && nombre === "pagos_prov") estado.facturas_rec = structuredClone(tablas.facturas_rec || []);
      const transaccion = [];
      const registrar = (antes, despues) => {
        if (movimiento) transaccion.push([nombre, antes, structuredClone(despues)]);
      };
      const tabla = estado[nombre] ||= [];
      const coincide = fila => filtros.every(filtro => filtro(fila));
      let filas = tabla.filter(coincide);
      if (modo === "insertar" || modo === "combinar") {
        filas = [];
        for (const fila of Array.isArray(datos) ? datos : [datos]) {
          const nueva = { ...structuredClone(fila), empresa_id: empresaId };
          const anterior = tabla.find(dato => dato.id === nueva.id);
          if (anterior) {
            if (modo === "insertar") return errorDemo("Registro duplicado", "23505");
            if (omitir) continue;
            const previo = structuredClone(anterior);
            Object.assign(anterior, nueva);
            registrar(previo, anterior);
            filas.push(anterior);
          } else {
            tabla.push(nueva);
            registrar(null, nueva);
            filas.push(nueva);
          }
        }
      } else if (modo === "editar") {
        filas.forEach(fila => {
          const previo = structuredClone(fila);
          Object.assign(fila, structuredClone(datos), { empresa_id: empresaId });
          registrar(previo, fila);
        });
      } else if (modo === "borrar") {
        estado[nombre] = tabla.filter(fila => !coincide(fila));
        filas.forEach(fila => registrar(fila, null));
      }
      if (mutacion) {
        if (nombre === "pagos_prov" && !restaurarPagos) {
          try {
            for (const [, antes, despues] of transaccion.slice()) aplicarPagoDemo(estado, transaccion, antes, despues);
          } catch (error) { return errorDemo(error.message); }
        }
        Object.assign(tablas, estado);
        for (const movimiento of transaccion) guardarMovimientoDemo(tablas, ...movimiento);
      }
      if (ordenar) filas.sort(ordenar);
      return { data: structuredClone(filas.slice(inicio, fin)), error: null };
    }

    return {
      select() { return this; },
      eq(campo, valor) { filtros.push(fila => fila[campo] === valor); return this; },
      is(campo, valor) { filtros.push(fila => (fila[campo] ?? null) === valor); return this; },
      in(campo, valores) { filtros.push(fila => valores.includes(fila[campo])); return this; },
      gte(campo, valor) { filtros.push(fila => fila[campo] >= valor); return this; },
      lte(campo, valor) { filtros.push(fila => fila[campo] <= valor); return this; },
      lt(campo, valor) { filtros.push(fila => fila[campo] < valor); return this; },
      order(campo, { ascending }) {
        ordenar = (a, b) => (a[campo] > b[campo] ? 1 : a[campo] < b[campo] ? -1 : 0) * (ascending ? 1 : -1);
        return this;
      },
      range(desde, hasta) { inicio = desde; fin = hasta + 1; return this; },
      limit(numero) { fin = numero; return this; },
      insert(filas) { modo = "insertar"; datos = filas; return this; },
      update(cambios) { modo = "editar"; datos = cambios; return this; },
      delete() { modo = "borrar"; return this; },
      upsert(filas, opciones) { modo = "combinar"; datos = filas; omitir = opciones?.ignoreDuplicates; restaurarPagos = opciones?.restaurarPagos; return this; },
      async maybeSingle() {
        const resultado = ejecutar();
        return { ...resultado, data: resultado.data?.[0] ?? null };
      },
      single() { return this.maybeSingle(); },
      then(resolve, reject) { return Promise.resolve().then(ejecutar).then(resolve, reject); }
    };
  }

  return {
    demo: {
      empresas: () => structuredClone(empresas),
      iniciar(rol, empresaId) {
        if (rol !== "master" && (rol !== "gerencia" || !registros.has(empresaId))) throw new Error("Elige un perfil demo válido.");
        perfil = { rol, empresaId };
      },
      salir() { perfil = null; }
    },
    from: consulta,
    async rpc(nombre, args) {
      if (nombre === "hp_contexto") return {
        data: { master: perfil?.rol === "master", nombre: "Master demo",
          usuario_id: perfil?.rol === "gerencia" ? perfil.empresaId + "-gerencia" : null,
          empresas: structuredClone(empresas.filter(empresa => puedeAcceder(empresa.id))) }, error: null
      };
      if (nombre === "hp_crear_empresa") {
        if (perfil?.rol !== "master") return errorDemo("Solo Master puede crear empresas", "42501");
        if (empresas.some(item => item.slug === args.p_slug)) return errorDemo("Ya existe un negocio con ese identificador", "23505");
        const id = "demo-" + uid();
        crearEmpresa(id, args.p_nombre, args.p_slug, 0, []);
        return { data: id, error: null };
      }
      const empresa = empresas.find(item => item.id === hpEmpresa?.id && puedeAcceder(item.id));
      if (!empresa) return errorDemo("Selecciona una empresa de ejemplo");
      if (nombre === "hp_guardar_modulos") {
        empresa.modulos_inactivos = [...args.p_inactivos];
        return { data: null, error: null };
      }
      if (nombre === "hp_registrar_venta") return ventaDemo(empresa, args);
      if (nombre === "hp_anular_venta") return anularVenta(empresa, args.p_id, args.p_motivo);
      if (nombre === "hp_restaurar_pagos_deuda") {
        const resultado = await consulta("pagos_prov").upsert(args.p_filas, { ignoreDuplicates: true, restaurarPagos: true });
        return { data: resultado.data?.length, error: resultado.error };
      }
      if (nombre === "hp_historial_deuda") {
        const { p_tabla, p_registro, p_buscar, p_antes } = args;
        const buscar = String(p_buscar || "").toLowerCase();
        const data = (registros.get(empresa.id).hp_movimientos_deuda || []).filter(mov => {
          const filas = [mov.anterior, mov.nuevo].filter(Boolean);
          const pagoVinculado = p_registro && p_tabla === "facturas_rec" && mov.tabla === "pagos_prov"
            && filas.some(fila => fila.facturas?.some(doc => doc?.fid === p_registro));
          return (!p_antes || mov.id < p_antes) && (!p_tabla || pagoVinculado ||
            (p_tabla === mov.tabla && (!p_registro || p_registro === mov.registro_id))) && (!buscar ||
            [mov.usuario_nombre, ...filas.flatMap(fila => [fila.proveedor, fila.rif, fila.numero, fila.referencia_pago, fila.info_factura])]
              .join(" ").toLowerCase().includes(buscar));
        }).reverse().slice(0, 41);
        return { data: structuredClone(data), error: null };
      }
      if (nombre === "hp_portal_enviar" && args.p_slug === empresa.slug && ["candidatos", "impulsaciones"].includes(args.p_tipo)) {
        if (empresa.modulos_inactivos.includes(args.p_tipo)) return errorDemo("Formulario desactivado");
        const tablas = registros.get(empresa.id);
        const codigo = crypto.randomUUID();
        const fila = { ...structuredClone(args.p_datos), id: uid(), empresa_id: empresa.id, creado: new Date().toISOString() };
        if (args.p_tipo === "impulsaciones") Object.assign(fila, { estado: "Pendiente", origen: "proveedor", codigo_consulta: codigo });
        else fila.estado = "Nuevo";
        (tablas[args.p_tipo] ||= []).push(fila);
        return { data: codigo, error: null };
      }
      if (nombre === "hp_portal_estado" && args.p_slug === empresa.slug) {
        const fila = registros.get(empresa.id).impulsaciones?.find(item => item.codigo_consulta === args.p_codigo);
        const data = fila ? { estado: fila.estado, producto: fila.producto, fecha: fila.fecha, respuesta: fila.respuesta || "" } : null;
        return { data, error: null };
      }
      return errorDemo("Esta función requiere una cuenta conectada");
    }
  };
}
