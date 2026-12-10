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
  rubro: "Rubro", info_factura: "Detalle de factura", notas: "Notas", facturas: "Documentos del pago", valor: "Valor",
  retirada_del_listado: "Retirada del listado"
};
const hpFechaHistorial = new Intl.DateTimeFormat("es-VE", {
  dateStyle: "short", timeStyle: "short", timeZone: "America/Caracas"
});

function hpRegistroDeuda(tabla, id) {
  return (store[tabla] || []).find(fila => String(fila.id) === String(id));
}

function hpFacturasVisibles() {
  return db.list("facturas_rec").filter(factura => !factura.retirada_del_listado);
}

function hpPagosVinculadosFactura(id) {
  const vinculados = [];
  for (const pago of store.pagos_prov || []) {
    if (!Array.isArray(pago.facturas)) continue;
    const lineas = pago.facturas.filter(doc => doc?.fid && String(doc.fid) === String(id));
    if (lineas.length) vinculados.push({ pago, monto: lineas.reduce((total, doc) => total + (Number(doc.monto) || 0), 0) });
  }
  return vinculados.sort((a, b) => String(b.pago.fecha_pago || "").localeCompare(String(a.pago.fecha_pago || "")));
}

function hpAbrirPagosFactura(id) {
  if (!puede("deudas")) return;
  const factura = hpRegistroDeuda("facturas_rec", id);
  if (!factura) return;
  const editar = puedeEditarPagos();
  const moneda = esc(factura.moneda || "Bs");
  const pagos = hpPagosVinculadosFactura(id);
  const filas = pagos.map(({ pago, monto }) => {
    const datos = [pago.fecha_pago, pago.referencia_pago && `Ref. ${pago.referencia_pago}`, pago.banco].filter(Boolean).join(" · ");
    return `<li class="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 px-3 py-2">
      <div class="min-w-0"><p class="font-semibold">${fmt2(monto)} ${moneda} aplicado</p><p class="break-words text-xs text-slate-600">${esc(datos || "Pago registrado")}</p></div>
      ${editar ? `<div class="flex flex-wrap gap-2"><button type="button" data-pago="${esc(pago.id)}" onclick="closeModal2();openPagoProv(this.dataset.pago)"
        class="rounded-lg bg-slate-100 px-3 py-2 text-xs font-semibold">Editar pago</button>
        <button type="button" data-pago="${esc(pago.id)}" data-factura="${esc(factura.id)}" onclick="hpEliminarPagoDeFactura(this.dataset.pago, this.dataset.factura)"
        class="rounded-lg bg-red-100 px-3 py-2 text-xs font-semibold text-red-700">Eliminar pago</button></div>` : ""}</li>`;
  }).join("");
  openModal2(`<h3 id="hpPagosFacturaTitulo" class="text-lg font-bold">Pagos de la factura</h3>
    <p class="mb-2 text-xs text-slate-600">${esc(factura.proveedor || "—")} · N.º ${esc(factura.numero || "—")}</p>
    <p class="mb-3 rounded-xl bg-slate-100 p-2 text-sm">Abonado ${fmt2(factura.abonado || 0)} ${moneda} · <b>Pendiente ${fmt2(frPend(factura))} ${moneda}</b></p>
    ${filas ? `<ul class="space-y-2">${filas}</ul>` : `<p class="text-sm text-slate-600">Esta factura no tiene pagos vinculados.</p>`}
    ${editar && !filas && Number(factura.abonado) > 0 ? `<p class="my-2 text-xs text-slate-600">Si se indicó un pago por error, puedes ajustar el abono acumulado.</p>
      <button type="button" data-id="${esc(factura.id)}" onclick="openEditarFacturaRec(this.dataset.id)" class="rounded-lg bg-slate-100 px-3 py-2 text-sm font-semibold">Corregir abono acumulado</button>` : ""}
    <button type="button" onclick="closeModal2()" class="mt-3 w-full rounded-xl bg-slate-200 py-2.5 font-semibold">Cerrar</button>`);
}

function hpEliminarPagoDeFactura(pagoId, facturaId) {
  if (!puedeEditarPagos()) { toast("No tienes permiso para eliminar pagos"); return; }
  if (!hpPagosVinculadosFactura(facturaId).some(({ pago }) => String(pago.id) === String(pagoId))) {
    toast("El pago ya no está vinculado a esta factura");
    hpAbrirPagosFactura(facturaId);
    return;
  }
  const titulo = document.getElementById("hpPagosFacturaTitulo");
  return delPagoProv(pagoId, () => {
    hpRefrescarVistaDeFactura();
    if (titulo?.isConnected && !document.getElementById("modal2").classList.contains("hidden")) hpAbrirPagosFactura(facturaId);
  });
}

