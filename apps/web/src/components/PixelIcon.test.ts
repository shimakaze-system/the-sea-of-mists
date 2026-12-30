import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import React from "react";
import { PIXEL_ICON_NAMES, PIXEL_ICON_RECTS, PixelIcon, weatherToPixelIcon } from "./PixelIcon";

describe("PixelIcon", () => {
  it("renders every icon name as crispEdges integer rect SVG", () => {
    for (const name of PIXEL_ICON_NAMES) {
      expect(PIXEL_ICON_RECTS[name].length).toBeGreaterThan(0);
      const html = renderToStaticMarkup(React.createElement(PixelIcon, { name, size: 12 }));
      expect(html).toContain('shape-rendering="crispEdges"');
      expect(html).toContain('viewBox="0 0 12 12"');
      expect(html).toContain("<rect");
      expect(html).not.toContain("<path");
      expect(html).not.toContain("<circle");
    }
  });

  it("maps weather and time of day to the expected pixel icons", () => {
    expect(weatherToPixelIcon("Clear", "Day")).toBe("sun");
    expect(weatherToPixelIcon("Clear", "Twilight")).toBe("twilight");
    expect(weatherToPixelIcon("Clear", "Night")).toBe("moon");
    expect(weatherToPixelIcon("Night", "Day")).toBe("moon");
    expect(weatherToPixelIcon("LightMist", "Day")).toBe("mist");
    expect(weatherToPixelIcon("DenseFog", "Day")).toBe("fog");
    expect(weatherToPixelIcon("Rain", "Day")).toBe("rain");
    expect(weatherToPixelIcon("Rough", "Day")).toBe("rough");
  });
});
