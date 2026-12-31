/**
 * The transitions and effects every library begins with (#615): written once,
 * in the format learned ones are written in, for uses that come up in any kind
 * of video. They are kept in code and never stored, so a better one reaches
 * everybody; a video holds its own copy of what it uses.
 */
import type { EffectRecipe, PictureKey, PictureLayer, PictureRecipe, TransitionRecipe } from "@/types/picture";

export interface Starter {
  id: string;
  summary: string;
  useWhen: string;
  avoidWhen: string;
  mood: string[];
  energy: "calm" | "balanced" | "energetic";
  recipe: PictureRecipe;
}

type Ease = NonNullable<PictureKey["ease"]>;
const k = (...points: Array<[number, number, Ease?]>): PictureKey[] => points.map(([t, v, ease]) => ({ t, v, ...(ease ? { ease } : {}) }));
const GOES = k([0, 0], [1, 1, "ease-in-out"]);
const SWITCH = k([0, 0], [0.5, 1, "hold"], [1, 1]);
const STILL: PictureLayer = { channels: {} };

const transition = (name: string, seconds: number, rest: Omit<TransitionRecipe, "v" | "kind" | "name" | "seconds">): TransitionRecipe => ({ v: 1, kind: "transition", name, seconds, ...rest });
const effect = (name: string, comes: number, leaves: number, layer: PictureLayer, rest: Partial<EffectRecipe> = {}): EffectRecipe => ({ v: 1, kind: "effect", name, comes, leaves, layer, ...rest });

