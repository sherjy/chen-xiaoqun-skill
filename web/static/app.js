const chatEl = document.getElementById('chat');
const statusEl = document.getElementById('status');
const micBtn = document.getElementById('micBtn');
const textInput = document.getElementById('textInput');
const sendBtn = document.getElementById('sendBtn');
const stopBtn = document.getElementById('stopBtn');
const bargeIn = document.getElementById('bargeIn');
const asrHint = document.getElementById('asrHint');

const DEFAULT_PLACEHOLDER = textInput.placeholder;
const STATUS_TEXT = {
  idle: '空闲',
  connecting: '连接中…',
  reconnecting: '连接断开，重连中…',
  listening: '聆听中…',
  thinking: '群总思考中…',
  speaking: '群总说话中…',
};

let ws = null;
let currentGenId = null;
let genActive = false;
let aiBubble = null;

function setStatus(state) {
  statusEl.className = 'status ' + (STATUS_TEXT[state] ? state : 'idle');
  statusEl.textContent = STATUS_TEXT[state] || state;
}

function scrollChat() {
  chatEl.scrollTop = chatEl.scrollHeight;
}

function addBubble(cls, text) {
  const div = document.createElement('div');
  div.className = 'bubble ' + cls;
  div.textContent = text;
  chatEl.appendChild(div);
  scrollChat();
  return div;
}

function onSpeechFinished() {
  setStatus(asr.on ? 'listening' : 'idle');
  asr.resumeAfterSpeech();
}

// ---------- 音频队列 ----------
const audioQueue = {
  queue: [],
  playing: false,
  current: null,
  push(genId, base64) {
    if (genId !== currentGenId) return;
    const bytes = Uint8Array.from(atob(base64), c => c.charCodeAt(0));
    const url = URL.createObjectURL(new Blob([bytes], { type: 'audio/mpeg' }));
    this.queue.push(url);
    if (!this.playing) this.playNext();
  },
  playNext() {
    const url = this.queue.shift();
    if (!url) {
      this.playing = false;
      this.current = null;
      onSpeechFinished();
      return;
    }
    this.playing = true;
    setStatus('speaking');
    asr.pauseForSpeech();
    const audio = new Audio(url);
    this.current = audio;
    const next = () => { URL.revokeObjectURL(url); this.playNext(); };
    audio.onended = next;
    audio.onerror = next;
    audio.play().catch(next);
  },
  clear() {
    this.queue.forEach(u => URL.revokeObjectURL(u));
    this.queue = [];
    if (this.current) {
      this.current.pause();
      URL.revokeObjectURL(this.current.src);
      this.current = null;
    }
    this.playing = false;
  },
};

// ---------- WebSocket ----------
function wsSend(obj) {
  if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(obj));
}

function connect() {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  ws = new WebSocket(`${proto}://${location.host}/ws`);
  ws.onopen = () => setStatus(asr.on ? 'listening' : 'idle');
  ws.onclose = () => { setStatus('reconnecting'); setTimeout(connect, 1000); };
  ws.onmessage = (e) => {
    const msg = JSON.parse(e.data);
    switch (msg.type) {
      case 'gen_start':
        currentGenId = msg.gen_id;
        genActive = true;
        aiBubble = addBubble('ai', '');
        setStatus('thinking');
        break;
      case 'llm_delta':
        if (msg.gen_id === currentGenId && aiBubble) {
          aiBubble.textContent += msg.text;
          scrollChat();
        }
        break;
      case 'audio':
        audioQueue.push(msg.gen_id, msg.data);
        break;
      case 'tts_error':
        break; // 字幕已有，语音降级
      case 'done':
        if (msg.gen_id === currentGenId) {
          genActive = false;
          if (!audioQueue.playing) onSpeechFinished();
        }
        break;
      case 'error':
        if (msg.gen_id === currentGenId && aiBubble) {
          aiBubble.textContent += '\n[出错了: ' + msg.message + ']';
          genActive = false;
          setStatus('idle');
        }
        break;
    }
  };
}

function interruptLocal() {
  if (aiBubble && genActive) aiBubble.classList.add('interrupted');
  currentGenId = null;
  genActive = false;
  audioQueue.clear();
}

function sendUserText(text) {
  text = text.trim();
  if (!text || !ws || ws.readyState !== WebSocket.OPEN) return;
  interruptLocal();
  addBubble('user', text);
  wsSend({ type: 'user_text', text });
  setStatus('thinking');
}

function submitInput() {
  sendUserText(textInput.value);
  textInput.value = '';
}

sendBtn.onclick = submitInput;
textInput.onkeydown = (e) => { if (e.key === 'Enter') submitInput(); };
stopBtn.onclick = () => {
  interruptLocal();
  wsSend({ type: 'interrupt' });
  onSpeechFinished();
};

// ---------- 语音识别 ----------
const asr = {
  rec: null,
  on: false,          // 用户开关
  pausedBySpeech: false,
  supported: !!(window.SpeechRecognition || window.webkitSpeechRecognition),

  init() {
    if (!this.supported) {
      micBtn.disabled = true;
      asrHint.textContent = '当前浏览器不支持语音识别，请用 Chrome/Edge，或直接文字输入。';
      return;
    }
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    this.rec = new SR();
    this.rec.lang = 'zh-CN';
    this.rec.continuous = true;
    this.rec.interimResults = true;

    this.rec.onresult = (e) => {
      let interim = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i];
        if (r.isFinal) {
          const text = r[0].transcript.trim();
          if (text) sendUserText(text);
        } else {
          interim += r[0].transcript;
        }
      }
      textInput.placeholder = interim || DEFAULT_PLACEHOLDER;
    };
    this.rec.onerror = (e) => {
      if (e.error === 'not-allowed') {
        this.stop();
        asrHint.textContent = '麦克风权限被拒绝，请在浏览器设置中允许。';
      }
      // no-speech / aborted 静默忽略，onend 里会自动重启
    };
    this.rec.onend = () => {
      // Chrome 静音几秒后会自动结束识别，需要手动重启
      if (this.on && !this.pausedBySpeech) this.safeStart();
    };
  },

  safeStart() { try { this.rec.start(); } catch (_) {} },
  safeStop() { try { this.rec.stop(); } catch (_) {} },

  start() {
    if (!this.supported) return;
    this.on = true;
    micBtn.classList.add('active');
    setStatus('listening');
    this.safeStart();
  },
  stop() {
    this.on = false;
    this.pausedBySpeech = false;
    micBtn.classList.remove('active');
    if (this.rec) this.safeStop();
    if (!audioQueue.playing) setStatus('idle');
    textInput.placeholder = DEFAULT_PLACEHOLDER;
  },
  pauseForSpeech() {
    // 耳机模式下播放中继续识别（可语音打断）
    if (!this.on || bargeIn.checked) return;
    this.pausedBySpeech = true;
    this.safeStop();
  },
  resumeAfterSpeech() {
    if (!this.on || !this.pausedBySpeech) return;
    setTimeout(() => {
      if (this.on && !audioQueue.playing) {
        this.pausedBySpeech = false;
        setStatus('listening');
        this.safeStart();
      }
    }, 300);
  },
};

micBtn.onclick = () => { asr.on ? asr.stop() : asr.start(); };

asr.init();
connect();
