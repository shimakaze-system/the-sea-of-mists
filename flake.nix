{
  description = "The Sea of Mists (迷雾之海) — interwar naval tactical wargame rulebook";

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
      fontsFor =
        pkgs:
        pkgs.symlinkJoin {
          name = "the-sea-of-mists-fonts";
          paths = [
            pkgs.noto-fonts-cjk-sans
            pkgs.noto-fonts-cjk-serif
            pkgs.fira-code
          ];
        };
    in
    {
      packages = forAllSystems (
        system:
        let
          pkgs = pkgsFor system;
          fonts = fontsFor pkgs;
          rules = pkgs.stdenvNoCC.mkDerivation {
            name = "the-sea-of-mists-rules";
            src = ./docs/rules;
            nativeBuildInputs = [ pkgs.typst ];

            buildPhase = ''
              runHook preBuild
              mkdir -p "$out"
              typst compile \
                --ignore-system-fonts \
                --font-path "${fonts}/share/fonts" \
                --root . \
                main.typ \
                "$out/the-sea-of-mists-rules.pdf"
              runHook postBuild
            '';

            dontInstall = true;
          };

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
          inherit rules sim;
          default = sim;
        }
      );

      checks = forAllSystems (system: {
        rules = self.packages.${system}.rules;
        engine = self.packages.${system}.sim;
      });

      devShells = forAllSystems (
        system:
        let
          pkgs = pkgsFor system;
          fonts = fontsFor pkgs;
        in
        {
          default = pkgs.mkShell {
            packages = [
              pkgs.typst
              pkgs.cargo
              pkgs.rustc
              pkgs.clippy
              pkgs.rustfmt
              pkgs.wasm-pack
              pkgs.nodejs_22
              pkgs.pnpm
            ];
            TYPST_FONT_PATHS = "${fonts}/share/fonts";
            shellHook = ''
              echo "The Sea of Mists devShell (Typst + Rust + Wasm + Node/pnpm)"
              echo "  Rules: typst compile --ignore-system-fonts --root docs/rules docs/rules/main.typ docs/rules/the-sea-of-mists-rules.pdf"
              echo "  Test:  cargo test"
              echo "  Wasm:  wasm-pack build crates/som-wasm --target web --out-dir ../../packages/som-wasm-pkg"
              echo "  Sim:   cargo run -p som-sim -- ballistics"
            '';
          };
        }
      );
    };
}