export const STARTERS: readonly Starter[] = [
  {
    id: "starter-dissolve",
    summary: "One picture melts into the next.",
    useWhen: "Time passes, or two pictures belong together in thought: then and now, a person and what they remember.",
    avoidWhen: "The scene goes on in the same place and time, or the energy is high.",
    mood: ["reflective", "gentle"],
    energy: "calm",
    recipe: transition("Dissolve", 1, { out: STILL, in: STILL, mix: { shape: "dissolve", channels: { mix: GOES } } }),
  },
  {
    id: "starter-dip-to-black",
    summary: "The picture goes dark for a breath and the next one comes up.",
    useWhen: "A chapter is over and what follows starts afresh, or something final has just been said.",
    avoidWhen: "The story goes on without a break; used often it reads as many endings.",
    mood: ["grave", "final"],
    energy: "calm",
    recipe: transition("Dip to black", 1.2, { out: STILL, in: STILL, mix: { shape: "cut", channels: { mix: SWITCH, dark: k([0, 0], [0.42, 1, "ease-in"], [0.58, 1], [1, 0, "ease-out"]) } } }),
  },
  {
    id: "starter-memory-flash",
    summary: "The picture blooms to white and comes back as another time.",
    useWhen: "Going into or out of a memory, a dream or an earlier year.",
    avoidWhen: "Nothing changes in time; over dark, quiet film the white can hurt the eyes.",
    mood: ["nostalgic", "dreamlike"],
    energy: "balanced",
    recipe: transition("Memory flash", 0.8, {
      out: { channels: { exposure: k([0, 0], [0.5, 1.6, "ease-in"], [1, 1.6]), blur: k([0, 0], [0.5, 0.22, "ease-in"], [1, 0.22]) } },
      in: { channels: { exposure: k([0, 1.6], [0.5, 1.6], [1, 0, "ease-out"]), blur: k([0, 0.22], [0.5, 0.22], [1, 0, "ease-out"]) } },
      mix: { shape: "dissolve", light: "#fff6e6", channels: { mix: k([0, 0], [0.35, 0], [0.65, 1, "ease-in-out"], [1, 1]), flash: k([0, 0], [0.5, 0.8, "ease-in"], [1, 0, "ease-out"]) } },
    }),
  },
  {
    id: "starter-whip-right",
    summary: "The camera seems to whip sideways and lands on the next shot.",
    useWhen: "Jumping to another place or example at speed, or answering one shot with another.",
    avoidWhen: "The moment is emotional, or somebody is still speaking.",
    mood: ["playful", "urgent"],
    energy: "energetic",
    recipe: transition("Whip pan", 0.4, {
      motionBlur: true,
      out: { edge: "mirror", channels: { x: k([0, 0], [0.5, -1.3, "ease-in"], [1, -1.3]) } },
      in: { edge: "mirror", channels: { x: k([0, 1.3], [0.5, 1.3], [1, 0, "ease-out"]) } },
      mix: { shape: "cut", channels: { mix: SWITCH } },
    }),
  },
  {
    id: "starter-zoom-through",
    summary: "The view rushes into the picture and out of the next one.",
    useWhen: "Going deeper into one thing, or a sudden realisation.",
    avoidWhen: "The two shots have nothing to do with each other, or the pace is slow.",
    mood: ["intense", "curious"],
    energy: "energetic",
    recipe: transition("Zoom through", 0.5, {
      motionBlur: true,
      out: { edge: "mirror", channels: { zoom: k([0, 1], [0.5, 3.4, "ease-in"], [1, 3.4]), fringe: k([0, 0], [0.5, 0.3, "ease-in"], [1, 0.3]) } },
      in: { edge: "mirror", channels: { zoom: k([0, 0.72], [0.5, 0.72], [1, 1, "ease-out"]), fringe: k([0, 0.3], [0.5, 0.3], [1, 0, "ease-out"]) } },
      mix: { shape: "cut", channels: { mix: SWITCH } },
    }),
  },
  {
    id: "starter-push",
    summary: "The next picture pushes the last one out of the frame.",
    useWhen: "Listing, comparing or stepping through things that stand side by side.",
    avoidWhen: "The film should feel like life and not like pages.",
    mood: ["clear", "orderly"],
    energy: "balanced",
    recipe: transition("Push", 0.6, {
      motionBlur: true,
      out: { edge: "clear", channels: { x: k([0, 0], [1, -1, "ease-in-out"]) } },
      in: { edge: "clear", channels: { x: k([0, 1], [1, 0, "ease-in-out"]) } },
      mix: { shape: "over", channels: { mix: GOES } },
    }),
  },
  {
    id: "starter-focus-pull",
    summary: "The picture loses focus and the next one finds it.",
    useWhen: "Attention drifts from one person or thought to another; waking, doubt, a memory coming.",
    avoidWhen: "Facts are being given and the viewer must see clearly.",
    mood: ["intimate", "uncertain"],
    energy: "calm",
    recipe: transition("Focus pull", 0.9, {
      out: { channels: { blur: k([0, 0], [0.6, 0.42, "ease-in"], [1, 0.42]) } },
      in: { channels: { blur: k([0, 0.42], [0.4, 0.42], [1, 0, "ease-out"]) } },
      mix: { shape: "dissolve", channels: { mix: k([0, 0], [0.3, 0], [0.7, 1, "ease-in-out"], [1, 1]) } },
    }),
  },
  {
    id: "starter-light-leak",
    summary: "Warm light spills over the film as it changes.",
    useWhen: "A warm turn: home, summer, friendship, a fond look back.",
    avoidWhen: "The story is cold, tense or clinical.",
    mood: ["warm", "nostalgic"],
    energy: "balanced",
    recipe: transition("Light leak", 1, {
      out: STILL,
      in: STILL,
      mix: { shape: "dissolve", light: "#ff8a3c", channels: { mix: k([0, 0], [0.38, 0], [0.62, 1, "ease-in-out"], [1, 1]), leak: k([0, 0], [0.5, 0.6, "ease-in-out"], [1, 0, "ease-in-out"]) } },
    }),
  },
  {
    id: "starter-ink",
    summary: "The next picture spreads through the last like ink in paper.",
    useWhen: "An idea or a consequence spreading, or a story opening like a book.",
    avoidWhen: "A plain change of shot; it draws the eye to itself.",
    mood: ["mysterious", "literary"],
    energy: "balanced",
    recipe: transition("Ink spread", 1.1, { out: STILL, in: STILL, mix: { shape: "noise", feather: 0.18, channels: { mix: GOES } } }),
  },
  {
    id: "starter-iris",
    summary: "A circle opens on the next picture.",
    useWhen: "Finding one person or thing, in an old-film or playful tone.",
    avoidWhen: "Sober or modern stories.",
    mood: ["playful", "old-fashioned"],
    energy: "balanced",
    recipe: transition("Iris", 0.8, { out: STILL, in: STILL, mix: { shape: "radial", feather: 0.04, channels: { mix: GOES } } }),
  },
  {
    id: "starter-soft-wipe",
    summary: "The next picture passes across the frame with a soft edge.",
    useWhen: "Meanwhile, elsewhere: two places or sides of one story.",
    avoidWhen: "Inside one scene.",
    mood: ["classic"],
    energy: "balanced",
    recipe: transition("Soft wipe", 0.8, { out: STILL, in: STILL, mix: { shape: "linear", angle: 0, feather: 0.25, channels: { mix: GOES } } }),
  },
  {
    id: "starter-glitch",
    summary: "The picture breaks up like a bad signal and comes back as another.",
    useWhen: "Something fails, is hacked, or a mind slips.",
    avoidWhen: "There is no breakdown in the story; it is decoration there.",
    mood: ["tense", "digital"],
    energy: "energetic",
    recipe: transition("Broken signal", 0.45, {
      out: { edge: "repeat", channels: { glitch: k([0, 0], [0.5, 1, "ease-in"], [1, 1]), fringe: k([0, 0], [0.5, 0.35, "ease-in"], [1, 0.35]) } },
      in: { edge: "repeat", channels: { glitch: k([0, 1], [0.5, 1], [1, 0, "ease-out"]), fringe: k([0, 0.35], [0.5, 0.35], [1, 0, "ease-out"]) } },
      mix: { shape: "cut", channels: { mix: SWITCH } },
    }),
  },
  {
    id: "starter-projector",
    summary: "The film jumps in its gate, as when an old reel is changed.",
    useWhen: "Going to archive film, a past decade or a document of its time.",
    avoidWhen: "Both shots are of the present.",
    mood: ["archival", "historic"],
    energy: "balanced",
    recipe: transition("Projector jump", 0.6, {
      motionBlur: true,
      out: { edge: "repeat", channels: { y: k([0, 0], [0.5, -0.9, "ease-in"], [1, -0.9]), dust: k([0, 0], [0.3, 1], [1, 1]), exposure: k([0, 0], [0.5, 0.7], [1, 0.7]) } },
      in: { edge: "repeat", channels: { y: k([0, 0.6], [0.5, 0.6], [0.85, -0.04, "ease-out"], [1, 0, "ease-in-out"]), dust: k([0, 1], [0.7, 1], [1, 0]), exposure: k([0, 0.7], [0.5, 0.7], [1, 0, "ease-out"]) } },
      mix: { shape: "cut", light: "#ffe9c4", channels: { mix: SWITCH, flash: k([0, 0], [0.5, 0.35], [0.75, 0], [1, 0]) } },
    }),
  },
  // -- effects
  {
    id: "starter-push-in",
    summary: "The view moves in slowly.",
    useWhen: "Something is dawning on somebody, or a line needs the viewer to lean in.",
    avoidWhen: "The shot already moves, or every shot has it.",
    mood: ["focused", "intimate"],
    energy: "calm",
    recipe: effect("Slow push in", 0, 0, { channels: { zoom: k([0, 1], [1, 1.14, "ease-in-out"]) } }),
  },
  {
    id: "starter-pull-out",
    summary: "The view draws back slowly.",
    useWhen: "Somebody is left alone, or the larger picture is what matters.",
    avoidWhen: "The shot already moves.",
    mood: ["lonely", "conclusive"],
    energy: "calm",
    recipe: effect("Slow pull out", 0, 0, { channels: { zoom: k([0, 1.16], [1, 1, "ease-in-out"]) } }),
  },
  {
    id: "starter-punch-in",
    summary: "The view jumps closer and stays there.",
    useWhen: "One word or look lands, or a joke does.",
    avoidWhen: "Quiet or sad moments.",
    mood: ["comic", "emphatic"],
    energy: "energetic",
    recipe: effect("Punch in", 0.12, 0.2, { channels: { zoom: 1.28 } }, { motionBlur: true }),
  },
  {
    id: "starter-old-film",
    summary: "Black and white film with grain, specks and uneven light.",
    useWhen: "The words speak of a time before the footage's own, or it stands for archive.",
    avoidWhen: "It could be taken for a real document of an event it does not show.",
    mood: ["archival", "historic"],
    energy: "calm",
    recipe: effect("Old film", 0.4, 0.4, { channels: { saturation: 0, contrast: 1.12, grain: 0.5, dust: 0.7, flicker: 0.7, vignette: 0.45, tint: 0.35 }, tint: { dark: "#17110a", light: "#f4e8cf" } }),
  },
  {
    id: "starter-black-and-white",
    summary: "The colour goes.",
    useWhen: "To set a memory, a loss or another time apart from the present.",
    avoidWhen: "Colour carries what is being said.",
    mood: ["grave", "timeless"],
    energy: "calm",
    recipe: effect("Black and white", 0.5, 0.5, { channels: { saturation: 0, contrast: 1.08 } }),
  },
  {
    id: "starter-warm-memory",
    summary: "Warm, soft and a little faded, as something remembered fondly.",
    useWhen: "A happy past inside a harder present.",
    avoidWhen: "The memory is painful.",
    mood: ["nostalgic", "warm"],
    energy: "calm",
    recipe: effect("Warm memory", 0.6, 0.6, { channels: { tint: 0.4, saturation: 0.85, contrast: 0.92, exposure: 0.15, vignette: 0.35, grain: 0.15, soften: 0.35, region: 0.75, feather: 0.8 }, tint: { dark: "#3a1d0c", light: "#ffe6b8" } }),
  },
  {
    id: "starter-cold",
    summary: "The picture turns cold and drained.",
    useWhen: "Isolation, illness, a decision without feeling.",
    avoidWhen: "The film is already cold.",
    mood: ["cold", "lonely"],
    energy: "calm",
    recipe: effect("Cold", 0.6, 0.6, { channels: { tint: 0.32, saturation: 0.6, contrast: 1.06, vignette: 0.25 }, tint: { dark: "#07131f", light: "#dcecfa" } }),
  },
  {
    id: "starter-spotlight",
    summary: "Everything but one place goes darker.",
    useWhen: "The viewer has to see one person or thing among many.",
    avoidWhen: "It is already plain what to look at.",
    mood: ["pointed"],
    energy: "balanced",
    recipe: effect("Spotlight", 0.35, 0.35, { channels: { dim: 0.75, drain: 0.4, region: 0.3, feather: 0.45 } }, { region: { shape: "circle" } }),
  },
  {
    id: "starter-magnifier",
    summary: "One detail is drawn larger, with a line round it.",
    useWhen: "The proof is a small detail: a face in a crowd, a word, an object.",
    avoidWhen: "The detail is not sharp enough to enlarge.",
    mood: ["investigative"],
    energy: "balanced",
    recipe: effect("Magnifier", 0.3, 0.3, { channels: { lift: 2, ring: 1, dim: 0.4, region: 0.24, feather: 0.02 } }, { region: { shape: "circle", ring: "#ffffff" } }),
  },
  {
    id: "starter-soft-surround",
    summary: "All but one place goes out of focus.",
    useWhen: "One person matters now and the others are only there.",
    avoidWhen: "The film is out of focus behind them already.",
    mood: ["intimate"],
    energy: "calm",
    recipe: effect("Soft surround", 0.5, 0.5, { channels: { soften: 0.7, dim: 0.15, region: 0.38, feather: 0.6 } }, { region: { shape: "circle" } }),
  },
  {
    id: "starter-colour-drains",
    summary: "The colour leaves the picture while it plays.",
    useWhen: "Hope goes, or somebody understands what they have lost.",
    avoidWhen: "Used twice in a video it is a habit.",
    mood: ["sad", "final"],
    energy: "calm",
    recipe: effect("Colour drains", 0, 0, { channels: { saturation: k([0, 1], [0.15, 1], [0.85, 0, "ease-in-out"], [1, 0]), exposure: k([0, 0], [1, -0.25, "ease-in-out"]) } }),
  },
  {
    id: "starter-hand-held",
    summary: "The picture drifts as if held by hand.",
    useWhen: "A still picture has to feel present, or calm film should feel uneasy.",
    avoidWhen: "The film is hand-held already.",
    mood: ["uneasy", "documentary"],
    energy: "balanced",
    recipe: effect("Hand-held", 0.3, 0.3, { channels: { shake: 0.2 } }),
  },
  {
    id: "starter-fine-grain",
    summary: "Fine film grain over everything.",
    useWhen: "To make footage from several places look like one film, through a chapter or the whole video.",
    avoidWhen: "The footage is grainy already.",
    mood: ["cinematic"],
    energy: "calm",
    recipe: effect("Fine grain", 0, 0, { channels: { grain: 0.22, contrast: 1.04 } }),
  },
  {
    id: "starter-cinema-bars",
    summary: "Black bars above and below, as in the cinema.",
    useWhen: "A moment should feel larger than what is around it.",
    avoidWhen: "Captions or a graphic lie where the bars come.",
    mood: ["cinematic", "grand"],
    energy: "calm",
    recipe: effect("Cinema bars", 0.6, 0.6, { channels: { bars: 0.11 } }),
  },
  {
    id: "starter-dream",
    summary: "Bright, soft at the edges and slightly swimming.",
    useWhen: "A dream, a delusion or what somebody wishes were true.",
    avoidWhen: "What is shown really happens.",
    mood: ["dreamlike", "unreal"],
    energy: "calm",
    recipe: effect("Dream", 0.6, 0.6, { channels: { soften: 0.6, region: 0.45, feather: 0.9, exposure: 0.35, contrast: 0.85, ripple: 0.12, saturation: 0.85 } }),
  },
];

export const starterOf = (id: string): Starter | null => STARTERS.find((s) => s.id === id) ?? null;
