"use strict";

let hpContexto = null;
let hpEmpresa = null;
let hpPortal = null;
let hpArrancando = false;
const hpUsuarioColumnas = "id,nombre,activo,es_gerencia,es_supervisor,es_asistente,es_rrhh,permisos,area,areas,empleado_id,idioma,creado,correo_acceso,empresa_id";
const hpEmpresaPreferida = "hp_empresa_master";
const hpPerfilSeleccion = t => t === "usuarios" ? hpUsuarioColumnas : "*";

async function hpRpc(nombre, args) {
  const { data, error, status } = await sb.rpc(nombre, args);
  if (error) throw Object.assign(new Error(error.message), error, { status });
  return data;
}

async function hpFetchTabla(tabla) {
  const limite = 500;
  const filas = [];
  for (let offset = 0; ; offset += limite) {
    const { data, error } = await sb.from(tabla).select(hpPerfilSeleccion(tabla))
      .eq("empresa_id", hpEmpresa.id).order("id", { ascending: true }).range(offset, offset + limite - 1);
    if (error) throw error;
    filas.push(...data);
    if (data.length < limite) return filas;
  }
}

let hpRecargaEnCurso = null;
function hpCargarEmpresa() {
  const empresaId = hpEmpresa.id;
  if (hpRecargaEnCurso?.empresaId === empresaId) return hpRecargaEnCurso.promesa;
  const carga = { empresaId };
  carga.promesa = Promise.all(TABLES.map(async tabla => {
    try {
      return [tabla, await hpFetchTabla(tabla)];
    } catch (error) {
      if (!["usuarios", "config", "productos"].includes(tabla) && ["42P01", "PGRST205"].includes(error.code)) return [tabla, []];
      throw error;
    }
  })).then(entradas => {
    if (hpEmpresa?.id !== empresaId) return;
    store = Object.fromEntries(entradas);
    _dlCache = { emp: -1, prov: -1, prod: -1 };
    cargarConfigCompartida();
    marcarSync();
    const actual = currentUser && !currentUser.es_master && store.usuarios.find(u => u.id === currentUser.id);
    if (actual) refrescarUsuarioActual(actual);
  }).finally(() => { if (hpRecargaEnCurso === carga) hpRecargaEnCurso = null; });
  hpRecargaEnCurso = carga;
  return carga.promesa;
}

async function hpCargarDatos() {
  await hpCargarEmpresa();
  USE_CLOUD = true;
  hpSuscribirRealtime();
}

async function hpRecargarDatos() {
  hpDatosRequeridos();
  if (!hpEsDemo) await hpVerificarAcceso();
  await hpCargarEmpresa();
}

function hpDatosRequeridos() {
  if (!USE_CLOUD || !hpEmpresa || !currentUser) throw new Error("Inicia sesión para guardar datos.");
}

async function hpRecargarFacturasDelPago(empresaId, ...pagos) {
  const ids = [...new Set(pagos.flatMap(pago => Array.isArray(pago?.facturas) ? pago.facturas.map(doc => doc?.fid).filter(Boolean) : []))];
  if (!ids.length) return;
  try {
    for (let i = 0; i < ids.length; i += 100) {
      const { data, error } = await sb.from("facturas_rec").select("*").eq("empresa_id", empresaId).in("id", ids.slice(i, i + 100));
      if (error) throw error;
      if (hpEmpresa?.id !== empresaId) return;
      for (const fila of data) {
        const pos = store.facturas_rec.findIndex(item => item.id === fila.id);
        if (pos < 0) store.facturas_rec.push(fila);
        else store.facturas_rec[pos] = fila;
      }
      _dataVer++;
    }
  } catch (error) {
    if (hpEmpresa?.id === empresaId) hpCargarEmpresa().then(() => render()).catch(() => {
      toast("Pago guardado. Sincroniza la aplicación para actualizar el saldo.");
    });
  }
}

async function hpInsertar(tabla, fila) {
  hpDatosRequeridos();
  const empresaId = hpEmpresa.id;
  if (duplicadoExistente(tabla, fila)) throw new Error(mensajeDuplicado(tabla));
  fila.id = fila.id || uid();
  fila.creado = fila.creado || new Date().toISOString();
  const { data, error } = await sb.from(tabla).insert(fila).select(hpPerfilSeleccion(tabla)).single();
  if (error?.code === "23505") throw new Error(mensajeDuplicado(tabla));
  if (error) throw error;
  if (hpEmpresa?.id !== empresaId) return data;
  if (!store[tabla].some(dato => dato.id === data.id)) store[tabla].push(data);
  _dataVer++;
  if (tabla === "pagos_prov") await hpRecargarFacturasDelPago(empresaId, data);
  return data;
}

async function hpActualizar(tabla, id, cambios, esperado) {
  hpDatosRequeridos();
  const empresaId = hpEmpresa.id;
  const anterior = store[tabla].find(fila => fila.id === id) || { id };
  if (duplicadoExistente(tabla, { ...anterior, ...cambios, id }, id)) throw new Error(mensajeDuplicado(tabla));
  let consulta = sb.from(tabla).update(cambios).eq("empresa_id", empresaId).eq("id", id);
  for (const [campo, valor] of Object.entries(esperado || {})) {
    consulta = valor == null ? consulta.is(campo, null) : consulta.eq(campo, valor);
  }
  const { data, error } = await consulta.select(hpPerfilSeleccion(tabla)).maybeSingle();
  if (error?.code === "23505") throw new Error(mensajeDuplicado(tabla));
  if (error) throw error;
  if (!data) throw new Error(esperado ? "El registro cambió o ya no puedes editarlo. Actualiza la vista y vuelve a abrirlo." : "No se pudo guardar el registro en esta empresa.");
  if (hpEmpresa?.id !== empresaId) return;
  const i = store[tabla].findIndex(fila => fila.id === id);
  if (i >= 0) store[tabla][i] = data;
  _dataVer++;
  if (tabla === "pagos_prov" && Object.hasOwn(cambios, "facturas")) await hpRecargarFacturasDelPago(empresaId, anterior, data);
}

async function hpEliminar(tabla, id) {
  hpDatosRequeridos();
  const empresaId = hpEmpresa.id;
  const { data, error } = await sb.from(tabla).delete().eq("empresa_id", empresaId).eq("id", id)
    .select(tabla === "pagos_prov" ? "id,facturas" : "id");
  if (error) throw error;
  if (!data.length) throw new Error("No se pudo eliminar el registro en esta empresa.");
  if (hpEmpresa?.id !== empresaId) return;
  store[tabla] = store[tabla].filter(fila => fila.id !== id);
  _dataVer++;
  if (tabla === "pagos_prov") await hpRecargarFacturasDelPago(empresaId, data[0]);
}

