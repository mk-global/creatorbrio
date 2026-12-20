/**
 * What the Video Studio says before and at the start of a production (#334):
 * the one-instruction picker names each brand as the rest of the app does, so
 * a brand nobody has named yet reads "Your brand" rather than a blank option,
 * and the intro shown before pairing lists what the Studio does today. Both
 * are rendered to HTML as the server renders them, with the app's brands and
 * the Studio's API given by stand-ins.
 */
import { createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const app = vi.hoisted(() => ({
  brands: [] as { id: string; name: string }[],
  selectedBrandId: null as string | null,
  defaultBrandId: null as string | null,
}));
const studio = vi.hoisted(() => ({ started: [] as Array<Record<string, unknown>>, refuse: null as null | { status: number; code: string; message: string }, errorClass: async () => (await import("@/lib/video/studio/api")).StudioApiError }));
// The source library's collections as the start form's hook answers (#494); synthetic titles only.
const library = vi.hoisted(() => ({ state: { status: "ready", collections: [] } as { status: string; collections?: Array<{ id: string; title: string; mediaIds: string[]; rights: { use: string } }> } }));
// A stand-in for React's state, so the picker's own handlers can be called one render after another without a browser (as
// tests/studio-outline.test.ts calls the Outline's): each call of the component reads the values in the order it asked for them.
const hooks = vi.hoisted(() => ({ values: [] as unknown[], next: 0, stateful: false }));

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return {
    ...actual,
    useState: (initial: unknown) => {
      if (!hooks.stateful) return (actual.useState as (i: unknown) => unknown)(initial);
      const k = hooks.next++;
      if (!(k in hooks.values)) hooks.values[k] = typeof initial === "function" ? (initial as () => unknown)() : initial;
      return [hooks.values[k], (v: unknown) => (hooks.values[k] = typeof v === "function" ? (v as (x: unknown) => unknown)(hooks.values[k]) : v)];
    },
    useId: () => (hooks.stateful ? "pk" : actual.useId()),
  };
});
vi.mock("@/components/app/AppContext", () => ({ useApp: () => app }));
vi.mock("@/components/studio/useSourceCollections", () => ({ useSourceCollections: () => library.state }));
vi.mock("@/components/studio/workspace", () => ({
  useStudioApi: () => ({
    startAutopilot: async (request: Record<string, unknown>) => {
      studio.started.push(request);
      if (studio.refuse) throw new (await studio.errorClass())(studio.refuse.status, studio.refuse.code, studio.refuse.message);
      return { productionId: "auto-1" };
    },
  }),
}));

const { COLLECTION_REFUSED, DEFAULT_LENGTH, LENGTHS, lengthFor, ProductionPickerAutopilot } = await import("@/components/studio/ProductionPickerAutopilot");
const { durationRange, NEW_PRODUCTION_FORMATS } = await import("@/lib/video/production/new-production");
const { MAX_NARRATION_CHARACTERS } = await import("@/lib/video/autopilot/budget-limits");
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

describe("the one-instruction picker's length field (#345)", () => {
  it("offers, for each format, only lengths the server accepts for it, each once", () => {
    expect(Object.keys(LENGTHS).sort()).toEqual(Object.keys(NEW_PRODUCTION_FORMATS).sort());
    for (const [format, offered] of Object.entries(LENGTHS)) {
      const range = durationRange(format as keyof typeof NEW_PRODUCTION_FORMATS);
      expect(offered.length, format).toBeGreaterThan(0);
      for (const { seconds, label } of offered) {
        expect(seconds, `${format}: ${label}`).toBeGreaterThanOrEqual(range.min);
        expect(seconds, `${format}: ${label}`).toBeLessThanOrEqual(range.max);
      }
      // Each is offered once, and named by what it is.
      expect(new Set(offered.map((l) => l.seconds)).size, format).toBe(offered.length);
    }
  });

  it("renders the first format's lengths as the options of its length field, in order", () => {
    app.brands = [{ id: "default", name: "Brand" }];
    const html = renderToStaticMarkup(createElement(ProductionPickerAutopilot, { onCreated: () => {} }));
    const field = /<select id="[^"]*-length"[^>]*>([\s\S]*?)<\/select>/.exec(html);
    expect(field, "the length field").not.toBeNull();
    const shown = [...field![1].matchAll(/<option value="([^"]*)"[^>]*>([^<]*)<\/option>/g)].map(([, value, label]) => ({ seconds: Number(value), label }));
    // The picker starts on YouTube.
    expect(shown).toEqual(LENGTHS.youtube);
  });
});

