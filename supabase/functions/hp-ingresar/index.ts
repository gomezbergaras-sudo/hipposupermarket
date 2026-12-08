const encabezados = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, traceparent, tracestate, baggage",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Cache-Control": "no-store",
};
const usuarioInvalido = "Usuario o contraseña incorrectos.";
const accesoNoDisponible = "El acceso no está disponible en este momento. Intenta de nuevo más tarde.";

function responder(estado: number, datos: Record<string, unknown>) {
  return Response.json(datos, { status: estado, headers: encabezados });
}

function claveDeEntorno(json: string, anterior: string): string | undefined {
  const actual = Deno.env.get(json);
  if (actual) {
    const claves: { default?: string } = JSON.parse(actual);
    if (claves.default) return claves.default;
  }
  return Deno.env.get(anterior);
}

async function ingresar(solicitud: Request) {
  if (solicitud.method === "OPTIONS") return new Response(null, { status: 204, headers: encabezados });
  if (solicitud.method !== "POST") return responder(405, { mensaje: "Método no permitido." });
  if (Number(solicitud.headers.get("content-length")) > 4096) return responder(400, { mensaje: usuarioInvalido });

  let entrada: { usuario?: unknown; contrasena?: unknown } | null;
  try {
    const texto = await solicitud.text();
    if (texto.length > 4096) return responder(400, { mensaje: usuarioInvalido });
    entrada = JSON.parse(texto);
  } catch {
    return responder(400, { mensaje: usuarioInvalido });
  }
  const usuario = typeof entrada?.usuario === "string" ? entrada.usuario.trim() : "";
  const contrasena = entrada?.contrasena;
  if (!usuario || usuario.length > 100 || usuario.includes("@") || typeof contrasena !== "string" || !contrasena || contrasena.length > 1024) {
    return responder(400, { mensaje: usuarioInvalido });
  }

  try {
    const url = Deno.env.get("SUPABASE_URL");
    const privada = claveDeEntorno("SUPABASE_SECRET_KEYS", "SUPABASE_SERVICE_ROLE_KEY");
    const publica = claveDeEntorno("SUPABASE_PUBLISHABLE_KEYS", "SUPABASE_ANON_KEY");
    if (!url || !privada || !publica) return responder(503, { mensaje: accesoNoDisponible });

    const cabecerasConsulta: Record<string, string> = { apikey: privada, "Content-Type": "application/json" };
    if (!privada.startsWith("sb_secret_")) cabecerasConsulta.Authorization = `Bearer ${privada}`;
    const consulta = await fetch(`${url}/rest/v1/rpc/hp_resolver_login`, {
      method: "POST",
      headers: cabecerasConsulta,
      body: JSON.stringify({ p_usuario: usuario }),
    });
    if (!consulta.ok) return responder(503, { mensaje: accesoNoDisponible });
    const correo = await consulta.json();

    // Usa el mismo flujo para perfiles inexistentes, inactivos o con intentos agotados.
    const auth = await fetch(`${url}/auth/v1/token?grant_type=password`, {
      method: "POST",
      headers: { apikey: publica, "Content-Type": "application/json" },
      body: JSON.stringify({ email: typeof correo === "string" ? correo : "login-no-asignado@hipposupermarket.invalid", password: contrasena }),
    });
    if (auth.status === 429) return responder(429, { mensaje: "Demasiados intentos. Espera unos minutos antes de volver a intentar." });
    if (auth.status >= 500) return responder(503, { mensaje: accesoNoDisponible });
    if (!auth.ok || typeof correo !== "string") return responder(401, { mensaje: usuarioInvalido });

    const sesion = await auth.json();
    if (typeof sesion?.access_token !== "string" || typeof sesion?.refresh_token !== "string") {
      return responder(503, { mensaje: accesoNoDisponible });
    }
    return responder(200, { access_token: sesion.access_token, refresh_token: sesion.refresh_token });
  } catch {
    return responder(503, { mensaje: accesoNoDisponible });
  }
}

Deno.serve(ingresar);
