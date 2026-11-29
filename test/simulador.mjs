// Simulador de la API REST de Zenodo (solo lo que usa la CLI `zenodo`), para las pruebas: un servidor HTTP de juguete en
// 127.0.0.1, con datos en memoria. Nada sale a la red ni se toca Zenodo de verdad.
//
//   GET    /api/deposit/depositions[?size&sort&status&q]    la lista, los más recientes primero
//   POST   /api/deposit/depositions                         un borrador nuevo
//   GET    /api/deposit/depositions/:id                     uno
//   PUT    /api/deposit/depositions/:id                     metadatos (enteros)
//   DELETE /api/deposit/depositions/:id                     un borrador (un publicado, 403, como Zenodo)
//   POST   /api/deposit/depositions/:id/actions/{edit,discard,newversion,publish}
//   DELETE /api/deposit/depositions/:id/files/:file_id      un archivo
//   PUT    /api/files/:bucket/:nombre                       la subida al bucket del borrador
//   GET    /api/records[?q&size]                            los registros publicados de todo Zenodo
//
// Como el Zenodo de verdad, exige el `Authorization: Bearer <token>` y **rechaza el User-Agent por defecto de Node**
// (403 «unusual traffic»): sin eso, una CLI que se olvide de mandar el suyo pasa sus pruebas y contra Zenodo no funciona.
//
// Apunta cada petición (método, ruta, cabeceras y tamaño del cuerpo, nunca el token) en `peticiones`, y deja los depósitos
// en `depositos` para que la prueba mire lo que quedó.
import { createHash } from "node:crypto";
import { createServer } from "node:http";

const md5 = bytes => `md5:${createHash("md5").update(bytes).digest("hex")}`;

/** Un depósito como lo devuelve la API: los bytes de un archivo se quedan en memoria, no viajan. */
const visto = d => ({ ...d, files: d.files.map(({ bytes, ...archivo }) => archivo) });

/** Un depósito de juguete, con la forma de la respuesta de la API. */
function nuevoDeposito(id, { metadata = {}, base = "", bucket = null } = {}) {
  return {
    id,
    state: "unsubmitted",
    submitted: false,
    title: metadata.title ?? "",
    metadata,
    doi: null,
    conceptdoi: null,
    conceptrecid: null,
    created: "2026-01-01T00:00:00+00:00",
    modified: "2026-01-01T00:00:00+00:00",
    files: [],
    links: {
      html: `${base}/deposit/${id}`,
      self: `${base}/api/deposit/depositions/${id}`,
      bucket: bucket ? `${base}/api/files/${bucket}` : null,
      latest_draft: `${base}/api/deposit/depositions/${id}`,
      latest_draft_html: `${base}/deposit/${id}`,
    },
  };
}

/**
 * Arranca el simulador en un puerto libre de 127.0.0.1. Devuelve { url, peticiones, depositos, cerrar }.
 * `token`: el único token válido (si no se da, cualquiera vale, para las pruebas de la propia autenticación).
 */
