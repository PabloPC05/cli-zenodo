#!/usr/bin/env node
// zenodo: tus depósitos de Zenodo como comandos, hablando DIRECTAMENTE con su API REST (`/api/deposit/depositions` y
// `/api/records`), sin nada de por medio.
//
// El token personal (permisos deposit:write y deposit:actions) llega en ZENODO_TOKEN o, si no está, del archivo que
// escribe `zenodo config` (~/.config/cli-zenodo/token, 0600). Va siempre en la cabecera Authorization y no se imprime
// nunca, ni se guarda en otro sitio, ni se repite en un mensaje de error.
//
// Los nombres de las acciones son los de siempre (y con guiones: `list-depositions`), con los mismos argumentos y la
// misma salida (el JSON corto de cada depósito), para que lo que ya esté escrito en guiones y memoria siga valiendo.
// Publicar no tiene vuelta atrás: `publish_deposition` exige la frase «PUBLICAR <id>» y --si.
//
// Uso: zenodo --help. Node 22, sin dependencias.

import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { createInterface } from "node:readline";
import { Fallo, analizar, ejecutarCli, esAyuda, imprimirJson, leerStdin, resolverOrden } from "./lib/cli.mjs";
import { archivoToken, base, borrarToken, guardarToken, leerToken, token } from "./config.mjs";
import { VERSION } from "./version.mjs";

const CLI = "zenodo";
/** Los comandos de la propia CLI que no son acciones de la API: entran en las sugerencias y en la lista de `--help`. */
const PROPIOS = ["config"];
/** El tope de un archivo, el que acepta la API. */
const MAX_ARCHIVO = 50 * 1024 * 1024;
/**
 * Zenodo responde 403 («unusual traffic») al User-Agent por defecto de Node: hay que mandar uno propio, con una
 * dirección de contacto (el proxy que lo pone trata peor a una herramienta que no dice quién es).
 */
const AGENTE = `cli-zenodo/${VERSION} (+https://github.com/PabloPC05/cli-zenodo)`;

const AYUDA = `zenodo: tus depósitos de Zenodo, hablando con su API REST (versión ${VERSION}).

Lectura (no cambian nada):
  zenodo list_depositions [--status draft|published] [--q TEXTO] [--size N]
      tus depósitos, los más recientes primero
  zenodo get_deposition --id N [--full]
      uno: estado, DOI (también el reservado), archivos y enlaces; --full, además sus metadatos
  zenodo search_records --q TEXTO [--size N]
      registros publicados de todo Zenodo (no solo los tuyos)

Escrituras (piden --si; --simular enseña la llamada sin hacerla):
  zenodo create_deposition [--metadata JSON|-|@ARCHIVO]
      un borrador nuevo; si los metadatos llevan prereserve_doi, el DOI queda reservado
  zenodo update_deposition --id N --metadata JSON|-|@ARCHIVO
      sustituye los metadatos enteros: lo que no vaya, se borra (lea antes con get_deposition --full)
  zenodo upload_file --id N (--archivo RUTA | --base64 TEXTO|-) [--filename NOMBRE]
      sube un archivo (hasta 50 MB) a un borrador; el nombre sale de la ruta si no se da
  zenodo delete_file --id N --file_id F
      quita un archivo de un borrador (el id sale en get_deposition)
  zenodo delete_deposition --id N
      borra un borrador que nunca se ha publicado (lo publicado no se puede borrar)
  zenodo edit_deposition --id N
      abre un registro publicado para corregir sus metadatos (los archivos no: para eso, new_version)
  zenodo discard_changes --id N
      descarta los cambios sin publicar de un registro abierto con edit_deposition
  zenodo new_version --id N
      crea el borrador de una versión nueva (mismo DOI de concepto, DOI propio para la versión)
  zenodo publish_deposition --id N --confirmacion "PUBLICAR N" --si
      PUBLICA: el DOI se registra y los archivos quedan públicos para siempre, sin poder borrarse.
      No tiene vuelta atrás: solo cuando quieras de verdad publicar ese registro.

Configuración:
  zenodo config
      guarda el token (lo lee de stdin, nunca de un argumento) en ~/.config/cli-zenodo/token, con permisos 0600;
      en una terminal, se pega y se pulsa Enter
  zenodo config --comprobar
      prueba el token que hay ahora mismo contra la API, sin escribir nada
  zenodo config --borrar
      olvida el token guardado

La salida es JSON (la misma de siempre), para jq; --json no cambia nada. Los nombres valen con guiones
(\`list-depositions\`) y con guiones bajos. --metadata acepta el JSON tal cual, \`-\` (stdin) o \`@archivo.json\`.

Ej.: zenodo list_depositions | jq -r '.[] | "\\(.id) \\(.estado) \\(.titulo)"'

Credencial: ZENODO_TOKEN, o el archivo que escribe \`zenodo config\`. Es un token personal de Zenodo con los permisos
deposit:write y deposit:actions. ZENODO_URL cambia la base: https://sandbox.zenodo.org (que necesita SU propio token,
no el de zenodo.org) o http://127.0.0.1 para las pruebas. Códigos de salida: 0 bien, 1 error de Zenodo, 2 uso, 3 red.
`;

