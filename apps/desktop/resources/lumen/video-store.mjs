// The recordings that `agentx video prepare` made ready, for Lumen's server (#4007). Only these can be shown: the page names one by its id and never learns where its file is.
import fs from 'node:fs'; import os from 'node:os';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {VIDEO_ID, videoWords} from './video-data.mjs';

const VIDEOS = process.env.LUMEN_VIDEOS || process.env.AGENTX_VIDEOS || path.join(os.homedir(), '.agentx/videos');
const TYPE = {'.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/mp4', '.webm': 'video/webm'};
const fail = (status, message) => Object.assign(new Error(message), {status});

/** A prepared recording, with `there`: is the file still the one that was prepared? */
export function videoOf(id) {
  const f = `${VIDEOS}/${id}/video.json`;
  if (!VIDEO_ID.test(id || '') || !fs.existsSync(f)) throw fail(404, 'no such video');
  const v = JSON.parse(fs.readFileSync(f, 'utf8'));
  return {...v, there: fs.statSync(v.file, {throwIfNoEntry: false})?.size === v.size};
}
/** What the page may know of it. */
export function videoFacts(id) {
  const {title, seconds, width, height, lang, sentences, there} = videoOf(id);
  return {id, title, seconds, width, height, lang, sentences, there};
}
export function videoFile(id) {
  const v = videoOf(id);
  if (!v.there) throw fail(404, 'the recording is no longer at its place');
  return [v.file, TYPE[path.extname(v.file).toLowerCase()] || 'video/mp4'];
}
/** A moment of it in words; what cannot be one is the caller's mistake. */
export function videoMomentWords({id, at, box}) {
  const v = videoOf(id);
  try { return videoWords(v, {at, box}); } catch (e) { throw fail(400, e.message); }
}
/** Uses the picture at a moment, which is gone again afterwards. */
export async function withStill(id, at, use) {
  const [file] = videoFile(id), {seconds} = videoOf(id), tmp = fs.mkdtempSync(os.tmpdir() + '/lumen-'), still = tmp + '/still.jpg';
  try {
    // the last frame starts a little before the end
    await new Promise((ok, no) => execFile('ffmpeg', ['-v', 'error', '-y', '-ss', String(Math.max(0, Math.min(at, seconds - .2))), '-i', file, '-frames:v', '1', '-q:v', '3', still], {timeout: 20000}, (e, out, err) => e || !fs.existsSync(still) ? no(fail(500, 'The picture at that moment could not be taken: ' + (err.trim().split('\n').at(-1) || e?.message || 'no picture'))) : ok()));
    return await use(still);
  } finally { fs.rmSync(tmp, {recursive: true, force: true}); }
}
