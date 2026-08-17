(() => {
  'use strict';

  // ---------- DOM Elements ----------
  const livePreview = document.getElementById('livePreview');
  const playbackVideo = document.getElementById('playbackVideo');
  const noStreamMsg = document.getElementById('noStreamMsg');
  const recIndicator = document.getElementById('recIndicator');
  const recTimerEl = document.getElementById('recTimer');
  const statusBadge = document.getElementById('statusBadge');
  const stageLabel = document.getElementById('stageLabel');
  const headerDot = document.getElementById('headerDot');

  const btnInit = document.getElementById('btnInit');
  const btnStart = document.getElementById('btnStart');
  const btnPause = document.getElementById('btnPause');
  const btnStop = document.getElementById('btnStop');
  const btnDownload = document.getElementById('btnDownload');
  const btnRetake = document.getElementById('btnRetake');

  const vuLadder = document.getElementById('vuLadder');
  const peakReadout = document.getElementById('peakReadout');
  const hpfDot = document.getElementById('hpfDot');
  const compDot = document.getElementById('compDot');
  const deesserDot = document.getElementById('deesserDot');
  const eqDot = document.getElementById('eqDot');
  const codecReadout = document.getElementById('codecReadout');
  const toggleBrowserFX = document.getElementById('toggleBrowserFX');
  const gainSlider = document.getElementById('gainSlider');
  const gainVal = document.getElementById('gainVal');

  // ---------- State ----------
  let rawStream = null;
  let processedAudioStream = null;
  let mixedStream = null;
  let audioCtx = null;
  let analyser = null;
  let sourceNode, hpfNode, compNode, eqNode, gainNode, destNode;
  let mediaRecorder = null;
  let recordedChunks = [];
  let recordedBlobUrl = null;
  let mimeTypeUsed = '';
  let vuRafId = null;
  let timerInterval = null;
  let elapsedSeconds = 0;
  let recState = 'idle';

  // Build VU Ladder Segments
  const SEG_COUNT = 28;
  for (let i = 0; i < SEG_COUNT; i++) {
    const seg = document.createElement('div');
    seg.className = 'vu-seg';
    vuLadder.appendChild(seg);
  }
  const vuSegs = Array.from(vuLadder.children);

  function pickMimeType() {
    const candidates = [
      'video/webm;codecs=vp9,opus',
      'video/webm;codecs=vp8,opus',
      'video/webm;codecs=h264,opus',
      'video/webm',
      'video/mp4'
    ];
    for (const type of candidates) {
      if (window.MediaRecorder && MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(type)) {
        return type;
      }
    }
    return '';
  }

  function setStatus(text, cls) {
    statusBadge.textContent = text;
    statusBadge.className = 'status-badge px-2.5 py-1 rounded-md text-[10px] font-mono font-medium' + (cls ? ' ' + cls : '');
  }

  function fmtTime(totalSeconds) {
    const m = Math.floor(totalSeconds / 60).toString().padStart(2, '0');
    const s = Math.floor(totalSeconds % 60).toString().padStart(2, '0');
    return `${m}:${s}`;
  }

  // ---------- 1. Inisialisasi Media (HD Video & Fokus 1 Suara / Mono Isolation) ----------
  async function initMedia() {
    btnInit.disabled = true;
    btnInit.textContent = 'Mengaktifkan Studio Nyanyi...';

    const videoConstraints = {
      facingMode: 'user',
      width: { ideal: 1280, min: 1280 },
      height: { ideal: 720, min: 720 },
      frameRate: { ideal: 30, max: 30 }
    };

    const audioConstraints = {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
      sampleRate: 48000,
      channelCount: 1 // Mono agar fokus pada vokal utama
    };

    try {
      rawStream = await navigator.mediaDevices.getUserMedia({
        video: videoConstraints,
        audio: audioConstraints
      });
    } catch (err) {
      try {
        rawStream = await navigator.mediaDevices.getUserMedia({
          video: true,
          audio: audioConstraints
        });
      } catch (err2) {
        alert('Gagal mengakses perangkat media/kamera: ' + err2.message);
        btnInit.disabled = false;
        btnInit.innerHTML = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none"><path d="M12 1a3 3 0 00-3 3v8a3 3 0 006 0V4a3 3 0 00-3-3z" stroke="currentColor" stroke-width="2"/><path d="M19 10v1a7 7 0 01-14 0v-1M12 18.5V22" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg> Aktifkan Studio`;
        return;
      }
    }

    livePreview.srcObject = rawStream;
    noStreamMsg.classList.add('hidden');

    buildAdvancedAudioPipeline(rawStream);

    const videoTrack = rawStream.getVideoTracks()[0];
    const audioTrack = processedAudioStream ? processedAudioStream.getAudioTracks()[0] : rawStream.getAudioTracks()[0];
    
    mixedStream = new MediaStream();
    if (videoTrack) mixedStream.addTrack(videoTrack);
    if (audioTrack) mixedStream.addTrack(audioTrack);

    hpfDot.classList.add('active');
    compDot.classList.add('active');
    deesserDot.classList.add('active');
    eqDot.classList.add('active');

    mimeTypeUsed = pickMimeType();
    codecReadout.textContent = mimeTypeUsed ? mimeTypeUsed.split(';')[0] : 'Default codec';

    startVuMeter();

    btnInit.classList.add('hidden');
    btnStart.disabled = false;
    setStatus('STUDIO READY', 'done');
    headerDot.classList.add('live');
    stageLabel.textContent = 'Live Studio Monitor (Singing Mode)';
  }

  // ---------- 2. Advanced Audio DSP Chain (Custom Frequency + Warm Bass + Studio Slapback) ----------
  function buildAdvancedAudioPipeline(stream) {
    audioCtx = new (window.AudioContext || window.webkitAudioContext)({ sampleRate: 48000 });
    sourceNode = audioCtx.createMediaStreamSource(stream);

    // 1. High-Pass Filter (HPF 85Hz) - Membersihkan gemuruh napas/meja
    hpfNode = audioCtx.createBiquadFilter();
    hpfNode.type = 'highpass';
    hpfNode.frequency.value = 85;

    // 2. Custom Low-Shelf Filter (Pengaturan Frekuensi & Ketebalan Bass untuk Bernyanyi)
    const customBassNode = audioCtx.createBiquadFilter();
    customBassNode.type = 'lowshelf';
    customBassNode.frequency.value = 110; // Titik pusat frekuensi bass (bisa diubah sesuai selera)
    customBassNode.gain.value = 4.5;      // Kekuatan efek bass vokal

    // 3. Dynamics Compressor (Menjaga dinamika vokal tetap stabil & padat)
    compNode = audioCtx.createDynamicsCompressor();
    compNode.threshold.value = -26;
    compNode.knee.value = 24;
    compNode.ratio.value = 4.5;
    compNode.attack.value = 0.002;
    compNode.release.value = 0.200;

    // 4. Custom Parametric EQ (Pengaturan Kejernihan Vokal Tengah)
    const customMidEqNode = audioCtx.createBiquadFilter();
    customMidEqNode.type = 'peaking';
    customMidEqNode.frequency.value = 3200; // Titik frekuensi kejernihan vokal
    customMidEqNode.gain.value = 4.0;       // Kekuatan kejernihan vokal
    customMidEqNode.Q.value = 1.2;

    // 5. Custom High-Shelf Filter (Meredam desisan atas agar suara halus)
    const customTrebleNode = audioCtx.createBiquadFilter();
    customTrebleNode.type = 'highshelf';
    customTrebleNode.frequency.value = 7000;
    customTrebleNode.gain.value = -2.5;

    // 6. Studio Delay / Pantulan Suara Cepat (Efek Pantulan Vokal Studio)
    const delayNode = audioCtx.createDelay();
    delayNode.delayTime.value = 0.08; // Pantulan cepat (80ms)

    const delayFeedback = audioCtx.createGain();
    delayFeedback.gain.value = 0.15;

    const delayFilter = audioCtx.createBiquadFilter();
    delayFilter.type = 'lowpass';
    delayFilter.frequency.value = 2500;

    delayNode.connect(delayFilter);
    delayFilter.connect(delayFeedback);
    delayFeedback.connect(delayNode);

    // 7. Convolver / Studio Reverb Ruang Kedap
    const convolverNode = audioCtx.createConvolver();
    createStudioReverbImpulse(audioCtx).then((impulseBuffer) => {
      convolverNode.buffer = impulseBuffer;
    });

    const dryNode = audioCtx.createGain();
    const wetNode = audioCtx.createGain();
    const delayWetNode = audioCtx.createGain();
    
    dryNode.gain.value = 0.82;       
    wetNode.gain.value = 0.10;       
    delayWetNode.gain.value = 0.12;  

    // Master Gain (Untuk Memperbesar / Memperkecil Suara via Slider)
    gainNode = audioCtx.createGain();
    gainNode.gain.value = parseFloat(gainSlider.value);

    analyser = audioCtx.createAnalyser();
    analyser.fftSize = 512;

    destNode = audioCtx.createMediaStreamDestination();

    // Rangkaian Routing DSP Vokal
    sourceNode.connect(hpfNode);
    hpfNode.connect(customBassNode);
    customBassNode.connect(compNode);
    compNode.connect(customMidEqNode);
    customMidEqNode.connect(customTrebleNode);

    // Cabang Suara Asli (Dry)
    customTrebleNode.connect(dryNode);
    dryNode.connect(gainNode);

    // Cabang Pantulan Studio (Delay)
    customTrebleNode.connect(delayNode);
    delayNode.connect(delayWetNode);
    delayWetNode.connect(gainNode);

    // Cabang Efek Ruang Studio (Reverb)
    customTrebleNode.connect(convolverNode);
    convolverNode.connect(wetNode);
    wetNode.connect(gainNode);

    gainNode.connect(analyser);
    analyser.connect(destNode);

    processedAudioStream = destNode.stream;
  }

  async function createStudioReverbImpulse(ctx) {
    const rate = ctx.sampleRate;
    const length = rate * 0.35;
    const impulse = ctx.createBuffer(2, length, rate);
    const left = impulse.getChannelData(0);
    const right = impulse.getChannelData(1);

    for (let i = 0; i < length; i++) {
      const decay = Math.exp(-i / (rate * 0.07));
      left[i] = (Math.random() * 2 - 1) * decay;
      right[i] = (Math.random() * 2 - 1) * decay;
    }
    return impulse;
  }

  // Kontrol Slider untuk Memperbesar / Memperkecil Suara secara Real-time
  gainSlider.addEventListener('input', (e) => {
    const val = e.target.value;
    gainVal.textContent = val + 'x';
    if (gainNode && audioCtx) {
      gainNode.gain.setValueAtTime(parseFloat(val), audioCtx.currentTime);
    }
  });

  // ---------- 3. Realtime VU Meter ----------
  function startVuMeter() {
    const data = new Uint8Array(analyser.fftSize);
    function tick() {
      if (!analyser) return;
      analyser.getByteTimeDomainData(data);
      let peak = 0;
      for (let i = 0; i < data.length; i++) {
        const v = Math.abs(data[i] - 128) / 128;
        if (v > peak) peak = v;
      }
      const db = peak > 0 ? 20 * Math.log10(peak) : -Infinity;

      const litCount = Math.max(0, Math.min(SEG_COUNT, Math.round((db + 50) / 50 * SEG_COUNT)));
      vuSegs.forEach((seg, i) => {
        seg.classList.remove('on-green', 'on-amber', 'on-red');
        if (i < litCount) {
          if (i > SEG_COUNT * 0.85) seg.classList.add('on-red');
          else if (i > SEG_COUNT * 0.65) seg.classList.add('on-amber');
          else seg.classList.add('on-green');
        }
      });

      peakReadout.textContent = db === -Infinity ? '-∞ dB' : `${db.toFixed(1)} dB`;
      vuRafId = requestAnimationFrame(tick);
    }
    tick();
  }

  // ---------- 4. MediaRecorder (High Bitrate HD Recording) ----------
  async function startRecording() {
    if (!mixedStream) {
      alert('Stream media belum siap. Klik "Aktifkan Studio" dulu.');
      return;
    }

    if (audioCtx && audioCtx.state === 'suspended') {
      await audioCtx.resume();
    }

    recordedChunks = [];

    try {
      if (mimeTypeUsed && MediaRecorder.isTypeSupported(mimeTypeUsed)) {
        mediaRecorder = new MediaRecorder(mixedStream, { 
          mimeType: mimeTypeUsed,
          videoBitsPerSecond: 3500000 
        });
      } else {
        mediaRecorder = new MediaRecorder(mixedStream);
      }
    } catch (err) {
      mediaRecorder = new MediaRecorder(mixedStream);
    }

    mediaRecorder.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) {
        recordedChunks.push(e.data);
      }
    };

    mediaRecorder.onerror = (e) => {
      console.error('MediaRecorder error:', e);
      alert('Terjadi kesalahan saat merekam.');
    };

    mediaRecorder.onstop = handleRecordingStop;

    mediaRecorder.start(250);
    recState = 'recording';

    elapsedSeconds = 0;
    recTimerEl.textContent = fmtTime(0);
    clearInterval(timerInterval);
    timerInterval = setInterval(() => {
      elapsedSeconds++;
      recTimerEl.textContent = fmtTime(elapsedSeconds);
    }, 1000);

    recIndicator.classList.remove('hidden');
    setStatus('MEREKAM HD', 'live');
    stageLabel.textContent = 'Recording HD Performance...';

    btnStart.disabled = true;
    btnPause.disabled = false;
    btnStop.disabled = false;
    btnPause.textContent = 'Jeda';
  }

  function togglePause() {
    if (!mediaRecorder) return;
    if (recState === 'recording' && mediaRecorder.state === 'recording') {
      mediaRecorder.pause();
      recState = 'paused';
      clearInterval(timerInterval);
      setStatus('JEDA', '');
      btnPause.textContent = 'Lanjutkan';
    } else if (recState === 'paused' && mediaRecorder.state === 'paused') {
      mediaRecorder.resume();
      recState = 'recording';
      timerInterval = setInterval(() => {
        elapsedSeconds++;
        recTimerEl.textContent = fmtTime(elapsedSeconds);
      }, 1000);
      setStatus('MEREKAM HD', 'live');
      btnPause.textContent = 'Jeda';
    }
  }

  function stopRecording() {
    if (!mediaRecorder) return;
    if (mediaRecorder.state !== 'inactive') {
      mediaRecorder.stop();
    }
    clearInterval(timerInterval);
    recIndicator.classList.add('hidden');
    btnPause.disabled = true;
    btnStop.disabled = true;
  }

  function handleRecordingStop() {
    recState = 'stopped';
    const blob = new Blob(recordedChunks, { type: mediaRecorder.mimeType || 'video/webm' });
    if (recordedBlobUrl) URL.revokeObjectURL(recordedBlobUrl);
    recordedBlobUrl = URL.createObjectURL(blob);

    livePreview.classList.add('hidden');
    playbackVideo.classList.remove('hidden');
    playbackVideo.src = recordedBlobUrl;

    setStatus('SELESAI', 'done');
    stageLabel.textContent = 'Playback & Review';

    btnDownload.classList.remove('hidden');
    btnRetake.classList.remove('hidden');
    btnStart.classList.add('hidden');
    btnPause.classList.add('hidden');
    btnStop.classList.add('hidden');
  }

  function downloadRecording() {
    if (!recordedBlobUrl) return;
    const ext = recordedBlobUrl.includes('mp4') ? 'mp4' : 'webm';
    const ts = new Date().toISOString().replace(/[:.]/g, '-');
    const a = document.createElement('a');
    a.href = recordedBlobUrl;
    a.download = `vokal-studio-hd-${ts}.${ext}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  function retake() {
    playbackVideo.classList.add('hidden');
    playbackVideo.removeAttribute('src');
    livePreview.classList.remove('hidden');

    btnDownload.classList.add('hidden');
    btnRetake.classList.add('hidden');
    btnStart.classList.remove('hidden');
    btnPause.classList.remove('hidden');
    btnStop.classList.remove('hidden');
    btnStart.disabled = false;
    btnPause.disabled = true;
    btnStop.disabled = true;

    recState = 'idle';
    setStatus('STANDBY');
    stageLabel.textContent = 'Live Studio Monitor (Singing Mode)';
  }

  // Event Listeners
  btnInit.addEventListener('click', initMedia);
  btnStart.addEventListener('click', startRecording);
  btnPause.addEventListener('click', togglePause);
  btnStop.addEventListener('click', stopRecording);
  btnDownload.addEventListener('click', downloadRecording);
  btnRetake.addEventListener('click', retake);

  window.addEventListener('beforeunload', () => {
    if (rawStream) rawStream.getTracks().forEach(t => t.stop());
    if (audioCtx) audioCtx.close();
  });
})();