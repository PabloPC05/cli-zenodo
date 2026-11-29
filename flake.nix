{
  description = "cli-zenodo: CLI sin dependencias para tus depósitos de Zenodo (API REST)";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-26.05";

  outputs =
    { self, nixpkgs }:
    let
      systems = [
        "x86_64-linux"
        "aarch64-linux"
        "x86_64-darwin"
        "aarch64-darwin"
      ];
      forAll = f: nixpkgs.lib.genAttrs systems (system: f system nixpkgs.legacyPackages.${system});
    in
    {
      packages = forAll (_system: pkgs: rec {
        zenodo = pkgs.callPackage ./nix/zenodo.nix { };
        default = zenodo;
      });

      apps = forAll (system: _pkgs: rec {
        zenodo = {
          type = "app";
          program = "${self.packages.${system}.zenodo}/bin/zenodo";
        };
        default = zenodo;
      });
    };
}
