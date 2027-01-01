/**
 * Size limits for an admitted production. They are generous for real work
 * (a four-hour long-form explainer fits) and exist so that a corrupt or hostile
 * document cannot make validation, storage or rendering unbounded.
 */
export const LIMITS = {
  text: {
    name: 200,
    label: 200,
    title: 200,
    short: 100,
    intent: 300,
    reason: 500,
    need: 500,
    description: 1_000,
    rationale: 1_000,
    line: 2_000,
    note: 2_000,
    comment: 4_000,
    url: 2_048,
    fingerprint: 128,
    pronunciation: 200,
    /** A claim's evidence quote, as carousel research quotes (#342). */
    quote: 300,
    /** The shortest evidence quote, which is `MIN_QUOTE_CHARS` of research synthesis: a shorter one is too common to show where words came from. */
    quoteMin: 20,
    /** A narration model name. */
    model: 64,
  },
  count: {
    media: 5_000,
    deliverables: 20,
    tone: 8,
    questions: 100,
    sources: 1_000,
    claims: 2_000,
    sourceIdsPerClaim: 50,
    evidencePerClaim: 3,
    chapters: 200,
    hookOptions: 10,
    sections: 200,
    linesPerSection: 2_000,
    claimIdsPerLine: 50,
    scenes: 1_000,
    scriptLineIdsPerScene: 2_000,
    layers: 32,
    pictures: 32,
    /** Motion graphics in the plan (#531): a safety bound, not a quota. */
    graphics: 200,
    sfxCues: 64,
    slots: 32,
    candidates: 50,
    sourcingRoutes: 4,
    approvals: 64,
    commentsPerScene: 1_000,
    frames: 32,
    wordIds: 500,
    tracks: 64,
    clipsPerTrack: 10_000,
    keyframes: 10_000,
    effects: 16,
    /** Transitions and effects of a video (#615): a safety bound, not a quota. */
    pictureEdits: 400,
    markers: 2_000,
    comments: 10_000,
    realizationClips: 5_000,
    pauses: 200,
    emphasis: 500,
    pronunciations: 200,
  },
} as const;
