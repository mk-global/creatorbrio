/** Everything Claude can do with a video (#622). */
import type { Tool } from "./tool";
import { CREATOR_TOOLS } from "./creator";
import { CUT_TOOLS } from "./cut";
import { FINISH_TOOLS } from "./finish";
import { FOOTAGE_TOOLS } from "./footage";
import { help } from "./help";
import { LIBRARY_TOOLS } from "./library";
import { overview } from "./overview";

export const TOOLS: readonly Tool[] = [overview, ...FOOTAGE_TOOLS, ...CREATOR_TOOLS, ...LIBRARY_TOOLS, ...CUT_TOOLS, ...FINISH_TOOLS, help];
