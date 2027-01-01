// The feeling of a sentence, read from its own words, is its colour. First match wins, so bad news is never painted as good news.
const MOODS = [
  ['berry', 'sorry|apolog|my mistake|my fault|i was wrong|i missed|thank|appreciat|proud of you|take care|désolé|merci|آسف|عذر|شكر'], // warm: care, thanks, sorry
  ['sunset', "fail|broke|error|urgent|problem|danger|warning|careful|worr|blocked|stuck|not working|isn't working|doesn't work|didn't work|went wrong|is down|échou|erreur|problème|خطأ|مشكل|فشل|عاجل"], // concern
  ['gold', 'love|happy|glad|beautiful|wonderful|excellent|congrat|excit|enjoy|delight|amazing|bravo|(?:nice|fun|super|great)(?!\\p{L})|سعيد|رائع|ممتاز|مبروك|الحمد'], // joy
  ['ocean', 'maybe|perhaps|wonder|curious|not sure|i think|i guess|ideas?(?!\\p{L})|imagine|what if|peut-être|ربما|فكرة|أظن'], // curious, thinking
  ['forest', 'done|ready|works|working now|fixed|finished|is live|passed|saved|solved|safe|prêt|terminé|تم(?!\\p{L})|جاهز|انتهى'], // relief: it is done
].map(([set, words]) => [set, new RegExp(`(?<!\\p{L})(?:${words})`, 'iu')]);
export const CALM = 'aurora';
/** A sentence with no feeling of its own keeps the colour of the one before; a question is curious. */
export function mood(sentence, before = CALM) {
  const s = sentence.replace(/’/g, "'").replace(/(?<!\p{L})(?:no|without|zero|any) (?:\p{L}+ )?(?:errors?|problems?|failures?|warnings?)|no worries/giu, 'works')
    .replace(/(?<!\p{L})(?:not|isn't|aren't|nothing is) (?:\p{L}+ )?(?:ready|done|fixed|finished|live|safe|great|happy|glad)/giu, 'maybe');
  return MOODS.find(([, r]) => r.test(s))?.[0] ?? (/[?؟]\s*$/.test(s) ? 'ocean' : before);
}
/** Plain words as scenes: a sentence at a time, at most 9 words on one picture, its longest word coloured. before: the colour the talk has now. */
export function plain(text, before = CALM) {
  const places = [];
  for (const sentence of text.replace(/\s+/g, ' ').trim().split(/(?<=[.!?؟])\s+/)) {
    const w = sentence.split(' '), parts = Math.ceil(w.length / 9), size = Math.ceil(w.length / parts), set = before = mood(sentence, before);
    for (let i = 0; i < w.length; i += size) {
      const p = w.slice(i, i + size), say = [];
      for (let j = 0; j < p.length; j += 3) say.push(p.slice(j, j + 3).join(' '));
      places.push({say, key: p.reduce((a, b) => b.length > a.length ? b : a), set});
    }
  }
  return {voice: 'com.apple.ttsbundle.gryphon-neural_aaron_en-US_premium', lang: /[\u0600-\u06ff]/.test(text) ? 'ar' : 'en', places};
}