function hpSuscribirRealtime() {
  if (hpEsDemo || hpContexto.master) return;
  try {
    if (rtCanal) sb.removeChannel(rtCanal);
    rtCanal = sb.channel("supergestion-" + hpEmpresa.id);
    TABLES.filter(tabla => tabla !== "usuarios").forEach(tabla => {
      ["INSERT", "UPDATE"].forEach(evento => rtCanal.on("postgres_changes", {
        event: evento, schema: "public", table: tabla, filter: "empresa_id=eq." + hpEmpresa.id
      }, cambio => aplicarCambioRealtime(tabla, cambio)));
    });
    rtCanal.subscribe();
  } catch (error) { console.warn("Realtime no disponible:", error.message); }
}

function hpRenderLogin() {
  document.getElementById("loginRoles").innerHTML = `
    <label for="userInput">Usuario</label>
    <input id="userInput" type="text" autocomplete="username" autocapitalize="none" spellcheck="false" maxlength="100" required class="mb-3">
    <label for="pinInput">Contraseña</label>
    <input id="pinInput" type="password" autocomplete="current-password" required>
    <button type="submit" class="mt-4">Entrar</button>`;
  setTimeout(() => document.getElementById("userInput")?.focus(), 50);
}

async function hpConfigGuardar(id, valor) {
  hpDatosRequeridos();
  const { data, error } = await sb.from("config").upsert({ id, valor, creado: new Date().toISOString() }, { onConflict: "empresa_id,id" })
    .select().single();
  if (error) throw error;
  const i = store.config.findIndex(fila => fila.id === id);
  if (i < 0) store.config.push(data);
  else store.config[i] = data;
  cargarConfigCompartida();
}

function hpCargarPreferencias(filas) {
  const prefere = filas.find(fila => fila.id === "preferencias_empresa")?.valor;
  if (!prefere || typeof prefere !== "object") return;
  const logo = typeof prefere.logo === "string" && /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/i.test(prefere.logo)
    ? prefere.logo : "";
  ajustes = { ...ajustes, horaEntrada: prefere.horaEntrada || "08:00", moneda: prefere.moneda || "Bs", rif: prefere.rif || "", logo };
}

async function guardarPreferenciasEmpresa() {
  if (!esGerencia()) return;
  const { horaEntrada, rif, moneda, logo } = ajustes;
  try {
    await hpConfigGuardar("preferencias_empresa", { horaEntrada, rif: rif || "", moneda, logo });
    aplicarIconosApp();
    render();
    toast("Ajustes guardados");
  } catch (error) { toast(error.message); }
}

async function hpRevisarPermisos() {
  if (hpEsDemo || hpArrancando || !USE_CLOUD || !currentUser || !sb || _permPollBusy || document.hidden) return;
  _permPollBusy = true;
  try {
    await hpVerificarAcceso();
    if (currentUser.es_master) return;
    const { data, error } = await sb.from("usuarios").select(hpUsuarioColumnas)
      .eq("empresa_id", hpEmpresa.id).eq("id", currentUser.id).maybeSingle();
    if (!error && data) refrescarUsuarioActual(data);
  } catch (_) {} finally { _permPollBusy = false; }
}

function hpInicializarCliente() {
  if (sb) return;
  if (hpEsDemo) {
    sb = hpCrearClienteDemo();
    return;
  }
  if (!window.supabase || !CONFIG.SUPABASE_URL || !CONFIG.SUPABASE_ANON_KEY) {
    throw new Error("Supabase no está disponible. Revisa tu conexión.");
  }
  sb = window.supabase.createClient(CONFIG.SUPABASE_URL, CONFIG.SUPABASE_ANON_KEY, {
    global: { fetch: (url, options = {}) => {
      const destino = typeof url === "string" ? url : String(url.url || url);
      const headers = new Headers(options.headers);
      if (hpEmpresa && destino.includes("/rest/v1/") && !destino.endsWith("/rpc/hp_contexto")) {
        headers.set("x-hp-empresa", hpEmpresa.id);
      }
      return fetch(url, { ...options, headers });
    } }
  });
  sb.auth.onAuthStateChange((evento) => {
    if (evento === "SIGNED_OUT" && currentUser && !hpArrancando) location.reload();
  });
}

async function hpAbrirSesion(empresaDemoId) {
  hpContexto = await hpRpc("hp_contexto");
  const empresas = hpContexto?.empresas || [];
  if (!empresas.length) throw new Error("Esta cuenta aún no está vinculada a una empresa activa.");
  const preferida = hpEsDemo ? empresaDemoId : hpContexto.master ? sessionStorage.getItem(hpEmpresaPreferida) : null;
  hpEmpresa = empresas.find(empresa => empresa.id === preferida) || empresas[0];
  ajustes = { nombre: hpEmpresa.nombre, logo: "", horaEntrada: "08:00", moneda: "Bs" };
  if (hpEmpresa.slug !== "hipposupermarket") {
    tipoCambio = 0;
    geoCfg = { activo: false, lat: null, lng: null, radio: 50, avisar: true };
  }
  await db.init();
  const usuario = hpContexto.master
    ? { id: "master", nombre: hpContexto.nombre, es_gerencia: true, es_master: true, permisos: [], activo: true }
    : db.list("usuarios").find(fila => String(fila.id) === hpContexto.usuario_id);
  if (!usuario || usuario.activo === false) throw new Error("Este perfil no está habilitado para ingresar.");
  setUser(usuario);
  hpActualizarBotonEmpresa();
  aplicarIconosApp();
  if (!hpEsDemo && esGerencia()) purgarFotosVencidas();
}

async function hpLogin() {
  if (hpEsDemo) return;
  const usuario = document.getElementById("userInput").value.trim();
  const campoContrasena = document.getElementById("pinInput");
  const contrasena = campoContrasena.value;
  const boton = document.querySelector("#loginRoles button");
  if (!usuario || !contrasena || hpArrancando) return;
  hpArrancando = boton.disabled = true;
  try {
    hpInicializarCliente();
    const { data, error } = await sb.functions.invoke("hp-ingresar", { body: { usuario, contrasena } });
    if (error) {
      const estado = error.context?.status;
      if (estado === 429) throw new Error("Demasiados intentos. Espera unos minutos antes de volver a intentar.");
      if (estado === 400 || estado === 401) throw new Error("Usuario o contraseña incorrectos.");
      throw new Error("El acceso no está disponible en este momento. Intenta de nuevo más tarde.");
    }
    if (typeof data?.access_token !== "string" || typeof data?.refresh_token !== "string") {
      throw new Error("No se pudo iniciar la sesión. Intenta de nuevo más tarde.");
    }
    const { error: errorSesion } = await sb.auth.setSession({ access_token: data.access_token, refresh_token: data.refresh_token });
    if (errorSesion) throw new Error("No se pudo iniciar la sesión. Intenta de nuevo más tarde.");
    await hpAbrirSesion();
  } catch (error) {
    hpLimpiarDatos();
    if (sb) await sb.auth.signOut({ scope: "local" }).catch(() => {});
    hpErrorLogin(error);
  } finally {
    campoContrasena.value = "";
    hpArrancando = boton.disabled = false;
  }
}

