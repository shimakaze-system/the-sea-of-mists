#import "template.typ": *

#show: rulebook.with(
  title: "迷雾之海",
  subtitle: "战间期军舰战术海战战棋规则书",
  version: "v0.1.0-draft",
)

#cover-page(
  title: "迷雾之海",
  en-title: "THE SEA OF MISTS",
  subtitle: "战间期军舰战术海战战棋 · 正式规则书",
  version: "v0.1.0-draft",
  date: "2026-12-28",
  summary: [
    《迷雾之海》是一款数字端优先、基于六角格与全同步（WEGO）子脉冲结算的战间期（1920s–1930s）架空写实海战战术战棋。在尚无雷达的时代，玩家作为分舰队指挥官率领 4–10 艘战列舰、战列巡洋舰、巡洋舰、驱逐舰与早期实验型航空母舰，穿梭于动态海雾、骤雨、夜幕与漂移烟幕之中，凭借有限的指挥点（CP）临机决断、发动多舰协同鱼雷齐射、抢占“T 字头”并控距利用免疫区——同时直面真实海战中残酷的高方差暴击与弹药库殉爆。
  ],
)

// Table of Contents
#page(
  header: none,
)[
  #v(0.5em)
  #text(font: font-sans, size: 8.5pt, fill: brass, weight: "bold", tracking: 0.14em)[CONTENTS]
  #v(0.2em)
  #text(font: font-sans, size: 18pt, fill: navy, weight: "bold")[目录]
  #v(0.35em)
  #line(length: 100%, stroke: 1.6pt + navy)
  #v(-0.55em)
  #line(length: 20%, stroke: 1.6pt + brass)
  #v(0.6em)
  #outline(title: none, depth: 2, indent: 1.2em)
  #v(1.2em)
  #design-note("阅读指南")[
    本规则书面向规则评审与数字引擎开发双重读者：#strong[核心规则框]定义具有约束力的玩法逻辑，#strong[结算公式框]给出可直接编码的数值骨架，#strong[战术范例框]展示具体局面下的执行与博弈。v0.1 版本聚焦于#strong[单局战术遭遇战（人机 PvE 与双人 PvP）]，不包含跨局战役层持久化内容；潜艇（SS）仅在附录预留规则接口。
  ]
]

#include "chapters/01-overview.typ"
#include "chapters/02-turn-and-cp.typ"
#include "chapters/03-mist-and-weather.typ"
#include "chapters/04-movement.typ"
#include "chapters/05-gunnery-and-damage.typ"
#include "chapters/06-torpedoes-and-aviation.typ"
#include "chapters/07-refit-and-scenarios.typ"
#include "chapters/08-appendix-prototypes.typ"
