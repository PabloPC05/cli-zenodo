// Pruebas de las credenciales de cli-zenodo: el token por variable o por archivo (0600), y el comando `config`.
// Cada prueba corre la CLI de verdad con un HOME y un XDG_CONFIG_HOME propios, y comprueba los permisos de lo escrito.
// El simulador de la API es el mismo de las demás pruebas: nada sale a la red.
//
//   node --test test/credenciales.test.mjs

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { crearCorredor } from "./ayuda.mjs";
import { crearSimulador } from "./simulador.mjs";

const CLI = fileURLToPath(new URL("../src/zenodo.mjs", import.meta.url));
const TOKEN = "tok-de-juguete";
let sim;
let casa;
let correr;
let json;

/** El archivo del token, tal como lo busca la CLI: `$XDG_CONFIG_HOME/cli-zenodo/token`. */
const archivo = () => join(casa, "config", "cli-zenodo", "token");
const permisos = ruta => statSync(ruta).mode & 0o777;

before(async () => {
  sim = await crearSimulador({ token: TOKEN });
  casa = mkdtempSync(join(tmpdir(), "cli-zenodo-credenciales-"));
  // Sin ZENODO_TOKEN a propósito: aquí se prueba el archivo.
  ({ correr, json } = crearCorredor(CLI, casa, { ZENODO_URL: sim.url }));
});

after(async () => {
  await sim?.cerrar();
  if (casa) rmSync(casa, { recursive: true, force: true });
});

test("zenodo config: guarda el token por stdin con permisos 0600 y la CLI lo usa", async () => {
  const antes = sim.peticiones.length;
  const guardado = await json(["config"], { entrada: `${TOKEN}\n` });
  assert.equal(guardado.archivo, archivo());
  assert.equal(guardado.permisos, "600");
  assert.ok(!JSON.stringify(guardado).includes(TOKEN), "el token no puede salir al guardarlo");
  assert.equal(permisos(archivo()), 0o600);
  assert.equal(permisos(dirname(archivo())) & 0o077, 0, "la carpeta del token no se comparte");
  assert.equal(readFileSync(archivo(), "utf8").trim(), TOKEN);

  // Y sin ZENODO_TOKEN la CLI funciona con el del archivo.
  const lista = await json(["list_depositions"]);
  assert.ok(Array.isArray(lista));
  const vista = sim.peticiones.slice(antes);
  assert.equal(vista.at(-1).autorizacion, `Bearer ${TOKEN}`);
});

test("el archivo con permisos de más no se lee (y la variable, que va primero, sí)", async () => {
  chmodSync(archivo(), 0o644);
  const antes = sim.peticiones.length;
  const r = await correr(["list_depositions"]);
  assert.equal(r.estado, 2);
  assert.match(r.error, /permisos de más \(644\)/);
  assert.match(r.error, /chmod 600/);
  assert.equal(sim.peticiones.length, antes, "un token sin leer no puede llegar a la red");

  // La variable de entorno manda: con ella, el archivo ni se mira.
  const conVariable = await json(["list_depositions"], { entorno: { ZENODO_TOKEN: TOKEN } });
  assert.ok(Array.isArray(conVariable));
  chmodSync(archivo(), 0o600);
});

test("zenodo config sin nada por stdin: no toca el archivo", async () => {
  const antes = readFileSync(archivo(), "utf8");
  const r = await correr(["config"]);
  assert.equal(r.estado, 2);
  assert.match(r.error, /no llegó ningún token por stdin/);
  assert.equal(readFileSync(archivo(), "utf8"), antes);
});

test("zenodo config --comprobar: dice de dónde sale el token y si vale", async () => {
  const conArchivo = await json(["config", "--comprobar"]);
  assert.equal(conArchivo.ok, true);
  assert.equal(conArchivo.url, sim.url);
  assert.match(conArchivo.origen, /^archivo /);
  assert.ok(!JSON.stringify(conArchivo).includes(TOKEN), "el token no puede salir al comprobarlo");

  const conVariable = await json(["config", "--comprobar"], { entorno: { ZENODO_TOKEN: TOKEN } });
  assert.equal(conVariable.origen, "variable ZENODO_TOKEN");

  // Un token que no vale: el 401 de Zenodo, código 1 y sin el token en el mensaje.
  const malo = await correr(["config", "--comprobar"], { entorno: { ZENODO_TOKEN: "token-que-no-vale" } });
  assert.equal(malo.estado, 1);
  assert.match(malo.error, /401/);
  assert.ok(!malo.todo.includes("token-que-no-vale"), "el token no puede salir en el error");
});

