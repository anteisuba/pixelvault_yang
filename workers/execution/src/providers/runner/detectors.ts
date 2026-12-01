export const RUNNER_FACE_DETECTOR_MODES = ['auto', 'anime', 'photo'] as const

export type RunnerFaceDetectorMode = (typeof RUNNER_FACE_DETECTOR_MODES)[number]

export interface RunnerDetectorSpec {
  id: 'anime' | 'photo'
  filename: string
  downloadUrl: string
  sha256: string
  sizeBytes: number
  license: 'MIT'
}

/**
 * MIT-licensed ONNX face detectors cached on Modal Volume (`models/detectors/`).
 * Keeps FaceDetailer 100% free of AGPL dependencies (no ultralytics / Impact Pack)
 * and works uniformly across SDXL and all DiT architectures (Anima / Z-Image /
 * Krea 2 / MOSS Image).
 */
export const RUNNER_FACE_DETECTOR_MANIFEST: Readonly<
  Record<'anime' | 'photo', RunnerDetectorSpec>
> = {
  anime: {
    id: 'anime',
    filename: 'anime_face_detect_v1.4_s.onnx',
    downloadUrl:
      'https://huggingface.co/deepghs/anime_face_detection/resolve/784dc4c0bb692351ddcdbe6131a050b17d3025d5/face_detect_v1.4_s/model.onnx',
    sha256: '403b5bc93b6ff789b7d183418df4a1364049bac00c24acd927604a7ff6891483',
    sizeBytes: 44_583_229,
    license: 'MIT',
  },
  photo: {
    id: 'photo',
    filename: 'face_detection_yunet_2023mar.onnx',
    downloadUrl:
      'https://huggingface.co/opencv/face_detection_yunet/resolve/3cc26e7f1014a5ee5d74a42acee58bafc9d0a310/face_detection_yunet_2023mar.onnx',
    sha256: '8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4',
    sizeBytes: 232_589,
    license: 'MIT',
  },
}

export function isRunnerFaceDetectorMode(
  value: string,
): value is RunnerFaceDetectorMode {
  return (RUNNER_FACE_DETECTOR_MODES as readonly string[]).includes(value)
}

export function getDetectorsForMode(
  mode: RunnerFaceDetectorMode,
): RunnerDetectorSpec[] {
  if (mode === 'anime') return [RUNNER_FACE_DETECTOR_MANIFEST.anime]
  if (mode === 'photo') return [RUNNER_FACE_DETECTOR_MANIFEST.photo]
  return [
    RUNNER_FACE_DETECTOR_MANIFEST.anime,
    RUNNER_FACE_DETECTOR_MANIFEST.photo,
  ]
}