function hpConfirmarEliminarPago(pago) {
  const docs = Array.isArray(pago.facturas) ? pago.facturas : [];
  const vinculados = new Map(docs.filter(doc => doc?.fid).map(doc => [doc.fid, doc.numero || doc.fid]));
  const referencia = pago.referencia_pago ? ` con referencia ${pago.referencia_pago}` : "";
  const efecto = vinculados.size > 1
    ? `Se revertirán los abonos de los ${vinculados.size} documentos vinculados (${[...vinculados.values()].join(", ")}).`
    : vinculados.size === 1 ? "Se revertirá el abono del documento vinculado." : "Se recalculará la deuda del proveedor.";
  return confirm(`¿Eliminar este pago${referencia}?\n\n${efecto}`);
}

function hpAbrirEliminarFactura(id, volverAEditar = false) {
  if (!puedeEditarPagos()) { toast("No tienes permiso para eliminar facturas o notas de entrega"); return; }
  const factura = hpRegistroDeuda("facturas_rec", id);
  if (!factura) return;
  const retirada = factura.retirada_del_listado;
  openModal2(`<form id="hpEliminarFacturaForm" class="space-y-3">
    <div><h3 class="text-lg font-bold">Eliminar documento</h3>
      <p class="text-xs text-slate-600">${esc(factura.proveedor || "—")} · N.º ${esc(factura.numero || "—")}</p></div>
    <p class="rounded-xl bg-slate-100 p-2 text-sm">Saldo pendiente del documento <b>${fmt2(frPend(factura))} ${esc(factura.moneda || "Bs")}</b></p>
    <fieldset class="space-y-2"><legend class="mb-1 text-sm font-semibold">¿Qué quieres hacer con el saldo?</legend>
      ${retirada ? "" : `<label class="flex items-start gap-2 rounded-xl border border-slate-200 p-2 text-sm"><input type="radio" name="saldo" value="conservar" required class="mt-1"><span><b>Conservar en la deuda total</b><br>La factura se moverá a «Facturas retiradas» y su saldo seguirá contando.</span></label>`}
      <label class="flex items-start gap-2 rounded-xl border border-slate-200 p-2 text-sm"><input type="radio" name="saldo" value="descontar" required class="mt-1"><span><b>Quitar de la deuda total</b><br>El saldo pendiente de la factura dejará de contar.</span></label></fieldset>
    <p class="text-xs text-slate-600">Los pagos vinculados se conservan. Puedes corregirlos individualmente desde el historial de deuda.</p>
    <div class="flex flex-wrap gap-2"><button type="submit" class="flex-1 rounded-xl bg-red-700 px-3 py-2.5 font-semibold text-white">Confirmar eliminación</button>
      <button type="button" class="rounded-xl bg-slate-200 px-3 py-2.5 font-semibold">Cancelar</button></div></form>`);
  const form = document.getElementById("hpEliminarFacturaForm");
  form.querySelector('button[type="button"]').addEventListener("click", () => volverAEditar ? openEditarFacturaRec(id) : closeModal2());
  form.addEventListener("submit", async evento => {
    evento.preventDefault();
    if (!puedeEditarPagos()) { toast("No tienes permiso para eliminar facturas o notas de entrega"); return; }
    const boton = evento.submitter || form.querySelector('button[type="submit"]');
    const modo = form.elements.saldo.value;
    if (boton.disabled || !["conservar", "descontar"].includes(modo)) return;
    boton.disabled = true;
    try {
      if (modo === "conservar") await db.update("facturas_rec", factura.id, { retirada_del_listado: true });
      else await db.remove("facturas_rec", factura.id);
      if (form.isConnected) closeModal2();
      hpRefrescarVistaDeFactura();
      toast(modo === "conservar" ? "Factura retirada. El saldo sigue en la deuda total." : "Documento eliminado de la deuda");
    } catch (error) {
      toast(["PGRST204", "42703"].includes(error.code)
        ? "La opción de conservar el saldo está pendiente de activación en Supabase."
        : "Error: " + error.message);
    } finally { boton.disabled = false; }
  });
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
  if (campo === "retirada_del_listado") return valor == null ? "—" : valor ? "Sí" : "No";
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
  const retirada = editado && movimiento.tabla === "facturas_rec" && !antes.retirada_del_listado && despues.retirada_del_listado;
  const accion = retirada ? "Retirada del listado con saldo conservado"
    : movimiento.pago_origen_id ? "Abono actualizado por pago vinculado" : HP_HISTORIAL_ACCIONES[movimiento.accion];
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
    if (campo === "retirada_del_listado" && !antes[campo] && !despues[campo]) return [];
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
