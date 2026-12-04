/**
 * What the Video Studio says before and at the start of a production (#334):
 * the one-instruction picker names each brand as the rest of the app does, so
 * a brand nobody has named yet reads "Your brand" rather than a blank option,
 * and the intro shown before pairing lists what the Studio does today. Both
 * are rendered to HTML as the server renders them, with the app's brands and
 * the Studio's API given by stand-ins.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

const app = vi.hoisted(() => ({
  brands: [] as { id: string; name: string }[],
  selectedBrandId: null as string | null,
  defaultBrandId: null as string | null,
}));

vi.mock("@/components/app/AppContext", () => ({ useApp: () => app }));
vi.mock("@/components/studio/workspace", () => ({ useStudioApi: () => ({}) }));

const { ProductionPickerAutopilot } = await import("@/components/studio/ProductionPickerAutopilot");
const { StudioIntro } = await import("@/components/studio/StudioIntro");

/** The brand field's options only: the picker has other fields with options of their own, such as the length. */
const options = (html: string) => {
  const brand = /<select id="[^"]*-brand"[^>]*>([\s\S]*?)<\/select>/.exec(html);
  expect(brand, "the brand field").not.toBeNull();
  return [...brand![1].matchAll(/<option value="([^"]*)"[^>]*>([^<]*)<\/option>/g)].map(([, value, label]) => ({ value, label }));
};

describe("the one-instruction picker's brand field (#334)", () => {
  it("names a brand that has no name yet as \"Your brand\", and a named one by its name", () => {
    app.brands = [
      { id: "default", name: "" },
      { id: "brand-2", name: "Northwind Coffee" },
    ];
    app.defaultBrandId = "default";
    const html = renderToStaticMarkup(createElement(ProductionPickerAutopilot, { onCreated: () => {} }));
    expect(options(html)).toEqual([
      { value: "default", label: "Your brand" },
      { value: "brand-2", label: "Northwind Coffee" },
    ]);
  });

  it("names a brand whose name is only spaces as \"Your brand\" too", () => {
    app.brands = [{ id: "default", name: "   " }];
    const html = renderToStaticMarkup(createElement(ProductionPickerAutopilot, { onCreated: () => {} }));
    expect(options(html)).toEqual([{ value: "default", label: "Your brand" }]);
  });
});

describe("the Studio intro before pairing (#334)", () => {
  it("lists making a video from one instruction and both export profiles as working today", () => {
    const html = renderToStaticMarkup(createElement(StudioIntro));
    const works = html.slice(html.indexOf("Works today"), html.indexOf("Not built yet"));
    expect(works).toContain("Make a first video from one instruction");
    expect(works).toContain("Instagram&#x27;s Reel requirements");
    expect(works).toContain("1920 × 1080 YouTube profile");
    expect(html).toContain("and Claude Code to make a video from one instruction");
  });
});
