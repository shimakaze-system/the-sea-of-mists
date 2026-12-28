// The Sea of Mists (迷雾之海) — Pure Typst 0.15.1 Rulebook Template
// Zero external @preview packages so offline Nix builds stay 100% reproducible.

// Color Palette
#let navy = rgb("#183046")
#let navy-light = rgb("#264865")
#let slate = rgb("#4A6572")
#let brass = rgb("#A67C2E")
#let brass-bg = rgb("#FBF6EC")
#let crimson = rgb("#8E2A2A")
#let crimson-bg = rgb("#FBF1F1")
#let fog-bg = rgb("#F2F6F8")
#let mist-tint = rgb("#E5EDF2")
#let border = rgb("#CBD5DF")
#let ink = rgb("#1E2933")
#let muted = rgb("#5A6B7A")
#let ok-green = rgb("#2B6247")
#let ok-bg = rgb("#EFF6F2")

#let font-serif = ("Noto Serif CJK SC", "Libertinus Serif")
#let font-sans = "Noto Sans CJK SC"
#let font-mono = ("Fira Code", "Noto Sans Mono CJK SC")

// Main document setup
#let rulebook(title: "", subtitle: "", version: "v0.1", body) = {
  set document(
    title: title,
    author: "The Sea of Mists Design Team",
  )

  set text(
    lang: "zh",
    region: "cn",
    font: font-serif,
    size: 9.8pt,
    fill: ink,
  )

  set par(
    leading: 0.72em,
    spacing: 1.0em,
    justify: true,
  )

  set page(
    paper: "a4",
    margin: (top: 2.3cm, bottom: 2.2cm, x: 1.9cm),
    header: context {
      if counter(page).get().first() > 1 {
        set text(font: font-sans, size: 7.8pt, fill: muted)
        grid(
          columns: (1fr, auto),
          align: (left, right),
          [#strong(title) #h(0.4em) · #h(0.4em) #subtitle],
          [#version],
        )
        v(-0.45em)
        line(length: 100%, stroke: 0.6pt + border)
      }
    },
    footer: context {
      if counter(page).get().first() > 1 {
        set text(font: font-sans, size: 8pt, fill: muted)
        line(length: 100%, stroke: 0.5pt + border)
        v(-0.35em)
        grid(
          columns: (1fr, auto, 1fr),
          align: (left, center, right),
          [战间期海战战术战棋规则书],
          [第 #counter(page).display("1 / 1", both: true) 页],
          [《迷雾之海》 · #version],
        )
      }
    },
  )

  // Heading numbering and hierarchy
  set heading(numbering: "1.1.1")

  show heading: set text(font: font-sans, fill: navy, weight: "bold")
  show heading: set block(sticky: true)

  show heading.where(level: 1): it => {
    pagebreak(weak: true)
    v(0.3em)
    block(width: 100%, below: 1.0em)[
      #if it.numbering != none [
        #text(
          font: font-sans,
          size: 8.5pt,
          fill: brass,
          weight: "bold",
          tracking: 0.12em,
        )[CHAPTER #counter(heading).display("01")]
        #v(0.2em)
      ]
      #text(size: 17pt, fill: navy, weight: "bold")[#it.body]
      #v(0.35em)
      #line(length: 100%, stroke: 1.8pt + navy)
      #v(-0.55em)
      #line(length: 22%, stroke: 1.8pt + brass)
    ]
  }

  show heading.where(level: 2): it => {
    v(0.9em)
    block(below: 0.55em)[
      #text(size: 12pt, fill: navy, weight: "bold")[
        #if it.numbering != none {
          text(fill: brass)[#counter(heading).display("1.1")]
          h(0.45em)
        }
        #it.body
      ]
      #v(0.15em)
      #line(length: 100%, stroke: 0.5pt + border)
    ]
  }

  show heading.where(level: 3): it => {
    v(0.6em)
    block(below: 0.35em)[
      #text(size: 10.3pt, fill: slate, weight: "bold")[
        #if it.numbering != none {
          counter(heading).display("1.1.1")
          h(0.4em)
        }
        #it.body
      ]
    ]
  }

  // Inline code
  show raw.where(block: false): it => box(
    fill: mist-tint,
    inset: (x: 3pt, y: 1.2pt),
    outset: (y: 1pt),
    radius: 2pt,
    text(font: font-mono, size: 8.3pt, fill: navy, it),
  )

  show raw.where(block: true): it => block(
    width: 100%,
    fill: fog-bg,
    stroke: (left: 2.5pt + slate, rest: 0.5pt + border),
    inset: (x: 10pt, y: 8pt),
    radius: 2pt,
    text(font: font-mono, size: 8.2pt, fill: ink, it),
  )

  // Table styling
  set table(
    inset: (x: 6pt, y: 5pt),
    stroke: (x, y) => (
      top: if y == 0 { 1.2pt + navy } else { 0.45pt + border },
      bottom: 0.45pt + border,
      left: none,
      right: none,
    ),
    fill: (x, y) => {
      if y == 0 { navy }
      else if calc.rem(y, 2) == 0 { fog-bg }
      else { white }
    },
    align: left + horizon,
  )
  show table: set text(font: font-sans, size: 8.5pt)
  show table.cell.where(y: 0): set text(fill: white, weight: "bold", size: 8.5pt)

  // Outline styling (compact so TOC + Reading Guide fit cleanly on 1 page)
  show outline.entry.where(level: 1): it => {
    v(0.18em, weak: true)
    strong(text(font: font-sans, fill: navy, size: 9.2pt, it))
  }
  show outline.entry.where(level: 2): it => {
    text(font: font-sans, fill: ink, size: 8.3pt, it)
  }
  show outline.entry.where(level: 3): it => {
    text(font: font-sans, fill: muted, size: 7.7pt, it)
  }

  // Lists
  set list(indent: 0.6em, marker: text(fill: brass, [▪]))
  set enum(indent: 0.6em)

  // Figure captions
  show figure.caption: it => {
    set text(font: font-sans, size: 8.3pt, fill: muted)
    it
  }

  body
}

