// El corredor de las pruebas: lanza la CLI de verdad (por `spawn`, asíncrono) con un HOME y un XDG_CONFIG_HOME propios,
// para que nada toque la configuración de quien prueba ni la red. Sin dependencias.
//
// Es asíncrono a propósito: el simulador vive en el mismo proceso que la prueba y `spawnSync` lo dejaría sin contestar.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { join } from "node:path";

/**
 * Devuelve { correr, json } para una CLI y una carpeta-casa. `fijos` son variables de entorno que van siempre (la URL
 * del simulador, por ejemplo); cada llamada puede añadir o pisar las suyas con `entorno`.
 */
export function crearCorredor(cli, casa, fijos = {}) {
  const base = {
    PATH: process.env.PATH,
    HOME: casa,
    XDG_CONFIG_HOME: join(casa, "config"),
    TMPDIR: casa,
    ...fijos,
  };

  /** Corre la CLI y devuelve { estado, salida, error, todo }. */
  function correr(args, { entorno = {}, entrada, cwd } = {}) {
    return new Promise((resolver, rechazar) => {
      const hijo = spawn(process.execPath, [cli, ...args], {
        env: { ...base, ...entorno },
        stdio: ["pipe", "pipe", "pipe"],
        ...(cwd ? { cwd } : {}),
      });
      let salida = "";
      let error = "";
      hijo.stdout.on("data", trozo => (salida += trozo));
      hijo.stderr.on("data", trozo => (error += trozo));
      hijo.on("error", rechazar);
      const reloj = setTimeout(() => hijo.kill("SIGKILL"), 60_000);
      hijo.on("close", estado => {
        clearTimeout(reloj);
        resolver({ estado, salida, error, todo: `${salida}${error}` });
      });
      hijo.stdin.end(entrada ?? "");
    });
  }

  /** Corre la CLI y devuelve el JSON que ha sacado (tiene que salir bien). */
  async function json(args, opciones) {
    const r = await correr(args, opciones);
    assert.equal(r.estado, 0, `zenodo ${args.join(" ")} → ${r.estado}: ${r.error}${r.salida}`);
    return JSON.parse(r.salida);
  }

  return { correr, json };
}
