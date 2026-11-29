// Pruebas de la CLI `zenodo` contra el simulador de la API de Zenodo (test/simulador.mjs): el camino real completo, con
// el binario de verdad por `spawn` y un servidor de juguete en 127.0.0.1. Sin red y sin tocar Zenodo.
//
//   node --test test/zenodo.test.mjs

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { crearCorredor } from "./ayuda.mjs";
import { crearSimulador } from "./simulador.mjs";

const CLI = fileURLToPath(new URL("../src/zenodo.mjs", import.meta.url));
const TOKEN = "tok-de-juguete";
let sim;
let casa;
let correr;
let json;

before(async () => {
  sim = await crearSimulador({ token: TOKEN });
  casa = mkdtempSync(join(tmpdir(), "cli-zenodo-prueba-"));
  ({ correr, json } = crearCorredor(CLI, casa, { ZENODO_URL: sim.url, ZENODO_TOKEN: TOKEN }));
});

after(async () => {
  await sim?.cerrar();
  if (casa) rmSync(casa, { recursive: true, force: true });
});

/** Cuántas peticiones ha recibido el simulador (para comprobar que --simular y los errores de uso no llaman). */
const peticiones = () => sim.peticiones.length;

test("--version y --help", async () => {
  assert.match((await correr(["--version"])).salida, /^1\.\d+\.\d+/);
  const ayuda = (await correr(["--help"])).salida;
  for (const accion of ["list_depositions", "get_deposition", "upload_file", "publish_deposition", "search_records", "config"]) {
    assert.ok(ayuda.includes(accion), `la ayuda no nombra ${accion}`);
  }
  assert.match(ayuda, /PUBLICAR N/);
  // La ayuda de una acción, sin la orden (nada de red).
  const deUna = await correr(["get_deposition", "--help"]);
  assert.equal(deUna.estado, 0);
  assert.match(deUna.salida, /zenodo get_deposition/);
  // Sin argumentos: la ayuda por stderr y código 2.
  const vacia = await correr([]);
  assert.equal(vacia.estado, 2);
});

test("falta el token: dice de dónde sale y no llama", async () => {
  const antes = peticiones();
  const r = await correr(["list_depositions"], { entorno: { ZENODO_TOKEN: "" } });
  assert.equal(r.estado, 2);
  assert.match(r.error, /falta el token de Zenodo/);
  assert.match(r.error, /zenodo config/);
  assert.equal(peticiones(), antes);
});

test("ZENODO_URL no puede ser de otro sitio (el token no sale de Zenodo)", async () => {
  const r = await correr(["list_depositions"], { entorno: { ZENODO_URL: "https://ejemplo.com" } });
  assert.equal(r.estado, 2);
  assert.match(r.error, /solo puede ser zenodo\.org/);
});

