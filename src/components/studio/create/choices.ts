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
    body: "Claude finds the story in footage you imported and makes the video: it writes, narrates, chooses and cuts, and looks at its own work.",
    makes: "Footage · dialogue · narration",
  },
  {
    route: "topic",
    icon: ScrollText,
    title: "From a topic",
    body: "Claude researches it on the web, keeps the source of every fact, and makes a narrated video with titles and motion graphics.",
    makes: "Research · script · narration",
  },
  {
    route: "blank",
    icon: Scissors,
    title: "Blank timeline",
    body: "Start empty and edit by hand: bring in your clips and music and cut them on the timeline. Claude helps when you ask.",
    makes: "Your clips · manual edit",
  },
];
