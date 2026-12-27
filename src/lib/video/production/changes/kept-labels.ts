/**
 * The versions kept before a review's improvements are made (#557), which a person goes back to from the conversation
 * beside the editor, each named by its turn there. Apart from the engine, because the page reads it too.
 */
export const keptLabel = (turnId: string): string => `before-${turnId}`;

/** Whether a step of the history went back to such a version, and not to one the person named themselves. */
export const isGoingBack = (step: { label: string; runId: string | null }): boolean => step.runId === null && /^Restore before-turn-/.test(step.label);