test("list_depositions: la lista con el resumen de siempre, y el token en Authorization", async () => {
  const d = sim.sembrar({ title: "Datos de ejemplo", upload_type: "dataset", version: "1.0" });
  sim.sembrar({ title: "Otro registro", keywords: ["ejemplo"] });
  const antes = peticiones();
  const lista = await json(["list_depositions"]);
  assert.ok(Array.isArray(lista));
  assert.ok(lista.length >= 2);
  const suyo = lista.find(x => x.id === d.id);
  assert.deepEqual(Object.keys(suyo), [
    "id", "estado", "publicado", "titulo", "doi", "doi_reservado", "doi_concepto", "version", "creado", "modificado", "archivos", "enlaces",
  ]);
  assert.equal(suyo.titulo, "Datos de ejemplo");
  assert.equal(suyo.version, "1.0");
  assert.equal(suyo.estado, "unsubmitted");
  assert.equal(suyo.doi, null);

  const vista = sim.peticiones.slice(antes);
  assert.equal(vista.length, 1);
  assert.equal(vista[0].metodo, "GET");
  assert.equal(vista[0].autorizacion, `Bearer ${TOKEN}`);
  assert.equal(vista[0].consulta.sort, "mostrecent");
  assert.equal(vista[0].consulta.size, "20");
  assert.match(vista[0].agente, /^cli-zenodo\//);
  assert.ok(!vista[0].ruta.includes(TOKEN));
});

test("list_depositions: --status, --q y --size (y --json no cambia nada)", async () => {
  sim.sembrar({ title: "Publicado de juguete", keywords: ["solo-publicado"] }, { publicado: true });
  const antes = peticiones();
  const lista = await json(["list_depositions", "--status", "publicado", "--q", "solo-publicado", "--size", "5", "--json"]);
  assert.equal(lista.length, 1);
  assert.equal(lista[0].publicado, true);
  const [vista] = sim.peticiones.slice(antes);
  assert.equal(vista.consulta.status, "published");
  assert.equal(vista.consulta.q, "solo-publicado");
  assert.equal(vista.consulta.size, "5");
  // Un estado que no existe: error de uso, sin llamar.
  const antes2 = peticiones();
  const malo = await correr(["list_depositions", "--status", "inventado"]);
  assert.equal(malo.estado, 2);
  assert.match(malo.error, /solo vale draft o published/);
  assert.equal(peticiones(), antes2);
  // --size fuera de rango.
  assert.equal((await correr(["list_depositions", "--size", "500"])).estado, 2);
});

test("get_deposition: el resumen, y con --full sus metadatos", async () => {
  const d = sim.sembrar({ title: "Con metadata", description: "<p>hola</p>", creators: [{ name: "Autora, Ana" }] });
  const corto = await json(["get_deposition", "--id", String(d.id)]);
  assert.equal(corto.metadata, undefined);
  assert.equal(corto.titulo, "Con metadata");
  const entero = await json(["get_deposition", "--id", String(d.id), "--full"]);
  assert.equal(entero.metadata.description, "<p>hola</p>");
  assert.equal(entero.metadata.creators[0].name, "Autora, Ana");
  // Sin --id: error de uso.
  const sin = await correr(["get_deposition"]);
  assert.equal(sin.estado, 2);
  assert.match(sin.error, /falta --id/);
});

test("create_deposition: borrador con DOI reservado, de un archivo, y con --simular", async () => {
  const antes = peticiones();
  const nuevo = await json(["create_deposition", "--metadata", JSON.stringify({ title: "Nuevo", prereserve_doi: true }), "--si"]);
  assert.equal(nuevo.titulo, "Nuevo");
  assert.equal(nuevo.estado, "unsubmitted");
  assert.equal(nuevo.doi_reservado, true);
  assert.match(nuevo.doi, /^10\.5072\/zenodo\./);
  const [vista] = sim.peticiones.slice(antes);
  assert.equal(vista.metodo, "POST");
  assert.equal(vista.tipo, "application/json");

  // Los metadatos, de un archivo (`@ruta`).
  const ficha = join(casa, "ficha.json");
  writeFileSync(ficha, JSON.stringify({ title: "Desde una ficha", upload_type: "software" }));
  const deArchivo = await json(["create_deposition", "--metadata", `@${ficha}`, "--si"]);
  assert.equal(deArchivo.titulo, "Desde una ficha");
  // Y sin metadatos: un borrador vacío (como siempre).
  const vacio = await json(["create_deposition", "--si"]);
  assert.equal(vacio.titulo, "");
  // --simular: no llama a Zenodo.
  const antesSim = peticiones();
  const simulado = await json(["create_deposition", "--metadata", '{"title":"Sin mandar"}', "--si", "--simular"]);
  assert.equal(simulado.simulado, true);
  assert.equal(simulado.metodo, "POST");
  assert.match(simulado.url, /\/api\/deposit\/depositions$/);
  assert.equal(peticiones(), antesSim);
});

test("create_deposition sin --si no llama; --metadata que no es JSON, tampoco", async () => {
  const antes = peticiones();
  const sin = await correr(["create_deposition", "--metadata", '{"title":"x"}']);
  assert.equal(sin.estado, 2);
  assert.match(sin.error, /repítelo con --si/);
  const roto = await correr(["create_deposition", "--metadata", "{no es json}", "--si"]);
  assert.equal(roto.estado, 2);
  assert.match(roto.error, /no es JSON/);
  assert.equal(peticiones(), antes);
});

test("--simular solo, sin --si: enseña la llamada y no llama", async () => {
  const d = sim.sembrar({ title: "Para simular" });
  const antes = peticiones();
  const casos = [
    ["create_deposition", "--metadata", '{"title":"sin mandar"}'],
    ["upload_file", "--id", String(d.id), "--base64", "aG9sYQ==", "--filename", "x.txt"],
    ["publish_deposition", "--id", String(d.id), "--confirmacion", `PUBLICAR ${d.id}`],
    ["delete_deposition", "--id", String(d.id)],
    ["update_deposition", "--id", String(d.id), "--metadata", '{"title":"sin mandar"}'],
  ];
  for (const args of casos) {
    const r = await correr([...args, "--simular"]);
    assert.equal(r.estado, 0, `zenodo ${args.join(" ")} --simular → ${r.estado}: ${r.error}`);
    const salida = JSON.parse(r.salida);
    assert.equal(salida.simulado, true, `zenodo ${args.join(" ")} --simular no simuló`);
    assert.ok(salida.url, "la simulación tiene que decir la llamada");
  }
  assert.equal(peticiones(), antes, "simular no puede llamar a Zenodo");
  assert.equal(sim.depositos.get(d.id).submitted, false, "simular no puede publicar");
  assert.equal(sim.depositos.get(d.id).files.length, 0, "simular no puede subir nada");
});

test("las lecturas aceptan --si y --simular y los ignoran", async () => {
  const d = sim.sembrar({ title: "Con --si" });
  const con = await json(["get_deposition", "--id", String(d.id), "--si"]);
  assert.equal(con.titulo, "Con --si");
  const simulada = await json(["list_depositions", "--simular", "--json"]);
  assert.ok(Array.isArray(simulada) && simulada.length >= 1);
});

test("update_deposition: los metadatos enteros, también por stdin", async () => {
  const d = sim.sembrar({ title: "Antes", keywords: ["uno"] });
  const nuevo = await json(["update_deposition", "--id", String(d.id), "--metadata", "-", "--si"], {
    entrada: JSON.stringify({ title: "Después", keywords: ["dos"] }),
  });
  assert.equal(nuevo.titulo, "Después");
  assert.deepEqual(sim.depositos.get(d.id).metadata.keywords, ["dos"]);
  // Sin --metadata: error de uso.
  assert.equal((await correr(["update_deposition", "--id", String(d.id), "--si"])).estado, 2);
});

test("upload_file: de un archivo (el nombre, el de la ruta) y en base64", async () => {
  const d = sim.sembrar({ title: "Con archivos" });
  const ruta = join(casa, "datos.csv");
  writeFileSync(ruta, "a,b\n1,2\n");
  const antes = peticiones();
  const subido = await json(["upload_file", "--id", String(d.id), "--archivo", ruta, "--si"]);
  assert.equal(subido.nombre, "datos.csv");
  assert.equal(subido.bytes, 8);
  assert.match(subido.checksum, /^md5:/);
  // Primero el bucket (GET del depósito) y después la subida (PUT), como se hace a mano.
  const vistas = sim.peticiones.slice(antes);
  assert.deepEqual(vistas.map(p => p.metodo), ["GET", "PUT"]);
  const vista = vistas[1];
  assert.match(vista.ruta, /^\/api\/files\//);
  assert.equal(vista.tipo, "application/octet-stream");
  assert.equal(vista.bytes, 8);
  assert.equal(vista.autorizacion, `Bearer ${TOKEN}`);

  // base64, en stdin, con nombre propio.
  const enBase64 = await json(["upload_file", "--id", String(d.id), "--base64", "-", "--filename", "nota.txt", "--si"], {
    entrada: Buffer.from("hola").toString("base64"),
  });
  assert.equal(enBase64.nombre, "nota.txt");
  assert.equal(enBase64.bytes, 4);
  // Sin archivo ni base64: error de uso.
  const vacio = await correr(["upload_file", "--id", String(d.id), "--filename", "x.txt", "--si"]);
  assert.equal(vacio.estado, 2);
  assert.match(vacio.error, /falta el archivo/);
  // Un nombre con barras no vale (cuelga del bucket).
  const barras = await correr(["upload_file", "--id", String(d.id), "--base64", "aG9sYQ==", "--filename", "a/b.txt", "--si"]);
  assert.equal(barras.estado, 2);
  assert.match(barras.error, /no puede llevar barras/);
});

test("upload_file en un publicado: lo dice y no sube nada", async () => {
  const d = sim.sembrar({ title: "Ya publicado" }, { publicado: true });
  const antes = peticiones();
  const r = await correr(["upload_file", "--id", String(d.id), "--base64", "aG9sYQ==", "--filename", "n.txt", "--si"]);
  assert.equal(r.estado, 1);
  assert.match(r.error, /no admite archivos ahora/);
  // Solo la lectura del depósito: ni una subida.
  assert.deepEqual(sim.peticiones.slice(antes).map(p => p.metodo), ["GET"]);
});

test("delete_file y delete_deposition: borran lo que se les dice (y --simular, nada)", async () => {
  const d = sim.sembrar({ title: "Con un archivo" }, { archivos: [{ nombre: "borrame.txt", bytes: Buffer.from("x") }] });
  const fileId = d.files[0].id;
  const antesSim = peticiones();
  const simulado = await json(["delete_file", "--id", String(d.id), "--file_id", fileId, "--si", "--simular"]);
  assert.equal(simulado.metodo, "DELETE");
  assert.match(simulado.url, new RegExp(`/deposit/depositions/${d.id}/files/${fileId}$`));
  assert.equal(peticiones(), antesSim);

  assert.deepEqual(await json(["delete_file", "--id", String(d.id), "--file_id", fileId, "--si"]), { ok: true });
  assert.equal(sim.depositos.get(d.id).files.length, 0);

  const otro = sim.sembrar({ title: "Para borrar" });
  assert.deepEqual(await json(["delete_deposition", "--id", String(otro.id), "--si"]), { ok: true });
  assert.equal(sim.depositos.has(otro.id), false);
  // Lo publicado no se borra (403 de Zenodo → código 1 y su mensaje).
  const publicado = sim.sembrar({ title: "Publicado" }, { publicado: true });
  const prohibido = await correr(["delete_deposition", "--id", String(publicado.id), "--si"]);
  assert.equal(prohibido.estado, 1);
  assert.match(prohibido.error, /403/);
});

test("edit_deposition, discard_changes y new_version", async () => {
  const publicado = sim.sembrar({ title: "Publicado de verdad" }, { publicado: true });
  const abierto = await json(["edit_deposition", "--id", String(publicado.id), "--si"]);
  assert.equal(abierto.estado, "inprogress");
  assert.equal(abierto.publicado, false);
  const descartado = await json(["discard_changes", "--id", String(publicado.id), "--si"]);
  assert.equal(descartado.estado, "done");
  assert.equal(descartado.publicado, true);
  const version = await json(["new_version", "--id", String(publicado.id), "--si"]);
  assert.notEqual(version.id, publicado.id);
  assert.equal(version.estado, "unsubmitted");
  assert.equal(version.titulo, "Publicado de verdad");
});

test("publish_deposition: exige la frase exacta y --si; publica con el DOI", async () => {
  const d = sim.sembrar({ title: "Listo para publicar", prereserve_doi: { doi: "10.5072/zenodo.999", recid: 999 } });
  const antes = peticiones();
  const sinSi = await correr(["publish_deposition", "--id", String(d.id), "--confirmacion", `PUBLICAR ${d.id}`]);
  assert.equal(sinSi.estado, 2);
  assert.match(sinSi.error, /repítelo con --si/);
  const fraseMala = await correr(["publish_deposition", "--id", String(d.id), "--confirmacion", "publicar", "--si"]);
  assert.equal(fraseMala.estado, 2);
  assert.match(fraseMala.error, new RegExp(`PUBLICAR ${d.id}`));
  const deOtro = await correr(["publish_deposition", "--id", String(d.id), "--confirmacion", `PUBLICAR ${d.id + 1}`, "--si"]);
  assert.equal(deOtro.estado, 2);
  assert.equal(peticiones(), antes);

  const publicado = await json(["publish_deposition", "--id", String(d.id), "--confirmacion", `PUBLICAR ${d.id}`, "--si"]);
  assert.equal(publicado.publicado, true);
  assert.equal(publicado.estado, "done");
  assert.equal(publicado.doi, "10.5072/zenodo.999");
  assert.equal(publicado.doi_reservado, false);
});

test("search_records: busca en todo Zenodo y da lo de siempre", async () => {
  const d = sim.sembrar(
    {
      title: "Conjunto de datos de ejemplo",
      creators: [{ name: "Autora, Ana" }],
      publication_date: "2026-11-29",
      resource_type: { title: "Software" },
    },
    { publicado: true },
  );
  const antes = peticiones();
  const hallados = await json(["search_records", "--q", "conjunto de datos", "--size", "5"]);
  assert.equal(hallados.length, 1);
  assert.deepEqual(hallados[0], {
    id: d.id,
    doi: `10.5072/zenodo.${d.id}`,
    titulo: "Conjunto de datos de ejemplo",
    autores: ["Autora, Ana"],
    fecha: "2026-11-29",
    tipo: "Software",
    web: `${sim.url}/records/${d.id}`,
  });
  const [vista] = sim.peticiones.slice(antes);
  assert.equal(vista.ruta, "/api/records");
  assert.equal(vista.consulta.q, "conjunto de datos");
  assert.equal(vista.consulta.size, "5");
  // Sin --q: error de uso.
  assert.equal((await correr(["search_records"])).estado, 2);
});

test("un 404 de Zenodo: código 1, su mensaje y el token no aparece", async () => {
  const r = await correr(["get_deposition", "--id", "424242"]);
  assert.equal(r.estado, 1);
  assert.match(r.error, /Zenodo respondió 404 a GET \/deposit\/depositions\/424242/);
  assert.match(r.error, /Deposition not found/);
  assert.ok(!r.todo.includes(TOKEN), "el token no puede salir en la salida");
});

test("los nombres valen con guiones, y lo que no existe lo dice", async () => {
  const d = sim.sembrar({ title: "Con guiones" });
  const conGuiones = await json(["get-deposition", "--id", String(d.id)]);
  assert.equal(conGuiones.titulo, "Con guiones");
  const inventada = await correr(["listar-todo"]);
  assert.equal(inventada.estado, 2);
  assert.match(inventada.error, /no existe/);
  assert.match(inventada.error, /list_depositions/);
  // Un argumento suelto no vale: las acciones son con opciones.
  assert.equal((await correr(["get_deposition", "123"])).estado, 2);
});

test("una red rota es código 3", async () => {
  // Un puerto en el que no escucha nadie (el simulador está en otro).
  const r = await correr(["list_depositions", "--json"], { entorno: { ZENODO_URL: "http://127.0.0.1:1" } });
  assert.equal(r.estado, 3);
  assert.match(r.error, /no pude hablar con Zenodo/);
});

test("el token no sale nunca: ni en los errores de uso ni en --simular", async () => {
  const d = sim.sembrar({ title: "Sin filtraciones" });
  for (const args of [
    ["get_deposition", "--id", String(d.id)],
    ["list_depositions", "--status", "malo"],
    ["create_deposition", "--si", "--simular"],
    ["upload_file", "--id", String(d.id), "--base64", "aG9sYQ==", "--filename", "x.txt", "--si", "--simular"],
  ]) {
    const r = await correr(args);
    assert.ok(!r.todo.includes(TOKEN), `el token sale con zenodo ${args.join(" ")}: ${r.todo}`);
  }
});
