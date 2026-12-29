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

function weatherGlyph(weather: WeatherKind, timeOfDay: "Day" | "Twilight" | "Night"): string {
  if (timeOfDay === "Night" || weather === "Night") return "☾";
  switch (weather) {
    case "Clear":
      return timeOfDay === "Twilight" ? "◐" : "☀";
    case "LightMist":
      return "≡";
    case "DenseFog":
      return "▓";
    case "Rain":
      return "⛆";
    case "Rough":
      return "≈";
    default:
      return "☀";
  }
}

function formatSignedPct(mod: number): string {
  const pct = Math.round(mod * 100);
  return pct > 0 ? `+${pct}%` : `${pct}%`;
}

function WeatherSceneBackdrop({
  weather,
  timeOfDay,
  className,
}: {
  weather: WeatherKind;
  timeOfDay: "Day" | "Twilight" | "Night";
  className: string;
}) {
  return (
    <div
      className={`turn-wx-scene ${className}`}
      data-time={timeOfDay}
      data-weather={weather}
      aria-hidden="true"
    >
      <div className="turn-wx-sky-glow" />
      {timeOfDay === "Night" && <div className="turn-wx-stars" />}
      {(weather === "LightMist" || weather === "DenseFog") && (
        <div className={`turn-wx-fog ${weather === "DenseFog" ? "dense" : ""}`} />
      )}
      {weather === "Rain" && <div className="turn-wx-rain" />}
      {weather === "Rough" && <div className="turn-wx-waves" />}
    </div>
  );
}

export const TurnWeatherOverlay: React.FC<TurnWeatherOverlayProps> = ({
  transition,
  dict,
}) => {
  const { prev, curr, weatherChanged, timeChanged, windChanged } = transition;
  const currFx = computeCombinedWeatherEffects(curr.weather, curr.timeOfDay);
  const prevFx = prev ? computeCombinedWeatherEffects(prev.weather, prev.timeOfDay) : null;
  const isTransition = prev !== null && prevFx !== null;

  const badgeText = !isTransition
    ? dict.turnWeatherBanner.openingTag
    : weatherChanged
      ? dict.turnWeatherBanner.shiftedTag
      : timeChanged
        ? dict.turnWeatherBanner.timeChangedTag
        : windChanged
          ? dict.turnWeatherBanner.windChangedTag
          : dict.turnWeatherBanner.persistedTag;

  const badgeClass =
    weatherChanged || timeChanged
      ? "shifted"
      : !isTransition
        ? "opening"
        : "steady";

  const airOpsShort =
    !currFx.allowCarrierLaunch && !currFx.allowFloatplaneLaunch
      ? dict.metAirOps.grounded
      : !currFx.allowCarrierLaunch || !currFx.allowTorpedoPlanes
        ? dict.metAirOps.restricted
        : dict.metAirOps.open;

  const fmtWind = (dir: number, strength: number) =>
    `${dict.bearings[String(dir)] ?? dir} ${"▮".repeat(Math.max(1, Math.min(3, strength || 1)))}`;

  const turnHeader = isTransition
    ? `${dict.turnWeatherBanner.turnBadge.replace("{turn}", String(prev.turn))} ➜ ${dict.turnWeatherBanner.turnBadge.replace("{turn}", String(curr.turn))}`
    : dict.turnWeatherBanner.turnBadge.replace("{turn}", String(curr.turn));

  return (
    <div className="turn-wx-overlay" role="status" aria-live="polite">
      <div className={`turn-wx-card ${isTransition ? "is-transition" : "is-opening"}`}>
        <div className="turn-wx-stage">
          {isTransition ? (
            <>
              <WeatherSceneBackdrop
                weather={prevFx.effectiveWeather}
                timeOfDay={prevFx.effectiveTime}
                className="prev"
              />
              <WeatherSceneBackdrop
                weather={currFx.effectiveWeather}
                timeOfDay={currFx.effectiveTime}
                className="curr"
              />
              <div className="turn-wx-wipe-bar" aria-hidden="true" />
            </>
          ) : (
            <WeatherSceneBackdrop
              weather={currFx.effectiveWeather}
              timeOfDay={currFx.effectiveTime}
              className="opening"
            />
          )}

          <div className="turn-wx-content">
            <div className="turn-wx-top">
              <span className="turn-wx-turn">{turnHeader}</span>
              <span className={`turn-wx-badge ${badgeClass}`}>{badgeText}</span>
            </div>

            {isTransition ? (
              <div className="turn-wx-transition-row">
                <div className="turn-wx-state prev">
                  <div className="turn-wx-state-cap">{dict.turnWeatherBanner.prevLabel}</div>
                  <div className="turn-wx-state-main">
                    <span className="turn-wx-glyph">
                      {weatherGlyph(prevFx.effectiveWeather, prevFx.effectiveTime)}
                    </span>
                    <span>
                      {dict.timeOfDay[prevFx.effectiveTime] ?? prevFx.effectiveTime} ·{" "}
                      {dict.weather[prevFx.effectiveWeather] ?? prevFx.effectiveWeather}
                    </span>
                  </div>
                  <div className="turn-wx-state-wind">{fmtWind(prev.windDir, prev.windStrength)}</div>
                </div>
                <span className="turn-wx-arrow" aria-hidden="true">➜</span>
                <div className="turn-wx-state curr">
                  <div className="turn-wx-state-cap">{dict.turnWeatherBanner.currLabel}</div>
                  <div className="turn-wx-state-main">
                    <span className="turn-wx-glyph">
                      {weatherGlyph(currFx.effectiveWeather, currFx.effectiveTime)}
                    </span>
                    <span>
                      {dict.timeOfDay[currFx.effectiveTime] ?? currFx.effectiveTime} ·{" "}
                      {dict.weather[currFx.effectiveWeather] ?? currFx.effectiveWeather}
                    </span>
                  </div>
                  <div className="turn-wx-state-wind">{fmtWind(curr.windDir, curr.windStrength)}</div>
                </div>
              </div>
            ) : (
              <div className="turn-wx-opening-main">
                <span className="turn-wx-big-glyph">
                  {weatherGlyph(currFx.effectiveWeather, currFx.effectiveTime)}
                </span>
                <div>
                  <div className="turn-wx-opening-title">
                    {dict.timeOfDay[currFx.effectiveTime] ?? currFx.effectiveTime} ·{" "}
                    {dict.weather[currFx.effectiveWeather] ?? currFx.effectiveWeather}
                  </div>
                  <div className="turn-wx-state-wind">{fmtWind(curr.windDir, curr.windStrength)}</div>
                </div>
              </div>
            )}

            <div className="turn-wx-summary">
              <span>
                {dict.turnWeatherBanner.summaryVis.replace("{val}", `${currFx.baseVisHex}${dict.hexUnit}`)}
              </span>
              <span>
                {dict.turnWeatherBanner.summaryGun.replace("{val}", formatSignedPct(currFx.gunAccMod))}
              </span>
              <span>
                {dict.turnWeatherBanner.summaryAir.replace("{val}", airOpsShort)}
              </span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