const AYUDA_CONFIG = `zenodo config: el token personal de Zenodo y su archivo (versión ${VERSION}).

  zenodo config
      guarda el token en ~/.config/cli-zenodo/token ($XDG_CONFIG_HOME/cli-zenodo/token si está puesta y es absoluta),
      con permisos 0600. Lo lee de stdin: nunca de un argumento, para que no quede en el historial del shell. En una
      terminal, pega el token y pulsa Enter; si prefieres no pegarlo, \`pbpaste | zenodo config\` (o \`xclip -o\`).
  zenodo config --comprobar
      lee el token de ahora (ZENODO_TOKEN o el archivo) y pide una página de tus depósitos para ver si vale.
  zenodo config --borrar
      borra el archivo del token.

El token no se imprime nunca: ni al guardarlo, ni al comprobarlo, ni en un error. Si el archivo tiene permisos más
abiertos que 0600, la CLI se niega a leerlo. ZENODO_URL elige la base (zenodo.org por defecto, sandbox.zenodo.org o
127.0.0.1 para las pruebas).
`;

// --- la API de Zenodo ---------------------------------------------------------------------------------------------------

/** La dirección completa de una ruta de la API: las que empiezan por `/` se cuelgan de `/api` (las demás ya la traen). */
const urlDe = ruta => (ruta.startsWith("http") ? ruta : `${base()}/api${ruta}`);

/**
 * Una llamada a la API. `ruta` empieza por `/` (se le pone `/api` delante) o es una dirección completa de Zenodo (el
 * `links.bucket` de un depósito, que ya la trae). Devuelve lo que responde, ya leído de JSON. Sin redirecciones: el
 * token solo va a donde va la petición.
 */
async function api(metodo, ruta, { json, cuerpo, tipo, tiempo = 120_000 } = {}) {
  const raiz = base();
  const url = urlDe(ruta);
  if (!url.startsWith(`${raiz}/`)) throw new Fallo(`dirección fuera de Zenodo: ${url}`, 2);
  // El token, antes del try: si falta, es un error de uso (código 2), no de red.
  const autorizacion = `Bearer ${token()}`;
  // El plazo se cuenta con un temporizador propio: `AbortSignal.timeout` deja el suyo vivo y la CLI no acabaría.
  const control = new AbortController();
  const reloj = setTimeout(() => control.abort(new Error(`Zenodo no contestó en ${tiempo / 1000} s`)), tiempo);
  let respuesta;
  try {
    respuesta = await fetch(url, {
      method: metodo,
      headers: {
        Authorization: autorizacion,
        Accept: "application/json",
        "User-Agent": AGENTE,
        ...(json !== undefined ? { "Content-Type": "application/json" } : {}),
        ...(tipo ? { "Content-Type": tipo } : {}),
      },
      body: json !== undefined ? JSON.stringify(json) : cuerpo,
      signal: control.signal,
      redirect: "error",
    });
  } catch (e) {
    const causa = control.signal.aborted ? String(control.signal.reason?.message ?? "plazo agotado") : e?.cause?.message ?? e?.message ?? e;
    throw new Fallo(`no pude hablar con Zenodo: ${String(causa).slice(0, 300)}`, 3);
  } finally {
    clearTimeout(reloj);
  }
  const texto = await respuesta.text();
  let datos;
  try {
    datos = texto ? JSON.parse(texto) : null;
  } catch {
    datos = texto;
  }
  if (!respuesta.ok) {
    const detalle = typeof datos === "object" && datos ? JSON.stringify(datos) : String(datos ?? "");
    throw new Fallo(`Zenodo respondió ${respuesta.status} a ${metodo} ${ruta}: ${detalle.slice(0, 2000)}`, 1);
  }
  return datos;
}