function hpErrorLogin(error) {
  const aviso = document.getElementById("hpLoginError");
  if (aviso) aviso.textContent = error.message || String(error);
}

function hpLimpiarDatos() {
  currentUser = null;
  store = {};
  USE_CLOUD = false;
  hpEmpresa = null;
  hpContexto = null;
  document.querySelectorAll("[data-view]").forEach(seccion => { seccion.hidden = true; });
  document.getElementById("hpDemoAviso").hidden = true;
  hpActualizarBotonEmpresa();
  closeModal();
}

async function hpSalir() {
  if (hpEsDemo) return hpVolverAlDemo();
  if (!confirm("¿Cerrar sesión?")) return;
  await desregistrarPush();
  await finalizarSesion();
  hpLimpiarDatos();
  await sb.auth.signOut({ scope: "local" }).catch(() => {});
  sessionStorage.removeItem(hpEmpresaPreferida);
  location.reload();
}

async function hpVerificarAcceso() {
  const contexto = await hpRpc("hp_contexto");
  const empresa = contexto?.empresas?.find(item => item.id === hpEmpresa?.id);
  if (!empresa || contexto.master !== hpContexto.master || contexto.usuario_id !== hpContexto.usuario_id) {
    hpLimpiarDatos();
    location.reload();
    throw new Error("Tu acceso a esta empresa cambió.");
  }
  const cambiaMenu = JSON.stringify(empresa.modulos_inactivos) !== JSON.stringify(hpEmpresa.modulos_inactivos);
  hpContexto = contexto;
  hpEmpresa = empresa;
  if (cambiaMenu) {
    window.setTimeout(() => {
      if (!currentUser) return;
      if (!puedeNavegar(currentView)) closeModal();
      hpReiniciarVistaVentas();
      aplicarPermisos();
      if (!puedeNavegar(currentView)) show("inicio");
      else render();
    }, 0);
  }
}

async function hpArrancar() {
  if (hpArrancando) return;
  hpArrancando = true;
  try {
    hpInicializarCliente();
    if (hpEsDemo) {
      mostrarLogin();
      return;
    }
    if (!hpEsDemo && (esRutaEmpleo() || esRutaImpulso())) {
      const slug = new URLSearchParams(location.search).get("empresa") || "hipposupermarket";
      const tipo = esRutaEmpleo() ? "candidatos" : "impulsaciones";
      const empresa = await hpRpc("hp_portal_info", { p_slug: slug, p_tipo: tipo });
      if (!empresa) throw new Error("El formulario de esta empresa no está disponible.");
      hpPortal = { slug, tipo };
      ajustes.nombre = empresa.nombre;
      if (esRutaEmpleo()) abrirFormularioPublico();
      else abrirPortalImpulso();
      return;
    }
    const { data, error } = await sb.auth.getSession();
    if (error) throw error;
    if (data.session) await hpAbrirSesion();
    else mostrarLogin();
  } catch (error) {
    hpLimpiarDatos();
    mostrarLogin();
    hpErrorLogin(error);
  } finally {
    hpArrancando = false;
    hideLoader();
  }
}

function hpModuloActivo(modulo) {
  return !hpEmpresa?.modulos_inactivos?.includes(modulo);
}

function hpActualizarBotonEmpresa() {
  const boton = document.getElementById("hpEmpresaBoton");
  if (!boton) return;
  boton.hidden = !hpContexto?.master;
  boton.textContent = hpEmpresa ? hpEmpresa.nombre + " · Cambiar empresa" : "Empresas";
  document.getElementById("hpDemoAviso").hidden = !hpEsDemo || !currentUser;
  if (hpEsDemo && currentUser) document.getElementById("hpDemoEtiqueta").textContent =
    (currentUser.es_master ? "Master demo" : "Gerencia demo") + " · " + hpEmpresa.nombre;
  if (hpEsDemo) {
    const empleo = document.querySelector('button[onclick="copiarLinkEmpleo()"]');
    if (empleo) empleo.textContent = "Probar formulario de empleo";
  }
}

async function hpAbrirEmpresas() {
  if (!currentUser?.es_master) return;
  try {
    await hpVerificarAcceso();
    openModal(`<div class="space-y-4">
      <h2 class="text-xl font-extrabold">Empresas</h2>
      <div class="space-y-2">${hpContexto.empresas.map(empresa => `
        <button type="button" data-empresa="${esc(empresa.id)}" onclick="hpCambiarEmpresa(this.dataset.empresa)"
          class="bg-slate-100 hover:bg-teal-50 w-full rounded-xl p-3 text-left font-semibold"
          ${empresa.id === hpEmpresa.id ? "disabled" : ""}>
          ${esc(empresa.nombre)}${empresa.id === hpEmpresa.id ? " · empresa actual" : ""}
        </button>`).join("")}</div>
      <form class="space-y-2 border-t pt-4" onsubmit="event.preventDefault();hpCrearEmpresa(this)">
        <h3 class="font-bold">Crear empresa</h3>
        ${field("hpNombreEmpresa", "Nombre comercial", "")}
        ${field("hpSlugEmpresa", "Identificador para enlaces públicos (ej. tienda-centro)", "")}
        <button class="bg-teal-700 rounded-xl px-4 py-2 font-semibold text-white" type="submit">Crear empresa</button>
      </form>
    </div>`);
  } catch (error) { toast(error.message); }
}

function hpCambiarEmpresa(id) {
  if (!currentUser?.es_master || !hpContexto.empresas.some(item => item.id === id)) return;
  if (hpVentaGuardando) { toast("Espera que termine de guardarse la venta"); return; }
  if (hpCarrito.length && !confirm("¿Cambiar de empresa y descartar el carrito actual?")) return;
  if (hpEsDemo) {
    return hpCambiarEmpresaDemo(id);
  }
  sessionStorage.setItem(hpEmpresaPreferida, id);
  location.reload();
}

