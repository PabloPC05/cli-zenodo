// La configuración de cli-zenodo: de dónde sale la base de la API y de dónde el token personal.
//
// - La base: `ZENODO_URL` (para el sandbox o para un simulador en 127.0.0.1) o https://zenodo.org. Solo se aceptan
//   los hosts de Zenodo y el bucle local: el token no viaja a ningún otro sitio.
// - El token: `ZENODO_TOKEN` o, si no está, el archivo `~/.config/cli-zenodo/token` (o bajo `XDG_CONFIG_HOME`), que
//   escribe `zenodo config` con permisos 0600. Si el archivo está más abierto, no se lee. Nunca por argumentos.
//
// En toda la CLI el token va en la cabecera `Authorization: Bearer`, nunca en la URL ni en el cuerpo. Sin dependencias.

import { chmodSync, mkdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { Fallo, registrarSecreto } from "./lib/cli.mjs";

/** Zenodo de verdad, si no se dice otra cosa. */
const BASE_POR_DEFECTO = "https://zenodo.org";
/** Los hosts a los que se le puede dar el token: los de Zenodo y el bucle local, para los simuladores. */
const HOSTS = new Set(["zenodo.org", "sandbox.zenodo.org", "127.0.0.1", "localhost", "[::1]"]);

/**
 * La carpeta de configuración: `$XDG_CONFIG_HOME/cli-zenodo` o `~/.config/cli-zenodo`. La especificación XDG pide que
 * `XDG_CONFIG_HOME` sea una ruta absoluta; si no lo es, se ignora (si no, el token acabaría en una carpeta relativa al
 * directorio desde el que se llamó, y desde otro no se encontraría).
 */
export const dirConfig = () => {
  const xdg = (process.env.XDG_CONFIG_HOME ?? "").trim();
  const raiz = xdg && isAbsolute(xdg) ? xdg : join(homedir(), ".config");
  return join(raiz, "cli-zenodo");
};

/** El archivo donde vive el token guardado con `zenodo config`. */
export const archivoToken = () => join(dirConfig(), "token");

/**
 * La base de la API: `ZENODO_URL` (sandbox, o un simulador), https://zenodo.org si no. Se rechaza cualquier host que
 * no sea de Zenodo o el bucle local, y cualquier cosa que no sea https salvo en el bucle.
 */
export function base() {
  const crudo = (process.env.ZENODO_URL ?? "").trim() || BASE_POR_DEFECTO;
  let url;
  try {
    url = new URL(crudo);
  } catch {
    throw new Fallo(`ZENODO_URL no es una dirección: «${crudo}»`, 2);
  }
  if (!HOSTS.has(url.hostname)) {
    throw new Fallo(`ZENODO_URL solo puede ser zenodo.org o sandbox.zenodo.org (o 127.0.0.1 para las pruebas): no «${url.hostname}»`, 2);
  }
  const local = url.hostname === "127.0.0.1" || url.hostname === "localhost" || url.hostname === "[::1]";
  if (url.protocol !== "https:" && !local) throw new Fallo(`ZENODO_URL tiene que ser https: «${crudo}»`, 2);
  return `${url.protocol}//${url.host}${url.pathname.replace(/\/$/, "")}`;
}

/**
 * El token y de dónde ha salido: { valor, origen }. Mira `ZENODO_TOKEN` y, si no está, el archivo de `zenodo config`
 * (que tiene que ser 0600). Deja el token apuntado para que no salga nunca en un mensaje de error.
 */
export function leerToken() {
  const variable = String(process.env.ZENODO_TOKEN ?? "").trim();
  if (variable) {
    registrarSecreto(variable);
    return { valor: variable, origen: "variable ZENODO_TOKEN" };
  }
  const ruta = archivoToken();
  let info;
  try {
    info = statSync(ruta);
  } catch (e) {
    if (e.code === "ENOENT") {
      throw new Fallo(
        "falta el token de Zenodo: ponlo en ZENODO_TOKEN o guárdalo con `zenodo config` (lo lee de stdin, nunca de un argumento). " +
          "Tiene que ser un token personal con deposit:write y deposit:actions.",
        2,
      );
    }
    throw new Fallo(`no pude mirar ${ruta} (${e.code ?? e.message})`, 2);
  }
  if (!info.isFile()) throw new Fallo(`${ruta} no es un archivo: ahí va el token de Zenodo`, 2);
  if ((info.mode & 0o077) !== 0) {
    const permisos = (info.mode & 0o777).toString(8);
    throw new Fallo(`${ruta} tiene permisos de más (${permisos}): solo su dueño puede leerlo. Arréglalo con \`chmod 600 ${ruta}\` o vuelve a guardarlo con \`zenodo config\`.`, 2);
  }
  const valor = (() => {
    try {
      return readFileSync(ruta, "utf8").trim();
    } catch (e) {
      // Los permisos ya se han mirado: si falla aquí es otra cosa (un dueño que no es este usuario, por ejemplo).
      throw new Fallo(`no pude leer ${ruta} (${e.code ?? e.message}): mira que sea tuyo y que tenga 0600`, 2);
    }
  })();
  if (!valor) throw new Fallo(`${ruta} está vacío: vuelve a guardar el token con \`zenodo config\``, 2);
  registrarSecreto(valor);
  return { valor, origen: `archivo ${ruta}` };
}

/** El token a secas, o un error de uso (código 2) que dice de dónde sale. */
export const token = () => leerToken().valor;

/**
 * Guarda el token que llega por stdin en el archivo (0600). Un token es una línea; se ignoran las líneas en blanco de
 * alrededor. Devuelve lo que se ha hecho, sin el token.
 */
export function guardarToken(texto) {
  const valor = String(texto ?? "").split(/\r?\n/).map(l => l.trim()).find(Boolean) ?? "";
  if (!valor) {
    throw new Fallo("no llegó ningún token por stdin: `zenodo config` lo lee de ahí (por ejemplo, `pbpaste | zenodo config`), nunca de un argumento", 2);
  }
  if (/\s/.test(valor)) throw new Fallo("el token de Zenodo es una sola palabra, sin espacios: lo que llegó por stdin no lo parece", 2);
  const ruta = archivoToken();
  try {
    mkdirSync(dirname(ruta), { recursive: true, mode: 0o700 });
    writeFileSync(ruta, `${valor}\n`, { mode: 0o600 });
    // Si el archivo ya existía con otros permisos, `writeFileSync` no los cambia.
    chmodSync(ruta, 0o600);
  } catch (e) {
    // Un fallo de E/S al guardar es un problema de configuración (código 2), no de red.
    const codigo = e.code ?? e.message;
    const pista =
      codigo === "EISDIR" || codigo === "ENOTDIR" ? "ahí tiene que haber un archivo, no una carpeta" : "¿es de solo lectura la carpeta de configuración?";
    throw new Fallo(`no pude guardar el token en ${ruta} (${codigo}): ${pista}`, 2);
  }
  return { archivo: ruta, permisos: "600" };
}

/** Borra el token guardado. Dice si había alguno; no es un error que no lo hubiera. */
export function borrarToken() {
  try {
    unlinkSync(archivoToken());
    return true;
  } catch (e) {
    if (e.code === "ENOENT") return false;
    throw new Fallo(`no pude borrar ${archivoToken()} (${e.code ?? e.message})`, 2);
  }
}
