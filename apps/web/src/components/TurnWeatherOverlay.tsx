import React from "react";
import type { WeatherKind } from "@som/protocol";
import {
  computeCombinedWeatherEffects,
  type TurnWeatherTransitionState,
} from "../canvas/tacticalPreview";
import type { TranslationDict } from "../i18n";

interface TurnWeatherOverlayProps {
  transition: TurnWeatherTransitionState;
  dict: TranslationDict;
}

const TIME_EN: Record<"Day" | "Twilight" | "Night", string> = {
  Day: "DAYTIME",
  Twilight: "TWILIGHT",
  Night: "NIGHT",
};

const WEATHER_EN: Record<WeatherKind, string> = {
  Clear: "CLEAR",
  LightMist: "LIGHT MIST",
  DenseFog: "DENSE FOG",
  Rain: "RAIN",
  Rough: "ROUGH SEAS",
  Night: "NIGHT",
};

function formatRound(turn: number): string {
  return String(turn).padStart(2, "0");
}

function formatStateTag(localized: string, en: string): string {
  return localized.toUpperCase() === en ? en : `${localized} / ${en}`;
}

export const TurnWeatherOverlay: React.FC<TurnWeatherOverlayProps> = ({
  transition,
  dict,
}) => {
  const { prev, curr } = transition;
  const currFx = computeCombinedWeatherEffects(curr.weather, curr.timeOfDay);
  const prevFx = prev ? computeCombinedWeatherEffects(prev.weather, prev.timeOfDay) : null;
  const isTransition = prev !== null && prevFx !== null;

  return (
    <div className="turn-wx-overlay" role="status" aria-live="polite">
      <div className={`turn-wx-stage ${isTransition ? "is-transition" : "is-opening"}`}>
        <div className="turn-wx-frame" aria-hidden="true">
          <div className="turn-wx-scanlines" />
          <div className="turn-wx-inner-border" />
          <div className="turn-wx-ticks top" />
          <div className="turn-wx-ticks bottom" />
          <span className="turn-wx-bracket tr" />
          <span className="turn-wx-bracket bl" />
        </div>

        {isTransition && (
          <>
            <div className="turn-wx-ghost" aria-hidden="true" />
            <div className="turn-wx-trails right" aria-hidden="true">
              <span className="trail t1 amber" />
              <span className="trail t2 cyan" />
              <span className="trail t3 amber" />
              <span className="trail t4 cyan" />
            </div>
            <div className="turn-wx-trails left" aria-hidden="true">
              <span className="trail t1 amber" />
              <span className="trail t2 cyan" />
              <span className="trail t3 amber" />
              <span className="trail t4 cyan" />
            </div>
            <svg className="turn-wx-spark" viewBox="0 0 28 28" aria-hidden="true">
              <g shapeRendering="crispEdges">
                <rect x="13" y="1" width="2" height="26" fill="#f59e0b" />
                <rect x="1" y="13" width="26" height="2" fill="#f59e0b" />
                <rect x="6" y="6" width="3" height="3" fill="#f59e0b" />
                <rect x="19" y="6" width="3" height="3" fill="#f59e0b" />
                <rect x="6" y="19" width="3" height="3" fill="#f59e0b" />
                <rect x="19" y="19" width="3" height="3" fill="#f59e0b" />
                <rect x="11" y="11" width="6" height="6" fill="#fff6e5" />
                <rect x="12" y="12" width="4" height="4" fill="#ffffff" />
              </g>
            </svg>
          </>
        )}

        <div className="turn-wx-content">
          {isTransition && prev && prevFx ? (
            <>
              <div className="turn-wx-slot prev">
                <div className="turn-wx-tag prev">
                  ■ {formatStateTag(dict.turnWeatherBanner.prevLabel, "OLD STATE")}
                </div>
                <div className="turn-wx-title prev">
                  【{dict.timeOfDay[prevFx.effectiveTime] ?? prevFx.effectiveTime} ・{" "}
                  {dict.weather[prevFx.effectiveWeather] ?? prevFx.effectiveWeather}】
                </div>
                <div className="turn-wx-sub prev">
                  {TIME_EN[prevFx.effectiveTime]} ・ {WEATHER_EN[prevFx.effectiveWeather]}
                </div>
                <div className="turn-wx-footer prev">
                  STATUS: ARCHIVED // ROUND {formatRound(prev.turn)}
                </div>
              </div>

              <div className="turn-wx-arrow-wrap" aria-hidden="true">
                <svg className="turn-wx-pixel-arrow" width="36" height="16" viewBox="0 0 36 16">
                  <g shapeRendering="crispEdges">
                    {/* Amber pixel tail accents */}
                    <rect x="0" y="6" width="3" height="4" fill="#f08724" />
                    <rect x="3" y="5" width="2" height="6" fill="#f59e0b" />
                    {/* White glowing shaft */}
                    <rect x="5" y="6" width="19" height="4" fill="#ffffff" />
                    {/* Pixel arrowhead */}
                    <rect x="24" y="2" width="3" height="12" fill="#f08724" />
                    <rect x="27" y="4" width="3" height="8" fill="#ffffff" />
                    <rect x="30" y="6" width="3" height="4" fill="#ffffff" />
                    <rect x="33" y="7" width="3" height="2" fill="#f08724" />
                  </g>
                </svg>
              </div>

              <div className="turn-wx-slot curr">
                <div className="turn-wx-tag curr">
                  ■ {formatStateTag(dict.turnWeatherBanner.currLabel, "NEW STATE")}
                </div>
                <div className="turn-wx-title curr">
                  【{dict.timeOfDay[currFx.effectiveTime] ?? currFx.effectiveTime} ・{" "}
                  {dict.weather[currFx.effectiveWeather] ?? currFx.effectiveWeather}】
                </div>
                <div className="turn-wx-sub curr">
                  {TIME_EN[currFx.effectiveTime]} ・ {WEATHER_EN[currFx.effectiveWeather]}
                </div>
                <div className="turn-wx-footer curr">
                  PHASE: CONFIRMED // ROUND {formatRound(curr.turn)} LOCKED
                </div>
              </div>
            </>
          ) : (
            <div className="turn-wx-slot opening">
              <div className="turn-wx-tag curr">
                ■ {formatStateTag(dict.turnWeatherBanner.openingTag, "OPENING")}
              </div>
              <div className="turn-wx-title curr">
                【{dict.timeOfDay[currFx.effectiveTime] ?? currFx.effectiveTime} ・{" "}
                {dict.weather[currFx.effectiveWeather] ?? currFx.effectiveWeather}】
              </div>
              <div className="turn-wx-sub curr">
                {TIME_EN[currFx.effectiveTime]} ・ {WEATHER_EN[currFx.effectiveWeather]}
              </div>
              <div className="turn-wx-footer curr">
                PHASE: CONFIRMED // ROUND {formatRound(curr.turn)} LOCKED
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