async function hpCrearEmpresa(form) {
  if (!currentUser?.es_master) return;
  const nombre = document.getElementById("f_hpNombreEmpresa").value.trim();
  const slug = document.getElementById("f_hpSlugEmpresa").value.trim().toLowerCase()
    || dupTexto(nombre).replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  if (!nombre || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug)) { toast("Completa el nombre y el identificador"); return; }
  form.querySelector("button").disabled = true;
  try {
    await hpRpc("hp_crear_empresa", { p_nombre: nombre, p_slug: slug });
    await hpAbrirEmpresas();
    toast("Empresa creada");
  } catch (error) { toast(error.message); }
  finally { form.querySelector("button").disabled = false; }
}

function hpConfigurarModulos() {
  if (!esGerencia()) return;
  const grupos = [
    ["Personal y RRHH", TILES_RRHH], ["Supervisores", TILES_SUP],
    ["Productos y Compras", TILES_PROD], ["Caja y Finanzas", TILES_FIN]
  ];
  openModal(`<form class="space-y-3" onsubmit="event.preventDefault();hpGuardarModulos(this)">
    <h2 class="text-xl font-bold">Módulos de ${esc(hpEmpresa.nombre)}</h2>
    <p class="text-sm text-slate-600">Marca los módulos disponibles para esta empresa. Los permisos por usuario se gestionan en Ajustes.</p>
    ${grupos.map(([titulo, items]) => `<fieldset class="rounded-xl border p-3">
      <legend class="px-1 font-semibold">${titulo}</legend>
      <div class="grid gap-2 sm:grid-cols-2">${items.map(([clave, , texto]) => `
        <label class="flex items-center gap-2"><input class="hp-modulo" type="checkbox" value="${clave}" ${hpModuloActivo(clave) ? "checked" : ""}> ${esc(texto)}</label>`).join("")}</div>
      </fieldset>`).join("")}
    <button type="submit" class="rounded-xl bg-teal-700 px-4 py-2 font-semibold text-white">Guardar módulos</button>
  </form>`);
}

async function hpGuardarModulos(form) {
  if (!esGerencia()) return;
  const inactivos = [...form.querySelectorAll(".hp-modulo:not(:checked)")].map(el => el.value);
  const boton = form.querySelector("button");
  boton.disabled = true;
  try {
    await hpRpc("hp_guardar_modulos", { p_inactivos: inactivos });
    hpEmpresa.modulos_inactivos = inactivos;
    closeModal();
    aplicarPermisos();
    render();
    toast("Módulos guardados");
  } catch (error) { toast(error.message); }
  finally { boton.disabled = false; }
}

function hpEnlacePublico(ruta) {
  const url = new URL(location.href);
  url.search = hpEsDemo ? "?demo=1" : "";
  url.searchParams.set("empresa", hpEmpresa.slug);
  url.hash = ruta;
  return url.href;
}

function hpEnviarPublico(tipo, datos) {
  if (!hpPortal || tipo !== hpPortal.tipo) throw new Error("Abre el enlace público de la empresa.");
  return hpRpc("hp_portal_enviar", { p_slug: hpPortal.slug, p_tipo: tipo, p_datos: datos });
}

async function hpConsultarSolicitudPublica() {
  const codigo = document.getElementById("pi_rif_busca").value.trim();
  const box = document.getElementById("pi_estado");
  if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(codigo)) {
    box.textContent = "Revisa el código de solicitud.";
    return;
  }
  try {
    const resultado = await hpRpc("hp_portal_estado", { p_slug: hpPortal.slug, p_codigo: codigo });
    box.textContent = resultado ? [resultado.estado, resultado.producto, resultado.fecha, resultado.respuesta].filter(Boolean).join(" · ")
      : "No encontramos una solicitud con ese código.";
  } catch (_) { box.textContent = "No se pudo consultar el estado. Revisa tu conexión."; }
}

