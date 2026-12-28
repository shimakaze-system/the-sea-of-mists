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
        in
        {
          inherit rules;
          default = rules;
        }
      );

      checks = forAllSystems (system: {
        rules = self.packages.${system}.rules;
      });

      devShells = forAllSystems (
        system:
        let
          pkgs = pkgsFor system;
          fonts = fontsFor pkgs;
        in
        {
          default = pkgs.mkShell {
            packages = [ pkgs.typst ];
            TYPST_FONT_PATHS = "${fonts}/share/fonts";
            shellHook = ''
              echo "The Sea of Mists rulebook devShell"
              echo "  Build: typst compile --ignore-system-fonts --root docs/rules docs/rules/main.typ docs/rules/the-sea-of-mists-rules.pdf"
              echo "  Watch: typst watch   --ignore-system-fonts --root docs/rules docs/rules/main.typ docs/rules/the-sea-of-mists-rules.pdf"
            '';
          };
        }
      );
    };
}
