"use strict";

const HP_HISTORIAL_TIPOS = {
  facturas_rec: "Factura o nota de entrega",
  deudas: "Deuda manual o nota de crédito",
  pagos_prov: "Pago a proveedor",
  config: "Ajuste de Finanzas"
};
const HP_HISTORIAL_ACCIONES = {
  inicial: "Saldo de partida", registro: "Registro", edicion: "Corrección", eliminacion: "Eliminación"
};
const HP_HISTORIAL_CAMPOS = {
  proveedor: "Proveedor", rif: "RIF", numero: "N.º de documento", tipo: "Tipo", fecha: "Fecha del documento",
  fecha_pago: "Fecha del pago", referencia_pago: "Referencia", moneda: "Moneda", monto: "Monto", abonado: "Abonado",
  status: "Estado", banco: "Banco", tasa: "Tasa del pago", nota_credito: "Nota de crédito", total_pagado: "Total pagado", creado: "Cargado el",
  rubro: "Rubro", info_factura: "Detalle de factura", notas: "Notas", facturas: "Documentos del pago", valor: "Valor"
};
const hpFechaHistorial = new Intl.DateTimeFormat("es-VE", {
  dateStyle: "short", timeStyle: "short", timeZone: "America/Caracas"
});

function hpRegistroDeuda(tabla, id) {
  return (store[tabla] || []).find(fila => String(fila.id) === String(id));
}

function hpMostrarFechaHistorial(valor) {
  const fecha = new Date(valor);
  return valor && !Number.isNaN(+fecha) ? hpFechaHistorial.format(fecha) : "—";
}

function hpHistorialFacturaBoton(id) {
  return `<button type="button" data-id="${esc(id)}" onclick="openHistorialDeuda('facturas_rec', this.dataset.id)"
    class="rounded-lg bg-slate-100 px-2 py-1.5 text-[11px] font-semibold text-slate-700">Historial</button>`;
}

function hpEditarMovimiento(tabla, id) {
  if (!puedeEditarPagos() || !hpRegistroDeuda(tabla, id)) return;
  closeModal2();
  if (tabla === "facturas_rec") openEditarFacturaRec(id);
  if (tabla === "deudas") openDeuda(id);
  if (tabla === "pagos_prov") openPagoProv(id);
}

function hpValorHistorial(campo, valor, fila, movimiento) {
  if (valor == null || valor === "") return "—";
  if (campo === "facturas") {
    if (!Array.isArray(valor) || !valor.length) return "—";
    return valor.map(doc => doc && `${doc.numero || doc.fid || "Sin número"} (${fmt2(doc.monto)} ${fila.moneda || "Bs"})`)
      .filter(Boolean).join(" · ");
  }
  if (campo === "valor" && movimiento.registro_id === "deuda_corte") return hpMostrarFechaHistorial(valor);
  if (campo === "creado") return hpMostrarFechaHistorial(valor);
  if (campo === "rubro") return rubroNombre(valor) || String(valor);
  if (["monto", "abonado", "total_pagado", "nota_credito"].includes(campo)) {
    return `${fmt2(valor)} ${fila.moneda || (movimiento.tabla === "deudas" ? "USD" : "Bs")}`;
  }
  return String(valor);
}

