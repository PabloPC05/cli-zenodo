// Lo común de la CLI: leer opciones, resolver el nombre de una acción, ocultar el token en los mensajes de
// error, imprimir JSON y salir con códigos estables. Sin dependencias. Requiere Node.js >= 22.

import { readFileSync } from "node:fs";

/** Un error con su código de salida: 1 error del servicio, 2 uso o configuración, 3 red o protocolo. */
export class Fallo extends Error {
  constructor(mensaje, codigo = 1) {
    super(mensaje);
    this.codigo = codigo;
  }
}

const secretos = new Set();

/**
 * Apunta un valor sensible (el token) para que no salga nunca en stderr: se cambia por «[oculto]». Vale cualquier
 * longitud: un token corto se enmascara de más, que no de menos (aquí un token corto es raro, y prefiero un mensaje
 * feo a uno con el secreto dentro).
 */
export function registrarSecreto(valor) {
  const v = typeof valor === "string" ? valor.trim() : "";
  if (v) secretos.add(v);
}

/** Quita de un texto cualquier secreto apuntado y las cabeceras `Bearer`. */
export function sanear(texto) {
  let s = String(texto ?? "");
  for (const secreto of secretos) s = s.split(secreto).join("[oculto]");
  return s.replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [oculto]");
}

/**
 * Lee las opciones de un comando. `def` dice cuáles hay: { nombre: "bool" | "valor" | "lista" | "entero" }.
 * - `--nombre valor` o `--nombre=valor`; una "lista" se da repitiendo la opción (o con comas);
 * - los guiones de una opción valen como guion bajo (`--file-id` es `file_id`);
 * - `-` suelto es un posicional (leer de stdin); `--` termina las opciones.
 * Devuelve { pos, op }. Una opción desconocida es un error de uso (código 2).
 */
export function analizar(tokens, def, uso = "") {
  const pos = [];
  const op = {};
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t === "--") {
      pos.push(...tokens.slice(i + 1));
      break;
    }
    if (!t.startsWith("--")) {
      pos.push(t);
      continue;
    }
    const igual = t.indexOf("=");
    const nombre = (igual === -1 ? t.slice(2) : t.slice(2, igual)).replace(/-/g, "_");
    const tipo = def[nombre];
    if (!tipo) {
      const validas = Object.keys(def).map(o => `--${o.replace(/_/g, "-")}`);
      throw new Fallo(`opción desconocida --${nombre}.${validas.length ? ` Opciones: ${validas.join(", ")}.` : ""}${uso ? ` ${uso}` : ""}`, 2);
    }
    if (tipo === "bool") {
      op[nombre] = true;
      continue;
    }
    const valor = igual === -1 ? tokens[++i] : t.slice(igual + 1);
    if (valor === undefined) throw new Fallo(`--${nombre} necesita un valor`, 2);
    if (tipo === "entero") {
      const n = Number(valor);
      if (!Number.isInteger(n) || n < 0) throw new Fallo(`--${nombre} tiene que ser un entero`, 2);
      op[nombre] = n;
    } else if (tipo === "lista") {
      op[nombre] = [...(op[nombre] ?? []), ...String(valor).split(",").map(s => s.trim()).filter(Boolean)];
    } else {
      op[nombre] = valor;
    }
  }
  return { pos, op };
}

// Alias en inglés por si alguien los prueba (`zenodo list`): solo valen si la CLI tiene ese comando. Ninguno de
// los de aquí choca con las acciones de Zenodo, así que están por completitud y para el aviso de «¿querías…?».
const SINONIMOS = {
  search: ["buscar"], find: ["buscar"], query: ["buscar"],
  list: ["lista", "listar"], ls: ["lista", "listar"],
  read: ["leer", "ver"], show: ["leer", "ver"], get: ["leer", "ver"], open: ["leer", "ver"],
  create: ["crear"], add: ["crear"], new: ["nueva", "crear"], edit: ["editar"], update: ["editar", "actualizar"],
  upload: ["subir"], publish: ["publicar"], delete: ["borrar"], remove: ["borrar"]
};

/** ¿Es la petición de ayuda? (`--help`, `-h`, `help`, `ayuda`) */
export const esAyuda = orden => ["--help", "-h", "help", "ayuda"].includes(orden);

const distancia = (a, b) => {
  const f = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) f[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      f[i][j] = Math.min(f[i - 1][j] + 1, f[i][j - 1] + 1, f[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
  }
  return f[a.length][b.length];
};

/**
 * El nombre de la acción que pide `dado`: él mismo si está en `tabla`; si no, un alias conocido que exista allí.
 * Si no hay ninguno, un error de uso (código 2) en una línea, con una sugerencia y la lista de acciones. `tambien` son
 * nombres que no salen de `tabla` (los comandos de la propia CLI, como `config`): entran en la sugerencia y en la lista.
 */
export function resolverOrden(cli, dado, tabla, extras = {}, tambien = []) {
  const nombres = Object.keys(tabla);
  const todos = [...nombres, ...tambien];
  if (Object.hasOwn(tabla, dado)) return dado;
  const clave = String(dado ?? "").toLowerCase().replace(/^-+/, "");
  const alias = (extras[clave] ?? SINONIMOS[clave] ?? []).find(c => Object.hasOwn(tabla, c));
  if (alias) return alias;
  const cercano = todos.find(n => clave.length >= 3 && (n.startsWith(clave) || clave.startsWith(n) || distancia(clave, n) <= 2));
  const linea = `${todos.slice(0, 16).join(", ")}${todos.length > 16 ? ", …" : ""}`;
  throw new Fallo(`no existe «${dado}»${cercano ? `; ¿querías \`${cli} ${cercano}\`?` : "."} Comandos: ${linea} (${cli} --help).`, 2);
}

/** Todo lo que llega por stdin, como texto. */
export function leerStdin() {
  try {
    return readFileSync(0, "utf8");
  } catch {
    return "";
  }
}

/** Imprime JSON con sangría (para `jq`). Devuelve 0, el código de salida. */
export function imprimirJson(valor) {
  process.stdout.write(`${JSON.stringify(valor, null, 2)}\n`);
  return 0;
}

/** Corre `principal(argv)` con el formato de error común (`zenodo: …`) y los códigos de salida estables. */
export async function ejecutarCli(nombre, principal) {
  try {
    process.exitCode = await principal(process.argv.slice(2));
  } catch (error) {
    if (error?.code === "EPIPE") return; // `| head` cerró la tubería: no es un error
    process.stderr.write(`${nombre}: ${sanear(error.message ?? error)}\n`);
    process.exitCode = error instanceof Fallo ? error.codigo : 3;
  }
}

// Si stdout se cierra antes de tiempo (`| head`), se acaba sin ruido.
process.stdout.on("error", e => {
  if (e.code === "EPIPE") process.exit(process.exitCode ?? 0);
  throw e;
});