// Cover Page
#let cover-page(
  title: "迷雾之海",
  en-title: "THE SEA OF MISTS",
  subtitle: "战间期军舰战术海战战棋 · 正式规则书",
  version: "v0.1.0-draft",
  date: "2026-12-28",
  summary: "",
) = {
  page(
    margin: 0pt,
    header: none,
    footer: none,
    fill: navy,
  )[
    // Subtle decorative geometric sea/radar-less compass rings
    #place(top + right, dx: 70pt, dy: -60pt)[
      #circle(radius: 170pt, stroke: 0.8pt + rgb("#2B4F6B"))
    ]
    #place(top + right, dx: 100pt, dy: -30pt)[
      #circle(radius: 140pt, stroke: 0.6pt + rgb("#2B4F6B"))
    ]
    #place(bottom + left, dx: -80pt, dy: 90pt)[
      #circle(radius: 190pt, stroke: 0.7pt + rgb("#2B4F6B"))
    ]

    // Subtle brass accent frame on left edge
    #place(top + left, dx: 36pt, dy: 0pt)[
      #rect(width: 3pt, height: 100%, fill: brass)
    ]

    // Decorative hex reticle motif
    #place(top + right, dx: -44pt, dy: 62pt)[
      #let r = 34pt
      #polygon(
        stroke: 1.1pt + brass,
        fill: none,
        ..range(6).map(i => (
          r + r * calc.cos(i * 60deg),
          r + r * calc.sin(i * 60deg),
        )),
      )
      #place(top + left, dx: 11pt, dy: 11pt)[
        #let r2 = 23pt
        #polygon(
          stroke: 0.6pt + rgb("#7A96AD"),
          fill: none,
          ..range(6).map(i => (
            r2 + r2 * calc.cos(i * 60deg),
            r2 + r2 * calc.sin(i * 60deg),
          )),
        )
      ]
    ]

    // Main title block
    #pad(left: 62pt, right: 56pt, top: 155pt, bottom: 52pt)[
      #text(
        font: font-sans,
        size: 10pt,
        fill: brass,
        weight: "bold",
        tracking: 0.28em,
      )[INTERWAR NAVAL TACTICAL WARGAME · RULEBOOK]

      #v(1.2em)
      #text(font: font-sans, size: 46pt, fill: white, weight: "bold")[#title]
      #v(-0.2em)
      #text(
        font: font-sans,
        size: 18pt,
        fill: rgb("#CBD7E3"),
        weight: "medium",
        tracking: 0.14em,
      )[#en-title]

      #v(1.2em)
      #line(length: 72%, stroke: 1.6pt + brass)
      #v(1.0em)

      #text(font: font-sans, size: 14pt, fill: rgb("#E6EEF5"))[#subtitle]

      #v(2.6em)
      #block(
        width: 100%,
        fill: rgb("#132638"),
        stroke: (left: 2.5pt + brass, rest: 0.6pt + rgb("#2F516E")),
        inset: 16pt,
        radius: 3pt,
      )[
        #set text(font: font-serif, size: 9.8pt, fill: rgb("#D9E3EC"))
        #set par(leading: 0.8em, justify: true)
        #summary
      ]

      #v(3.2em)
      #grid(
        columns: (1fr, 1fr, 1fr),
        column-gutter: 14pt,
        [
          #text(font: font-sans, size: 7.5pt, fill: brass, tracking: 0.12em)[核心架构]
          #v(0.25em)
          #text(font: font-sans, size: 10pt, fill: white, weight: "bold")[六角格 · 全 WEGO]
          #v(0.15em)
          #text(font: font-sans, size: 8.2pt, fill: rgb("#A7B9C9"))[6 子脉冲同步演算\ + 指挥点突发中断]
        ],
        [
          #text(font: font-sans, size: 7.5pt, fill: brass, tracking: 0.12em)[比例尺与规模]
          #v(0.25em)
          #text(font: font-sans, size: 10pt, fill: white, weight: "bold")[1 格 ≈ 1000 码]
          #v(0.15em)
          #text(font: font-sans, size: 8.2pt, fill: rgb("#A7B9C9"))[每回合 3.5 分钟\ 每方 4–10 艘分舰队]
        ],
        [
          #text(font: font-sans, size: 7.5pt, fill: brass, tracking: 0.12em)[时代与兵种]
          #v(0.25em)
          #text(font: font-sans, size: 10pt, fill: white, weight: "bold")[1920s–1930s 条约期]
          #v(0.15em)
          #text(font: font-sans, size: 8.2pt, fill: rgb("#A7B9C9"))[BB/BC/CA/CL/DD\ + 早期实验型航母]
        ],
      )

      #v(1fr)
      #line(length: 100%, stroke: 0.6pt + rgb("#2F516E"))
      #v(0.6em)
      #grid(
        columns: (1fr, auto),
        align: (left, right),
        text(font: font-sans, size: 8.5pt, fill: rgb("#A7B9C9"))[
          版本：#strong(text(fill: white)[#version]) #h(1em) · #h(1em)
          修订日期：#date #h(1em) · #h(1em)
          模式：单局战术遭遇战（PvE / PvP）
        ],
        text(font: font-mono, size: 8pt, fill: brass)[DOCS/RULES · TYPST],
      )
    ]
  ]
}