describe("the picker's length options (#345)", () => {
  it("lists each format's lengths shortest first and starts on that format's default, which is one of them", () => {
    for (const [format, offered] of Object.entries(LENGTHS)) {
      const seconds = offered.map((l) => l.seconds);
      expect(seconds, format).toEqual([...seconds].sort((a, b) => a - b));
      expect(seconds, format).toContain(DEFAULT_LENGTH[format as keyof typeof LENGTHS]);
    }
  });

  it("shows the default as the length field's value for a person who chose nothing", () => {
    app.brands = [{ id: "default", name: "Brand" }];
    const html = renderToStaticMarkup(createElement(ProductionPickerAutopilot, { onCreated: () => {} }));
    const field = /<select id="[^"]*-length"[^>]*>([\s\S]*?)<\/select>/.exec(html)![1];
    expect([...field.matchAll(/<option value="(\d+)"( selected="")?/g)].filter((m) => m[2]).map((m) => Number(m[1]))).toEqual([DEFAULT_LENGTH.youtube]);
  });

  it("keeps a chosen length while the other format offers it and falls back to that format's default when it does not", () => {
    expect(lengthFor("youtube", null)).toBe(180);
    expect(lengthFor("instagram-reel", null)).toBe(60);
    // 60 seconds is offered by both, so the choice carries over.
    expect(lengthFor("youtube", 60)).toBe(60);
    expect(lengthFor("instagram-reel", 60)).toBe(60);
    // 5 minutes is not a Reel length, nor are 30 seconds or 90 seconds a YouTube length offered here.
    expect(lengthFor("instagram-reel", 300)).toBe(60);
    expect(lengthFor("youtube", 30)).toBe(180);
    expect(lengthFor("youtube", 90)).toBe(180);
  });
});

/** The first element in a returned tree that a test accepts, without rendering it. */
function find(node: ReactNode, accept: (props: Record<string, unknown>, type: unknown) => boolean): ReactElement<Record<string, unknown>> | null {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = find(child, accept);
      if (found) return found;
    }
    return null;
  }
  if (!isValidElement<Record<string, unknown>>(node)) return null;
  if (accept(node.props, node.type)) return node;
  return find(node.props.children as ReactNode, accept);
}

