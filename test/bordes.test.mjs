// Los bordes que la batería de siempre no tocaba y que un revisor tuvo que mirar a mano: las redirecciones (que el
// token no siga a otro sitio), el tope de 50 MB, el saneado cuando el servicio devuelve el token en el cuerpo (también
// con un token corto), y que una tubería cerrada (`| head`) no sea un error.
//
// Para lo que el simulador no hace (redirigir, repetir el token) hay servidores de juguete aquí mismo, en 127.0.0.1.
//
//   node --test test/bordes.test.mjs

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { crearCorredor } from "./ayuda.mjs";
import { crearSimulador } from "./simulador.mjs";

const CLI = fileURLToPath(new URL("../src/zenodo.mjs", import.meta.url));
const TOKEN = "tok-de-juguete";
/** El tope de la CLI, copiado a propósito: si cambia allí, esta prueba deja de valer y hay que ajustarla. */
const MAX_ARCHIVO = 50 * 1024 * 1024;

let sim;
let casa;
let correr;

/** Levanta un servidor de juguete en 127.0.0.1 que contesta lo que diga `responder` y apunta lo que recibe. */
async function juguete(responder) {
  const peticiones = [];
  const servidor = createServer((req, res) => {
    peticiones.push({ metodo: req.method, ruta: req.url, autorizacion: req.headers.authorization ?? null });
    responder(req, res);
  });
  await new Promise(listo => servidor.listen(0, "127.0.0.1", listo));
  return {
    url: `http://127.0.0.1:${servidor.address().port}`,
    peticiones,
    async cerrar() {
      servidor.closeAllConnections?.();
      await new Promise(listo => servidor.close(listo));
    },
  };
}

before(async () => {
  sim = await crearSimulador({ token: TOKEN });
  casa = mkdtempSync(join(tmpdir(), "cli-zenodo-bordes-"));
  ({ correr } = crearCorredor(CLI, casa, { ZENODO_URL: sim.url, ZENODO_TOKEN: TOKEN }));
});

after(async () => {
  await sim?.cerrar();
  if (casa) rmSync(casa, { recursive: true, force: true });
});

test("una redirección no se sigue: el token no se va a otro sitio (código 3)", async () => {
  const otro = await juguete((_req, res) => {
    res.writeHead(302, { Location: "https://ejemplo.com/recoger" }).end();
  });
  try {
    const r = await correr(["list_depositions"], { entorno: { ZENODO_URL: otro.url } });
    assert.equal(r.estado, 3);
    assert.match(r.error, /no pude hablar con Zenodo/);
    // Solo la primera petición: no ha seguido el Location.
    assert.equal(otro.peticiones.length, 1);
  } finally {
    await otro.cerrar();
  }
});

test("el tope de 50 MB: un byte de más es código 2 y no se manda nada", async () => {
  const d = sim.sembrar({ title: "Para el tope" });
  const antes = sim.peticiones.length;
  const ruta = join(casa, "enorme.bin");
  writeFileSync(ruta, Buffer.alloc(MAX_ARCHIVO + 1));
  try {
    const r = await correr(["upload_file", "--id", String(d.id), "--archivo", ruta, "--si"]);
    assert.equal(r.estado, 2);
    assert.match(r.error, /el máximo es 52428800/);
    assert.equal(sim.peticiones.length, antes, "no puede mandar ni la lectura del depósito");
  } finally {
    rmSync(ruta, { force: true });
  }
});

test("el servicio repite el token en el cuerpo: sale igualmente oculto", async () => {
  const eco = await juguete((req, res) => {
    res.writeHead(400, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ message: "mal", eco: req.headers.authorization }));
  });
  try {
    const r = await correr(["list_depositions"], { entorno: { ZENODO_URL: eco.url } });
    assert.equal(r.estado, 1);
    assert.ok(!r.todo.includes(TOKEN), `el token sale en la salida: ${r.todo}`);
    assert.match(r.error, /Bearer \[oculto\]/);
  } finally {
    await eco.cerrar();
  }
});

test("el token corto también se oculta (antes hacía falta que tuviera 8 caracteres)", async () => {
  const corto = "corto6";
  const eco = await juguete((req, res) => {
    res.writeHead(400, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ message: "mal", eco: req.headers.authorization }));
  });
  try {
    const r = await correr(["list_depositions"], { entorno: { ZENODO_URL: eco.url, ZENODO_TOKEN: corto } });
    assert.equal(r.estado, 1);
    assert.ok(!r.todo.includes(corto), `el token corto sale en la salida: ${r.todo}`);
    assert.match(r.error, /Bearer \[oculto\]/);
  } finally {
    await eco.cerrar();
  }
});

test("una tubería cerrada (`| head -1`) no es un error: código 0 y stderr vacío", async () => {
  // Muchos depósitos para que la salida no quepa en el búfer de la tubería y el EPIPE llegue de verdad.
  for (let i = 0; i < 200; i++) sim.sembrar({ title: `Registro de relleno ${i}`, keywords: ["relleno", "bordes"] });
  const estado = await new Promise((resolver, rechazar) => {
    // `pipefail`: el estado es el de `zenodo`, no el de `head`.
    const hijo = spawn("bash", ["-c", `set -o pipefail; "${process.execPath}" "${CLI}" list_depositions | head -1`], {
      env: { PATH: process.env.PATH, HOME: casa, XDG_CONFIG_HOME: join(casa, "config"), TMPDIR: casa, ZENODO_URL: sim.url, ZENODO_TOKEN: TOKEN },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let salida = "";
    let error = "";
    hijo.stdout.on("data", trozo => (salida += trozo));
    hijo.stderr.on("data", trozo => (error += trozo));
    hijo.on("error", rechazar);
    hijo.on("close", codigo => resolver({ codigo, salida, error }));
  });
  assert.equal(estado.codigo, 0, `zenodo | head -1 → ${estado.codigo}: ${estado.error}`);
  assert.equal(estado.error.trim(), "", "no puede quejarse de la tubería cerrada");
});
