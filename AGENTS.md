# AGENTS.md

Para agentes (y personas) que usen o cambien `cli-zenodo`. La documentación de uso está en el README.

## Usarla

- La salida es **JSON**: pásala por `jq`. `--json` se acepta y no cambia nada.
- Lecturas (no cambian nada): `list_depositions`, `get_deposition`, `search_records`. Llevan `--si`/`--simular` y los
  ignoran, así que se pueden llamar uniformemente.
- Escrituras: **todas piden `--si`**. Con `--simular` se ve el método, la URL y el cuerpo sin llamar a Zenodo (y sin
  `--si`).
- `publish_deposition` pide además `--confirmacion "PUBLICAR <id>"`. Es **irreversible**: publícalo solo cuando el
  usuario lo haya pedido para ese registro concreto.
- Los nombres valen con guiones (`list-depositions`) y con guiones bajos (`list_depositions`).
- Códigos de salida: `0` bien, `1` error de Zenodo, `2` uso/configuración, `3` red.
- El token va por `ZENODO_TOKEN` o por `~/.config/cli-zenodo/token` (lo escribe `zenodo config`, por stdin). **Nunca**
  por argumentos, nunca en un log, nunca en un commit.

## Cambiarla

- Node 22, **cero dependencias**. Nada de `npm install` para funcionar: solo `node src/zenodo.mjs`.
- `src/zenodo.mjs` (la CLI y la tabla de acciones), `src/config.mjs` (base de la API y token), `src/version.mjs` (la
  versión, que también está en `package.json` y en `nix/zenodo.nix`: `test/version.test.mjs` falla si se separan) y
  `src/lib/cli.mjs` (opciones, errores, JSON). Sin estado propio más allá del token.
- Un comando que no sea de la API (como `config`) se resuelve en `principal` y se apunta en `PROPIOS`, para que salga en
  las sugerencias y en la lista de `--help`; así `zenodo conf` dice «¿querías `zenodo config`?» y `zenodo help config`
  da su ayuda.
- Los nombres de las acciones, sus opciones y la forma del JSON de salida son un contrato para quien ya las usa: si hay
  que cambiarlos, que sea a propósito y avisando en el README.
- Para una acción nueva: una entrada en `TABLA` (`lectura`, `opciones`, `corre`), con su línea en `AYUDA`. Si escribe,
  que compruebe `op.simular` y devuelva `simular(...)` antes de llamar a la API.
- Nada de datos personales (nombres, correos, ids, depósitos reales) en código, pruebas, ejemplos ni commits.
- Pruebas contra el **simulador** (`test/simulador.mjs`), nunca contra Zenodo: `npm test`. Si tocas la API, añade la
  ruta al simulador y su prueba.