const deposito = id => api("GET", `/deposit/depositions/${id}`);

/** Lo que importa de un depósito, sin el ruido de la respuesta completa (el mismo resumen de siempre). */
function resumen(d) {
  return {
    id: d.id,
    estado: d.state,
    publicado: d.submitted,
    titulo: d.metadata?.title ?? d.title,
    doi: d.doi || d.metadata?.prereserve_doi?.doi || null,
    doi_reservado: Boolean(!d.doi && d.metadata?.prereserve_doi?.doi),
    doi_concepto: d.conceptdoi ?? null,
    version: d.metadata?.version ?? null,
    creado: d.created,
    modificado: d.modified,
    archivos: (d.files ?? []).map(f => ({ id: f.id, nombre: f.filename, bytes: f.filesize, md5: f.checksum })),
    enlaces: { web: d.links?.html, borrador: d.links?.latest_draft_html ?? null, registro: d.links?.record_html ?? null },
  };
}

/** El JSON de los metadatos: tal cual, de stdin con `-`, o de un archivo con `@ruta`. */
function metadatos(valor) {
  if (valor === undefined) {
    throw new Fallo(
      "falta --metadata: los metadatos de Zenodo en JSON (upload_type, title, description, creators, keywords, license, access_right, version, publication_date, prereserve_doi…). Con `-` se lee de stdin y con `@ruta` de un archivo.",
      2,
    );
  }
  let texto = valor;
  if (valor === "-") texto = leerStdin();
  else if (valor.startsWith("@")) {
    const ruta = valor.slice(1);
    try {
      texto = readFileSync(ruta, "utf8");
    } catch (e) {
      throw new Fallo(`no pude leer ${ruta} (${e.code ?? e.message})`, 2);
    }
  }
  let datos;
  try {
    datos = JSON.parse(texto);
  } catch (e) {
    throw new Fallo(`--metadata no es JSON: ${e.message}`, 2);
  }
  if (!datos || typeof datos !== "object" || Array.isArray(datos)) throw new Fallo("--metadata tiene que ser un objeto JSON", 2);
  return datos;
}

/** Un entero de una opción, dentro de un rango. */
function enRango(valor, opcion, min, max) {
  if (valor === undefined) return undefined;
  if (valor < min || valor > max) throw new Fallo(`--${opcion} va de ${min} a ${max}; no ${valor}`, 2);
  return valor;
}

/** El nombre del archivo: sin barras (la subida cuelga de una carpeta del bucket). */
function nombreArchivo(nombre) {
  const limpio = String(nombre ?? "").trim();
  if (!limpio) throw new Fallo("falta el nombre del archivo (--filename, o --archivo con su ruta)", 2);
  if (/[/\\]/.test(limpio)) throw new Fallo("el nombre del archivo no puede llevar barras (es el nombre, no la ruta)", 2);
  return limpio;
}

/** Los bytes del archivo: de `--archivo RUTA` o de `--base64 TEXTO|-`. */
function contenidoArchivo(op) {
  let bytes;
  if (op.archivo !== undefined) {
    try {
      bytes = readFileSync(op.archivo);
    } catch (e) {
      throw new Fallo(`no pude leer ${op.archivo} (${e.code ?? e.message})`, 2);
    }
  } else if (op.base64 !== undefined) {
    const texto = op.base64 === "-" ? leerStdin() : op.base64;
    bytes = Buffer.from(texto.replace(/\s+/g, ""), "base64");
  } else {
    throw new Fallo("falta el archivo: --archivo RUTA (o --base64 TEXTO, o - para leerlo de stdin)", 2);
  }
  if (!bytes.length) throw new Fallo("el archivo está vacío", 2);
  if (bytes.length > MAX_ARCHIVO) throw new Fallo(`el archivo ocupa ${bytes.length} bytes; el máximo es ${MAX_ARCHIVO}`, 2);
  return bytes;
}

// --- --simular: la llamada sin hacerla ----------------------------------------------------------------------------------

