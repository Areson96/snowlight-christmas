import {FilesetResolver, HandLandmarker} from './vision.js'

export async function createDetector() {
  const files = await FilesetResolver.forVisionTasks(new URL('./wasm', import.meta.url).href)
  const model = await HandLandmarker.createFromOptions(files, {
    baseOptions: {
      modelAssetPath: new URL('./hand_landmarker.task', import.meta.url).href,
      delegate: 'CPU'
    },
    runningMode: 'VIDEO',
    numHands: 2,
    minHandDetectionConfidence: 0.52,
    minHandPresenceConfidence: 0.5,
    minTrackingConfidence: 0.48
  })
  let pinchedWrists = []
  return {
    close: () => model.close(),
    detect(image, time) {
      const {landmarks, worldLandmarks} = model.detectForVideo(image, time)
      const aspect = image.videoWidth ? image.videoWidth / image.videoHeight : image.width / image.height
      const nextWrists = []
      const hands = landmarks.map((points, i) => {
        const wrist = points[0]
        const pose = gesture(worldLandmarks[i])
        const palm = position('fist', points, [0, 5, 9, 13, 17])
        const active = pinchedWrists.some(prev => Math.hypot(prev.x - wrist.x, prev.y - wrist.y) < 0.16)
        if (pose !== 'fist' && isPinching(points, worldLandmarks[i], aspect, active)) {
          nextWrists.push(wrist)
          return {...position('pinch', points, [4, 8]), palm}
        }
        if (pose === 'point') return {...position(pose, points, [8]), palm}
        return {...palm, pose}
      })
      pinchedWrists = nextWrists
      return hands
    }
  }
}

function distance(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)
}

// Depth is unreliable at fingertip contact. Use the projected gap, and check
// that the index isn't folded against the palm as it would be in a fist.
function isPinching(points, world, aspect, active) {
  const gap = (a, b) => Math.hypot((points[a].x - points[b].x) * aspect, points[a].y - points[b].y)
  const span = Math.max(gap(5, 17), gap(0, 9))
  return gap(4, 8) < span * (active ? 0.42 : 0.29) &&
    distance(world[5], world[8]) > distance(world[5], world[17]) * 0.44 &&
    distance(world[0], world[8]) > distance(world[0], world[9]) * 0.9
}

// Ratios in hand-local 3D coordinates work equally for either hand and in
// landscape or portrait. Ignore the thumb so a tucked thumb still reads open.
function gesture(points) {
  const [index, middle, ring, pinky] = [5, 9, 13, 17].map(base => {
    const [knuckle, pip, dip, tip] = points.slice(base, base + 4)
    const length = distance(knuckle, pip) + distance(pip, dip) + distance(dip, tip)
    return distance(knuckle, tip) > length * 0.87 &&
      distance(points[0], tip) > distance(points[0], pip) * 1.1
  })
  if (index && middle && ring && pinky) return 'open'
  if (!ring && !pinky) {
    if (!index && !middle) return 'fist'
    if (index && !middle) return 'point'
    if (index && middle && distance(points[8], points[12]) > distance(points[5], points[17]) * 0.45) {
      return 'v'
    }
  }
  return 'other'
}

const clamp = value => Math.min(1, Math.max(0, value))

function position(pose, points, anchors) {
  const mean = axis => anchors.reduce((sum, index) => sum + points[index][axis], 0) / anchors.length
  return {x: clamp(1 - mean('x')), y: clamp(mean('y')), pose}
}
