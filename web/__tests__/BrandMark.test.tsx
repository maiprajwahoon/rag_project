import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { BrandMark } from "@/components/BrandMark";

describe("BrandMark", () => {
  it("renders the exact solid four-point star path from app/icon.svg", () => {
    const iconSvg = readFileSync(resolve(process.cwd(), "app/icon.svg"), "utf8");
    const pathMatch = iconSvg.match(/d="([^"]+)"/);
    expect(pathMatch?.[1]).toBeTruthy();

    const { container } = render(<BrandMark />);
    const svg = container.querySelector("svg");
    const path = container.querySelector("svg path");

    expect(svg?.getAttribute("viewBox")).toBe("0 0 64 64");
    expect(path?.getAttribute("d")).toBe(pathMatch?.[1]);
    expect(path?.getAttribute("fill")).toBe("currentColor");
    expect(path?.getAttribute("stroke")).toBeNull();
  });
});