/** Los cuerpos grandes (los bytes de un archivo) se abrevian en la simulación. */
const condensa = (v, largo = 300) => (typeof v === "string" && v.length > largo ? `${v.slice(0, 60)}… (${v.length} caracteres)` : v);

/** `true` si la acción ha simulado y ya ha impreso la llamada (lo pone `simular`). */
let simulado = false;

function simular(metodo, url, { json, cuerpo, nota } = {}) {
  const salida = { simulado: true, metodo, url };
  if (json !== undefined) salida.cuerpo = json;
  if (cuerpo !== undefined) salida.cuerpo = condensa(cuerpo);
  if (nota) salida.nota = nota;
  imprimirJson(salida);
  simulado = true;
}

// --- las acciones --------------------------------------------------------------------------------------------------------

const ESTADOS = { draft: "draft", published: "published", borrador: "draft", publicados: "published", publicado: "published" };

const TABLA = {
  list_depositions: {
    lectura: true,
    opciones: { status: "valor", q: "valor", size: "entero", json: "bool" },
    corre: async op => {
      const qs = new URLSearchParams({ size: String(enRango(op.size, "size", 1, 100) ?? 20), sort: "mostrecent" });
      if (op.status !== undefined) {
        const estado = ESTADOS[op.status.trim().toLowerCase()];
        if (!estado) throw new Fallo(`--status solo vale draft o published; no «${op.status}»`, 2);
        qs.set("status", estado);
      }
      if (op.q !== undefined) qs.set("q", op.q);
      return (await api("GET", `/deposit/depositions?${qs}`)).map(resumen);
    },
  },
  get_deposition: {
    lectura: true,
    opciones: { id: "entero", full: "bool", json: "bool" },
    corre: async op => {
      obligatorio(op, "id");
      const d = await deposito(op.id);
      return op.full ? { ...resumen(d), metadata: d.metadata } : resumen(d);
    },
  },
  search_records: {
    lectura: true,
    opciones: { q: "valor", size: "entero", json: "bool" },
    corre: async op => {
      if (op.q === undefined) throw new Fallo("falta --q: el texto que buscar en todo Zenodo", 2);
      const qs = new URLSearchParams({ q: op.q, size: String(enRango(op.size, "size", 1, 50) ?? 10) });
      const r = await api("GET", `/records?${qs}`);
      return (r.hits?.hits ?? []).map(h => ({
        id: h.id,
        doi: h.doi,
        titulo: h.metadata?.title,
        autores: h.metadata?.creators?.map(c => c.name),
        fecha: h.metadata?.publication_date,
        tipo: h.metadata?.resource_type?.title,
        web: h.links?.self_html ?? h.links?.html,
      }));
    },
  },
  create_deposition: {
    opciones: { metadata: "valor", json: "bool" },
    corre: async op => {
      const json = op.metadata === undefined ? {} : { metadata: metadatos(op.metadata) };
      const ruta = urlDe("/deposit/depositions");
      if (op.simular) return simular("POST", ruta, { json });
      return resumen(await api("POST", ruta, { json }));
    },
  },
  update_deposition: {
    opciones: { id: "entero", metadata: "valor", json: "bool" },
    corre: async op => {
      obligatorio(op, "id");
      const json = { metadata: metadatos(op.metadata) };
      const ruta = urlDe(`/deposit/depositions/${op.id}`);
      if (op.simular) return simular("PUT", ruta, { json });
      return resumen(await api("PUT", ruta, { json }));
    },
  },
  upload_file: {
    opciones: { id: "entero", filename: "valor", archivo: "valor", base64: "valor", json: "bool" },
    corre: async op => {
      obligatorio(op, "id");
      const nombre = nombreArchivo(op.filename ?? (op.archivo !== undefined ? basename(op.archivo) : undefined));
      const bytes = contenidoArchivo(op);
      if (op.simular) {
        return simular("PUT", `(el bucket del depósito ${op.id})/${encodeURIComponent(nombre)}`, {
          cuerpo: `<${bytes.length} bytes del archivo>`,
          nota: `el bucket se lee antes con GET /deposit/depositions/${op.id}`,
        });
      }
      const bucket = (await deposito(op.id)).links?.bucket;
      if (!bucket) {
        throw new Fallo(`el depósito ${op.id} no admite archivos ahora (¿está publicado? usa edit_deposition o new_version)`, 1);
      }
      const f = await api("PUT", `${bucket}/${encodeURIComponent(nombre)}`, { cuerpo: bytes, tipo: "application/octet-stream" });
      return { nombre: f.key, bytes: f.size, checksum: f.checksum };
    },
  },
  delete_file: {
    opciones: { id: "entero", file_id: "valor", json: "bool" },
    corre: async op => {
      obligatorio(op, "id");
      obligatorio(op, "file_id");
      const ruta = urlDe(`/deposit/depositions/${op.id}/files/${encodeURIComponent(op.file_id)}`);
      if (op.simular) return simular("DELETE", ruta, {});
      await api("DELETE", ruta);
      return { ok: true };
    },
  },
  delete_deposition: {
    opciones: { id: "entero", json: "bool" },
    corre: async op => {
      obligatorio(op, "id");
      const ruta = urlDe(`/deposit/depositions/${op.id}`);
      if (op.simular) return simular("DELETE", ruta, {});
      await api("DELETE", ruta);
      return { ok: true };
    },
  },
  edit_deposition: {
    opciones: { id: "entero", json: "bool" },
    corre: async op => {
      obligatorio(op, "id");
      const ruta = urlDe(`/deposit/depositions/${op.id}/actions/edit`);
      if (op.simular) return simular("POST", ruta, {});
      return resumen(await api("POST", ruta));
    },
  },
  discard_changes: {
    opciones: { id: "entero", json: "bool" },
    corre: async op => {
      obligatorio(op, "id");
      const ruta = urlDe(`/deposit/depositions/${op.id}/actions/discard`);
      if (op.simular) return simular("POST", ruta, {});
      return resumen(await api("POST", ruta));
    },
  },
  new_version: {
    opciones: { id: "entero", json: "bool" },
    corre: async op => {
      obligatorio(op, "id");
      const ruta = urlDe(`/deposit/depositions/${op.id}/actions/newversion`);
      if (op.simular) return simular("POST", ruta, {});
      const r = await api("POST", ruta);
      const nuevo = r.links?.latest_draft?.match(/\/(\d+)$/)?.[1];
      return nuevo ? resumen(await deposito(Number(nuevo))) : resumen(r);
    },
  },
  publish_deposition: {
    opciones: { id: "entero", confirmacion: "valor", json: "bool" },
    corre: async op => {
      obligatorio(op, "id");
      // La frase es la de siempre: publicar no tiene vuelta atrás.
      if (String(op.confirmacion ?? "").trim() !== `PUBLICAR ${op.id}`) {
        throw new Fallo(`no publicado: --confirmacion tiene que ser exactamente «PUBLICAR ${op.id}»`, 2);
      }
      const ruta = urlDe(`/deposit/depositions/${op.id}/actions/publish`);
      if (op.simular) return simular("POST", ruta, {});
      return resumen(await api("POST", ruta));
    },
  },
};