function hpTarjetaHistorial(movimiento) {
  const antes = movimiento.anterior || {};
  const despues = movimiento.nuevo || {};
  const fila = movimiento.nuevo || antes;
  const inicial = movimiento.accion === "inicial";
  const editado = movimiento.accion === "edicion";
  const accion = movimiento.pago_origen_id ? "Abono actualizado por pago vinculado" : HP_HISTORIAL_ACCIONES[movimiento.accion];
  const saldo = Number(movimiento.saldo_despues_usd);
  const cambio = Math.round((saldo - Number(movimiento.saldo_antes_usd)) * 100) / 100;
  const aporte = inicial ? `Saldo al activar USD ${fmt2(saldo)}`
    : cambio ? `${cambio > 0 ? "+" : "−"}USD ${fmt2(Math.abs(cambio))}` : "Sin cambio en el saldo USD";
  const documento = [fila.tipo, fila.numero && `N.º ${fila.numero}`, fila.referencia_pago && `Ref. ${fila.referencia_pago}`]
    .filter(Boolean).join(" · ");
  const titulo = movimiento.tabla === "config"
    ? (movimiento.registro_id === "deuda_corte" ? "Corte o reapertura de deuda" : "Tasa de cambio")
    : (fila.proveedor || HP_HISTORIAL_TIPOS[movimiento.tabla]);
  const detalle = Object.entries(HP_HISTORIAL_CAMPOS).flatMap(([campo, etiqueta]) => {
    const anterior = hpValorHistorial(campo, antes[campo], antes, movimiento);
    const siguiente = hpValorHistorial(campo, despues[campo], despues, movimiento);
    if (editado && JSON.stringify(antes[campo] ?? null) === JSON.stringify(despues[campo] ?? null)) return [];
    const valor = editado ? `${esc(anterior)} → ${esc(siguiente)}` : esc(hpValorHistorial(campo, fila[campo], fila, movimiento));
    return valor === "—" ? [] : [`<div class="break-words"><dt class="font-semibold text-slate-700">${etiqueta}</dt><dd>${valor}</dd></div>`];
  }).join("");
  const tabla = movimiento.tabla;
  const id = movimiento.registro_id;
  const editar = tabla !== "config" && puedeEditarPagos() && hpRegistroDeuda(tabla, id);
  return `<article class="rounded-xl border border-slate-200 bg-white p-3">
    <div class="flex flex-wrap items-start justify-between gap-2">
      <div class="min-w-0"><h4 class="break-words text-sm font-bold">${esc(titulo)}</h4>
        <p class="break-words text-xs text-slate-600">${esc(documento || HP_HISTORIAL_TIPOS[tabla])}</p></div>
      <div class="text-xs font-semibold ${!inicial && cambio > 0 ? "text-rose-700" : !inicial && cambio < 0 ? "text-emerald-700" : "text-slate-600"}">${aporte}</div>
    </div>
    <p class="mt-1 text-xs text-slate-500">${accion} · ${hpMostrarFechaHistorial(movimiento.registrado_en)}${
      inicial ? " · Autor original sin registrar" : ` · ${esc(movimiento.usuario_nombre || "Sistema")}`}</p>
    <div class="mt-2 flex flex-wrap items-start gap-3">
      ${detalle ? `<details class="min-w-0 flex-1 text-xs text-slate-600"><summary class="w-fit cursor-pointer font-semibold text-teal-800">${editado ? "Ver antes y después" : "Ver datos"}</summary>
        <dl class="mt-2 grid grid-cols-2 gap-2 rounded-lg bg-slate-50 p-2">${detalle}</dl></details>` : ""}
      ${editar ? `<button type="button" class="rounded-lg bg-teal-50 px-2 py-1 text-xs font-semibold text-teal-800"
        data-tabla="${tabla}" data-id="${esc(id)}" onclick="hpEditarMovimiento(this.dataset.tabla,this.dataset.id)">Editar registro</button>` : ""}
    </div>
  </article>`;
}

