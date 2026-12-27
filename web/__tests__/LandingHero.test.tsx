import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { LandingHero } from "@/components/LandingHero";

describe("LandingHero", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("renders looping background cat video with Meow Doc pixel typography and minimal CTAs", () => {
    const playSpy = vi
      .spyOn(HTMLMediaElement.prototype, "play")
      .mockResolvedValue(undefined);

    const { container } = render(
      <LandingHero
        onEnterWorkspace={vi.fn()}
        themePreference="system"
        onCycleTheme={vi.fn()}
      />
    );

    const video = container.querySelector("video");
    expect(video).not.toBeNull();
    expect(video?.getAttribute("src")).toBe("/videos/meow-cat-loop.mp4");
    expect(video?.hasAttribute("loop")).toBe(true);
    expect(video?.muted).toBe(true);
    expect(video?.hasAttribute("playsinline")).toBe(true);
    expect(playSpy).toHaveBeenCalled();

    const heading = screen.getByRole("heading", { level: 1 });
    expect(heading.textContent).toContain("MEOW");
    expect(heading.textContent).toContain("DOC");
    expect(heading.className).toContain("font-pixel");

    expect(screen.getByRole("button", { name: "Get Started" })).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Open Study Mode" })
    ).toBeInTheDocument();
  });

  it("navigates into uploads or study workspace on click", () => {
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
    const onEnter = vi.fn();

    render(
      <LandingHero
        onEnterWorkspace={onEnter}
        themePreference="light"
        onCycleTheme={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "Get Started" }));
    expect(onEnter).toHaveBeenCalledWith("uploads");

    fireEvent.click(screen.getByRole("button", { name: "Open Study Mode" }));
    expect(onEnter).toHaveBeenCalledWith("study");
  });

  it("pauses background video when prefers-reduced-motion is enabled", () => {
    vi.stubGlobal(
      "matchMedia",
      vi.fn().mockImplementation((query: string) => ({
        matches: query.includes("prefers-reduced-motion"),
        media: query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      }))
    );
    const pauseSpy = vi
      .spyOn(HTMLMediaElement.prototype, "pause")
      .mockImplementation(() => {});

    render(
      <LandingHero
        onEnterWorkspace={vi.fn()}
        themePreference="dark"
        onCycleTheme={vi.fn()}
      />
    );

    expect(pauseSpy).toHaveBeenCalled();
  });
});