// Callout Boxes
#let rule-box(title, body) = block(
  width: 100%,
  breakable: false,
  fill: fog-bg,
  stroke: (left: 3pt + navy, rest: 0.5pt + border),
  inset: (x: 11pt, y: 8pt),
  radius: (right: 2pt),
  above: 0.8em,
  below: 0.9em,
)[
  #text(font: font-sans, size: 8.8pt, fill: navy, weight: "bold")[核心规则 · #title]
  #v(0.25em)
  #set text(size: 9.2pt)
  #body
]

#let formula-box(title, body) = block(
  width: 100%,
  breakable: false,
  fill: rgb("#F6F8FA"),
  stroke: (left: 3pt + slate, rest: 0.5pt + border),
  inset: (x: 11pt, y: 8pt),
  radius: (right: 2pt),
  above: 0.8em,
  below: 0.9em,
)[
  #text(font: font-sans, size: 8.6pt, fill: slate, weight: "bold")[结算公式 · #title]
  #v(0.3em)
  #set text(font: font-mono, size: 8.5pt, fill: navy)
  #body
]

#let example-box(title, body) = block(
  width: 100%,
  breakable: false,
  fill: brass-bg,
  stroke: (left: 3pt + brass, rest: 0.5pt + rgb("#DFCCA6")),
  inset: (x: 11pt, y: 8pt),
  radius: (right: 2pt),
  above: 0.8em,
  below: 0.9em,
)[
  #text(font: font-sans, size: 8.8pt, fill: brass, weight: "bold")[战术范例 · #title]
  #v(0.25em)
  #set text(size: 9.1pt)
  #body
]

