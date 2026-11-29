{
  lib,
  stdenvNoCC,
  makeWrapper,
  nodejs_22,
}:

stdenvNoCC.mkDerivation {
  pname = "zenodo";
  version = "1.0.0";

  src = lib.fileset.toSource {
    root = ../src;
    fileset = lib.fileset.unions [
      ../src/zenodo.mjs
      ../src/config.mjs
      ../src/version.mjs
      ../src/lib
    ];
  };

  nativeBuildInputs = [ makeWrapper ];
  dontConfigure = true;
  dontBuild = true;

  installPhase = ''
    runHook preInstall
    mkdir -p $out/lib/zenodo
    cp -r zenodo.mjs config.mjs version.mjs lib $out/lib/zenodo/
    makeWrapper ${lib.getExe nodejs_22} $out/bin/zenodo \
      --add-flags --disable-warning=UNDICI-EHPA \
      --add-flags $out/lib/zenodo/zenodo.mjs
    runHook postInstall
  '';

  meta = {
    description = "CLI sin dependencias para tus depósitos de Zenodo, hablando con su API REST";
    license = lib.licenses.mit;
    mainProgram = "zenodo";
    platforms = lib.platforms.linux ++ lib.platforms.darwin;
  };
}
