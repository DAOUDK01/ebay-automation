/** Ringing sounds, made in the browser: "ring" = somebody calls us, "back" = their phone is ringing. */
export function startTone(kind: "ring" | "back"): () => void {
  let ctx: AudioContext;
  try {
    ctx = new AudioContext();
  } catch {
    return () => {};
  }
  const gain = ctx.createGain();
  gain.gain.value = 0;
  gain.connect(ctx.destination);
  const tones = (kind === "ring" ? [523, 659] : [400, 450]).map((f) => {
    const o = ctx.createOscillator();
    o.frequency.value = f;
    o.connect(gain);
    o.start();
    return o;
  });
  // on 0.4 s, off 0.2 s, on 0.4 s, off 2 s (the UAE's own ringing)
  const beat = () => {
    const t = ctx.currentTime;
    const level = kind === "ring" ? 0.12 : 0.05;
    for (const [at, v] of [[0, level], [0.4, 0], [0.6, level], [1, 0]] as const) gain.gain.setValueAtTime(v, t + at);
  };
  beat();
  const timer = setInterval(beat, 3000);
  return () => {
    clearInterval(timer);
    for (const o of tones) o.stop();
    void ctx.close();
  };
}