#let alert-box(title, body) = block(
  width: 100%,
  breakable: false,
  fill: crimson-bg,
  stroke: (left: 3pt + crimson, rest: 0.5pt + rgb("#DFBFBF")),
  inset: (x: 11pt, y: 8pt),
  radius: (right: 2pt),
  above: 0.8em,
  below: 0.9em,
)[
  #text(font: font-sans, size: 8.8pt, fill: crimson, weight: "bold")[高危警告 · #title]
  #v(0.25em)
  #set text(size: 9.1pt)
  #body
]

#let design-note(title, body) = block(
  width: 100%,
  breakable: false,
  fill: rgb("#F7F7F5"),
  stroke: (left: 2.5pt + muted, rest: 0.4pt + rgb("#D8DCDE")),
  inset: (x: 10pt, y: 7pt),
  radius: (right: 2pt),
  above: 0.7em,
  below: 0.8em,
)[
  #text(font: font-sans, size: 8.4pt, fill: muted, weight: "bold")[设计注记 · #title]
  #v(0.2em)
  #set text(size: 8.9pt, fill: rgb("#3E4C59"))
  #body
]

// Compact tag badge
#let badge(label, color: navy) = box(
  fill: color,
  inset: (x: 4.5pt, y: 1.6pt),
  radius: 2pt,
  baseline: 15%,
  text(font: font-sans, size: 7.4pt, fill: white, weight: "bold")[#label],
)

// Helper for pointy/flat hex vertices inside a box
#let hex-poly(cx, cy, r, fill: none, stroke: 0.8pt + slate) = {
  // Flat-top hex: vertices at 0, 60, 120, 180, 240, 300 degrees
  place(top + left)[
    #polygon(
      fill: fill,
      stroke: stroke,
      ..range(6).map(i => (
        cx + r * calc.cos(i * 60deg),
        cy + r * calc.sin(i * 60deg),
      )),
    )
  ]
}