export async function crearSimulador({ token = "tok-de-juguete" } = {}) {
  const depositos = new Map();
  const peticiones = [];
  let siguiente = 1;

  const servidor = createServer(async (req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    const trozos = [];
    for await (const t of req) trozos.push(t);
    const cuerpo = Buffer.concat(trozos);
    peticiones.push({
      metodo: req.method,
      ruta: url.pathname,
      consulta: Object.fromEntries(url.searchParams),
      autorizacion: req.headers.authorization ?? null,
      tipo: req.headers["content-type"] ?? null,
      agente: req.headers["user-agent"] ?? null,
      bytes: cuerpo.length,
    });

    const responder = (codigo, datos) => {
      res.writeHead(codigo, { "Content-Type": "application/json" }).end(datos === undefined ? "" : JSON.stringify(datos));
    };
    const error = (codigo, mensaje) => responder(codigo, { status: codigo, message: mensaje });

    // El User-Agent de Node se lleva un 403 en Zenodo: se imita para no dar por buena una CLI que no lo manda.
    const agente = String(req.headers["user-agent"] ?? "");
    if (!agente || /^node\b|^undici\b/i.test(agente)) return error(403, "unusual traffic from your computer network");
    if (!String(req.headers.authorization ?? "").startsWith("Bearer ")) return error(401, "Missing access token");
    if (token && req.headers.authorization !== `Bearer ${token}`) return error(401, "Invalid access token");

    const ruta = url.pathname;
    const base = `http://${req.headers.host}`;

    // --- registros publicados de todo Zenodo ---
    if (req.method === "GET" && ruta === "/api/records") {
      const q = (url.searchParams.get("q") ?? "").toLowerCase();
      const size = Number(url.searchParams.get("size") ?? 10);
      const todos = [...depositos.values()].filter(d => d.state === "done" && d.doi);
      const filtrados = todos.filter(d => JSON.stringify(d.metadata).toLowerCase().includes(q));
      return responder(200, {
        hits: {
          hits: filtrados.slice(0, size).map(d => ({
            id: d.id,
            doi: d.doi,
            metadata: d.metadata,
            links: { self_html: `${base}/records/${d.id}` },
          })),
        },
      });
    }

    // --- la lista ---
    if (req.method === "GET" && ruta === "/api/deposit/depositions") {
      const estado = url.searchParams.get("status");
      const q = (url.searchParams.get("q") ?? "").toLowerCase();
      const size = Number(url.searchParams.get("size") ?? 20);
      let todos = [...depositos.values()].sort((a, b) => b.id - a.id);
      if (estado === "draft") todos = todos.filter(d => !d.submitted);
      if (estado === "published") todos = todos.filter(d => d.submitted);
      if (q) todos = todos.filter(d => JSON.stringify(d.metadata).toLowerCase().includes(q));
      return responder(200, todos.slice(0, size).map(visto));
    }

    // --- uno nuevo ---
    if (req.method === "POST" && ruta === "/api/deposit/depositions") {
      let pedido = {};
      try {
        pedido = cuerpo.length ? JSON.parse(cuerpo.toString("utf8")) : {};
      } catch {
        return error(400, "invalid JSON");
      }
      const id = siguiente++;
      const metadata = { ...(pedido.metadata ?? {}) };
      if (metadata.prereserve_doi) {
        metadata.prereserve_doi = { doi: `10.5072/zenodo.${id}`, recid: id };
      }
      const d = nuevoDeposito(id, { metadata, base, bucket: `b${id}` });
      depositos.set(id, d);
      return responder(201, visto(d));
    }

    // --- una subida al bucket ---
    const subida = ruta.match(/^\/api\/files\/([^/]+)\/(.+)$/);
    if (req.method === "PUT" && subida) {
      const deposito = [...depositos.values()].find(d => d.links.bucket?.endsWith(`/api/files/${subida[1]}`));
      if (!deposito) return error(404, "bucket not found");
      const nombre = decodeURIComponent(subida[2]);
      const id = `f${deposito.files.length + 1}`;
      const archivo = { id, key: nombre, filename: nombre, filesize: cuerpo.length, checksum: md5(cuerpo), bytes: cuerpo };
      deposito.files = [...deposito.files.filter(f => f.filename !== nombre), archivo];
      return responder(201, { key: archivo.key, size: archivo.filesize, checksum: archivo.checksum });
    }

    const suyo = ruta.match(/^\/api\/deposit\/depositions\/(\d+)(\/.*)?$/);
    if (!suyo) return error(404, `no such route ${ruta}`);
    const d = depositos.get(Number(suyo[1]));
    if (!d) return error(404, "Deposition not found");
    const resto = suyo[2] ?? "";

    if (resto === "" || resto === "/") {
      if (req.method === "GET") return responder(200, visto(d));
      if (req.method === "DELETE") {
        if (d.submitted) return error(403, "You cannot delete a published deposition");
        depositos.delete(d.id);
        return responder(204);
      }
      if (req.method === "PUT") {
        let pedido = {};
        try {
          pedido = cuerpo.length ? JSON.parse(cuerpo.toString("utf8")) : {};
        } catch {
          return error(400, "invalid JSON");
        }
        if (!pedido.metadata || typeof pedido.metadata !== "object") return error(400, "metadata required");
        // Como Zenodo: los metadatos se sustituyen enteros.
        d.metadata = pedido.metadata;
        d.title = d.metadata.title ?? "";
        d.modified = "2026-01-02T00:00:00+00:00";
        return responder(200, visto(d));
      }
      return error(405, "method not allowed");
    }

    const archivo = resto.match(/^\/files\/([^/]+)$/);
    if (req.method === "DELETE" && archivo) {
      const id = decodeURIComponent(archivo[1]);
      const antes = d.files.length;
      d.files = d.files.filter(f => f.id !== id && f.filename !== id);
      if (d.files.length === antes) return error(404, "file not found");
      return responder(204);
    }

    const accion = resto.match(/^\/actions\/(edit|discard|newversion|publish)$/);
    if (req.method === "POST" && accion) {
      switch (accion[1]) {
        case "edit":
          if (!d.submitted && d.state !== "done") return error(400, "deposition is not published");
          d.state = "inprogress";
          d.submitted = false;
          return responder(201, visto(d));
        case "discard":
          if (d.state !== "inprogress") return error(400, "no changes to discard");
          d.state = "done";
          d.submitted = true;
          return responder(201, visto(d));
        case "newversion": {
          if (!d.doi) return error(400, "only published records have new versions");
          const id = siguiente++;
          const nueva = nuevoDeposito(id, { metadata: { ...d.metadata }, base, bucket: `b${id}` });
          nueva.state = "unsubmitted";
          nueva.links.latest_draft = `${base}/api/deposit/depositions/${id}`;
          depositos.set(id, nueva);
          return responder(201, visto({ ...d, links: { ...d.links, latest_draft: nueva.links.latest_draft } }));
        }
        case "publish": {
          if (d.submitted) return error(400, "already published");
          if (!d.metadata.title) return error(400, "a title is required");
          d.state = "done";
          d.submitted = true;
          d.doi = d.metadata.prereserve_doi?.doi ?? `10.5072/zenodo.${d.id}`;
          d.conceptdoi = `10.5072/zenodo.${d.id}`;
          d.links.bucket = null;
          d.links.record_html = `${base}/records/${d.id}`;
          return responder(202, visto(d));
        }
      }
    }
    return error(404, `no such route ${ruta}`);
  });

  await new Promise(resolver => servidor.listen(0, "127.0.0.1", resolver));
  const puerto = servidor.address().port;
  const url = `http://127.0.0.1:${puerto}`;
  // Los enlaces (`links`) los pone el servidor con el host de la petición: el `base` de los depósitos lo completa la prueba.
  for (const d of depositos.values()) {
    d.links.html = `${url}/deposit/${d.id}`;
    d.links.self = `${url}/api/deposit/depositions/${d.id}`;
  }
  return {
    url,
    peticiones,
    depositos,
    /** Crea un depósito ya en el servidor (para arrancar las pruebas con datos). */
    sembrar(metadata, { publicado = false, archivos = [] } = {}) {
      const id = siguiente++;
      const d = nuevoDeposito(id, { metadata, base: url, bucket: `b${id}` });
      for (const a of archivos) d.files.push({ id: `s${d.files.length + 1}`, key: a.nombre, filename: a.nombre, filesize: a.bytes.length, checksum: md5(a.bytes), bytes: a.bytes });
      if (publicado) {
        d.state = "done";
        d.submitted = true;
        d.doi = `10.5072/zenodo.${id}`;
        d.conceptdoi = `10.5072/zenodo.${id}`;
        d.links.bucket = null;
        d.links.record_html = `${url}/records/${id}`;
      }
      depositos.set(id, d);
      return d;
    },
    async cerrar() {
      servidor.closeAllConnections?.();
      await new Promise(resolver => servidor.close(resolver));
    },
  };
}
