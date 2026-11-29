// La versión está en tres sitios porque cada uno la necesita en su formato: `package.json` (npm), `src/version.mjs` (lo
// que imprime `--version`) y `nix/zenodo.nix` (el paquete de Nix). Esta prueba falla si se separan, que es lo que no
// avisaba nada.
//
//   node --test test/version.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { VERSION } from "../src/version.mjs";

const leer = relativa => readFileSync(fileURLToPath(new URL(relativa, import.meta.url)), "utf8");

/** La versión semántica, `X.Y.Z` (con el sufijo que sea, si algún día lo lleva). */
const esVersion = texto => /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(texto);

test("src/version.mjs es una versión semántica", () => {
  assert.match(VERSION, /^\d+\.\d+\.\d+/, `la versión no lo parece: «${VERSION}»`);
  assert.ok(esVersion(VERSION));
});

test("package.json, src/version.mjs y nix/zenodo.nix dicen la misma versión", () => {
  const paquete = JSON.parse(leer("../package.json"));
  assert.equal(paquete.version, VERSION, "package.json y src/version.mjs se han separado");

  const nix = leer("../nix/zenodo.nix");
  const enNix = nix.match(/^\s*version = "([^"]+)";/m)?.[1];
  assert.ok(enNix, "no encontré la version = \"…\" de nix/zenodo.nix");
  assert.equal(enNix, VERSION, "nix/zenodo.nix y src/version.mjs se han separado");
});

test("el paquete de Nix empaqueta los tres archivos de src/ que se importan", () => {
  const nix = leer("../nix/zenodo.nix");
  // El fileset de arriba y la copia del installPhase tienen que llevar los tres módulos y la carpeta lib/.
  const copia = nix.match(/^\s*cp -r (.+?) \$out\/lib\/zenodo\/$/m)?.[1]?.trim().split(/\s+/) ?? [];
  assert.ok(copia.length, "no encontré la línea `cp -r … $out/lib/zenodo/` de nix/zenodo.nix");
  for (const archivo of ["zenodo.mjs", "config.mjs", "version.mjs", "lib"]) {
    assert.ok(nix.includes(`../src/${archivo}`), `el fileset de nix/zenodo.nix no lleva ${archivo}`);
    assert.ok(copia.includes(archivo), `el installPhase de nix/zenodo.nix no copia ${archivo}`);
  }
});