// =========================================================================
// Vector Diagram 1: WEGO Turn Structure & Sub-Pulse CP Interrupt Loop
// =========================================================================
#let diagram-wego-loop() = {
  box(
    width: 100%,
    height: 178pt,
    fill: fog-bg,
    stroke: 0.7pt + border,
    radius: 3pt,
    inset: 0pt,
  )[
    #let card(x, y, w, h, title, desc, bg: white, bd: navy, title-col: navy) = {
      place(top + left, dx: x, dy: y)[
        #rect(width: w, height: h, fill: bg, stroke: 1.1pt + bd, radius: 3pt)[
          #align(center + horizon)[
            #pad(x: 4pt, y: 3pt)[
              #text(font: font-sans, size: 8.1pt, weight: "bold", fill: title-col)[#title]
              #if desc != "" [
                #v(0.18em)
                #text(font: font-sans, size: 6.9pt, fill: muted)[#desc]
              ]
            ]
          ]
        ]
      ]
    }
    #let arrow-r(x1, y, x2, col: navy) = {
      place(top + left)[
        #line(start: (x1, y), end: (x2, y), stroke: 1.2pt + col)
      ]
      place(top + left)[
        #polygon(fill: col, stroke: none, (x2, y), (x2 - 5pt, y - 3pt), (x2 - 5pt, y + 3pt))
      ]
    }
    #let arrow-d(x, y1, y2, col: navy) = {
      place(top + left)[
        #line(start: (x, y1), end: (x, y2), stroke: 1.1pt + col)
      ]
      place(top + left)[
        #polygon(fill: col, stroke: none, (x, y2), (x - 3pt, y2 - 5pt), (x + 3pt, y2 - 5pt))
      ]
    }
    #let arrow-u(x, y1, y2, col: brass) = {
      place(top + left)[
        #line(start: (x, y1), end: (x, y2), stroke: 1.1pt + col)
      ]
      place(top + left)[
        #polygon(fill: col, stroke: none, (x, y2), (x - 3pt, y2 + 5pt), (x + 3pt, y2 + 5pt))
      ]
    }

    // Header label
    #place(top + left, dx: 12pt, dy: 8pt)[
      #text(font: font-sans, size: 7.5pt, weight: "bold", fill: slate)[单回合（≈ 3.5 分钟）全 WEGO 执行与子脉冲中断循环]
    ]

    // Phase 1: Planning
    #card(14pt, 28pt, 108pt, 54pt, "1. 秘密规划阶段", "车钟 · 航向 · 目标\n鱼雷 · 机群任务\nCP 协同齐射指令", bg: white, bd: navy, title-col: navy)

    // Arrow to Sub-Pulse container
    #arrow-r(122pt, 55pt, 138pt, col: navy)

    // Sub-pulse outer frame
    #place(top + left, dx: 138pt, dy: 22pt)[
      #rect(width: 244pt, height: 144pt, fill: rgb("#E9F0F5"), stroke: (paint: slate, thickness: 0.9pt, dash: "dashed"), radius: 4pt)
    ]
    #place(top + left, dx: 145pt, dy: 26pt)[
      #text(font: font-sans, size: 7.2pt, weight: "bold", fill: slate)[2. 同步演算阶段：循环 6 个子脉冲（P1 → P6）]
    ]

    // Pulse bar inside frame
    #for (idx, lbl) in ("P1", "P2", "P3", "P4", "P5", "P6").enumerate() {
      let px = 148pt + idx * 37.5pt
      place(top + left, dx: px, dy: 42pt)[
        #rect(width: 32pt, height: 22pt, fill: if idx == 2 { brass } else { navy-light }, stroke: none, radius: 2pt)[
          #align(center + horizon)[
            #text(font: font-mono, size: 7.6pt, weight: "bold", fill: white)[#lbl]
          ]
        ]
      ]
      if idx < 5 {
        place(top + left)[
          #line(start: (px + 32pt, 53pt), end: (px + 37.5pt, 53pt), stroke: 1pt + navy)
        ]
      }
    }

    // Sub-step caption
    #place(top + left, dx: 148pt, dy: 69pt)[
      #text(font: font-sans, size: 6.6pt, fill: ink)[
        每脉冲顺次：机动/碰撞 → 鱼雷/飞机 → 索敌刷新 → 炮击/毁伤
      ]
    ]

    // Event trigger branch from P3
    #arrow-d(239pt, 64pt, 90pt, col: crimson)
    #card(149pt, 90pt, 102pt, 46pt, "突发事件触发？", "发现新敌舰 / 鱼雷尾迹\n遭伏击 / 舵机等重创", bg: crimson-bg, bd: crimson, title-col: crimson)

    // Arrow right to CP interrupt
    #arrow-r(251pt, 113pt, 268pt, col: brass)
    #card(268pt, 90pt, 104pt, 46pt, "暂停 · 花 CP 应对", "紧急转向 / 加减速\n拉烟 / 转火 / 齐射\n（PvP 隐蔽防泄密）", bg: brass-bg, bd: brass, title-col: brass)

    // Return arrow from CP interrupt back up to next pulse
    #place(top + left)[
      #line(start: (351pt, 90pt), end: (351pt, 64pt), stroke: 1.1pt + brass)
    ]
    #arrow-u(351pt, 74pt, 64pt, col: brass)
    #place(top + left, dx: 150pt, dy: 144pt)[
      #text(font: font-sans, size: 6.5pt, fill: muted)[
        未触发或应对完毕 → 立即恢复当前脉冲，继续推进至下一子脉冲
      ]
    ]

    // Arrow out to Phase 3
    #arrow-r(382pt, 55pt, 398pt, col: navy)
    #card(398pt, 28pt, 90pt, 54pt, "3. 回合末结算", "损管/起火/进水\n烟雾随风漂移\n天气预报推进\nVP 判定 · CP 刷新", bg: white, bd: navy, title-col: navy)

    // Next turn feedback line at bottom
    #place(top + left)[
      #line(start: (443pt, 82pt), end: (443pt, 152pt), stroke: (paint: muted, thickness: 0.9pt, dash: "dotted"))
      #line(start: (443pt, 152pt), end: (68pt, 152pt), stroke: (paint: muted, thickness: 0.9pt, dash: "dotted"))
      #line(start: (68pt, 152pt), end: (68pt, 82pt), stroke: (paint: muted, thickness: 0.9pt, dash: "dotted"))
      #polygon(fill: muted, stroke: none, (68pt, 82pt), (65pt, 87pt), (71pt, 87pt))
    ]
    #place(top + left, dx: 394pt, dy: 108pt)[
      #text(font: font-sans, size: 6.5pt, fill: muted)[未达回合上限\ 未满足胜负\ → 进入下一回合]
    ]
  ]
}