function obligatorio(op, nombre) {
  if (op[nombre] === undefined) throw new Fallo(`falta --${nombre.replace(/_/g, "-")}: mira ${CLI} --help`, 2);
}

/** La ayuda de una acción: su línea, las opciones que toma y si cambia algo fuera. */
function ayudaDe(orden, definicion) {
  const opciones = Object.keys(definicion.opciones)
    .filter(o => o !== "json")
    .map(o => `--${o.replace(/_/g, "-")} ${definicion.opciones[o] === "bool" ? "" : "<valor>"}`.trim());
  const lineas = [
    `${CLI} ${orden}${opciones.length ? ` ${opciones.join(" ")}` : ""}`,
    definicion.lectura ? "Solo lee: no cambia nada." : "Cambia algo fuera de tu ordenador: se repite con --si.",
    "La salida es JSON, para jq (--json no cambia nada).",
  ];
  console.log(lineas.join("\n"));
}

// --- zenodo config -------------------------------------------------------------------------------------------------------

/**
 * Una línea de la terminal, hasta el Enter. `readFileSync(0)` sobre una terminal no vale: el descriptor de un tty no es
 * un archivo y la lectura puede fallar (o quedarse sin devolver lo pegado hasta que se cierre la entrada).
 */
async function leerUnaLinea() {
  const rl = createInterface({ input: process.stdin, terminal: false });
  try {
    for await (const linea of rl) return linea;
    return "";
  } finally {
    rl.close();
  }
}

