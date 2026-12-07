// 手勢辨識：MediaPipe Hand Landmarker（全部在本機瀏覽器運算，影像不會上傳）
const VISION = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14';
const MODEL = 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';

const CONNECTIONS = [
  [0, 1], [1, 2], [2, 3], [3, 4], [0, 5], [5, 6], [6, 7], [7, 8], [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16], [13, 17], [17, 18], [18, 19], [19, 20], [0, 17],
];

const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, (a.z - b.z) * 0.6);

// 'open' 張開手掌 / 'fist' 握拳 / 'pinch' 捏合 / 'none'
export function classify(lm) {
  const size = dist(lm[0], lm[9]) || 1e-6;
  const extended = [[8, 6], [12, 10], [16, 14], [20, 18]]
    .filter(([tip, pip]) => dist(lm[tip], lm[0]) > dist(lm[pip], lm[0]) * 1.12).length;
  const pinchGap = dist(lm[4], lm[8]) / size;
  const indexOut = dist(lm[8], lm[0]) > dist(lm[5], lm[0]) * 1.05;
  if (pinchGap < 0.33 && indexOut) return 'pinch';
  if (extended >= 4) return 'open';
  if (extended <= 1) return 'fist';
  return 'none';
}

export class HandSensor {
  constructor({ video, canvas, onGesture, onFrame, onStatus }) {
    this.video = video;
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.onGesture = onGesture;
    this.onFrame = onFrame;
    this.onStatus = onStatus || (() => {});
    this.running = false;
    this.gesture = 'none';
    this.cand = 'none';
    this.candN = 0;
    this.lastVideoTime = -1;
    this.smooth = null;
  }

  async start() {
    this.onStatus('starting');
    this.stream = await navigator.mediaDevices.getUserMedia({
      video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: 'user' }, audio: false,
    });
    this.video.srcObject = this.stream;
    await this.video.play();
    this.onStatus('loading');
    if (!this.landmarker) {
      const { FilesetResolver, HandLandmarker } = await import(`${VISION}/vision_bundle.mjs`);
      const fileset = await FilesetResolver.forVisionTasks(`${VISION}/wasm`);
      const make = delegate => HandLandmarker.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: MODEL, delegate },
        runningMode: 'VIDEO', numHands: 1,
        minHandDetectionConfidence: 0.6, minHandPresenceConfidence: 0.6, minTrackingConfidence: 0.5,
      });
      try { this.landmarker = await make('GPU'); } catch { this.landmarker = await make('CPU'); }
    }
    this.running = true;
    this.onStatus('ready');
    this.loop();
  }

  stop() {
    this.running = false;
    this.stream?.getTracks().forEach(t => t.stop());
    this.stream = null;
    this.video.srcObject = null;
    this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    this.setGesture('none');
    this.onFrame?.({ present: false });
    this.onStatus('off');
  }

  setGesture(g) {
    if (g === this.gesture) return;
    const prev = this.gesture;
    this.gesture = g;
    this.onGesture?.(g, prev);
  }

  loop = () => {
    if (!this.running) return;
    requestAnimationFrame(this.loop);
    const v = this.video;
    if (v.readyState < 2 || v.currentTime === this.lastVideoTime) return;
    this.lastVideoTime = v.currentTime;
    let res;
    try { res = this.landmarker.detectForVideo(v, performance.now()); } catch { return; }
    const lm = res?.landmarks?.[0];
    this.draw(lm);
    if (!lm) {
      this.smooth = null;
      this.vote('none');
      this.onFrame?.({ present: false });
      return;
    }
    this.vote(classify(lm));
    // 手掌中心與捏合點（畫面已鏡像，x 反轉）
    const palm = [0, 5, 9, 13, 17].reduce((a, i) => ({ x: a.x + lm[i].x / 5, y: a.y + lm[i].y / 5 }), { x: 0, y: 0 });
    const target = { x: 1 - palm.x, y: palm.y, px: 1 - (lm[4].x + lm[8].x) / 2, py: (lm[4].y + lm[8].y) / 2 };
    if (!this.smooth) this.smooth = { ...target };
    for (const k in target) this.smooth[k] += (target[k] - this.smooth[k]) * 0.35;
    this.onFrame?.({ present: true, gesture: this.gesture, ...this.smooth });
  };

  // 連續幾幀都一樣才切換，避免閃爍
  vote(g) {
    if (g === this.cand) this.candN++;
    else { this.cand = g; this.candN = 1; }
    const need = g === 'none' ? 8 : 4;
    if (this.candN >= need) this.setGesture(g);
  }

  draw(lm) {
    const c = this.canvas, g = this.ctx;
    if (c.width !== c.clientWidth * 2) { c.width = c.clientWidth * 2; c.height = c.clientHeight * 2; }
    g.clearRect(0, 0, c.width, c.height);
    if (!lm) return;
    const X = p => p.x * c.width, Y = p => p.y * c.height;
    g.lineWidth = 3;
    g.strokeStyle = 'rgba(255,214,140,0.9)';
    g.beginPath();
    for (const [a, b] of CONNECTIONS) { g.moveTo(X(lm[a]), Y(lm[a])); g.lineTo(X(lm[b]), Y(lm[b])); }
    g.stroke();
    g.fillStyle = '#fff';
    for (const p of lm) { g.beginPath(); g.arc(X(p), Y(p), 3.5, 0, Math.PI * 2); g.fill(); }
  }
}
