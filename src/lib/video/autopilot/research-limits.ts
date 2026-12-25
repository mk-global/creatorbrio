/**
 * The most text one source research call reads: the documents with their
 * scene summaries, as laid out for the researcher. Web research reads at most
 * five pages of 12,000 characters; a collection is given whole, so it may be
 * twice that. A larger collection is searched for its scenes once some of it
 * was watched (#537), and is refused before. Its own module, with nothing
 * else, so the Studio page can estimate against it without loading research
 * (#498).
 */
export const MAX_SOURCE_RESEARCH_CHARS = 120_000;
