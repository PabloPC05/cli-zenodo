# cli-zenodo

CLI sin dependencias externas (**Node.js >= 22**) para tus depósitos de [Zenodo](https://zenodo.org) desde la terminal
o desde un agente: leer los depósitos propios, ver uno con sus metadatos, buscar en todo Zenodo y, con `--si`, crear
borradores, reescribir sus metadatos, subir y borrar archivos, abrir un registro publicado para corregirlo, sacar una
versión nueva y publicar.

Habla **directamente con la API REST de Zenodo** (`https://zenodo.org/api`): una petición HTTPS y nada más. Sin SDK, sin
servidores intermedios y sin estado propio más allá del token. La salida es siempre JSON con sangría, pensada para `jq`.

## Instalación

### Con Nix (sin instalarlo)

```sh
nix run github:PabloPC05/cli-zenodo -- --help
nix run github:PabloPC05/cli-zenodo -- list_depositions | jq -r '.[] | "\(.id) \(.titulo)"'
nix build github:PabloPC05/cli-zenodo#zenodo       # deja ./result/bin/zenodo
```

Funciona en `x86_64-linux`, `aarch64-linux`, `x86_64-darwin` y `aarch64-darwin`.

### Con Node (>= 22)

```sh
npm i -g github:PabloPC05/cli-zenodo    # deja `zenodo` en el PATH
# o, sin instalar nada:
node src/zenodo.mjs --help
```

## Credenciales

Necesitas un **token personal de Zenodo** con los permisos `deposit:write` y `deposit:actions` (Zenodo → *Settings* →
*Applications* → *Personal access tokens*).

La CLI lo busca, en este orden:

1. **`ZENODO_TOKEN`** — la variable de entorno, para uso puntual, contenedores o agentes que ya la inyectan.
2. **`~/.config/cli-zenodo/token`** (o `$XDG_CONFIG_HOME/cli-zenodo/token`) — el archivo que escribe `zenodo config`.
   Tiene que ser `0600`: si está más abierto, la CLI **se niega a leerlo** y dice cómo arreglarlo.

```sh
zenodo config                  # guarda el token: se pega y se pulsa Enter (nunca por argumento)
pbpaste | zenodo config        # o desde el portapapeles, por una tubería
zenodo config --comprobar      # dice si el token vale, sin imprimirlo
zenodo config --borrar         # lo olvida
```

En una terminal, `zenodo config` avisa y espera una línea: se pega el token y se pulsa **Enter** (no hace falta
Ctrl-D). Con la entrada por tubería se lee entera, así que `pbpaste | zenodo config` también vale.

El token **nunca** se pasa por argumentos (quedaría en el historial del shell), nunca se imprime y nunca se guarda en
otro sitio. Va solo en la cabecera `Authorization: Bearer`.

## Comandos

| Comando | Qué hace |
|---|---|
| `zenodo list_depositions [--status draft\|published] [--q TEXTO] [--size N]` | tus depósitos, los más recientes primero (`--size` de 1 a 100, 20 por defecto) |
| `zenodo get_deposition --id N [--full]` | uno: estado, DOI (también el reservado), archivos y enlaces; `--full`, además sus metadatos |
| `zenodo search_records --q TEXTO [--size N]` | registros publicados de todo Zenodo (no solo los tuyos) |
| `zenodo create_deposition [--metadata JSON\|-\|@ARCHIVO] --si` | un borrador nuevo; con `prereserve_doi` en los metadatos, el DOI queda reservado |
| `zenodo update_deposition --id N --metadata JSON\|-\|@ARCHIVO --si` | sustituye los metadatos **enteros**: lo que no vaya, se borra (lee antes con `--full`) |
| `zenodo upload_file --id N (--archivo RUTA \| --base64 TEXTO\|-) [--filename NOMBRE] --si` | sube un archivo (hasta 50 MB) a un borrador; el nombre sale de la ruta si no se da |
| `zenodo delete_file --id N --file_id F --si` | quita un archivo de un borrador |
| `zenodo delete_deposition --id N --si` | borra un borrador que nunca se ha publicado (lo publicado no se puede borrar) |
| `zenodo edit_deposition --id N --si` | abre un registro publicado para corregir sus metadatos (los archivos no: `new_version`) |
| `zenodo discard_changes --id N --si` | descarta los cambios sin publicar de un registro abierto con `edit_deposition` |
| `zenodo new_version --id N --si` | crea el borrador de una versión nueva (mismo DOI de concepto, DOI propio para la versión) |
| `zenodo publish_deposition --id N --confirmacion "PUBLICAR N" --si` | **PUBLICA**: el DOI se registra y los archivos quedan públicos para siempre |
| `zenodo config [--comprobar \| --borrar]` | guarda el token (por stdin, o pegándolo con Enter), lo comprueba o lo borra |
| `zenodo --help` / `zenodo <acción> --help` | la ayuda entera, o la de una acción |

Los nombres valen con guiones y con guiones bajos (`list-depositions` es `list_depositions`). Las lecturas aceptan
`--si` y `--simular` y los ignoran; `--json` se acepta en todas y no cambia nada (la salida ya es JSON).

### Ejemplos

```sh
# ¿qué tengo abierto?
zenodo list_depositions --status draft | jq -r '.[] | "\(.id) \(.modificado) \(.titulo)"'

# el DOI (reservado o no) de un borrador
zenodo get_deposition --id 123456 | jq -r .doi

# un depósito nuevo con el DOI ya reservado
zenodo create_deposition --metadata @ficha.json --si     # ficha.json: {"title": "...", "prereserve_doi": true}

# subir un archivo (el nombre sale de la ruta) y ver la llamada sin hacerla
zenodo upload_file --id 123456 --archivo datos.zip --si
zenodo upload_file --id 123456 --archivo datos.zip --simular

# buscar en todo Zenodo
zenodo search_records --q "conjunto de datos" --size 5 | jq -r '.[] | "\(.doi) \(.titulo)"'

# publicar: la frase exacta y --si; no tiene vuelta atrás
zenodo publish_deposition --id 123456 --confirmacion "PUBLICAR 123456" --si
```

`--metadata` acepta el JSON tal cual, `-` (por stdin) o `@archivo.json`. En las escrituras, `--simular` enseña el
método, la URL y el cuerpo que se mandarían, y **no llama a nada** (no pide `--si`).

## Seguridad

- **El token no viaja a otro sitio**: `ZENODO_URL` solo acepta `zenodo.org`, `sandbox.zenodo.org` y el bucle local
  (`127.0.0.1`, `localhost`) para las pruebas; cualquier otro host se rechaza antes de mandar nada. Además las
  peticiones van con `redirect: 'error'`, así que una redirección no se lleva la cabecera `Authorization` a otra parte.
- **Nada de argumentos con secretos**: el token entra por la variable de entorno o por el archivo de `zenodo config`,
  y por stdin al guardarlo.
- **El archivo del token, `0600`** (su carpeta, `0700`); con permisos más abiertos, la CLI no lo lee.
- **Saneado**: el token se oculta (`[oculto]`) de cualquier mensaje de error, y las cabeceras `Bearer` también.
- **Sin redirecciones ni reintentos automáticos**: lo que falla se dice tal cual (código HTTP y mensaje de Zenodo).
- **Publicar pide dos cosas**: `--si` y la frase `PUBLICAR <id>`. Es irreversible: el DOI se registra y los archivos
  quedan públicos. `delete_deposition` solo borra borradores.

## Variables de entorno

| Variable | Para qué |
|---|---|
| `ZENODO_TOKEN` | el token personal (si no está, el archivo de `zenodo config`) |
| `ZENODO_URL` | la base de la API: `https://zenodo.org` (por defecto), `https://sandbox.zenodo.org` (necesita **su** token) o `http://127.0.0.1[:puerto]` para el simulador de las pruebas |
| `XDG_CONFIG_HOME` | dónde buscar el archivo del token (por defecto `~/.config`) |

## Códigos de salida

| Código | Qué significa |
|---|---|
| `0` | bien |
| `1` | Zenodo ha contestado un error (o no se puede hacer lo que se pide) |
| `2` | error de uso o de configuración (opción mal, falta el token, permisos del archivo) |
| `3` | red o protocolo |

## Pruebas

Todas corren contra un **simulador** de la API en `127.0.0.1` (`test/simulador.mjs`), con el binario de verdad por
`spawn` y un `HOME` propio: nada sale a la red y no se toca Zenodo. El simulador exige el `Bearer` y rechaza el
User-Agent por defecto de Node, como Zenodo.

```sh
npm test
# o:
node --test
```

No hay lista fija: `node --test` descubre todo lo que hay en `test/` (los ayudantes `ayuda.mjs` y `simulador.mjs`
también se cargan, y cuentan como un archivo sin pruebas).

## Licencia

MIT. Ver [LICENSE](./LICENSE).
