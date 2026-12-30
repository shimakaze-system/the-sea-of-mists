{
  description = "The Sea of Mists (迷雾之海) — interwar naval tactical wargame";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixpkgs-unstable";
  };

  outputs =
    { self, nixpkgs }:
    let
      supportedSystems = [
        "x86_64-linux"
        "aarch64-linux"
        "x86_64-darwin"
        "aarch64-darwin"
      ];
      forAllSystems = nixpkgs.lib.genAttrs supportedSystems;
      pkgsFor = system: nixpkgs.legacyPackages.${system};
    in
    {
      packages = forAllSystems (
        system:
        let
          pkgs = pkgsFor system;
          sim = pkgs.rustPlatform.buildRustPackage {
            pname = "som-sim";
            version = "0.1.0";
            src = pkgs.lib.cleanSourceWith {
              src = ./.;
              filter =
                path: type:
                let
                  base = baseNameOf (toString path);
                in
                base != "target" && base != "docs" && base != ".git" && base != ".jj" && base != ".github";
            };
            cargoLock.lockFile = ./Cargo.lock;
          };
        in
        {
          inherit sim;
          default = sim;
        }
      );

      checks = forAllSystems (system: {
        engine = self.packages.${system}.sim;
      });

      devShells = forAllSystems (
        system:
        let
          pkgs = pkgsFor system;
        in
        {
          default = pkgs.mkShell {
            packages = [
              pkgs.cargo
              pkgs.rustc
              pkgs.clippy
              pkgs.rustfmt
              pkgs.wasm-pack
              pkgs.nodejs_22
              pkgs.pnpm
            ];
            shellHook = ''
              echo "The Sea of Mists devShell (Rust + Wasm + Node/pnpm)"
              echo "  Test:  cargo test"
              echo "  Wasm:  wasm-pack build crates/som-wasm --target web --out-dir ../../packages/som-wasm-pkg"
              echo "  Sim:   cargo run -p som-sim -- ballistics"
            '';
          };
        }
      );
    };
}
