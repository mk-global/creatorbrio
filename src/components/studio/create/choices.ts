/** The three ways to make a video, as Overview's cards and the Create video menu offer them (#498, #507). */
import { Film, ScrollText, Scissors, type LucideIcon } from "lucide-react";

export type CreationRoute = "library" | "topic" | "blank";

export interface Choice {
  route: CreationRoute;
  icon: LucideIcon;
  title: string;
  body: string;
  /** What it makes, in a few words. */
  makes: string;
}

export const CHOICES: readonly Choice[] = [
  {
    route: "library",
    icon: Film,
    title: "From my library",
    body: "Turn footage you imported into a commentary video: the original dialogue, narration written from its transcript, and captions.",
    makes: "Footage · dialogue · narration",
  },
  {
    route: "topic",
    icon: ScrollText,
    title: "From a topic",
    body: "Research a topic on the web, check every fact against its sources, and narrate a script over your brand's title cards and captions.",
    makes: "Research · script · narration",
  },
  {
    route: "blank",
    icon: Scissors,
    title: "Blank timeline",
    body: "Start empty and edit by hand: bring in your clips and music, cut them on the timeline, and add titles and captions.",
    makes: "Your clips · manual edit",
  },
];
