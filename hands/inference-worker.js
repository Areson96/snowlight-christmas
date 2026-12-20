// MediaPipe's WASM loader uses importScripts, so keep this a classic worker.
async function initialize() {
  const {createDetector} = await import('./detector.js')
  const detector = await createDetector()
  self.onmessage = ({data: {image, time}}) => {
    try {
      self.postMessage({hands: detector.detect(image, time)})
    } catch (error) {
      self.postMessage({error: error.message})
    } finally {
      image.close()
    }
  }
  self.postMessage({ready: true})
}

initialize().catch(error => self.postMessage({error: error.message}))