function openHistorialDeuda(tabla = "", id = null) {
  if (!puede("deudas")) { toast("Sin acceso a Finanzas"); return; }
  if (!USE_CLOUD) { toast("El historial compartido requiere conexión a Supabase."); return; }
  const factura = id && hpRegistroDeuda(tabla, id);
  const usuario = currentUser.id;
  const alcance = [factura?.proveedor, factura?.numero && `N.º ${factura.numero}`].filter(Boolean).join(" · ");
  openModal2(`<div class="space-y-3">
    <div class="flex flex-wrap items-start justify-between gap-2"><div><h3 class="text-lg font-bold">Historial de deuda</h3>
      ${alcance ? `<p class="text-xs text-slate-600">${esc(alcance)}</p>` : ""}</div>
      <button type="button" onclick="closeModal2()" class="rounded-lg bg-slate-100 px-3 py-1.5 text-sm font-semibold">Cerrar</button></div>
    <p class="text-xs text-slate-600">Los registros existentes aparecen como saldo de partida. Las correcciones guardan quién cambió el registro y los valores anteriores.</p>
    <form id="hpHistorialFiltros" class="flex flex-wrap items-end gap-2">
      ${id ? "" : `<label class="text-xs font-semibold text-slate-600">Movimiento<select name="tabla" class="block w-full rounded-lg border border-slate-200 bg-white px-2 py-2 text-sm">
        <option value="">Todos</option><option value="facturas_rec">Facturas y notas de entrega</option><option value="deudas">Deudas manuales y notas de crédito</option>
        <option value="pagos_prov">Pagos a proveedores</option><option value="config">Cortes y tasas de cambio</option></select></label>`}
      <label class="min-w-[13rem] flex-1 text-xs font-semibold text-slate-600">Proveedor, RIF, documento o referencia
        <input name="buscar" type="search" maxlength="120" class="block w-full rounded-lg border border-slate-200 px-2 py-2 text-sm"></label>
      <button class="rounded-lg bg-teal-700 px-3 py-2 text-sm font-semibold text-white">Buscar</button>
    </form>
    <p id="hpHistorialEstado" class="text-xs text-slate-600" role="status"></p>
    <div id="hpHistorialFilas" class="space-y-2"></div>
    <button type="button" id="hpHistorialMas" hidden class="w-full rounded-lg bg-slate-100 px-3 py-2 text-sm font-semibold">Cargar más movimientos</button></div>`);
  const filtros = document.getElementById("hpHistorialFiltros");
  const aviso = document.getElementById("hpHistorialEstado");
  const filas = document.getElementById("hpHistorialFilas");
  const mas = document.getElementById("hpHistorialMas");
  const categoria = filtros.elements.namedItem("tabla");
  if (categoria) categoria.value = tabla;
  let cursor = null;
  let solicitud = 0;
  let consulta = { p_tabla: tabla || null, p_registro: id, p_buscar: null };

  async function cargar(reiniciar) {
    const numero = ++solicitud;
    const sigueAbierto = () => numero === solicitud && filas.isConnected && currentUser?.id === usuario
      && puede("deudas") && !document.getElementById("modal2").classList.contains("hidden");
    if (reiniciar) {
      filas.replaceChildren();
      cursor = null;
      consulta = { ...consulta, p_tabla: (categoria ? categoria.value : tabla) || null, p_buscar: filtros.elements.buscar.value.trim() || null };
    }
    mas.hidden = true;
    aviso.textContent = "Cargando movimientos…";
    try {
      const resultado = await hpRpc("hp_historial_deuda", { ...consulta, p_antes: cursor });
      if (!sigueAbierto()) return;
      const pagina = resultado.slice(0, 40);
      filas.insertAdjacentHTML("beforeend", pagina.map(hpTarjetaHistorial).join(""));
      cursor = pagina.at(-1)?.id ?? cursor;
      aviso.textContent = cursor == null ? "Sin movimientos para estos filtros." : "";
      mas.hidden = resultado.length < 41;
    } catch (error) {
      if (!sigueAbierto()) return;
      aviso.textContent = ["PGRST202", "42883"].includes(error.code)
        ? "El historial de deuda está pendiente de activación en Supabase."
        : `No se pudo consultar el historial. ${error.message}`;
      mas.hidden = cursor == null;
    }
  }
  filtros.addEventListener("submit", evento => { evento.preventDefault(); cargar(true); });
  categoria?.addEventListener("change", () => cargar(true));
  mas.addEventListener("click", () => cargar(false));
  cargar(true);
}