// =========================================================================
// Vector Diagram 2: Hex Facings, 4 Firing Arcs & Crossing the T
// =========================================================================
#let diagram-hex-arcs() = {
  box(
    width: 100%,
    height: 186pt,
    fill: fog-bg,
    stroke: 0.7pt + border,
    radius: 3pt,
    inset: 0pt,
  )[
    // Left panel: Hex Facing & 4 Firing Arcs
    #place(top + left, dx: 12pt, dy: 8pt)[
      #text(font: font-sans, size: 7.6pt, weight: "bold", fill: navy)[A. 六角格 6 航向与四向主炮射界（舰首朝向 0 / 北）]
    ]

    #let cx = 128pt
    #let cy = 98pt
    #let r = 24pt
    #let dx-step = 1.5 * r
    #let dy-step = calc.sqrt(3) * r

    // Center + 6 neighbor ring + outer hints
    #let ring-offsets = (
      (0pt, -dy-step, "0 · 舰首", rgb("#D6E7F5")),
      (dx-step, -0.5 * dy-step, "1 · 右舷", rgb("#F9EBCD")),
      (dx-step, 0.5 * dy-step, "2 · 右舷", rgb("#F9EBCD")),
      (0pt, dy-step, "3 · 舰尾", rgb("#E3E9EE")),
      (-dx-step, 0.5 * dy-step, "4 · 左舷", rgb("#F2E0E0")),
      (-dx-step, -0.5 * dy-step, "5 · 左舷", rgb("#F2E0E0")),
    )
    #for (ox, oy, lbl, bg) in ring-offsets {
      hex-poly(cx + ox, cy + oy, r, fill: bg, stroke: 0.8pt + slate)
      place(top + left, dx: cx + ox - 20pt, dy: cy + oy - 5pt)[
        #box(width: 40pt)[
          #align(center)[
            #text(font: font-sans, size: 6.4pt, weight: "bold", fill: ink)[#lbl]
          ]
        ]
      ]
    }
    // Center hex with ship silhouette
    #hex-poly(cx, cy, r, fill: navy, stroke: 1.3pt + brass)
    // Ship hull pointing North (up)
    #place(top + left)[
      #polygon(
        fill: white,
        stroke: none,
        (cx, cy - 14pt),
        (cx + 4.5pt, cy - 6pt),
        (cx + 4.5pt, cy + 10pt),
        (cx - 4.5pt, cy + 10pt),
        (cx - 4.5pt, cy - 6pt),
      )
    ]
    #place(top + left, dx: cx - 3pt, dy: cy - 3pt)[
      #circle(radius: 3pt, fill: brass)
    ]

    // Arc legend lines under left panel
    #place(top + left, dx: 18pt, dy: 162pt)[
      #text(font: font-sans, size: 6.6pt, fill: ink)[
        #box(width: 7pt, height: 7pt, fill: rgb("#D6E7F5"), stroke: 0.4pt + slate, baseline: 1pt) 舰首（前炮塔）
        #h(0.8em)
        #box(width: 7pt, height: 7pt, fill: rgb("#F9EBCD"), stroke: 0.4pt + slate, baseline: 1pt) /
        #box(width: 7pt, height: 7pt, fill: rgb("#F2E0E0"), stroke: 0.4pt + slate, baseline: 1pt) 舷侧（全齐射）
        #h(0.8em)
        #box(width: 7pt, height: 7pt, fill: rgb("#E3E9EE"), stroke: 0.4pt + slate, baseline: 1pt) 舰尾（后炮塔）
      ]
    ]

    // Divider
    #place(top + left)[
      #line(start: (252pt, 12pt), end: (252pt, 174pt), stroke: (paint: border, thickness: 0.8pt, dash: "dashed"))
    ]

    // Right panel: Crossing the T Geometry
    #place(top + left, dx: 266pt, dy: 8pt)[
      #text(font: font-sans, size: 7.6pt, weight: "bold", fill: navy)[B. “抢 T 字头”战列线几何优势示意]
    ]

    // Friendly Blue Line (Horizontal top, broadside firing down)
    #for i in range(3) {
      let sx = 308pt + i * 54pt
      let sy = 50pt
      place(top + left)[
        #polygon(
          fill: navy,
          stroke: 0.6pt + brass,
          (sx + 14pt, sy),
          (sx + 6pt, sy - 4pt),
          (sx - 12pt, sy - 4pt),
          (sx - 12pt, sy + 4pt),
          (sx + 6pt, sy + 4pt),
        )
      ]
      // Broadside firing rays toward enemy lead ship
      place(top + left)[
        #line(start: (sx, sy + 5pt), end: (362pt, 89pt), stroke: (paint: brass, thickness: 1pt, dash: "dashed"))
      ]
    }
    #place(top + left, dx: 274pt, dy: 28pt)[
      #text(font: font-sans, size: 6.8pt, weight: "bold", fill: navy)[己方横列：100% 舷侧主炮全齐射集火（+15% 跨射优势）]
    ]

    // Enemy Red Column (Vertical, only bow turrets can fire)
    #for j in range(3) {
      let ex = 362pt
      let ey = 96pt + j * 21pt
      place(top + left)[
        #polygon(
          fill: crimson,
          stroke: none,
          (ex, ey - 9pt),
          (ex + 3.8pt, ey - 3pt),
          (ex + 3.8pt, ey + 8pt),
          (ex - 3.8pt, ey + 8pt),
          (ex - 3.8pt, ey - 3pt),
        )
      ]
    }
    #place(top + left)[
      #line(start: (362pt, 86pt), end: (362pt, 56pt), stroke: (paint: crimson, thickness: 0.9pt, dash: "dotted"))
    ]
    #place(top + left, dx: 378pt, dy: 96pt)[
      #text(font: font-sans, size: 6.7pt, fill: crimson)[敌方纵列：\ 仅前舰舰首炮塔\ 可还击（约 33–50%）]
    ]
    #place(top + left, dx: 266pt, dy: 154pt)[
      #box(width: 222pt)[
        #text(font: font-sans, size: 6.4pt, fill: muted)[
          提示：己方使用“战列线跟进”指令可低操作成本维持齐整纵列并随时同步转向抢占 T 字。
        ]
      ]
    ]
  ]
}

