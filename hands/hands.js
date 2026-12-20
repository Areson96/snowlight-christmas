const aborted = () => new DOMException('已取消开启手势', 'AbortError');
const stopTracks = (stream) => stream?.getTracks().forEach((track) => track.stop());

async function startWorker(signal) {
  const worker = new Worker(new URL('./inference-worker.js', import.meta.url));
  return new Promise((resolve, reject) => {
    let pending;
    function stop(error) {
      signal.removeEventListener('abort', cancel);
      worker.terminate();
      reject(error);
      pending?.reject(error);
      pending = null;
    }
    const cancel = () => stop(aborted());
    signal.addEventListener('abort', cancel, { once: true });
    worker.onerror = (event) => {
      event.preventDefault();
      stop(new Error(event.message));
    };
    worker.onmessage = ({ data }) => {
      if (data.error) {
        stop(new Error(data.error));
      } else if (data.ready) {
        resolve(async (video, time) => {
          const image = await createImageBitmap(video);
          if (signal.aborted) {
            image.close();
            throw aborted();
          }
          return new Promise((resolveFrame, rejectFrame) => {
            pending = { resolve: resolveFrame, reject: rejectFrame };
            worker.postMessage({ image, time }, [image]);
          });
        });
      } else {
        pending.resolve(data.hands);
        pending = null;
      }
    };
  });
}

async function createInference(signal) {
  if (window.Worker && window.OffscreenCanvas && window.createImageBitmap) {
    try {
      return await startWorker(signal);
    } catch (error) {
      if (signal.aborted) throw aborted();
      // Some mobile browsers expose OffscreenCanvas without WebGL in workers.
      console.warn('使用兼容手势模式', error);
    }
  }
  const { createDetector } = await import('./detector.js');
  if (signal.aborted) throw aborted();
  const detector = await createDetector();
  if (signal.aborted) {
    detector.close();
    throw aborted();
  }
  signal.addEventListener('abort', () => detector.close(), { once: true });
  return detector.detect;
}

const cameraMessages = {
  NotAllowedError: '请在浏览器中允许摄像头权限，再开启手势',
  NotFoundError: '未检测到摄像头，可以拖动圣诞树浏览',
  NotReadableError: '摄像头暂时不可用，请检查其他应用是否正在使用',
};

export async function startHands({ onFrame, onStatus = () => {}, onError = () => {}, signal }) {
  if (signal?.aborted) throw aborted();
  if (!navigator.mediaDevices?.getUserMedia || !window.isSecureContext) {
    throw new Error('请在支持摄像头的浏览器中打开 HTTPS 链接');
  }

  const video = document.createElement('video');
  video.muted = true;
  video.autoplay = true;
  video.playsInline = true;
  video.setAttribute('aria-hidden', 'true');
  video.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:1px;pointer-events:none;opacity:0';
  const controller = new AbortController();
  const active = controller.signal;
  let animation;
  let infer;
  let lastTime = -1;
  let lastFrame = -Infinity;
  const videoFrames = typeof video.requestVideoFrameCallback === 'function';
  function schedule() {
    animation = videoFrames ? video.requestVideoFrameCallback(update) : requestAnimationFrame(update);
  }
  function stop() {
    if (active.aborted) return;
    signal?.removeEventListener('abort', stop);
    controller.abort();
    if (videoFrames) video.cancelVideoFrameCallback(animation);
    else cancelAnimationFrame(animation);
    stopTracks(video.srcObject);
    video.pause();
    video.srcObject = null;
    video.remove();
  }
  function failed() {
    if (active.aborted) return;
    stop();
    onFrame([]);
    onError(new Error('手势识别中断，请重新开启'));
  }
  signal?.addEventListener('abort', stop, { once: true });

  // Only one inference at a time. Drop frames under load to keep the UI responsive.
  async function update(time) {
    if (active.aborted) return;
    if (
      video.readyState >= 2 &&
      (videoFrames || (video.currentTime !== lastTime && time - lastFrame >= 28))
    ) {
      lastFrame = time;
      lastTime = video.currentTime;
      try {
        const hands = await infer(video, time);
        if (!active.aborted) onFrame(hands);
      } catch (error) {
        if (!active.aborted) console.warn(error);
        failed();
        return;
      }
    }
    if (!active.aborted) schedule();
  }

  let loading = false;
  try {
    onStatus('正在请求摄像头权限…');
    const stream = await navigator.mediaDevices.getUserMedia({
      video: {
        facingMode: 'user',
        width: { ideal: 640 },
        height: { ideal: 480 },
        frameRate: { ideal: 30 },
      },
      audio: false,
    });
    if (active.aborted) {
      stopTracks(stream);
      throw aborted();
    }
    const [track] = stream.getVideoTracks();
    track.addEventListener('ended', failed, { signal: active });
    track.addEventListener('mute', () => onFrame([]), { signal: active });
    document.body.appendChild(video);
    video.srcObject = stream;
    await video.play();
    if (active.aborted) throw aborted();
    loading = true;
    onStatus('正在加载手势识别…');
    infer = await createInference(active);
    if (active.aborted) throw aborted();
    onStatus('手势已开启');
    schedule();
    return stop;
  } catch (error) {
    if (active.aborted) throw aborted();
    stop();
    const message = loading
      ? '手势模型加载失败，请检查网络后重试'
      : cameraMessages[error.name] || '无法开启摄像头，请重试';
    throw new Error(message, { cause: error });
  }
}
