type SoundKind = "move" | "capture" | "check" | "match" | "end";

let audioCtx: AudioContext | null = null;

function getCtx(): AudioContext | null {
  if (typeof window === "undefined") return null;
  if (!audioCtx) {
    const Ctor =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext;
    if (!Ctor) return null;
    audioCtx = new Ctor();
  }
  if (audioCtx.state === "suspended") {
    audioCtx.resume().catch(() => undefined);
  }
  return audioCtx;
}

function playTone(
  freq: number,
  duration: number,
  type: OscillatorType = "sine",
  gainPeak = 0.09,
  delay = 0
) {
  try {
    const ctx = getCtx();
    if (!ctx) return;
    const now = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.exponentialRampToValueAtTime(gainPeak, now + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + duration + 0.02);
  } catch {
    // Ignore audio errors
  }
}

export function playChessSound(kind: SoundKind, muted: boolean) {
  if (muted) return;
  switch (kind) {
    case "move":
      playTone(220, 0.07, "triangle", 0.08);
      break;
    case "capture":
      playTone(170, 0.09, "sawtooth", 0.07);
      playTone(120, 0.08, "triangle", 0.06, 0.02);
      break;
    case "check":
      playTone(520, 0.12, "triangle", 0.09);
      playTone(660, 0.14, "sine", 0.07, 0.06);
      break;
    case "match":
      playTone(440, 0.12, "sine", 0.08);
      playTone(554.37, 0.14, "sine", 0.08, 0.08);
      playTone(659.25, 0.18, "sine", 0.09, 0.16);
      break;
    case "end":
      playTone(392, 0.14, "triangle", 0.08);
      playTone(523.25, 0.22, "sine", 0.09, 0.11);
      break;
  }
}
