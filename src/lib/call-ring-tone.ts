/** Short looping call tones from the device audio engine. No audio file. */

export function startCallTone(kind: "ring" | "ringback"): () => void {
  const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return () => undefined;
  const ctx = new Ctor();
  const master = ctx.createGain();
  master.gain.value = kind === "ring" ? 0.045 : 0.03;
  master.connect(ctx.destination);
  let stopped = false;
  const timers: number[] = [];

  function burst(freq: number, start: number, dur: number) {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(0.7, start + 0.02);
    gain.gain.setValueAtTime(0.7, start + Math.max(dur - 0.04, 0.05));
    gain.gain.exponentialRampToValueAtTime(0.0001, start + dur);
    osc.connect(gain);
    gain.connect(master);
    osc.start(start);
    osc.stop(start + dur + 0.02);
  }

  function loop() {
    if (stopped) return;
    const t = ctx.currentTime;
    if (kind === "ring") {
      burst(440, t, 0.35);
      burst(480, t, 0.35);
      burst(440, t + 0.45, 0.35);
      burst(480, t + 0.45, 0.35);
      timers.push(window.setTimeout(loop, 2000));
      return;
    }
    burst(440, t, 1.6);
    burst(480, t, 1.6);
    timers.push(window.setTimeout(loop, 6000));
  }

  void ctx.resume().then(loop).catch(() => undefined);
  return () => {
    stopped = true;
    for (const id of timers) window.clearTimeout(id);
    void ctx.close().catch(() => undefined);
  };
}