// =========================================================================
// Vector Diagram 3: Ballistic Trajectory & Immunity Zone Cross-Section
// =========================================================================
#let diagram-immunity-zone() = {
  box(
    width: 100%,
    height: 170pt,
    fill: fog-bg,
    stroke: 0.7pt + border,
    radius: 3pt,
    inset: 0pt,
  )[
    #place(top + left, dx: 12pt, dy: 8pt)[
      #text(font: font-sans, size: 7.6pt, weight: "bold", fill: navy)[典型战列舰交战距离带、弹道落角与装甲“免疫区”剖面示意]
    ]

    // Sea line
    #let sy = 128pt
    #let x0 = 40pt
    #let x1 = 468pt

    // Zone shaded backgrounds
    #place(top + left, dx: x0, dy: 28pt)[
      #rect(width: 138pt, height: sy - 28pt, fill: rgb("#F8E8E8"), stroke: none)
    ]
    #place(top + left, dx: x0 + 138pt, dy: 28pt)[
      #rect(width: 150pt, height: sy - 28pt, fill: ok-bg, stroke: (x: 0.9pt + ok-green, y: none))
    ]
    #place(top + left, dx: x0 + 288pt, dy: 28pt)[
      #rect(width: 140pt, height: sy - 28pt, fill: rgb("#F8E8E8"), stroke: none)
    ]

    // Sea surface
    #place(top + left)[
      #line(start: (20pt, sy), end: (476pt, sy), stroke: 1.5pt + navy)
    ]
    #place(top + left, dx: 20pt, dy: sy)[
      #rect(width: 456pt, height: 14pt, fill: rgb("#DCE6EE"), stroke: none)
    ]

    // Firing ship on far left
    #place(top + left)[
      #polygon(
        fill: navy,
        stroke: none,
        (16pt, sy), (20pt, sy - 9pt), (38pt, sy - 9pt), (42pt, sy),
      )
      #rect(width: 8pt, height: 6pt, fill: navy)
    ]
    #place(top + left, dx: 12pt, dy: sy + 3pt)[
      #text(font: font-sans, size: 6.3pt, weight: "bold", fill: navy)[开火舰]
    ]

    // Flat trajectory (Close-Mid range -> hits belt)
    #place(top + left)[
      #curve(
        fill: none,
        stroke: (paint: crimson, thickness: 1.4pt),
        curve.move((36pt, sy - 9pt)),
        curve.quad((86pt, sy - 28pt), (132pt, sy - 6pt)),
      )
      #polygon(fill: crimson, stroke: none, (132pt, sy - 6pt), (126pt, sy - 10pt), (127pt, sy - 4pt))
    ]

    // Medium trajectory (Immunity zone -> bounces/shatters on belt & deck)
    #place(top + left)[
      #curve(
        fill: none,
        stroke: (paint: ok-green, thickness: 1.4pt, dash: "dashed"),
        curve.move((36pt, sy - 9pt)),
        curve.quad((150pt, sy - 54pt), (254pt, sy - 9pt)),
      )
      #polygon(fill: ok-green, stroke: none, (254pt, sy - 9pt), (247pt, sy - 13pt), (250pt, sy - 15pt))
    ]

    // Long plunging trajectory (Far range -> hits deck)
    #place(top + left)[
      #curve(
        fill: none,
        stroke: (paint: crimson, thickness: 1.4pt),
        curve.move((36pt, sy - 9pt)),
        curve.quad((238pt, sy - 92pt), (398pt, sy - 12pt)),
      )
      #polygon(fill: crimson, stroke: none, (398pt, sy - 12pt), (392pt, sy - 18pt), (398pt, sy - 19pt))
    ]

    // Target hull icons in each zone
    #for tx in (134pt, 256pt, 396pt) {
      place(top + left)[
        #polygon(
          fill: slate,
          stroke: 0.6pt + navy,
          (tx, sy), (tx + 3pt, sy - 10pt), (tx + 18pt, sy - 10pt), (tx + 21pt, sy),
        )
      ]
    }

    // Zone titles
    #place(top + left, dx: x0 + 8pt, dy: 34pt)[
      #box(width: 122pt)[
        #align(center)[
          #text(font: font-sans, size: 7.4pt, weight: "bold", fill: crimson)[近中距 · 平射穿带区]
          #v(0.15em)
          #text(font: font-sans, size: 6.5pt, fill: ink)[落角小（< 12°）\ 检定【舷侧主装甲带】\ 主装可被击穿核心区]
        ]
      ]
    ]
    #place(top + left, dx: x0 + 144pt, dy: 34pt)[
      #box(width: 138pt)[
        #align(center)[
          #text(font: font-sans, size: 7.4pt, weight: "bold", fill: ok-green)[免疫区（Immunity Zone）]
          #v(0.15em)
          #text(font: font-sans, size: 6.5pt, fill: ink)[落角中等（12°–20°）\ 主装够厚 / 落角不够陡\ 穿甲弹难破核心区]
        ]
      ]
    ]
    #place(top + left, dx: x0 + 294pt, dy: 34pt)[
      #box(width: 128pt)[
        #align(center)[
          #text(font: font-sans, size: 7.4pt, weight: "bold", fill: crimson)[远距 · 吊射穿甲板区]
          #v(0.15em)
          #text(font: font-sans, size: 6.5pt, fill: ink)[落角陡峭（> 20°）\ 检定【水平装甲甲板】\ 易发生贯顶命中核心区]
        ]
      ]
    ]

    // Range axis labels
    #place(top + left, dx: x0 + 8pt, dy: 146pt)[
      #box(width: 122pt)[#align(center)[#text(font: font-mono, size: 7pt, fill: muted)[1–10 格（≈ 1k–10k yd）]]]
    ]
    #place(top + left, dx: x0 + 144pt, dy: 146pt)[
      #box(width: 138pt)[#align(center)[#text(font: font-mono, size: 7pt, fill: ok-green, weight: "bold")[11–17 格（例：356mm 对抗 356mm）]]]
    ]
    #place(top + left, dx: x0 + 294pt, dy: 146pt)[
      #box(width: 128pt)[#align(center)[#text(font: font-mono, size: 7pt, fill: muted)[18–24+ 格（≥ 18k yd）]]]
    ]
  ]
}