describe("what the picker sends (#345)", () => {
  /** One render of the picker with the values its earlier renders left; the handlers a person's input would call are on the tree. */
  const render = () => {
    hooks.next = 0;
    return ProductionPickerAutopilot({ onCreated: () => {} }) as ReactNode;
  };
  const lengthField = (tree: ReactNode) => find(tree, (p) => typeof p.id === "string" && p.id.endsWith("-length") && "value" in p)!;
  const shown = () => lengthField(render()).props.value as number;
  const chooseLength = (seconds: number) => (lengthField(render()).props.onChange as (e: unknown) => void)({ target: { value: String(seconds) } });
  const chooseFormat = (format: string) => (find(render(), (p) => p.type === "radio" && p.value === format)!.props.onChange as () => void)();
  const send = async () => {
    const tree = render();
    (find(tree, (p) => p.name === undefined && typeof p.onChange === "function" && typeof p.rows === "number")!.props.onChange as (e: unknown) => void)({ target: { value: "Explain why morning light helps you sleep" } });
    await (find(render(), (_p, type) => type === "form")!.props.onSubmit as (e: unknown) => Promise<void>)({ preventDefault: () => {} });
    return studio.started.at(-1)!;
  };

  beforeEach(() => {
    hooks.stateful = true;
    hooks.values = [];
    studio.started = [];
    app.brands = [{ id: "default", name: "Brand" }];
    app.defaultBrandId = "default";
    return () => {
      hooks.stateful = false;
    };
  });

  it("sends the format's default length when none was chosen", async () => {
    expect(shown()).toBe(180);
    expect(await send()).toMatchObject({ format: "youtube", durationSeconds: 180, brandId: "default" });
  });

  it("sends the length the person chose", async () => {
    chooseLength(300);
    expect(shown()).toBe(300);
    expect(await send()).toMatchObject({ format: "youtube", durationSeconds: 300 });
  });

  it("sends the Reel's default when the format changes to one that does not offer the chosen length, and what the field shows is what is sent", async () => {
    chooseLength(300);
    chooseFormat("instagram-reel");
    expect(shown()).toBe(60);
    expect(await send()).toMatchObject({ format: "instagram-reel", durationSeconds: 60 });
  });

  it("keeps a chosen length the new format offers", async () => {
    chooseLength(60);
    chooseFormat("instagram-reel");
    expect(shown()).toBe(60);
    chooseLength(90);
    chooseFormat("youtube");
    expect(shown()).toBe(180);
    expect(await send()).toMatchObject({ format: "youtube", durationSeconds: 180 });
  });

  it("sends a Reel length the person chose", async () => {
    chooseFormat("instagram-reel");
    chooseLength(30);
    expect(await send()).toMatchObject({ format: "instagram-reel", durationSeconds: 30 });
  });

  // The narration budget (#348): empty is a silent video, a whole number of characters is the cap, anything else is refused before anything is sent.
  const narrationField = (tree: ReactNode) => find(tree, (p) => typeof p.id === "string" && p.id.endsWith("-narration") && "value" in p)!;
  const typeNarration = (value: string) => (narrationField(render()).props.onChange as (e: unknown) => void)({ target: { value } });

  it("sends no narration budget when the field is empty, so the video is silent", async () => {
    expect(narrationField(render()).props.value).toBe("");
    expect(narrationField(render()).props.placeholder).toBe("None: a silent video");
    expect(await send()).not.toHaveProperty("narrationCharacters");
  });

  it("sends the narration budget the person typed, in characters", async () => {
    typeNarration(" 12000 ");
    expect(await send()).toMatchObject({ narrationCharacters: 12_000 });
  });

  it("refuses a narration budget that is not a whole number of characters in range, and sends nothing", async () => {
    for (const value of ["0", "1.5", "lots", String(MAX_NARRATION_CHARACTERS + 1)]) {
      typeNarration(value);
      const before = studio.started.length;
      await send().catch(() => undefined);
      expect(studio.started.length, value).toBe(before);
      expect(JSON.stringify(render()), value).toContain("The narration budget is a whole number of characters");
    }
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

describe("the one-instruction picker's Source field (#494)", () => {
  const render = () => {
    hooks.next = 0;
    return ProductionPickerAutopilot({ onCreated: () => {} }) as ReactNode;
  };
  /** The form's submit is fire-and-forget (`void submit(e)`), so a refusal is handled a few ticks after the submit returns. */
  const settled = () => new Promise((resolve) => setTimeout(resolve, 0));
  const sourceField = (tree: ReactNode) => find(tree, (p) => typeof p.id === "string" && p.id.endsWith("-source") && "value" in p)!;
  const chooseSource = (id: string) => (sourceField(render()).props.onChange as (e: unknown) => void)({ target: { value: id } });
  const send = async () => {
    (find(render(), (p) => typeof p.onChange === "function" && typeof p.rows === "number")!.props.onChange as (e: unknown) => void)({ target: { value: "Explain what happens in the first scene" } });
    await (find(render(), (_p, type) => type === "form")!.props.onSubmit as (e: unknown) => Promise<void>)({ preventDefault: () => {} });
    return studio.started.at(-1)!;
  };
  const sourceOptions = (html: string) => {
    const field = /<select id="[^"]*-source"[^>]*>([\s\S]*?)<\/select>/.exec(html);
    expect(field, "the source field").not.toBeNull();
    return [...field![1].matchAll(/<option value="([^"]*)"([^>]*)>([\s\S]*?)<\/option>/g)].map(([, value, attrs, label]) => ({ value, label: label.replace(/<!-- -->/g, ""), disabled: attrs.includes("disabled") }));
  };

  beforeEach(() => {
    studio.started = [];
    app.brands = [{ id: "default", name: "Brand" }];
    app.defaultBrandId = "default";
    library.state = {
      status: "ready",
      collections: [
        { id: "film-a", title: "Film A", mediaIds: ["m1"], rights: { use: "publishable" } },
        { id: "film-b", title: "Film B", mediaIds: ["m2"], rights: { use: "internal-only" } },
        { id: "empty", title: "Empty series", mediaIds: [], rights: { use: "publishable" } },
      ],
    };
  });

  it("offers web research first, then each collection by title, internal-only ones marked and empty ones not choosable", () => {
    const html = renderToStaticMarkup(createElement(ProductionPickerAutopilot, { onCreated: () => {} }));
    expect(sourceOptions(html)).toEqual([
      { value: "", label: "Research the web", disabled: false },
      { value: "film-a", label: "Film A", disabled: false },
      { value: "film-b", label: "Film B (internal only)", disabled: false },
      { value: "empty", label: "Empty series (no media yet)", disabled: true },
    ]);
    expect(html).toContain("Researches the topic on the web.");
  });

  it("says when the source library cannot be read, and still offers web research", () => {
    library.state = { status: "error" };
    const html = renderToStaticMarkup(createElement(ProductionPickerAutopilot, { onCreated: () => {} }));
    expect(sourceOptions(html)).toEqual([{ value: "", label: "Research the web", disabled: false }]);
    expect(html).toContain("The source library could not be read, so only web research is offered.");
  });

  describe("what it sends", () => {
    beforeEach(() => {
      hooks.stateful = true;
      hooks.values = [];
      return () => {
        hooks.stateful = false;
      };
    });

    it("sends no collection for web research, exactly as before", async () => {
      expect(sourceField(render()).props.value).toBe("");
      expect(await send()).not.toHaveProperty("collectionId");
    });

    it("says in plain words when the server refuses the chosen collection, without naming the API field", async () => {
      studio.refuse = { status: 400, code: "invalid_field", message: "collectionId must name one of your source collections" };
      try {
        chooseSource("film-a");
        await send();
        await settled();
        const shown = JSON.stringify(render());
        expect(shown).toContain(COLLECTION_REFUSED);
        expect(shown).not.toContain("collectionId");
      } finally {
        studio.refuse = null;
      }
    });

    it("keeps the server's own words for a field refusal of a web-researched start", async () => {
      studio.refuse = { status: 400, code: "invalid_field", message: "brandId must name one of your brands" };
      try {
        await send();
        await settled();
        expect(JSON.stringify(render())).toContain("The production was not created: brandId must name one of your brands");
      } finally {
        studio.refuse = null;
      }
    });

    it("sends the chosen collection's id", async () => {
      chooseSource("film-b");
      expect(sourceField(render()).props.value).toBe("film-b");
      expect(await send()).toMatchObject({ collectionId: "film-b", format: "youtube" });
    });
  });
});