/** Lo que llega por stdin: una línea si es una terminal (acaba con Enter) y todo el texto si es una tubería. */
async function leerTokenPorStdin() {
  if (!process.stdin.isTTY) return leerStdin();
  process.stderr.write(`${CLI}: pega el token de Zenodo y pulsa Enter (Ctrl-C para dejarlo).\n`);
  return leerUnaLinea();
}

/** `zenodo config`: guardar el token (por stdin), comprobar el que hay o borrarlo. */
async function ordenConfig(argv) {
  if (argv.some(t => t === "--help" || t === "-h")) {
    process.stdout.write(AYUDA_CONFIG);
    return 0;
  }
  const { pos, op } = analizar(argv, { borrar: "bool", comprobar: "bool", json: "bool" }, `Mira ${CLI} config --help.`);
  if (pos.length) throw new Fallo(`sobra «${pos[0]}»: ${CLI} config toma opciones, no argumentos sueltos (${CLI} config --help)`, 2);
  if (op.borrar && op.comprobar) throw new Fallo("--borrar y --comprobar no van juntos: elige uno", 2);
  if (op.borrar) {
    imprimirJson({ archivo: archivoToken(), borrado: borrarToken() });
    return 0;
  }
  if (op.comprobar) {
    const { origen } = leerToken();
    const depositos = await api("GET", "/deposit/depositions?size=1");
    imprimirJson({ ok: true, url: base(), origen, depositos: Array.isArray(depositos) ? depositos.length : 0 });
    return 0;
  }
  imprimirJson({ ...guardarToken(await leerTokenPorStdin()), nota: "el token no se imprime: para probarlo, `zenodo config --comprobar`" });
  return 0;
}

// --- la CLI --------------------------------------------------------------------------------------------------------------

/** El nombre de la acción como está en la tabla: `list-depositions` vale por `list_depositions`. */
const normalizar = dado => String(dado ?? "").trim().replace(/-/g, "_");

async function principal(argv) {
  if (argv.length === 0) {
    process.stderr.write(AYUDA);
    return 2;
  }
  // `help <comando>` (y `--help <comando>`) dan la ayuda de ese comando, también la de `config`.
  if (esAyuda(argv[0])) {
    const cual = normalizar(argv[1] ?? "");
    if (!cual) {
      process.stdout.write(AYUDA);
      return 0;
    }
    if (cual === "config") {
      process.stdout.write(AYUDA_CONFIG);
      return 0;
    }
    const deTabla = resolverOrden(CLI, cual, TABLA, {}, PROPIOS);
    ayudaDe(deTabla, TABLA[deTabla]);
    return 0;
  }
  if (argv[0] === "--version") {
    console.log(VERSION);
    return 0;
  }
  // `config` es de la CLI, no de la API: no sale de la tabla de acciones (por eso va en PROPIOS para las sugerencias).
  if (argv[0] === "config") return ordenConfig(argv.slice(1));
  const orden = resolverOrden(CLI, normalizar(argv[0]), TABLA, {}, PROPIOS);
  const definicion = TABLA[orden];
  const resto = argv.slice(1);
  if (resto.some(t => t === "--help" || t === "-h")) {
    ayudaDe(orden, definicion);
    return 0;
  }
  if (resto.includes("--version")) {
    console.log(VERSION);
    return 0;
  }
  // `--si` y `--simular` los acepta cualquier acción: en las lecturas no hacen nada, y en las escrituras `--simular`
  // basta (enseña la llamada sin hacerla, sin pedir `--si`).
  const { pos, op } = analizar(resto, { ...definicion.opciones, si: "bool", simular: "bool" }, `Mira ${CLI} ${orden} --help.`);
  if (pos.length) throw new Fallo(`sobra «${pos[0]}»: ${CLI} ${orden} toma opciones, no argumentos sueltos (${CLI} ${orden} --help)`, 2);
  if (!definicion.lectura && !op.si && !op.simular) {
    throw new Fallo(`${CLI} ${orden} cambia cosas fuera de tu ordenador: repítelo con --si (o mira --simular).`, 2);
  }
  const resultado = await definicion.corre(op);
  // Lo que simula ya lo ha impreso; lo demás es JSON, como siempre (y --json da lo mismo).
  if (!simulado) imprimirJson(resultado);
  return 0;
}

ejecutarCli(CLI, principal);
