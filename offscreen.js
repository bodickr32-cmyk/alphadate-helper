// Скрытая страница, которая проигрывает звук (в MV3 service worker сам звук играть не умеет).

let ctx = null;

// Встроенный звук: короткое птичье «чирик-чирик» в духе мелодии Samsung с птичкой.
function playBird(volume) {
  ctx = ctx || new AudioContext();
  const now = ctx.currentTime + 0.02;
  const master = ctx.createGain();
  master.gain.value = volume;
  master.connect(ctx.destination);

  // [начало, длительность, частота от, частота до]
  const chirps = [
    [0.00, 0.09, 2300, 3900],
    [0.13, 0.07, 2700, 4300],
    [0.24, 0.07, 2700, 4300],
    [0.38, 0.22, 4400, 2600],
    [0.66, 0.08, 3000, 4600],
    [0.78, 0.16, 4600, 3300]
  ];

  for (const [start, dur, f0, f1] of chirps) {
    const t = now + start;
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(f0, t);
    osc.frequency.exponentialRampToValueAtTime(f1, t + dur);

    // лёгкая трель
    const lfo = ctx.createOscillator();
    const lfoGain = ctx.createGain();
    lfo.frequency.value = 38;
    lfoGain.gain.value = 120;
    lfo.connect(lfoGain).connect(osc.frequency);

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, t);
    env.gain.exponentialRampToValueAtTime(0.5, t + 0.012);
    env.gain.exponentialRampToValueAtTime(0.0001, t + dur);

    osc.connect(env).connect(master);
    osc.start(t); lfo.start(t);
    osc.stop(t + dur + 0.02); lfo.stop(t + dur + 0.02);
  }
}

function playCustom(url, volume) {
  const a = new Audio(url);
  a.volume = volume;
  return a.play();
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg.target !== 'offscreen' || msg.type !== 'PLAY') return;
  (async () => {
    try {
      if (msg.custom) await playCustom(msg.custom, msg.volume);
      else playBird(msg.volume);
    } catch (e) {
      playBird(msg.volume); // если свой файл не проигрался — играем птичку
    }
    sendResponse(true);
  })();
  return true;
});
