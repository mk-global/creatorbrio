/** What Claude looks up when it needs it, instead of reading it every time (#622). */
import { Reading } from "@/lib/claude-session/read";
import { inputOf, type Tool } from "./tool";

/** The engine's operations Claude may use directly: the edit itself, never approvals, media rights or research records. */
export const TIMELINE_OPS: readonly string[] = [
  "renameProduction", "editScriptLine", "insertClip", "removeClip", "moveClip", "trimClip", "splitClip", "setClipKeyframes", "setClipFades", "setGraphicParams", "setClipScene", "addMarker", "removeMarker",
];

export const TOPICS = {
  timeline: `Times are whole frames of the video; read_video gives a part's clips in seconds and, in brackets, in frames, and one clip exactly as it is kept. The steps are made in the order you give them, each on what the ones before it left. On the way clips may lie over each other; at the end no two on a track may, and then nothing is changed and you are told which, where.
More than one clip at once:
{"op": "shift", "from": 300, "by": 45} moves everything that begins at frame 300 or later, on every track, the person's too: room for something, or with a negative number a gap closed.
{"op": "moveClips", "clipIds": ["...", "..."], "by": 30} moves these and nothing else.
The narrator, in a part that is not laid from its beats any more; in any other use revise_part:
{"op": "sayLine", "lineId": "...", "say": "The line in other words."} says it again where it is, in the words, pace and pauses you give, and everything after it goes along. It takes what a beat takes: pause_after, pauses, tone, energy, rate, voice_db.
{"op": "newLine", "part": "...", "at": 300, "say": "...", "room": true}: says a new line from frame 300 on, with captions; room moves what begins there or later out of its way.
{"op": "removeLine", "lineId": "..."} takes out its voice, captions and words, and leaves the time: close it with shift when the picture goes too.
One clip:
{"op": "trimClip", "clipId": "...", "edge": "in" or "out", "toFrame": 120} moves one edge to that frame of the video; the film shown stays in step.
{"op": "moveClip", "clipId": "...", "start": 300, "trackId": "optional"}
{"op": "splitClip", "clipId": "...", "atFrame": 200, "newClipId": "..."}
{"op": "removeClip", "clipId": "...", "ripple": false}; with ripple true what follows on the same track closes up.
{"op": "insertClip", "trackId": "t-images", "clip": {"id": "...", "kind": "video", "sceneId": "the part", "start": 300, "duration": 90, "source": {"mediaId": "the film's name", "inUs": 724100000, "outUs": 727100000}}}: source is in microseconds and must be as long as duration.
{"op": "insertClip", "trackId": "t-captions", "clip": {"id": "...", "kind": "graphics", "start": 300, "duration": 90, "layer": "front", "capability": {"id": "captions.timed", "version": "1.0.0", "params": {"preset": "sentence", "position": "lower", "cues": [{"start": 0, "end": 45, "text": "words as they are heard"}]}}}}: captions for film placed clip by clip, each cue in frames from the clip's start.
{"op": "setClipKeyframes", "clipId": "...", "property": "gainDb", "keyframes": [{"frame": 0, "value": -12}, {"frame": 30, "value": 0}]}: frames count from the clip's start, decibels from -96 to 24.
{"op": "setClipKeyframes", "clipId": "...", "property": "framing", "keyframes": [{"frame": 0, "value": {"x": 0, "y": 0, "width": 1920, "height": 1080}}]}: which part of a held picture is seen, in its own pixels; only for stills.
{"op": "setClipFades", "clipId": "...", "fadeInFrames": 10, "fadeOutFrames": 20}: for sound.
{"op": "setGraphicParams", "clipId": "...", "params": all of its parameters}: read the clip, and send them whole with what you change.
{"op": "editScriptLine", "lineId": "...", "text": "..."}: puts right how words the film says are written down.
{"op": "setClipScene", "clipId": "...", "sceneId": "the part, or null"}
{"op": "addMarker", "marker": {"id": "...", "fromFrame": 300, "toFrame": 330, "note": "...", "kind": "note" or "question"}}, {"op": "removeMarker", "markerId": "..."}
{"op": "renameProduction", "name": "The video's title"}
Tracks: t-footage film that has the word; t-images every other picture, in front of it; t-titles cards; t-labels and t-motion graphics; t-captions; t-narration; t-room, t-beside and t-sounds film sound; t-music.
Which parts are laid from beats: one you wrote is yours to write or revise again for as long as nobody else changed anything in it. That undoes what you changed in its clips here, so change those last. Once the person changed something in a part it is what its clips are: change those, and leave theirs. Only when they ask for the whole part anew, write it with they_asked.`,
  sound: `The finished video is brought to the right loudness as a whole, so set levels beside the narrator and not in the absolute. Film that is played for its words is levelled to the narrator by itself: "sound": 0 is as loud, 2 or 3 makes a shout feel like one.
Music and the sound of film in the background are turned down by about 12 dB while the narrator or film with the word speaks, and come back after it. So "sound": -12 is clear in a pause and low under a voice.
Silence between two sounds is heard as a mistake when it is total: a room's sound under a pause makes it a pause. listen_to_film tells you what a stretch holds.
Cut film that speaks where speech is quietest, a tenth of a second or more outside the first and last word; the library's word times may be a few tenths out when they come from subtitles.`,
  voice: `Every line is one take. In drafts it is spoken by a free voice on this computer, so its pace is near the real one and not the same. record_final_voice records the video's own voice, which may be paid for, once for each different line: change lines before, not after. A line already recorded is free to use again.
"tone" and "energy" direct a delivery only where the engine can follow; "rate" always works. "pauses" put silence inside a line without another take. Write for the ear: how a sentence sounds decides more than any setting. Spell out what a voice would stumble over.`,
  craft: `What was learned here from earlier videos and from commentary people watch. Advice, not rules: leave it where your video is better without.
- One question that only this material raises holds a video together. If it would fit another series or subject as well, it is too general.
- Open on something worth seeing, and keep back what it means, not that it exists.
- Two things in the footage that contradict or echo each other are worth more than ten that agree. Often nobody in it mentions them, and they are only found by looking.
- Join parts with but, so, or something just found out. If two parts could change places, one of them does no work.
- Give a quotation a job, as evidence, contradiction, punchline or the end of your own sentence, and then say what nobody could have heard in it. Never say again what was just heard, and never describe what is being seen.
- Let the strongest objection have its moment, and let it change the answer.
- Fewer events told deeper beat many told quickly.
- A strong scene can carry itself: let it play, and be quiet after it.
- Change the rhythm: pauses of different lengths, a long shot after short ones, silence where it counts.
- A graphic earns its place when it shows what neither footage nor voice can.
- End by answering, in a sentence somebody could repeat, and stop.
- The first cut that seems finished to its maker usually is not. Earlier work was saved by a reader who had not made it, and by watching the file instead of trusting the plan.`,
} as const;
type Topic = keyof typeof TOPICS;

export const help: Tool = {
  name: "help",
  description: "How something works in detail: timeline (the steps of edit_timeline), sound (levels and ducking), voice (takes, direction and pauses), craft (what was learned about telling a story, as advice).",
  input: inputOf({ topic: { type: "string", enum: Object.keys(TOPICS) } }, ["topic"]),
  doing: () => null,
  async run(_desk, args) {
    const r = new Reading();
    const topic = r.oneOf(args, "topic", "the request", Object.keys(TOPICS) as Topic[]);
    if (!topic) r.problem("topic", "is missing");
    r.done();
    return TOPICS[topic!];
  },
};