const HP_METODOS = {
  efectivo: "Efectivo", tarjeta: "Tarjeta / punto de venta", pago_movil: "Pago móvil",
  transferencia: "Transferencia", zelle: "Zelle", cashea: "Cashea", otro: "Otro"
};
const HP_REF_PAGO = new Set(["pago_movil", "transferencia", "zelle", "cashea"]);
const hpUsd = valor => "USD " + Number(valor).toLocaleString("es-VE", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const hpCentavos = valor => Math.round((Number(valor) + Number.EPSILON * Math.max(1, Number(valor))) * 100);
const hpTasaVenta = () => Number(db.list("config").find(fila => fila.id === "tipo_cambio")?.valor) || 0;
const hpFechaVenta = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Caracas", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
const hpVentaVista = () => puede("facturacion") || puede("facturacion_reportes");
let hpCarrito = [];
let hpCobros = [];
let hpVentaGuardando = false;
let hpSolicitudVenta = null;
let hpVistaVentas = "";
let hpVentas = [];
let hpReporteVersion = 0;

function hpReiniciarVistaVentas() {
  const marco = document.getElementById("hpFacturacion");
  if (!marco) return;
  hpReporteVersion++;
  hpVentas = [];
  delete marco.dataset.montado;
  marco.replaceChildren();
}

function hpReiniciarDemoVisual() {
  hpCerrarPortalDemo(false);
  closeModal2();
  document.getElementById("modalContent").replaceChildren();
  document.getElementById("modal2Content").replaceChildren();
  _abcCache = null;
  hpCarrito = [];
  hpCobros = [];
  hpSolicitudVenta = null;
  hpVistaVentas = "";
  hpReiniciarVistaVentas();
}

async function hpCambiarEmpresaDemo(id) {
  if (!hpEsDemo || hpArrancando || !currentUser?.es_master || !hpContexto?.empresas.some(item => item.id === id)) return;
  hpArrancando = true;
  try {
    hpLimpiarDatos();
    hpReiniciarDemoVisual();
    showLoader("Cambiando empresa…");
    await hpAbrirSesion(id);
  } catch (error) {
    mostrarLogin();
    hpErrorLogin(error);
    hideLoader();
  } finally { hpArrancando = false; }
}

function renderFacturacion() {
  if (!hpVentaVista()) return;
  const marco = document.getElementById("hpFacturacion");
  if (marco.dataset.montado) return;
  marco.dataset.montado = "1";
  marco.innerHTML = `<div class="mb-4 flex flex-wrap items-center justify-between gap-3">
    <div><h2 class="text-2xl font-extrabold">Facturación</h2><p class="text-sm text-slate-600">${esc(hpEmpresa.nombre)}</p></div>
    <div class="flex flex-wrap gap-2">
      ${puede("facturacion") ? '<button id="hpNuevaVentaTab" type="button" class="rounded-xl px-4 py-2 font-semibold" onclick="hpMostrarVentas(\'venta\')">Nueva venta</button>' : ""}
      <button id="hpReporteTab" type="button" class="rounded-xl px-4 py-2 font-semibold" onclick="hpMostrarVentas('reporte')">${puede("facturacion_reportes") ? "Reporte de ventas" : "Mis ventas"}</button>
    </div></div>
    <div id="hpVentaPanel"></div><div id="hpReportePanel" hidden></div>`;
  hpMostrarVentas(puede("facturacion") ? "venta" : "reporte");
}

function hpMostrarVentas(vista) {
  if (!hpVentaVista() || (vista === "venta" && !puede("facturacion"))) return;
  hpVistaVentas = vista;
  const venta = document.getElementById("hpVentaPanel");
  const reporte = document.getElementById("hpReportePanel");
  venta.hidden = vista !== "venta";
  reporte.hidden = vista !== "reporte";
  [["hpNuevaVentaTab", "venta"], ["hpReporteTab", "reporte"]].forEach(([id, destino]) => {
    const boton = document.getElementById(id);
    if (boton) {
      boton.setAttribute("aria-pressed", String(vista === destino));
      boton.classList.toggle("bg-teal-700", vista === destino);
      boton.classList.toggle("text-white", vista === destino);
      boton.classList.toggle("bg-slate-100", vista !== destino);
    }
  });
  if (vista === "venta" && !venta.firstElementChild) hpMontarVenta(venta);
  if (vista === "reporte") {
    if (!reporte.firstElementChild) hpMontarReporte(reporte);
    hpConsultarVentas();
  }
}

const HP_CAMPO_VENTA = "w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm";
const HP_BOTON_VENTA = "rounded-xl bg-teal-700 px-4 py-2 font-semibold text-white disabled:opacity-50";
const HP_TARJETA_VENTA = "rounded-2xl bg-white p-4 shadow-sm sm:p-5";

function hpMontarVenta(panel) {
  panel.innerHTML = `<form class="grid gap-4 lg:grid-cols-2" onsubmit="event.preventDefault();hpRegistrarVenta(this)">
    <div class="${HP_TARJETA_VENTA} space-y-3">
      <h3 class="text-lg font-bold">Productos</h3>
      <label class="block text-sm font-semibold" for="hpBuscarVenta">Buscar por nombre o código</label>
      <input class="${HP_CAMPO_VENTA}" type="search" id="hpBuscarVenta" autocomplete="off"
        oninput="hpBuscarProductos()" onkeydown="if(event.key==='Enter'){event.preventDefault();hpAnadirExacto()}">
      <div id="hpResultadosVenta" class="max-h-56 overflow-y-auto space-y-1"></div>
      <div id="hpCarritoVenta" class="space-y-2" aria-live="polite"></div>
    </div>
    <div class="${HP_TARJETA_VENTA} space-y-3">
      <h3 class="text-lg font-bold">Cobro</h3>
      <div class="grid gap-2 sm:grid-cols-2">
        <label class="text-sm font-semibold">Cliente (opcional)<input class="${HP_CAMPO_VENTA}" name="cliente" maxlength="160"></label>
        <label class="text-sm font-semibold">Cédula o RIF (opcional)<input class="${HP_CAMPO_VENTA}" name="documento" maxlength="40"></label>
      </div>
      <div id="hpPagosVenta" class="space-y-2"></div>
      <button type="button" class="rounded-lg bg-teal-50 px-3 py-2 text-sm font-semibold text-teal-800" onclick="hpAgregarPago()">Agregar otro cobro</button>
      <div id="hpTotalesVenta" class="rounded-xl bg-slate-50 p-3 text-sm" aria-live="polite"></div>
      <div id="hpErrorVenta" class="text-sm font-semibold text-rose-700" role="status"></div>
      <button class="${HP_BOTON_VENTA} w-full" type="submit">Registrar venta</button>
    </div>
  </form>`;
  if (!hpCobros.length) hpAgregarPago();
  hpDibujarCarrito();
}

function hpProductosEncontrados() {
  const valor = document.getElementById("hpBuscarVenta")?.value.trim();
  if (!valor) return [];
  const consulta = dupTexto(valor);
  return db.list("productos").filter(p => dupTexto(p.nombre).includes(consulta) || dupTexto(p.codigo).includes(consulta)).slice(0, 18);
}

function hpBuscarProductos() {
  const productos = hpProductosEncontrados();
  const el = document.getElementById("hpResultadosVenta");
  el.replaceChildren();
  productos.forEach(p => {
    const boton = document.createElement("button");
    boton.type = "button";
    boton.className = "w-full rounded-lg bg-slate-50 p-2 text-left text-sm hover:bg-teal-50 disabled:opacity-50";
    boton.disabled = Number(p.stock) <= 0 || hpCentavos(p.precio_venta) <= 0;
    boton.textContent = `${p.nombre} · ${p.codigo || "Sin código"} · ${p.stock || 0} disponibles · ${hpUsd(p.precio_venta || 0)}`;
    boton.addEventListener("click", () => hpAgregarProducto(p));
    el.append(boton);
  });
  if (!productos.length && document.getElementById("hpBuscarVenta").value.trim()) el.textContent = "Sin coincidencias";
}

function hpAnadirExacto() {
  const valor = document.getElementById("hpBuscarVenta").value.trim();
  const coincidencias = db.list("productos").filter(p => valor && String(p.codigo || "") === valor);
  if (coincidencias.length === 1) hpAgregarProducto(coincidencias[0]);
}

function hpAgregarProducto(p) {
  if (hpVentaGuardando || !(Number(p.stock) > 0) || !(hpCentavos(p.precio_venta) > 0)) return;
  const anterior = hpCarrito.find(item => item.producto_id === p.id);
  const cantidad = Math.min(Number(p.stock), (anterior?.cantidad || 0) + 1);
  if (anterior) {
    anterior.cantidad = cantidad;
  } else {
    hpCarrito.push({ producto_id: p.id, nombre: p.nombre, cantidad, precio: hpCentavos(p.precio_venta) / 100, stock: p.stock });
  }
  document.getElementById("hpBuscarVenta").value = "";
  hpBuscarProductos();
  hpDibujarCarrito();
}

function hpDibujarCarrito() {
  document.getElementById("hpCarritoVenta").innerHTML = hpCarrito.length ? hpCarrito.map((item, i) => `
    <div class="flex flex-wrap items-center gap-2 rounded-xl border p-2 text-sm">
      <div class="min-w-28 flex-1"><strong>${esc(item.nombre)}</strong><p>${hpUsd(item.precio)} por unidad</p></div>
      <input class="w-24 rounded-lg border px-2 py-1" type="number" min="0.001" max="${Number(item.stock)}" step="0.001" required
        value="${item.cantidad}" aria-label="Cantidad de ${esc(item.nombre)}" oninput="hpCarrito[${i}].cantidad=this.valueAsNumber;hpTotalesVenta()">
      <button type="button" class="rounded-lg bg-rose-50 px-2 py-1 text-rose-800" aria-label="Quitar ${esc(item.nombre)}"
        onclick="hpCarrito.splice(${i},1);hpDibujarCarrito()">Quitar</button>
    </div>`).join("") : '<p class="py-3 text-sm text-slate-500">El carrito está vacío.</p>';
  hpTotalesVenta();
}

function hpAgregarPago() {
  if (hpVentaGuardando || hpCobros.length >= 20) return;
  hpCobros.push({ metodo: "efectivo", moneda: "USD", monto: "", referencia: "" });
  hpDibujarPagos();
}

function hpDibujarPagos() {
  document.getElementById("hpPagosVenta").innerHTML = hpCobros.map((pago, i) => `
    <fieldset class="grid gap-2 rounded-xl border p-2 sm:grid-cols-2">
      <legend class="px-1 text-sm font-semibold">Cobro ${i + 1}</legend>
      <label class="text-sm">Método<select class="${HP_CAMPO_VENTA}" onchange="hpCobros[${i}].metodo=this.value;hpDibujarPagos()">
        ${Object.entries(HP_METODOS).map(([id, etiqueta]) => `<option value="${id}" ${id === pago.metodo ? "selected" : ""}>${etiqueta}</option>`).join("")}
      </select></label>
      <label class="text-sm">Moneda<select class="${HP_CAMPO_VENTA}" onchange="hpCobros[${i}].moneda=this.value;hpTotalesVenta()">
        <option value="USD" ${pago.moneda === "USD" ? "selected" : ""}>USD</option>
        <option value="VES" ${pago.moneda === "VES" ? "selected" : ""}>Bolívares</option>
      </select></label>
      <label class="text-sm">Importe<input class="${HP_CAMPO_VENTA}" type="number" min="0.01" step="0.01" required
        value="${esc(pago.monto)}" oninput="hpCobros[${i}].monto=this.value;hpTotalesVenta()"></label>
      <label class="text-sm">Referencia<input class="${HP_CAMPO_VENTA}" maxlength="120" value="${esc(pago.referencia)}"
        ${HP_REF_PAGO.has(pago.metodo) ? "required" : ""} oninput="hpCobros[${i}].referencia=this.value"></label>
      ${hpCobros.length > 1 ? `<button type="button" class="justify-self-start px-2 py-1 text-sm text-rose-700"
        onclick="hpCobros.splice(${i},1);hpDibujarPagos()">Quitar cobro</button>` : ""}
    </fieldset>`).join("");
  hpTotalesVenta();
}

function hpTotalesVenta() {
  const tasa = hpTasaVenta();
  const total = hpCarrito.reduce((suma, item) => suma + Math.round(
    hpCentavos(item.precio) * Math.round((item.cantidad || 0) * 1000) / 1000), 0);
  const pagado = hpCobros.reduce((suma, pago) => suma + hpCentavos(
    pago.moneda === "VES" ? (tasa > 0 ? Number(pago.monto) / tasa : 0) : Number(pago.monto)), 0);
  const el = document.getElementById("hpTotalesVenta");
  if (el) el.innerHTML = `<div>Total <strong>${hpUsd(total / 100)}</strong></div>
    <div>Cobrado ${hpUsd(pagado / 100)} · ${total >= pagado ? "Pendiente" : "Excedente"} ${hpUsd(Math.abs(total - pagado) / 100)}</div>
    <div class="mt-1 text-slate-600">${tasa > 0 ? `Tasa de cobro: ${tasa} Bs/USD` : "Configura la tasa en Tesorería para cobrar en bolívares."}</div>`;
  return { total, pagado, tasa };
}

async function hpRegistrarVenta(form) {
  if (!puede("facturacion") || hpVentaGuardando) return;
  const estado = document.getElementById("hpErrorVenta");
  const { total, pagado, tasa } = hpTotalesVenta();
  if (!hpCarrito.length || !total) { estado.textContent = "Agrega al menos un producto con precio."; return; }
  if (hpCobros.some(pago => pago.moneda === "VES") && tasa <= 0) { estado.textContent = "Configura la tasa para cobrar en bolívares."; return; }
  if (total !== pagado) { estado.textContent = "El importe cobrado debe coincidir con el total."; return; }
  const solicitud = {
    p_cliente: form.elements.cliente.value.trim(), p_documento: form.elements.documento.value.trim(), p_tasa: tasa,
    p_items: hpCarrito.map(({ producto_id, cantidad, precio }) => ({ producto_id, cantidad, precio })),
    p_pagos: hpCobros.map(pago => ({ ...pago, monto: Number(pago.monto) }))
  };
  const firma = JSON.stringify(solicitud);
  if (hpSolicitudVenta && hpSolicitudVenta.firma !== firma) {
    estado.textContent = "Confirma el intento anterior desde Mis ventas o vuelve a enviar los mismos datos.";
    return;
  }
  const p_id = hpSolicitudVenta?.id || crypto.randomUUID();
  hpSolicitudVenta = { id: p_id, firma };
  hpVentaGuardando = true;
  const boton = form.querySelector('[type="submit"]');
  boton.disabled = true;
  estado.textContent = "Registrando venta…";
  try {
    const venta = await hpRpc("hp_registrar_venta", { ...solicitud, p_id });
    hpSolicitudVenta = null;
    hpCarrito = [];
    hpCobros = [];
    hpMontarVenta(document.getElementById("hpVentaPanel"));
    hpVerVenta(venta);
    db.recargar().catch(() => {});
  } catch (error) {
    const rechazoConfirmado = /^(?:[0-9A-Z]{5}|PGRST1[0-9]{2})$/.test(error.code || "");
    if (rechazoConfirmado) hpSolicitudVenta = null;
    estado.textContent = rechazoConfirmado ? error.message : "No se confirmó la respuesta. Reintenta con el mismo carrito para evitar un cobro duplicado.";
  } finally {
    hpVentaGuardando = false;
    boton.disabled = false;
  }
}

function hpMontarReporte(panel) {
  const hoy = hpFechaVenta();
  panel.innerHTML = `<div class="${HP_TARJETA_VENTA} space-y-4">
    <form class="flex flex-wrap items-end gap-3" onsubmit="event.preventDefault();hpConsultarVentas()">
      <label class="text-sm font-semibold">Desde<input class="${HP_CAMPO_VENTA}" id="hpVentasDesde" type="date" value="${hoy}" required></label>
      <label class="text-sm font-semibold">Hasta<input class="${HP_CAMPO_VENTA}" id="hpVentasHasta" type="date" value="${hoy}" required></label>
      <button class="${HP_BOTON_VENTA}" type="submit">Consultar</button>
      ${puede("facturacion_reportes") ? '<button class="rounded-xl bg-slate-100 px-4 py-2 font-semibold disabled:opacity-50" id="hpExcelVentas" type="button" onclick="hpExportarVentas()" disabled>Descargar Excel</button>' : ""}
    </form>
    <div id="hpContenidoReporte" class="space-y-4" aria-live="polite"></div>
  </div>`;
}

async function hpConsultarVentas() {
  if (!hpVentaVista()) return;
  const version = ++hpReporteVersion;
  const desde = document.getElementById("hpVentasDesde").value;
  const hasta = document.getElementById("hpVentasHasta").value;
  const contenido = document.getElementById("hpContenidoReporte");
  const excel = document.getElementById("hpExcelVentas");
  if (excel) excel.disabled = true;
  hpVentas = [];
  if (!desde || !hasta || hasta < desde || (Date.parse(hasta) - Date.parse(desde)) / 86400000 > 365) {
    contenido.textContent = "Elige un rango de hasta 366 días.";
    return;
  }
  contenido.textContent = "Consultando ventas…";
  try {
    const filas = [];
    const tamano = 500;
    let ultimoFolio;
    while (true) {
      let consulta = sb.from("hp_ventas").select("*").eq("empresa_id", hpEmpresa.id)
        .gte("fecha", desde).lte("fecha", hasta).order("numero", { ascending: false }).limit(tamano);
      if (ultimoFolio !== undefined) consulta = consulta.lt("numero", ultimoFolio);
      const { data, error } = await consulta;
      if (version !== hpReporteVersion) return;
      if (error) throw error;
      filas.push(...data);
      if (data.length < tamano) break;
      ultimoFolio = data.at(-1).numero;
    }
    hpVentas = filas;
    hpDibujarReporte(contenido, 0);
    if (excel) excel.disabled = !filas.length;
  } catch (error) { if (version === hpReporteVersion) contenido.textContent = "No se pudo cargar el reporte. " + error.message; }
}

function hpResumirVentas(filas) {
  const activas = filas.filter(venta => !venta.anulada);
  const pagos = new Map();
  const productos = new Map();
  let total = 0;
  activas.forEach(venta => {
    total += hpCentavos(venta.total_usd);
    venta.pagos.forEach(pago => {
      const clave = pago.metodo + "/" + pago.moneda;
      if (!pagos.has(clave)) pagos.set(clave, { metodo: pago.metodo, moneda: pago.moneda, monto: 0, usd: 0, cantidad: 0 });
      const dato = pagos.get(clave);
      dato.monto += hpCentavos(pago.monto);
      dato.usd += hpCentavos(pago.monto_usd);
      dato.cantidad++;
    });
    venta.items.forEach(item => {
      if (!productos.has(item.producto_id)) productos.set(item.producto_id,
        { nombre: item.nombre, codigo: item.codigo, cantidad: 0, total: 0 });
      const dato = productos.get(item.producto_id);
      dato.cantidad += Math.round(Number(item.cantidad) * 1000);
      dato.total += hpCentavos(item.subtotal);
    });
  });
  return { activas: activas.length, anuladas: filas.length - activas.length, total,
    pagos: [...pagos.values()].sort((a, b) => b.usd - a.usd),
    productos: [...productos.values()].sort((a, b) => b.total - a.total) };
}

function hpDibujarReporte(contenido, pagina) {
  if (!hpVentas.length) { contenido.textContent = "Sin ventas en estas fechas."; return; }
  const resumen = hpResumirVentas(hpVentas);
  const porPagina = 25;
  const filas = hpVentas.slice(pagina * porPagina, (pagina + 1) * porPagina);
  contenido.innerHTML = `<div class="grid grid-cols-2 gap-2 sm:grid-cols-4">
    ${[["Total vendido", hpUsd(resumen.total / 100)], ["Ventas", resumen.activas],
      ["Ventas anuladas", resumen.anuladas], ["Ticket promedio", hpUsd(resumen.activas ? resumen.total / 100 / resumen.activas : 0)]]
      .map(([etiqueta, valor]) => `<div class="rounded-xl bg-teal-50 p-3"><div class="text-sm text-teal-800">${etiqueta}</div><strong>${valor}</strong></div>`).join("")}
    </div>
    <div class="grid gap-4 xl:grid-cols-2">
      <div><h3 class="mb-2 font-bold">Cobros por método y moneda</h3>
      ${resumen.pagos.map(pago => `<div class="flex justify-between gap-2 border-b py-2 text-sm">
        <span>${esc(HP_METODOS[pago.metodo])} · ${pago.moneda}</span>
        <strong>${(pago.monto / 100).toLocaleString("es-VE", { minimumFractionDigits: 2 })} ${pago.moneda}
        ${pago.moneda === "VES" ? ` · ${hpUsd(pago.usd / 100)}` : ""}</strong>
      </div>`).join("") || "Sin cobros de ventas activas."}</div>
      <div><h3 class="mb-2 font-bold">Productos más vendidos por importe</h3>
      ${resumen.productos.slice(0, 10).map(producto => `<div class="flex justify-between gap-2 border-b py-2 text-sm">
        <span>${esc(producto.nombre)} · ${producto.cantidad / 1000}</span><strong>${hpUsd(producto.total / 100)}</strong>
      </div>`).join("") || "Sin productos de ventas activas."}</div>
    </div>
    <h3 class="font-bold">Ventas registradas</h3>
    <div class="overflow-x-auto"><table class="w-full text-left text-sm">
      <thead><tr><th class="p-2">N.º</th><th class="p-2">Fecha</th><th class="p-2">Cliente</th><th class="p-2">Importe</th><th class="p-2">Estado</th><th class="p-2">Detalle</th></tr></thead>
      <tbody>${filas.map(venta => `<tr class="border-t"><td class="p-2 font-semibold">${venta.numero}</td>
        <td class="p-2">${esc(venta.fecha)}</td><td class="p-2">${esc(venta.cliente || "Consumidor final")}</td>
        <td class="p-2 whitespace-nowrap">${hpUsd(venta.total_usd)}</td><td class="p-2">${venta.anulada ? "Anulada" : "Cobrada"}</td>
        <td class="p-2"><button class="font-semibold text-teal-800 underline" type="button"
          onclick="hpVerVenta(hpVentas.find(venta=>venta.id===this.dataset.venta))" data-venta="${esc(venta.id)}">Ver</button></td>
      </tr>`).join("")}</tbody>
    </table></div>
    <div class="flex flex-wrap items-center gap-3 text-sm">
      ${pagina ? `<button type="button" class="font-semibold text-teal-800" onclick="hpDibujarReporte(document.getElementById('hpContenidoReporte'),${pagina - 1})">Anterior</button>` : ""}
      <span>Página ${pagina + 1} de ${Math.ceil(hpVentas.length / porPagina)}</span>
      ${(pagina + 1) * porPagina < hpVentas.length ? `<button type="button" class="font-semibold text-teal-800" onclick="hpDibujarReporte(document.getElementById('hpContenidoReporte'),${pagina + 1})">Siguiente</button>` : ""}
    </div>`;
}

function hpVerVenta(venta) {
  if (!venta || !hpVentaVista()) return;
  openModal(`<div id="hpReciboVenta" class="space-y-3">
    <div><p class="text-sm font-semibold">${esc(hpEmpresa.nombre)}</p>
      <h2 class="text-xl font-bold">Comprobante interno · Venta ${venta.numero}${hpEsDemo ? " · Demo" : ""}</h2>
      <p class="text-sm">${esc(venta.fecha)} · ${esc(venta.usuario_nombre)}</p></div>
    <p class="text-sm">${esc(venta.cliente || "Consumidor final")}${venta.documento ? " · " + esc(venta.documento) : ""}</p>
    <div>${venta.items.map(item => `<div class="flex justify-between gap-2 border-b py-2 text-sm">
      <span>${item.cantidad} × ${esc(item.nombre)}</span><b>${hpUsd(item.subtotal)}</b></div>`).join("")}</div>
    <div class="text-right font-bold">Total ${hpUsd(venta.total_usd)}</div>
    <div class="space-y-1 rounded-lg bg-slate-50 p-2 text-sm">${venta.pagos.map(pago => `
      <div>${esc(HP_METODOS[pago.metodo])} · ${pago.monto} ${pago.moneda}${pago.referencia ? " · Ref. " + esc(pago.referencia) : ""}</div>`).join("")}</div>
    ${venta.anulada ? `<p class="font-semibold text-rose-700">Anulada · ${esc(venta.motivo_anulacion)}</p>` : ""}
    <div class="flex flex-wrap gap-2 print:hidden"><button type="button" class="${HP_BOTON_VENTA}" onclick="hpImprimirVenta()">Imprimir comprobante</button>
      ${esGerencia() && !venta.anulada ? `<button type="button" class="rounded-xl bg-rose-50 px-4 py-2 font-semibold text-rose-800"
        data-venta="${esc(venta.id)}" onclick="hpPedirAnulacion(this.dataset.venta)">Anular venta</button>` : ""}
      <button type="button" class="rounded-xl bg-slate-100 px-4 py-2 font-semibold" onclick="closeModal()">Cerrar</button>
    </div>
  </div>`);
}

function hpImprimirVenta() {
  document.body.classList.add("hp-imprimir-venta");
  try { window.print(); }
  finally { document.body.classList.remove("hp-imprimir-venta"); }
}

function hpPedirAnulacion(id) {
  if (!esGerencia() || !hpVentaVista()) return;
  openModal(`<form class="space-y-3" data-venta="${esc(id)}" onsubmit="event.preventDefault();hpAnularVenta(this)">
    <h2 class="text-xl font-bold">Anular venta</h2>
    <p class="text-sm">Se reintegrarán las cantidades a inventario y la venta quedará identificada como anulada.</p>
    <label class="block text-sm font-semibold">Motivo<input class="${HP_CAMPO_VENTA}" name="motivo" required minlength="3" maxlength="240"></label>
    <button type="submit" class="rounded-xl bg-rose-700 px-4 py-2 font-semibold text-white">Confirmar anulación</button>
    <button type="button" class="rounded-xl bg-slate-100 px-4 py-2" onclick="closeModal()">Cancelar</button>
    <p class="text-sm text-rose-700" role="status"></p>
  </form>`);
}

async function hpAnularVenta(form) {
  if (!esGerencia() || !hpVentaVista()) return;
  const boton = form.querySelector('[type="submit"]');
  boton.disabled = true;
  try {
    const venta = await hpRpc("hp_anular_venta", { p_id: form.dataset.venta, p_motivo: form.elements.motivo.value.trim() });
    hpVerVenta(venta);
    if (hpVistaVentas === "reporte") hpConsultarVentas();
    db.recargar().catch(() => {});
  } catch (error) { form.querySelector('[role="status"]').textContent = error.message; }
  finally { boton.disabled = false; }
}

function hpExportarVentas() {
  if (!puede("facturacion_reportes") || !hpVentas.length) return;
  if (!window.XLSX) { toast("No se pudo cargar el exportador de Excel"); return; }
  const resumen = hpResumirVentas(hpVentas);
  const libro = XLSX.utils.book_new();
  const hoja = (nombre, datos) => XLSX.utils.book_append_sheet(libro, XLSX.utils.json_to_sheet(datos), nombre);
  hoja("Ventas", hpVentas.map(venta => ({ Empresa: hpEmpresa.nombre, Número: Number(venta.numero), Fecha: venta.fecha,
    Cajero: venta.usuario_nombre, Cliente: venta.cliente, Documento: venta.documento,
    "Total USD": Number(venta.total_usd), "Tasa Bs por USD": Number(venta.tasa), Estado: venta.anulada ? "Anulada" : "Cobrada",
    "Motivo de anulación": venta.motivo_anulacion || "" })));
  hoja("Resumen de cobros", resumen.pagos.map(pago => ({ Método: HP_METODOS[pago.metodo], Moneda: pago.moneda,
    "Importe original": pago.monto / 100, "Equivalente USD": pago.usd / 100, "N.º cobros": pago.cantidad })));
  hoja("Detalle de cobros", hpVentas.flatMap(venta => venta.pagos.map(pago => ({ Venta: Number(venta.numero),
    Fecha: venta.fecha, Estado: venta.anulada ? "Anulada" : "Cobrada", Método: HP_METODOS[pago.metodo], Moneda: pago.moneda,
    Importe: Number(pago.monto), "Equivalente USD": Number(pago.monto_usd), Referencia: pago.referencia }))));
  hoja("Productos", resumen.productos.map(producto => ({ Producto: producto.nombre, Código: producto.codigo || "",
    Cantidad: producto.cantidad / 1000, "Ventas USD": producto.total / 100 })));
  XLSX.writeFile(libro, "ventas_" + hpEmpresa.slug + "_" + hpFechaVenta() + ".xlsx");
}