test("zenodo config --help, y las opciones que no existen", async () => {
  const ayuda = await correr(["config", "--help"]);
  assert.equal(ayuda.estado, 0);
  assert.match(ayuda.salida, /0600/);
  assert.match(ayuda.salida, /zenodo config --borrar/);
  assert.equal((await correr(["config", "--inventada"])).estado, 2);
  assert.equal((await correr(["config", "suelto"])).estado, 2);
  assert.equal((await correr(["config", "--borrar", "--comprobar"])).estado, 2);
});

test("zenodo config --borrar: lo olvida, y sin token la CLI lo dice", async () => {
  const borrado = await json(["config", "--borrar"]);
  assert.equal(borrado.borrado, true);
  assert.equal(borrado.archivo, archivo());
  const otraVez = await json(["config", "--borrar"]);
  assert.equal(otraVez.borrado, false);

  const antes = sim.peticiones.length;
  const sin = await correr(["get_deposition", "--id", "1"]);
  assert.equal(sin.estado, 2);
  assert.match(sin.error, /falta el token de Zenodo/);
  assert.match(sin.error, /zenodo config/);
  assert.equal(sim.peticiones.length, antes);
});

// --- los fallos de E/S son de configuración (código 2), en español y con la ruta -------------------------------

/** Con `root` los permisos 0500 no frenan nada: esas pruebas se saltan. */
const esRoot = process.getuid?.() === 0;

test("una carpeta de configuración de solo lectura: código 2 y en español", { skip: esRoot }, async () => {
  const ro = join(casa, "ro");
  mkdirSync(ro, { recursive: true, mode: 0o700 });
  chmodSync(ro, 0o500);
  try {
    const r = await correr(["config"], { entorno: { XDG_CONFIG_HOME: ro }, entrada: `${TOKEN}\n` });
    assert.equal(r.estado, 2, `tendría que ser 2 (configuración), no ${r.estado}: ${r.error}`);
    assert.match(r.error, /no pude guardar el token en /);
    assert.match(r.error, /solo lectura/);
    assert.ok(!r.error.includes(TOKEN), "el token no puede salir en el error");
  } finally {
    chmodSync(ro, 0o700);
  }
});

test("si la ruta del token es una carpeta: código 2 y no el error crudo de Node", async () => {
  const cfg = join(casa, "como-carpeta");
  mkdirSync(join(cfg, "cli-zenodo", "token"), { recursive: true });
  const r = await correr(["config"], { entorno: { XDG_CONFIG_HOME: cfg }, entrada: `${TOKEN}\n` });
  assert.equal(r.estado, 2);
  assert.match(r.error, /no pude guardar el token en /);
  assert.match(r.error, /EISDIR/);
});

test("un token que pasa el filtro de permisos pero no se puede leer: código 2", { skip: esRoot }, async () => {
  const cfg = join(casa, "sin-lectura");
  mkdirSync(join(cfg, "cli-zenodo"), { recursive: true });
  writeFileSync(join(cfg, "cli-zenodo", "token"), `${TOKEN}\n`, { mode: 0o600 });
  chmodSync(join(cfg, "cli-zenodo", "token"), 0o200);
  const antes = sim.peticiones.length;
  try {
    const r = await correr(["list_depositions"], { entorno: { XDG_CONFIG_HOME: cfg } });
    assert.equal(r.estado, 2, `tendría que ser 2 (configuración), no ${r.estado}: ${r.error}`);
    assert.match(r.error, /no pude leer /);
    assert.equal(sim.peticiones.length, antes, "sin token no se llama a la red");
  } finally {
    chmodSync(join(cfg, "cli-zenodo", "token"), 0o600);
  }
});

test("XDG_CONFIG_HOME relativo se ignora (no escribe el token en el directorio desde el que llamas)", async () => {
  // Se llama desde una carpeta cualquiera: si la ruta relativa valiera, el token acabaría ahí dentro.
  const desde = join(casa, "desde");
  mkdirSync(desde, { recursive: true });
  const guardado = await json(["config"], { entorno: { XDG_CONFIG_HOME: "relativo" }, entrada: `${TOKEN}\n`, cwd: desde });
  assert.equal(guardado.archivo, join(casa, ".config", "cli-zenodo", "token"), "con una ruta relativa se usa ~/.config");
  assert.ok(existsSync(guardado.archivo));
  assert.equal(existsSync(join(desde, "relativo")), false, "no puede escribir una carpeta relativa al directorio actual");
  assert.equal(permisos(guardado.archivo), 0o600);
  rmSync(guardado.archivo, { force: true });
});

test("un XDG_CONFIG_HOME absoluto sí se respeta", async () => {
  const cfg = join(casa, "otra-config");
  const guardado = await json(["config"], { entorno: { XDG_CONFIG_HOME: cfg }, entrada: `${TOKEN}\n` });
  assert.equal(guardado.archivo, join(cfg, "cli-zenodo", "token"));
  assert.equal(permisos(guardado.archivo), 0o600);
  rmSync(guardado.archivo, { force: true });
});
