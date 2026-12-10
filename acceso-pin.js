"use strict";

const HP_SESION_PIN = "hippo_sesion_pin";
let hpTokenPin = localStorage.getItem(HP_SESION_PIN);

function hpGuardarSesionPin(token) {
  hpTokenPin = token;
  if (token) localStorage.setItem(HP_SESION_PIN, token);
  else localStorage.removeItem(HP_SESION_PIN);
}

async function hpRpc(nombre, datos = {}) {
  if (!USE_CLOUD || !sb) throw new Error("Esta consulta necesita conexión a Supabase.");
  const { data, error } = await sb.rpc(nombre, { p_token: hpTokenPin, ...datos });
  if (error) {
    if (error.code === "28000") hpGuardarSesionPin(null);
    throw error;
  }
  return data;
}

async function hpIniciarSesionPin(usuario, pin) {
  const { data, error } = await sb.rpc("hp_pin_ingresar", { p_usuario: usuario, p_pin: pin });
  if (error) throw error;
  if (!data?.token || !data.perfil?.id) return null;
  hpGuardarSesionPin(data.token);
  return data.perfil;
}

async function hpRestaurarSesionPin() {
  if (!hpTokenPin) return null;
  try {
    const perfil = await hpRpc("hp_pin_sesion");
    if (!perfil?.id) hpGuardarSesionPin(null);
    return perfil?.id ? perfil : null;
  } catch (error) {
    console.warn("No se pudo restaurar la sesión:", error.message);
    return null;
  }
}

async function hpCerrarSesionPin() {
  try { if (USE_CLOUD && hpTokenPin) await hpRpc("hp_pin_salir"); }
  finally { hpGuardarSesionPin(null); }
}

function hpEsRegistroNominaGerencia(tabla, id, fila) {
  if (tabla === "personas_gerencia") return true;
  if (tabla === "config") return String(id).startsWith("nomina_gerencia_tasa_");
  return tabla === "nomina" && nominaEsGerencia(fila || store.nomina?.find(registro => registro.id === id));
}

let hpRevisionNominaGerencia = 0;

function hpLimpiarNominaGerenciaPin() {
  hpRevisionNominaGerencia++;
  if (!USE_CLOUD) return;
  store.personas_gerencia = [];
  for (const tabla of ["nomina", "config"]) {
    store[tabla] = (store[tabla] || []).filter(fila => !hpEsRegistroNominaGerencia(tabla, fila.id, fila));
  }
  if (currentView === "nomger") {
    for (const id of ["listaNomina", "nomGerencia", "contadorNom"]) document.getElementById(id)?.replaceChildren();
    closeModal();
    closeModal2();
  }
}

async function hpCargarNominaGerenciaPin() {
  if (!esGerencia()) return;
  const token = hpTokenPin;
  const revision = hpRevisionNominaGerencia;
  const datos = await hpRpc("hp_pin_leer_nomina_gerencia");
  if (!esGerencia() || hpTokenPin !== token || hpRevisionNominaGerencia !== revision) return;
  store.personas_gerencia = datos.personas_gerencia;
  for (const tabla of ["nomina", "config"]) {
    const personal = (store[tabla] || []).filter(fila => !hpEsRegistroNominaGerencia(tabla, fila.id, fila));
    store[tabla] = [...personal, ...datos[tabla]];
  }
  _dataVer++;
}

function hpEscrituraPrivada(tabla, id, fila) {
  return tabla === "usuarios" || FIN_ARCH_T.has(tabla)
    || (tabla === "config" && ["tipo_cambio", "deuda_corte"].includes(id))
    || hpEsRegistroNominaGerencia(tabla, id, fila);
}

async function hpEscribirRegistro(tabla, accion, id, datos, esperado = null) {
  try {
    if (hpEsRegistroNominaGerencia(tabla, id, accion === "insertar" || accion === "restaurar" ? datos : null)) {
      try {
        const fila = await hpRpc("hp_pin_escribir_nomina_gerencia", { p_tabla: tabla, p_accion: accion, p_id: String(id), p_datos: datos });
        if (!fila && accion === "editar") throw new Error("El registro ya no está disponible.");
        return fila;
      } finally { hpRevisionNominaGerencia++; }
    }
    return await hpRpc("hp_pin_escribir", { p_tabla: tabla, p_accion: accion, p_id: String(id), p_datos: datos, p_esperado: esperado });
  } catch (error) {
    if (error.code === "23505") throw new Error(mensajeDuplicado(tabla));
    if (error.code === "28000") {
      currentUser = null;
      hpLimpiarNominaGerenciaPin();
      localStorage.removeItem("supergestion_user");
      closeModal();
      closeModal2();
      mostrarLogin();
    }
    throw error;
  }
}

async function hpRecargarFacturasDelPago(...pagos) {
  const ids = [...new Set(pagos.flatMap(pago => Array.isArray(pago?.facturas) ? pago.facturas.map(doc => doc?.fid).filter(Boolean) : []))];
  if (!ids.length) return;
  try {
    for (let i = 0; i < ids.length; i += 100) {
      const { data, error } = await sb.from("facturas_rec").select("*").in("id", ids.slice(i, i + 100));
      if (error) throw error;
      for (const fila of data) {
        const posicion = store.facturas_rec.findIndex(item => item.id === fila.id);
        if (posicion < 0) store.facturas_rec.push(fila);
        else store.facturas_rec[posicion] = fila;
      }
    }
    _dataVer++;
  } catch (error) {
    lastSyncISO = null;
    db.recargar().then(() => render()).catch(() => toast("Pago guardado. Sincroniza la aplicación para actualizar el saldo."));
  }
}

function hpAplicarPagoLocal(anterior, nuevo) {
  const importes = new Map();
  for (const [pago, signo] of [[anterior, -1], [nuevo, 1]]) {
    for (const doc of Array.isArray(pago?.facturas) ? pago.facturas : []) {
      if (!doc?.fid) continue;
      const importe = Number(doc.monto);
      if (signo > 0 && !(importe > 0)) throw new Error("Revisa el monto del documento vinculado");
      importes.set(doc.fid, (importes.get(doc.fid) || 0) + signo * (importe || 0));
    }
  }
  const cambios = [];
  for (const [id, diferencia] of importes) {
    if (!diferencia) continue;
    const factura = store.facturas_rec.find(fila => fila.id === id);
    if (!factura && diferencia < 0) continue;
    if (!factura) throw new Error("La factura vinculada ya no está disponible");
    const abonado = Math.max(0, (Number(factura.abonado) || 0) + diferencia);
    const monto = Number(factura.monto) || 0;
    if (diferencia > 0 && (abonado > monto + 0.00000001 || esUSDmon(factura.moneda) !== esUSDmon(nuevo.moneda))) {
      throw new Error("Revisa la moneda y el saldo pendiente de la factura vinculada");
    }
    cambios.push([factura, diferencia > 0 ? Math.min(monto, abonado) : abonado]);
  }
  for (const [factura, abonado] of cambios) factura.abonado = abonado;
}

async function hpConfigGuardar(id, valor) {
  if ((store.config || []).some(fila => fila.id === id)) await db.update("config", id, { valor });
  else await db.insert("config", { id, valor });
  cargarConfigCompartida();
}
